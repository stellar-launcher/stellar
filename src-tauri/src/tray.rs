//! System tray icon and window lifecycle (minimise/close to tray, confirm on exit).

use crate::state::AppState;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

/// What the tray asked for while the window was still opening; `ready` once its page can listen.
struct Waiting {
    ready: bool,
    ask: Option<String>,
}
static WAITING: Mutex<Waiting> = Mutex::new(Waiting { ready: false, ask: None });

/// What to ask for instead of a page when the player quits from the tray.
const EXIT: &str = "exit";

pub fn page_ready() -> Option<String> {
    let mut w = WAITING.lock().unwrap();
    w.ready = true;
    w.ask.take()
}

/// Shows the window and tells its page, now or as soon as it can listen.
fn show_and_ask(app: &AppHandle, ask: &str) {
    show_main(app);
    let mut w = WAITING.lock().unwrap();
    if !w.ready {
        w.ask = Some(ask.into());
        return;
    }
    let _ = if ask == EXIT { app.emit("stellar://exit-requested", ()) } else { app.emit("stellar://navigate", ask) };
}

/// The main window, created from tauri.conf.json on first need so a background start costs no memory.
pub fn ensure_main(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(w) = app.get_webview_window("main") {
        return Some(w);
    }
    let conf = app.config().app.windows.iter().find(|w| w.label == "main")?.clone();
    let w = tauri::WebviewWindowBuilder::from_config(app, &conf).ok()?.build().ok()?;
    fit_screen(&w, (conf.min_width.unwrap_or(0.0), conf.min_height.unwrap_or(0.0)));
    Some(w)
}

/// Keeps the new window on its screen: a small or scaled one can have less room than Stellar's usual size, or even its smallest.
fn fit_screen(w: &tauri::WebviewWindow, least: (f64, f64)) {
    let Some(m) = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten()) else { return };
    let (area, scale) = (m.work_area(), m.scale_factor());
    let room = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let _ = w.set_min_size(Some(tauri::LogicalSize::new(least.0.min(room.0), least.1.min(room.1))));
    if w.is_maximized().unwrap_or(false) {
        return;
    }
    let (Ok(at), Ok(size)) = (w.outer_position(), w.inner_size()) else { return };
    let (x, width) = fit(at.x, size.width, area.position.x, area.size.width);
    let (y, height) = fit(at.y, size.height, area.position.y, area.size.height);
    if (width, height) != (size.width, size.height) {
        let _ = w.set_size(tauri::PhysicalSize::new(width, height));
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// One side of a window, no longer than the room there is and moved to be all in it.
fn fit(at: i32, len: u32, start: i32, room: u32) -> (i32, u32) {
    let len = len.min(room);
    (at.clamp(start, start + (room - len) as i32), len)
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = ensure_main(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn request_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.confirm_exit.load(Ordering::SeqCst) {
        show_and_ask(app, EXIT);
    } else {
        state.quitting.store(true, Ordering::SeqCst);
        crate::launcher::close_all_sessions(app);
        app.exit(0);
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Open Stellar", true, None::<&str>)?;
    let library = MenuItem::with_id(app, "library", "Library", true, None::<&str>)?;
    let scan = MenuItem::with_id(app, "scan", "Scan for games", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Stellar", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &sep, &library, &scan, &settings, &sep2, &quit])?;

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("window icon"))
        .tooltip("Stellar")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "library" => show_and_ask(app, "/library"),
            "settings" => show_and_ask(app, "/settings"),
            "scan" => {
                crate::scanner::start(app, None);
            }
            "quit" => request_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let state = app.state::<AppState>();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_close();
            if state.close_to_tray.load(Ordering::SeqCst) || state.track_background.load(Ordering::SeqCst) {
                let _ = window.hide();
            } else {
                request_exit(app);
            }
        }
        WindowEvent::Resized(_) => {
            let minimized = window.is_minimized().unwrap_or(false);
            if state.minimize_to_tray.load(Ordering::SeqCst) && minimized {
                let _ = window.hide();
            }
            set_low_memory(window, minimized);
        }
        WindowEvent::Focused(true) => set_low_memory(window, false),
        _ => {}
    }
    if let WindowEvent::CloseRequested { .. } = event {
        if !window.is_visible().unwrap_or(true) {
            set_low_memory(window, true);
        }
    }
}

/// While minimised or in the tray, asks WebView2 for its low memory target; tracking and downloads keep running.
#[cfg(windows)]
fn set_low_memory(window: &tauri::Window, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    let Some(wv) = window.app_handle().get_webview_window(window.label()) else { return };
    let _ = wv.with_webview(move |pw| unsafe {
        let Ok(core) = pw.controller().CoreWebView2() else { return };
        let Ok(core19) = core.cast::<ICoreWebView2_19>() else { return }; // older runtimes: skip
        let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        let _ = core19.SetMemoryUsageTargetLevel(level);
    });
}

#[cfg(not(windows))]
fn set_low_memory(_window: &tauri::Window, _low: bool) {}

#[cfg(test)]
mod tests {
    use super::fit;

    #[test]
    fn a_window_never_ends_up_past_its_screen() {
        // 1440x900 on a 1080p laptop at 150%, with a 72 pixel taskbar: 2160x1350 in 1920x1008.
        assert_eq!(fit(-120, 2160, 0, 1920), (0, 1920));
        assert_eq!(fit(-135, 1350, 0, 1008), (0, 1008));
        // Room enough: it stays where it is.
        assert_eq!(fit(240, 1440, 0, 1920), (240, 1440));
        // A second screen to the left.
        assert_eq!(fit(-2000, 1440, -1920, 1920), (-1920, 1440));
    }
}
