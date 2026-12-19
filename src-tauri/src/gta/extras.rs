//! Hub comforts: moving a build, custom builds, a desktop shortcut, fixes to try, and a help report.

use super::*;

// ================================================================== what fits this PC

/// The console profile Stellar recommends: Series S on every card; Series X stays a choice.
pub fn suggested_console(vram_mb: Option<u64>) -> Option<&'static str> {
    vram_mb.map(|_| "series-s")
}

// ================================================================== stay awake while it runs

/// Stops Windows going to sleep for as long as the calling thread asks (or lives).
pub fn keep_awake(on: bool) {
    #[cfg(windows)]
    {
        const ES_CONTINUOUS: u32 = 0x8000_0000;
        const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
        #[link(name = "kernel32")]
        extern "system" {
            fn SetThreadExecutionState(flags: u32) -> u32;
        }
        // SAFETY: a plain flag call with no pointers.
        unsafe {
            SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
        }
    }
    #[cfg(not(windows))]
    let _ = on;
}

// ================================================================== when a build stops

/// What usually fixes a build that stopped right away, most likely first, as actions the hub offers.
#[cfg(test)]
pub fn failure_fixes(lines: &[String], code: Option<i32>) -> Vec<String> {
    super::doctor::diagnose(lines, code).fixes
}

// ================================================================== the player's own builds

/// How to start a file the player picked, by its kind. `rel` is relative to the build's folder.
fn custom_launch(rel: &str, args: &str) -> AppResult<Cmd> {
    let file = format!("{{install}}\\{rel}");
    let extra = crate::launcher::split_args(args);
    let ext = Path::new(rel).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let (program, mut list): (String, Vec<String>) = match ext.as_str() {
        "exe" => (file, vec![]),
        "cmd" | "bat" => ("cmd.exe".into(), vec!["/d".into(), "/c".into(), file]),
        "ps1" => ("powershell.exe".into(), vec!["-NoProfile".into(), "-ExecutionPolicy".into(), "Bypass".into(), "-File".into(), file]),
        _ => return Err(AppError::msg("Choose an .exe, .cmd, .bat or .ps1 file")),
    };
    list.extend(extra);
    Ok(Cmd { program, args: list, ..Default::default() })
}

/// A path inside a folder, relative to it; `None` when it's somewhere else.
fn relative_to(file: &Path, dir: &Path) -> Option<String> {
    let (f, d) = (file.to_string_lossy().replace('/', "\\"), dir.to_string_lossy().replace('/', "\\"));
    let d = d.trim_end_matches('\\');
    if f.len() <= d.len() + 1 || !f.is_char_boundary(d.len()) || !f[..d.len()].eq_ignore_ascii_case(d) || !f[d.len()..].starts_with('\\') {
        return None;
    }
    let rel = f[d.len() + 1..].to_string();
    (!rel.split('\\').any(|part| part == ".." || part.is_empty())).then_some(rel)
}

fn slug(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if s.is_empty() {
        "build".into()
    } else {
        s.chars().take(32).collect()
    }
}

/// The programs and scripts at the top of a folder, likeliest start file first.
#[tauri::command]
pub fn gta_custom_starts(dir: String) -> Vec<String> {
    let mut out: Vec<(u8, String)> = std::fs::read_dir(&dir)
        .map(|r| {
            r.flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let low = name.to_lowercase();
                    let ext = low.rsplit('.').next().unwrap_or("");
                    if !["exe", "cmd", "bat", "ps1"].contains(&ext) || ["unins", "crash", "setup", "install", "configure", "vc_redist", "update"].iter().any(|w| low.contains(w)) {
                        return None;
                    }
                    // A start script comes first, then other scripts, then programs.
                    let rank = if low.contains("series") || low.contains("play") || low.contains("start") {
                        0
                    } else if ext == "exe" {
                        2
                    } else {
                        1
                    };
                    Some((rank, name))
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out.into_iter().map(|x| x.1).take(30).collect()
}

/// Adds a build that isn't in the catalog: its folder and start file; the files stay the player's.
#[tauri::command]
pub async fn gta_custom_add(app: AppHandle, name: String, dir: String, start: String, args: String) -> AppResult<String> {
    let name = name.trim().to_string();
    if name.is_empty() || name.chars().count() > 40 {
        return Err(AppError::msg("Give it a name of up to 40 characters"));
    }
    let d = PathBuf::from(dir.trim());
    if !d.is_dir() {
        return Err(AppError::msg("That folder doesn't exist"));
    }
    let f = if Path::new(&start).is_absolute() { PathBuf::from(&start) } else { d.join(&start) };
    if !f.is_file() {
        return Err(AppError::msg("That start file doesn't exist"));
    }
    let rel = relative_to(&f, &d).ok_or_else(|| AppError::msg("The start file has to be inside the build's folder"))?;
    let launch = custom_launch(&rel, &args)?;
    let (cat, _) = catalog(&app).await;
    let st = load_state(&app);
    if let Some(taken) = cat.projects.iter().find(|p| p.name.eq_ignore_ascii_case(&name)) {
        return Err(AppError::msg(format!("There's already a build named {} so choose another name", taken.name)));
    }
    if let Some((other, _)) = st.installed.iter().find(|(_, i)| norm(Path::new(&i.dir)) == norm(&d)) {
        let n = cat.projects.iter().find(|p| &p.id == other).map(|p| p.name.clone()).unwrap_or_else(|| other.clone());
        return Err(AppError::msg(format!("That folder is already in Stellar as {n}")));
    }
    let base = format!("custom-{}", slug(&name));
    let mut id = base.clone();
    let mut n = 2;
    while cat.projects.iter().any(|p| p.id == id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    let p: Project = serde_json::from_value(serde_json::json!({
        "id": id, "name": name, "author": "You", "tagline": "A build you added yourself",
        "description": "Stellar starts it, counts your play time and backs up its saves but never updates or deletes its files",
        "gpus": [], "tags": ["Your own"], "source": { "host": "none", "repo": "" }, "assets": [], "kind": "zip", "place": "own",
        "launch": launch, "saves": ["{install}\\data"], "caches": ["{install}\\cache"], "custom": true,
    }))
    .map_err(|e| AppError::msg(e.to_string()))?;
    let dir_s = d.to_string_lossy().trim_end_matches(['\\', '/']).to_string();
    update_state(&app, |s| {
        s.custom.push(p.clone());
        s.installed.insert(id.clone(), Installed { version: "Your own".into(), dir: dir_s.clone(), installed_at: now_ms(), setup_done: true, ..Default::default() });
        log_history(s, &id, "install", format!("Added from {dir_s}"));
    })?;
    let _ = app.emit(EV_CHANGED, &id);
    Ok(id)
}

/// Takes one of the player's own builds out of Stellar. Nothing in its folder is touched.
pub fn forget(app: &AppHandle, id: &str) -> AppResult<()> {
    update_state(app, |s| {
        s.custom.retain(|p| p.id != id);
        s.installed.remove(id);
        s.favorites.retain(|f| f != id);
        if s.settings.default_project.as_deref() == Some(id) {
            s.settings.default_project = None;
        }
        log_history(s, id, "uninstall", "Removed from Stellar and its files are still on your PC".into());
    })?;
    let _ = app.emit(EV_CHANGED, id);
    Ok(())
}

// ================================================================== the game's window

/// A visible window of one of a build's programs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Win {
    pub hwnd: isize,
    pub title: String,
    /// Big enough to be the game, not a splash or a tool window.
    pub big: bool,
    /// Minimised: a full screen game switched away from is still up, though its size is the taskbar button's.
    pub minimised: bool,
    /// Belongs to another window (a dialog or a tool window), not a window of its own.
    pub owned: bool,
}

/// The visible windows of the given programs, with their titles.
pub fn windows_info(pids: &[u32]) -> Vec<Win> {
    #[cfg(windows)]
    {
        use windows_sys::core::BOOL;
        use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
        use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GW_OWNER};
        if pids.is_empty() {
            return vec![];
        }
        unsafe extern "system" fn each(hwnd: HWND, out: LPARAM) -> BOOL {
            // SAFETY: `out` is the pair passed to EnumWindows below, alive for the whole call.
            let (pids, out) = &mut *(out as *mut (&[u32], Vec<Win>));
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if IsWindowVisible(hwnd) == 0 || !pids.contains(&pid) {
                return 1;
            }
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let big = GetWindowRect(hwnd, &mut r) != 0 && r.right - r.left >= 480 && r.bottom - r.top >= 300;
            let mut buf = [0u16; 256];
            let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
            out.push(Win { hwnd: hwnd as isize, title: String::from_utf16_lossy(&buf[..n]), big, minimised: IsIconic(hwnd) != 0, owned: !GetWindow(hwnd, GW_OWNER).is_null() });
            1
        }
        let mut found: (&[u32], Vec<Win>) = (pids, vec![]);
        // SAFETY: the callback only touches `found`, which outlives the call.
        unsafe {
            EnumWindows(Some(each), &mut found as *mut _ as LPARAM);
        }
        found.1
    }
    #[cfg(not(windows))]
    {
        let _ = pids;
        vec![]
    }
}

/// GTA VI's logo as a Windows icon, for the game's window.
const GAME_ICON: &[u8] = include_bytes!("../../icons/gta6.ico");

/// Writes the icon file into the hub's folder and loads it: large for the taskbar, small for the title bar.
#[cfg(windows)]
fn load_game_icons(hub: &Path) -> Option<(isize, isize)> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{LoadImageW, IMAGE_ICON, LR_LOADFROMFILE};
    let file = hub.join("gta6.ico");
    if std::fs::read(&file).map(|b| b != GAME_ICON).unwrap_or(true) {
        std::fs::create_dir_all(hub).ok()?;
        std::fs::write(&file, GAME_ICON).ok()?;
    }
    let wide: Vec<u16> = file.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is a NUL-terminated path that lives across both calls.
    let (big, small) = unsafe { (LoadImageW(std::ptr::null_mut(), wide.as_ptr(), IMAGE_ICON, 64, 64, LR_LOADFROMFILE), LoadImageW(std::ptr::null_mut(), wide.as_ptr(), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)) };
    (!big.is_null() && !small.is_null()).then_some((big as isize, small as isize))
}

/// Gives a window the GTA VI icon for the taskbar and Alt+Tab; the icon stays Stellar's and is only lent.
pub fn set_game_icon(hub: &Path, hwnd: isize) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, ICON_BIG, ICON_SMALL, SMTO_ABORTIFHUNG, WM_GETICON, WM_SETICON};
        // Loaded once and kept for as long as Stellar runs.
        static ICONS: Lazy<Mutex<Option<(isize, isize)>>> = Lazy::new(|| Mutex::new(None));
        let mut icons = ICONS.lock().unwrap();
        if icons.is_none() {
            *icons = load_game_icons(hub);
        }
        let Some((big, small)) = *icons else { return };
        let ask = |msg: u32, which: u32, icon: isize| {
            let mut out = 0usize;
            // SAFETY: plain messages to a window handle; a window that is gone or hung just fails.
            unsafe {
                SendMessageTimeoutW(hwnd as HWND, msg, which as usize, icon, SMTO_ABORTIFHUNG, 150, &mut out);
            }
            out as isize
        };
        if ask(WM_GETICON, ICON_BIG, 0) != big {
            ask(WM_SETICON, ICON_BIG, big);
            ask(WM_SETICON, ICON_SMALL, small);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (hub, hwnd);
    }
}

// ================================================================== the game's window full screen

/// A window's style and place from before Stellar made it fill its screen, to put it back.
#[derive(Clone, Copy, Debug)]
pub struct WindowWas {
    style: isize,
    ex_style: isize,
    rect: (i32, i32, i32, i32),
}

/// Makes a game's window borderless over its monitor; windows already borderless, consoles and dialogs are skipped.
pub fn fill_screen(hwnd: isize) -> Option<WindowWas> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{HWND, RECT};
        use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetClassNameW, GetWindowLongPtrW, GetWindowRect, IsWindow, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOOWNERZORDER, SWP_NOZORDER,
        };
        const WS_CAPTION: isize = 0x00C0_0000;
        const WS_THICKFRAME: isize = 0x0004_0000;
        const WS_SYSMENU: isize = 0x0008_0000;
        const WS_MINIMIZEBOX: isize = 0x0002_0000;
        const WS_MAXIMIZEBOX: isize = 0x0001_0000;
        const WS_POPUP: isize = 0x8000_0000u32 as i32 as isize;
        const WS_EX_EDGES: isize = 0x0000_0001 | 0x0000_0100 | 0x0000_0200 | 0x0002_0000;
        let w = hwnd as HWND;
        // SAFETY: plain calls on a window handle; one that has gone just makes them fail.
        unsafe {
            if IsWindow(w) == 0 {
                return None;
            }
            let mut class = [0u16; 64];
            let n = GetClassNameW(w, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
            let class = String::from_utf16_lossy(&class[..n]);
            if class == "ConsoleWindowClass" || class == "#32770" || class == "CASCADIA_HOSTING_WINDOW_CLASS" {
                return None;
            }
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if GetWindowRect(w, &mut r) == 0 || r.right - r.left < 800 || r.bottom - r.top < 450 {
                return None;
            }
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST), &mut mi) == 0 {
                return None;
            }
            let m = mi.rcMonitor;
            let style = GetWindowLongPtrW(w, GWL_STYLE);
            let ex_style = GetWindowLongPtrW(w, GWL_EXSTYLE);
            let covers = r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
            if style & WS_CAPTION == 0 && covers {
                return None;
            }
            let was = WindowWas { style, ex_style, rect: (r.left, r.top, r.right - r.left, r.bottom - r.top) };
            SetWindowLongPtrW(w, GWL_STYLE, (style & !(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)) | WS_POPUP);
            SetWindowLongPtrW(w, GWL_EXSTYLE, ex_style & !WS_EX_EDGES);
            SetWindowPos(w, std::ptr::null_mut(), m.left, m.top, m.right - m.left, m.bottom - m.top, SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOOWNERZORDER);
            Some(was)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        None
    }
}

/// Restores a window Stellar made fill its screen when "Full screen" is turned off mid-game.
pub fn unfill_screen(hwnd: isize, was: WindowWas) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindow, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOOWNERZORDER, SWP_NOZORDER};
        let w = hwnd as HWND;
        // SAFETY: as in fill_screen.
        unsafe {
            if IsWindow(w) == 0 {
                return;
            }
            SetWindowLongPtrW(w, GWL_STYLE, was.style);
            SetWindowLongPtrW(w, GWL_EXSTYLE, was.ex_style);
            let (x, y, cx, cy) = was.rect;
            SetWindowPos(w, std::ptr::null_mut(), x, y, cx, cy, SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOOWNERZORDER);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, was);
    }
}

// ================================================================== builds found again on disk

/// The version of a build on disk: BUILD.txt, else the newest entry of its changelog.
fn version_on_disk(dir: &Path) -> String {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"v\d+(\.\d+)+\S*").unwrap());
    static HEAD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^##\s+\[?v?(\d+(?:\.\d+)+)").unwrap());
    if let Some(v) = std::fs::read_to_string(dir.join("BUILD.txt")).ok().and_then(|t| t.lines().next().and_then(|l| TAG.find(l).map(|m| m.as_str().to_string()))) {
        return v;
    }
    std::fs::read_to_string(dir.join("CHANGELOG.md")).ok().and_then(|t| HEAD.captures(&t).map(|c| format!("v{}", &c[1]))).unwrap_or_else(|| "unknown".into())
}

/// What to record for a catalog build found on disk; `None` unless its start file is in the folder.
fn found_on_disk(p: &Project, dir: &Path, settings: &HubSettings) -> Option<Installed> {
    if p.custom || p.place != "own" || !dir.is_dir() {
        return None;
    }
    let d = dir.to_string_lossy().into_owned();
    let ctx = Ctx::new(settings, Some(&d));
    let start = std::iter::once(&p.launch.program).chain(p.launch.args.iter()).find(|a| a.contains("{install}"))?;
    if !Path::new(&ctx.expand(start)).is_file() {
        return None;
    }
    let made = std::fs::metadata(dir).and_then(|m| m.created()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|t| t.as_millis() as i64).unwrap_or_else(now_ms);
    // A build that was set up for this game folder (it keeps the folder in game-dir.txt) isn't set up again.
    let game = ctx.get("game").to_string();
    let set_up_for = std::fs::read_to_string(dir.join("game-dir.txt")).ok().map(|t| t.trim_start_matches('\u{feff}').trim().to_string()).filter(|g| !game.is_empty() && g.eq_ignore_ascii_case(&game));
    Some(Installed { version: version_on_disk(dir), dir: d, installed_at: made, setup_done: true, setup_game: set_up_for, ..Default::default() })
}

/// Takes builds back in that sit in Stellar's own folder but aren't in its records. Returns their names.
pub fn rediscover(app: &AppHandle) -> Vec<String> {
    let st = load_state(app);
    let root = projects_root(app, &st.settings);
    let found: Vec<(Project, Installed)> = bundled_catalog().projects.into_iter().filter(|p| !st.installed.contains_key(&p.id)).filter_map(|p| found_on_disk(&p, &root.join(&p.id), &st.settings).map(|i| (p, i))).collect();
    if found.is_empty() {
        return vec![];
    }
    let done = update_state(app, |s| {
        let mut names = vec![];
        for (p, i) in found {
            if !s.installed.contains_key(&p.id) {
                log_history(s, &p.id, "install", format!("Found again in {} ({})", i.dir, i.version));
                s.installed.insert(p.id.clone(), i);
                names.push(p.name);
            }
        }
        names
    });
    done.unwrap_or_default()
}

// ================================================================== move a build to another drive

fn copy_counted(from: &Path, to: &Path, done: &mut u64, step: &mut dyn FnMut(u64) -> bool) -> AppResult<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if src.is_dir() {
            copy_counted(&src, &dst, done, step)?;
        } else {
            *done += std::fs::copy(&src, &dst)?;
            // On the disk for real before the original is deleted.
            crate::safe::sync(&dst)?;
            if !step(*done) {
                return Err(AppError::msg("cancelled"));
            }
        }
    }
    Ok(())
}

/// Copies a build to its new place before letting go of the old one, so a failure keeps the old build working.
fn copy_then_switch(src: &Path, dest: &Path, step: &mut dyn FnMut(u64, u64) -> bool) -> AppResult<()> {
    let size = dir_size(src);
    let gb = |b: u64| format!("{:.1} GB", b as f64 / 1_073_741_824.0);
    if let Some(free) = dest.parent().and_then(free_bytes) {
        if free < size.saturating_add(512 * 1_048_576) {
            return Err(AppError::msg(format!("Not enough space on drive {} as it needs {} and {} is free", drive_of(dest), gb(size), gb(free))));
        }
    }
    let fresh = beside(dest, "new").ok_or_else(|| AppError::msg("Invalid folder"))?;
    let _ = std::fs::remove_dir_all(&fresh);
    let mut done = 0u64;
    let copied = copy_counted(src, &fresh, &mut done, &mut |d| step(d, size)).and_then(|_| if dir_size(&fresh) == size { Ok(()) } else { Err(AppError::msg("The copy didn't match the original so nothing changed")) });
    if let Err(e) = copied.and_then(|_| std::fs::rename(&fresh, dest).map_err(|e| AppError::msg(format!("Couldn't finish the move so nothing changed ({e})")))) {
        let _ = std::fs::remove_dir_all(&fresh);
        return Err(e);
    }
    // Old copy: moved aside in one step, then deleted; what can't be deleted is cleared at the next start.
    match beside(src, "trash") {
        Some(trash) if std::fs::rename(src, &trash).is_ok() => {
            if let Err(e) = std::fs::remove_dir_all(&trash) {
                log::warn!("couldn't delete all of {}: {e}", trash.display());
            }
        }
        _ => {
            if let Err(e) = std::fs::remove_dir_all(src) {
                log::warn!("couldn't delete the old copy at {}: {e}", src.display());
            }
        }
    }
    Ok(())
}

fn move_build(src: &Path, dest: &Path, step: &mut dyn FnMut(u64, u64) -> bool) -> AppResult<()> {
    // An empty folder in the way is fine.
    let _ = std::fs::remove_dir(dest);
    // On the same drive it's one rename and takes no time.
    if std::fs::rename(src, dest).is_ok() {
        return Ok(());
    }
    copy_then_switch(src, dest, step)
}

/// Moves an installed build into another folder, shaders and saves included.
#[tauri::command]
pub async fn gta_move(app: AppHandle, id: String, to: String) -> AppResult<String> {
    let p = project(&app, &id).await?;
    let st = load_state(&app);
    let i = st.installed.get(&id).cloned().ok_or_else(|| AppError::msg("Install it first"))?;
    if p.custom {
        return Err(AppError::msg("Stellar only starts this build so move its folder yourself and add it again"));
    }
    if p.place == "game" {
        return Err(AppError::msg("This build lives in your game folder so there's nothing to move"));
    }
    if RUNNING.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg("Close the game first"));
    }
    let src = PathBuf::from(&i.dir);
    let parent = PathBuf::from(to.trim());
    if !src.is_dir() {
        return Err(AppError::msg("Its files are missing so repair it first"));
    }
    if !parent.is_dir() {
        return Err(AppError::msg("That folder doesn't exist"));
    }
    let dest = parent.join(src.file_name().ok_or_else(|| AppError::msg("Invalid install folder"))?);
    if norm(&dest) == norm(&src) {
        return Err(AppError::msg("It's already in that folder"));
    }
    if norm(&parent) == norm(&src) || within(&parent, &src) {
        return Err(AppError::msg("Choose a folder outside the build itself"));
    }
    if dest.is_file() || std::fs::read_dir(&dest).map(|mut r| r.next().is_some()).unwrap_or(false) {
        return Err(AppError::msg(format!("{} already has a folder named {} so choose another place", parent.display(), dest.file_name().unwrap().to_string_lossy())));
    }
    if !safe_to_delete(&src, &st) {
        return Err(AppError::msg("Stellar won't move that folder to be safe so move it yourself in File Explorer"));
    }
    let (guard, cancel) = claim(&id)?;
    let finish = |res: AppResult<String>| {
        let stage = match &res {
            Ok(_) => "done",
            Err(e) if e.0 == "cancelled" => "cancelled",
            Err(_) => "error",
        };
        progress(&app, &id, stage, 0, 0, None);
        res
    };
    if let Some(exe) = still_running_from(&src, &[]).await {
        return finish(Err(AppError::msg(format!("{exe} is still running so close {} and try again", p.name))));
    }
    progress(&app, &id, "move", 0, 0, None);
    let _ = app.emit(EV_CHANGED, &id);
    let (app2, id2, src2, dest2) = (app.clone(), id.clone(), src.clone(), dest.clone());
    let moved = tauri::async_runtime::spawn_blocking(move || {
        let mut last = 0u64;
        move_build(&src2, &dest2, &mut |done, total| {
            if done - last > 32 * 1_048_576 || done == total {
                last = done;
                progress(&app2, &id2, "move", done, total, None);
            }
            !cancel.load(Ordering::Relaxed)
        })
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))
    .and_then(|r| r);
    if let Err(e) = moved {
        drop(guard);
        let _ = app.emit(EV_CHANGED, &id);
        return finish(Err(e));
    }
    let new_dir = dest.to_string_lossy().into_owned();
    let (old, new) = (norm(&src), norm(&dest));
    update_state(&app, |s| {
        if let Some(x) = s.installed.get_mut(&id) {
            x.dir = new_dir.clone();
            // A setup that wrote folders into the build's own settings runs once more.
            x.setup_game = None;
        }
        // Mods Stellar installed inside it keep their versions.
        let keys: Vec<String> = s.mod_versions.keys().filter(|k| k.split_once('|').map(|(_, d)| d == old || d.starts_with(&format!("{old}\\"))).unwrap_or(false)).cloned().collect();
        for k in keys {
            if let (Some(v), Some((m, d))) = (s.mod_versions.remove(&k), k.split_once('|')) {
                s.mod_versions.insert(format!("{m}|{new}{}", &d[old.len()..]), v);
            }
        }
        // And those beside the game program know where it went.
        let moved = |p: &str| Some(norm(Path::new(p))).filter(|n| *n == old || n.starts_with(&format!("{old}\\"))).map(|n| format!("{new_dir}{}", &n[old.len()..]));
        for v in s.mod_versions.values_mut() {
            for p in v.root.iter_mut().chain(v.open.iter_mut()).chain(v.extra.iter_mut()) {
                if let Some(to) = moved(p) {
                    *p = to;
                }
            }
        }
        // Saves played inside it move along with their records, or the next Play would take them for new ones.
        let under = |d: &str| d == old || d.starts_with(&format!("{old}\\"));
        let keys: Vec<String> = s.live_saves.keys().filter(|k| under(k)).cloned().collect();
        for k in keys {
            if let Some(v) = s.live_saves.remove(&k) {
                s.live_saves.insert(format!("{new}{}", &k[old.len()..]), v);
            }
        }
        if let Some(x) = s.installed.get_mut(&id) {
            if let Some(sd) = x.saves_dir.as_deref().map(|d| norm(Path::new(d))).filter(|d| under(d)) {
                x.saves_dir = Some(format!("{new_dir}{}", &sd[old.len()..]));
            }
            if let Some(sd) = x.saves_at.as_deref().map(|d| norm(Path::new(d))).filter(|d| under(d)) {
                x.saves_at = Some(format!("{new_dir}{}", &sd[old.len()..]));
            }
        }
        log_history(s, &id, "install", format!("Moved to {}", parent.display()));
    })?;
    // The version kept for going back moves along when it can.
    super::rollback::follow_move(&app, &id, &src, &dest);
    drop(guard);
    let _ = app.emit(EV_CHANGED, &id);
    finish(Ok(new_dir))
}

// ================================================================== desktop shortcut

fn file_name_safe(s: &str) -> String {
    s.chars().filter(|c| !"\\/:*?\"<>|".contains(*c) && !c.is_control()).collect::<String>().trim().trim_end_matches('.').chars().take(60).collect()
}

/// `--gta-play <id>` among a program's arguments: `Some(None)` for the default build.
pub fn parse_play_arg(args: &[String]) -> Option<Option<String>> {
    let at = args.iter().position(|a| a == "--gta-play")?;
    Some(args.get(at + 1).filter(|a| !a.starts_with("--")).cloned())
}

/// Starts a build when Stellar was opened from one of its desktop shortcuts.
pub fn play_arg(app: &AppHandle, args: &[String]) {
    let Some(which) = parse_play_arg(args) else { return };
    let Some(id) = which else {
        if let Err(e) = play_from_library(app) {
            crate::notifications::notify(app, "launch", "GTA VI didn't start", &e.0, Some("/gta6"));
        }
        return;
    };
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = gta_launch(app2.clone(), id.clone()).await {
            crate::notifications::notify(&app2, "launch", "GTA VI didn't start", &e.0, Some(&format!("/gta6/builds/{id}")));
        }
    });
}

/// Puts a shortcut on the desktop that opens Stellar and starts this build.
#[tauri::command]
pub async fn gta_shortcut(app: AppHandle, id: String) -> AppResult<String> {
    let p = project(&app, &id).await?;
    if !load_state(&app).installed.contains_key(&id) {
        return Err(AppError::msg("Install it first"));
    }
    let exe = std::env::current_exe().map_err(|e| AppError::msg(e.to_string()))?;
    let name = file_name_safe(&format!("GTA VI {}", p.name));
    #[cfg(windows)]
    {
        let script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $l = Join-Path ([Environment]::GetFolderPath('Desktop')) ($env:STELLAR_LNK + '.lnk'); $s = (New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath = $env:STELLAR_EXE; $s.Arguments = $env:STELLAR_ARGS; $s.WorkingDirectory = (Split-Path $env:STELLAR_EXE); $s.Description = $env:STELLAR_DESC; $s.Save(); Write-Output $l";
        let out = tauri::async_runtime::spawn_blocking(move || {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .env("STELLAR_LNK", &name)
                .env("STELLAR_EXE", &exe)
                .env("STELLAR_ARGS", format!("--gta-play {id}"))
                .env("STELLAR_DESC", format!("Play {} with Stellar", p.name))
                .creation_flags(CREATE_NO_WINDOW)
                .output()
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
        .map_err(|e| AppError::msg(format!("Couldn't make the shortcut: {e}")))?;
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !out.status.success() || !Path::new(&path).is_file() {
            return Err(AppError::msg("Windows didn't let Stellar put a shortcut on the desktop"));
        }
        Ok(path)
    }
    #[cfg(not(windows))]
    {
        let _ = (exe, name);
        Err(AppError::msg("Shortcuts are only made on Windows"))
    }
}

// ================================================================== a report to paste when asking for help

/// A help report as text: Stellar, build, PC, written settings, recent sessions and log ends; no files or saves.
#[tauri::command]
pub async fn gta_help_report(app: AppHandle, id: String) -> AppResult<String> {
    let p = project(&app, &id).await?;
    let st = load_state(&app);
    let gpu = detect_gpu().preferring(&effective_gpu(&st.settings));
    let game = check_game(&st.settings);
    let mut sys = System::new();
    sys.refresh_memory();
    let mut out = vec![format!("Stellar {}", app.package_info().version)];
    let installed = st.installed.get(&id);
    match installed {
        Some(i) => {
            out.push(format!("Build: {} {} ({})", p.name, i.version, if p.custom { "added by hand" } else { "installed by Stellar" }));
            if !p.custom {
                out.push(format!("Source: {}{}", p.source.page(), if i.verified { ", checksum verified" } else { "" }));
            }
            if let Some(prev) = &i.previous {
                out.push(format!("Earlier version kept: {}", prev.version));
            }
            out.push(format!("Folder: {}", i.dir));
            if !i.extra_args.trim().is_empty() {
                out.push(format!("Extra arguments: {}", i.extra_args.trim()));
            }
            for (k, v) in &i.env {
                out.push(format!("Variable: {k}={v}"));
            }
            out.push(format!("Starts: {}, played {} min", i.launches, i.play_sec / 60));
        }
        None => out.push(format!("Build: {} (not installed)", p.name)),
    }
    out.push(String::new());
    out.push(format!("Windows: {}", System::long_os_version().unwrap_or_else(|| "unknown".into())));
    out.push(format!("Memory: {:.0} GB", sys.total_memory() as f64 / 1_073_741_824.0));
    for (n, name) in gpu.names.iter().enumerate() {
        let facts = if n == 0 {
            [gpu.vram_mb.map(|m| format!("{:.0} GB", m as f64 / 1024.0)), gpu.driver.clone().map(|d| format!("driver {} ({d})", super::doctor::driver_version(&gpu.vendor, &d)))].into_iter().flatten().collect::<Vec<_>>().join(", ")
        } else {
            String::new()
        };
        out.push(format!("Graphics: {name}{}", if facts.is_empty() { String::new() } else { format!(" ({facts})") }));
    }
    out.push(format!("Game: {}", if game.found { "found" } else { "not found" }));
    out.push(String::new());
    let s = &st.settings;
    let or_own = |v: &str| if v.is_empty() { "the build's own".to_string() } else { v.to_string() };
    out.push(format!("Console profile: {}", if s.console == "series-s" { "Series S" } else { "Series X" }));
    out.push(format!("Resolution: {}", or_own(&s.resolution)));
    out.push(format!("Frame rate cap: {}", or_own(&s.frame_rate)));
    out.push(format!("Frame generation: {}", or_own(&s.frame_gen)));
    out.push(format!("Upscaling: {}", or_own(&s.upscale)));
    out.push(format!("Window: {}", or_own(&s.window_mode)));
    if let Ok(cfg) = super::gta_build_config(app.clone(), id.clone()) {
        for (file, kv) in cfg {
            for (k, v) in kv.iter().take(40) {
                out.push(format!("Setting {file}: {k}={v}"));
            }
        }
    }
    if let Some(i) = installed.filter(|i| !i.sessions.is_empty()) {
        out.push(String::new());
        out.push("Last sessions:".into());
        for x in i.sessions.iter().take(5) {
            out.push(format!("  {}", super::doctor::session_line(x)));
            if let Some(d) = &x.diagnosis {
                out.push(format!("    {}", d.cause));
                if let Some(e) = &d.evidence {
                    out.push(format!("    Log: {e}"));
                }
            }
        }
    }
    if let Ok(checks) = crate::pcsetup::gta_pc_checks(app.clone()).await {
        let missing: Vec<String> = checks.iter().filter(|c| c.status == "missing" || c.status == "warn").map(|c| c.title.clone()).collect();
        out.push(format!("PC setup: {}", if missing.is_empty() { "nothing missing".into() } else { format!("missing {}", missing.join(", ")) }));
    }
    let mut lines = log_tail(&log_path(&app, &id), 40);
    if let Some(i) = installed {
        let specs = watch_logs(&p, &Ctx::new(&st.settings, Some(&i.dir)));
        let own = newest_log(&game_log_dirs(&specs, Path::new(&i.dir)), 0).map(|g| log_tail(&g, 25)).unwrap_or_default();
        if !own.is_empty() {
            lines.push("The game's own log:".into());
            lines.extend(own);
        }
    }
    out.push(String::new());
    out.push(if lines.is_empty() { "No log yet".into() } else { "End of the log:".into() });
    out.extend(lines);
    out.push(String::new());
    out.push("No game files or saves are included".into());
    let text = out.join("\n");
    Ok(super::doctor::strip_personal(&text, std::env::var("USERPROFILE").ok().as_deref(), std::env::var("USERNAME").ok().as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-extras-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_console_profile_follows_the_cards_memory() {
        assert_eq!(suggested_console(None), None);
        assert_eq!(suggested_console(Some(8 * 1024)), Some("series-s"));
        assert_eq!(suggested_console(Some(10 * 1024)), Some("series-s"));
        assert_eq!(suggested_console(Some(16 * 1024)), Some("series-s"));
    }

    #[test]
    fn fixes_match_what_went_wrong() {
        let l = |s: &str| vec![s.to_string()];
        assert_eq!(failure_fixes(&[], Some(-1073741515))[0], "pc-setup");
        assert_eq!(failure_fixes(&l("'series-s.cmd' is not recognized as a command"), Some(1)), vec!["repair"]);
        assert_eq!(failure_fixes(&l("VK_ERROR_OUT_OF_DEVICE_MEMORY"), Some(1))[0], "series-s");
        assert_eq!(failure_fixes(&l("vulkan: no suitable device"), Some(1))[0], "driver");
        assert_eq!(failure_fixes(&l("something odd"), Some(3))[0], "other-console");
    }

    #[test]
    fn own_builds_start_by_their_kind() {
        let exe = custom_launch("bin\\game.exe", "--fast \"two words\"").unwrap();
        assert_eq!(exe.program, "{install}\\bin\\game.exe");
        assert_eq!(exe.args, vec!["--fast", "two words"]);
        let cmd = custom_launch("series-s.cmd", "").unwrap();
        assert_eq!((cmd.program.as_str(), cmd.args.last().unwrap().as_str()), ("cmd.exe", "{install}\\series-s.cmd"));
        assert_eq!(custom_launch("go.ps1", "").unwrap().program, "powershell.exe");
        assert!(custom_launch("readme.txt", "").is_err());
    }

    #[test]
    fn a_start_file_has_to_be_inside_the_folder() {
        let d = Path::new("D:\\Games\\Mine");
        assert_eq!(relative_to(Path::new("d:\\games\\mine\\bin\\go.exe"), d).as_deref(), Some("bin\\go.exe"));
        assert_eq!(relative_to(Path::new("D:\\Games\\Mine2\\go.exe"), d), None);
        assert_eq!(relative_to(Path::new("D:\\Games\\Mine\\..\\x.exe"), d), None);
        assert_eq!(relative_to(Path::new("D:\\Games\\Mine"), d), None);
        assert_eq!(slug("  My Build #2! "), "my-build-2");
    }

    #[test]
    fn a_shortcut_asks_for_its_build() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(parse_play_arg(&a(&["stellar.exe"])), None);
        assert_eq!(parse_play_arg(&a(&["stellar.exe", "--gta-play", "larpcity"])), Some(Some("larpcity".into())));
        assert_eq!(parse_play_arg(&a(&["stellar.exe", "--gta-play"])), Some(None));
        assert_eq!(parse_play_arg(&a(&["stellar.exe", "--gta-play", "--minimized"])), Some(None));
        assert_eq!(file_name_safe("GTA VI Larp: City?."), "GTA VI Larp City");
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "uses Windows paths")]
    fn a_build_left_on_disk_is_taken_back_in() {
        let d = scratch("found");
        let cat = bundled_catalog();
        let settings = HubSettings::default();
        let larp = cat.projects.iter().find(|p| p.id == "larpcity").unwrap();
        let dir = d.join("larpcity");
        std::fs::create_dir_all(&dir).unwrap();
        // An empty folder, or one without the start file, isn't a build.
        assert!(found_on_disk(larp, &dir, &settings).is_none());
        std::fs::write(dir.join("series-s.cmd"), "").unwrap();
        std::fs::write(dir.join("series-x.cmd"), "").unwrap();
        std::fs::write(dir.join("BUILD.txt"), "LarpCity v1.3.1 - Windows NVIDIA (FULL)\nmore").unwrap();
        let i = found_on_disk(larp, &dir, &settings).unwrap();
        assert_eq!((i.version.as_str(), i.setup_done), ("v1.3.1", true));
        assert_eq!(Path::new(&i.dir), dir);
        // No BUILD.txt: the changelog's newest heading names the version.
        let other = d.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("CHANGELOG.md"), "# Changelog\n\n## 0.7.0 - Camera controls\n\n## 0.6.3\n").unwrap();
        assert_eq!(version_on_disk(&other), "v0.7.0");
        assert_eq!(version_on_disk(&d), "unknown");
        // Builds that live in the game folder are never guessed.
        let game_build = cat.projects.iter().find(|p| p.place == "game").unwrap();
        assert!(found_on_disk(game_build, &dir, &settings).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn the_game_icon_loads_and_windows_can_be_listed() {
        let d = scratch("icon");
        let (big, small) = load_game_icons(&d).expect("Windows loads the icon file");
        assert!(big != 0 && small != 0 && big != small);
        assert!(d.join("gta6.ico").is_file());
        // Listing windows never fails, and a program that isn't running has none.
        assert!(windows_info(&[]).is_empty());
        assert!(windows_info(&[u32::MAX - 7]).is_empty());
        // A window that doesn't exist is left alone without an error.
        set_game_icon(&d, 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_move_copies_everything_before_it_lets_go() {
        let d = scratch("move");
        let (src, dest) = (d.join("from").join("build"), d.join("to").join("build"));
        std::fs::create_dir_all(src.join("cache")).unwrap();
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::write(src.join("game.txt"), "v1").unwrap();
        std::fs::write(src.join("cache").join("s.bin"), "built").unwrap();
        // Cancelled halfway: the build is still whole where it was, and nothing is left behind.
        let e = copy_then_switch(&src, &dest, &mut |_, _| false).unwrap_err();
        assert_eq!(e.0, "cancelled");
        assert!(src.join("cache").join("s.bin").is_file() && !dest.exists() && !beside(&dest, "new").unwrap().exists());
        let mut seen = (0, 0);
        copy_then_switch(&src, &dest, &mut |a, b| {
            seen = (a, b);
            true
        })
        .unwrap();
        assert_eq!(seen, (7, 7));
        assert_eq!(std::fs::read_to_string(dest.join("cache").join("s.bin")).unwrap(), "built");
        assert!(!src.exists() && !beside(&src, "trash").unwrap().exists());
        // On one drive it's a rename.
        let back = d.join("from").join("build");
        move_build(&dest, &back, &mut |_, _| true).unwrap();
        assert!(back.join("game.txt").is_file() && !dest.exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
