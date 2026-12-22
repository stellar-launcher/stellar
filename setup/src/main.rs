//! Stellar Setup: a frameless WebView2 window (tao + wry) around the NSIS installer, and around its uninstaller.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod install;
mod sys;
mod uninstall;

use std::{borrow::Cow, path::PathBuf, process::Command, time::{Duration, Instant}};

use serde_json::{json, Value};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Icon, WindowBuilder},
};
use wry::{
    http::{header::CONTENT_TYPE, Request, Response, StatusCode},
    WebContext, WebViewBuilder, WebViewBuilderExtWindows,
};

const VERSION: &str = env!("STELLAR_VERSION");
const WIDTH: f64 = 960.0;
const HEIGHT: f64 = 600.0;
/// Built with STELLAR_UNINSTALLER=1 this is "Uninstall Stellar.exe" in Stellar's folder.
const UNINSTALLER: bool = matches!(env!("STELLAR_ROLE").as_bytes(), b"uninstall");
const ORIGIN: &str = "http://stellar.localhost";
const WEBVIEW2_DOWNLOAD: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

enum UserEvent {
    Ipc(String),
    Emit(Value),
    InstallEnded,
}

struct Args {
    preview: bool,
    preview_installed: Option<String>,
    preview_running: bool,
    preview_fail: bool,
    smoke: bool,
}

fn args() -> Args {
    let mut a = Args { preview: false, preview_installed: None, preview_running: false, preview_fail: false, smoke: false };
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--preview" => a.preview = true,
            "--smoke-test" => (a.preview, a.smoke) = (true, true),
            "--preview-running" => (a.preview, a.preview_running) = (true, true),
            "--preview-fail" => (a.preview, a.preview_fail) = (true, true),
            s if s.starts_with("--preview-installed=") => {
                a.preview = true;
                a.preview_installed = Some(s["--preview-installed=".len()..].to_string());
            }
            _ => {}
        }
    }
    a
}

fn asset(path: &str) -> Option<(&'static [u8], &'static str)> {
    Some(match path {
        "/" | "/index.html" => (include_bytes!("../ui/index.html"), "text/html; charset=utf-8"),
        "/style.css" => (include_bytes!("../ui/style.css"), "text/css; charset=utf-8"),
        "/app.js" => (include_bytes!("../ui/app.js"), "text/javascript; charset=utf-8"),
        "/field.js" => (include_bytes!("../ui/field.js"), "text/javascript; charset=utf-8"),
        "/icons.js" => (include_bytes!("../ui/icons.js"), "text/javascript; charset=utf-8"),
        "/mark.svg" => (include_bytes!("../ui/mark.svg"), "image/svg+xml"),
        "/fonts/Geist-Variable.woff2" => (include_bytes!("../ui/fonts/Geist-Variable.woff2"), "font/woff2"),
        _ => return None,
    })
}

fn main() {
    let args = args();
    let uninstall_from = if UNINSTALLER && !args.preview {
        let Some(dir) = uninstall::hand_over() else { return };
        Some(dir)
    } else {
        None
    };
    if !args.preview {
        uninstall::clear_old();
    }
    let title = if UNINSTALLER { "Uninstall Stellar" } else { "Stellar Setup" };

    // WebView2 is required: if it is missing, offer Microsoft's download or the classic installer.
    if wry::webview_version().is_err() {
        if let Some(dir) = &uninstall_from {
            return uninstall::classic(dir);
        }
        let choice = sys::ask_yes_no_cancel(
            "Stellar Setup",
            "Stellar Setup needs Microsoft Edge WebView2 and it isn't on this PC\n\n\
             Select Yes to get it from Microsoft and open Stellar Setup again\n\
             Select No to use the classic setup that adds WebView2 for you",
        );
        match choice {
            1 => sys::open_url(WEBVIEW2_DOWNLOAD),
            2 => classic_fallback(),
            _ => {}
        }
        return;
    }

    let installed = if args.preview {
        args.preview_installed.as_ref().map(|v| sys::Installed { version: v.clone(), dir: sys::default_dir() })
    } else {
        sys::installed()
    };
    let shortcut_exists = sys::desktop_shortcut().map(|p| p.exists()).unwrap_or(false);
    let init = json!({
        "type": "init",
        "mode": if UNINSTALLER { "uninstall" } else { "install" },
        "version": VERSION,
        "preview": args.preview,
        "installed": installed.as_ref().map(|i| json!({
            "version": i.version,
            "compare": match sys::compare_versions(&i.version, VERSION) {
                std::cmp::Ordering::Less => "older",
                std::cmp::Ordering::Equal => "same",
                std::cmp::Ordering::Greater => "newer",
            },
        })),
        "dir": installed.as_ref().map(|i| i.dir.clone()).unwrap_or_else(sys::default_dir).display().to_string(),
        "desktop": if installed.is_some() { shortcut_exists } else { true },
        "autostart": installed.is_some() && !args.preview && sys::autostart_enabled(),
        "running": if args.preview { args.preview_running } else { installed.is_some() && sys::app_running() },
    });

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title(title)
        .with_inner_size(LogicalSize::new(WIDTH, HEIGHT))
        .with_resizable(false)
        .with_maximizable(false)
        .with_decorations(false)
        .with_undecorated_shadow(true)
        .with_visible(false)
        .with_window_icon(Icon::from_resource(1, None).ok())
        .build(&event_loop)
        .expect("create window");
    sys::round_corners(window.hwnd());
    // In the middle of the room there is, and no larger than it on a small or scaled screen.
    if let Some((x, y, w, h)) = sys::work_area() {
        let size = window.outer_size();
        let (fw, fh) = (size.width.min(w), size.height.min(h));
        if (fw, fh) != (size.width, size.height) {
            window.set_inner_size(PhysicalSize::new(fw, fh));
        }
        window.set_outer_position(PhysicalPosition::new(x + (w - fw) as i32 / 2, y + (h - fh) as i32 / 2));
    }

    // Keep WebView2's profile out of the folder the setup was downloaded to.
    let data_dir = uninstall::temp().unwrap_or_else(std::env::temp_dir).join("StellarSetup-WebView2");
    let mut context = WebContext::new(Some(data_dir));
    let ipc_proxy = proxy.clone();
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("stellar".into(), |_id, req: Request<Vec<u8>>| {
            let path = req.uri().path().to_string();
            match asset(&path) {
                Some((body, mime)) => Response::builder()
                    .header(CONTENT_TYPE, mime)
                    .body(Cow::Borrowed(body))
                    .unwrap(),
                None => Response::builder().status(StatusCode::NOT_FOUND).body(Cow::Borrowed(&b""[..])).unwrap(),
            }
        })
        .with_url(format!("{ORIGIN}/index.html"))
        .with_background_color((0, 0, 0, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .with_navigation_handler(|url| url.starts_with(ORIGIN))
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_ipc_handler(move |req: Request<String>| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(req.into_body()));
        })
        .build(&window)
        .expect("create webview");

    let started = Instant::now();
    let mut shown = false;
    let mut installing = false;
    let mut install_dir: Option<PathBuf> = None;

    event_loop.run(move |event, _, control_flow| {
        // Until the window shows (or for the smoke test), wake at a deadline; then just wait.
        *control_flow = if args.smoke || !shown {
            ControlFlow::WaitUntil(started + Duration::from_secs(if args.smoke { 15 } else { 3 }))
        } else {
            ControlFlow::Wait
        };
        let send = |v: &Value| {
            let _ = webview.evaluate_script(&format!("window.setup && window.setup.receive({v})"));
        };
        match event {
            // Show the window even if the page never says it's ready.
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if args.smoke => {
                *control_flow = ControlFlow::ExitWithCode(3);
            }
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if !shown => {
                shown = true;
                window.set_visible(true);
                window.set_focus();
                *control_flow = ControlFlow::Wait;
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                // Closing mid install would leave a half written folder.
                if !installing {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(UserEvent::Emit(v)) => {
                if v["type"] == "done" {
                    install_dir = v["dir"].as_str().map(PathBuf::from);
                }
                send(&v);
            }
            Event::UserEvent(UserEvent::InstallEnded) => installing = false,
            Event::UserEvent(UserEvent::Ipc(body)) => {
                let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                match msg["cmd"].as_str().unwrap_or("") {
                    "ready" if args.smoke => *control_flow = ControlFlow::ExitWithCode(0),
                    "ready" => {
                        send(&init);
                        if uninstall_from.is_some() {
                            let p = proxy.clone();
                            std::thread::spawn(move || uninstall::Data::here().map(|d| p.send_event(UserEvent::Emit(d.describe()))));
                        }
                        if !shown {
                            shown = true;
                            window.set_visible(true);
                            window.set_focus();
                        }
                    }
                    "drag" => {
                        let _ = window.drag_window();
                    }
                    "minimise" => window.set_minimized(true),
                    "close" => {
                        if !installing {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                    "pick" => {
                        let current = PathBuf::from(msg["dir"].as_str().unwrap_or(""));
                        let start = current.parent().filter(|p| p.exists()).map(|p| p.to_path_buf()).unwrap_or_else(sys::default_dir);
                        if let Some(folder) = rfd::FileDialog::new()
                            .set_title("Choose where to install Stellar")
                            .set_directory(start)
                            .set_parent(&window)
                            .pick_folder()
                        {
                            // Install into a Stellar folder inside the one picked, never loose in it.
                            let named = folder.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case(sys::PRODUCT)).unwrap_or(false);
                            let dir = if named { folder } else { folder.join(sys::PRODUCT) };
                            send(&json!({ "type": "folder", "dir": dir.display().to_string() }));
                        }
                    }
                    "install" if !installing => {
                        installing = true;
                        let opts = install::Options {
                            dir: PathBuf::from(msg["dir"].as_str().unwrap_or_default()),
                            desktop: msg["desktop"].as_bool().unwrap_or(true),
                            autostart: msg["autostart"].as_bool().unwrap_or(false),
                        };
                        let preview = args.preview.then_some(install::Preview { fail: args.preview_fail });
                        let p = proxy.clone();
                        std::thread::spawn(move || {
                            let emit_proxy = p.clone();
                            install::run(opts, preview, move |v| {
                                let _ = emit_proxy.send_event(UserEvent::Emit(v));
                            });
                            let _ = p.send_event(UserEvent::InstallEnded);
                        });
                    }
                    "uninstall" if UNINSTALLER && !installing => {
                        installing = true;
                        let choice = uninstall::Choice { library: msg["library"] == true, hub: msg["hub"] == true };
                        let (dir, preview) = (uninstall_from.clone().unwrap_or_default(), args.preview);
                        let p = proxy.clone();
                        std::thread::spawn(move || {
                            uninstall::run(&dir, &choice, preview, |v| {
                                let _ = p.send_event(UserEvent::Emit(v));
                            });
                            let _ = p.send_event(UserEvent::InstallEnded);
                        });
                    }
                    "open" => {
                        if !args.preview {
                            if let Some(dir) = &install_dir {
                                let _ = Command::new(sys::main_exe(dir)).current_dir(dir).spawn();
                            }
                        }
                        *control_flow = ControlFlow::Exit;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    });
}

/// No WebView2: run the NSIS installer with its own (classic) interface.
fn classic_fallback() {
    let src = install_bytes();
    if src.is_empty() {
        return;
    }
    let exe = std::env::temp_dir().join(format!("{}-classic-setup.exe", sys::PRODUCT));
    if std::fs::write(&exe, src).is_ok() {
        let _ = Command::new(&exe).spawn();
    }
}

fn install_bytes() -> &'static [u8] {
    install::installer_bytes()
}
