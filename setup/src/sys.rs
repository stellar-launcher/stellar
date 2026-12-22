//! Small Windows helpers: installer registry entries, desktop folder, autostart, process checks, shell links, DWM.
use std::{ffi::OsStr, os::windows::ffi::OsStrExt, path::{Path, PathBuf}};

use winreg::{enums::*, RegKey};

pub const PRODUCT: &str = env!("STELLAR_PRODUCT");
pub const MAIN_BINARY: &str = env!("STELLAR_MAIN_BINARY");

const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const STARTUP_APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
}

pub fn main_exe(dir: &Path) -> PathBuf {
    dir.join(format!("{MAIN_BINARY}.exe"))
}

pub struct Installed {
    pub version: String,
    pub dir: PathBuf,
}

/// The per user install that Tauri's NSIS template records under HKCU.
pub fn installed() -> Option<Installed> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey(format!(r"{UNINSTALL_KEY}\{PRODUCT}")).ok()?;
    let version: String = key.get_value("DisplayVersion").unwrap_or_default();
    let mut dir: String = key.get_value("InstallLocation").unwrap_or_default();
    if dir.trim().is_empty() {
        let uninstall: String = key.get_value("UninstallString").unwrap_or_default();
        dir = Path::new(uninstall.trim_matches('"')).parent()?.display().to_string();
    }
    let dir = PathBuf::from(dir.trim().trim_matches('"'));
    main_exe(&dir).exists().then_some(Installed { version, dir })
}

pub fn default_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join(PRODUCT)
}

pub fn desktop_dir() -> Option<PathBuf> {
    use windows_sys::Win32::{System::Com::CoTaskMemFree, UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath}};
    unsafe {
        let mut p: *mut u16 = std::ptr::null_mut();
        if SHGetKnownFolderPath(&FOLDERID_Desktop, 0, std::ptr::null_mut(), &mut p) != 0 {
            return None;
        }
        let len = (0..).take_while(|&i| *p.add(i) != 0).count();
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
        CoTaskMemFree(p as _);
        Some(PathBuf::from(s))
    }
}

/// The desktop shortcut the installer (and src-tauri/windows/hooks.nsh) creates.
pub fn desktop_shortcut() -> Option<PathBuf> {
    desktop_dir().map(|d| d.join(format!("{PRODUCT}.lnk")))
}

/// Matches tauri-plugin-autostart: `"<exe>" --minimized` under HKCU Run, named after the product.
pub fn autostart_enabled() -> bool {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    hkcu.open_subkey(RUN_KEY).and_then(|k| k.get_value::<String, _>(PRODUCT)).is_ok()
}

pub fn set_autostart(exe: &Path, on: bool) -> std::io::Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if on {
        let (run, _) = hkcu.create_subkey(RUN_KEY)?;
        run.set_value(PRODUCT, &format!("\"{}\" --minimized", exe.display()))?;
        // Mark it enabled for Task Manager too, like auto-launch does, if that key exists.
        if let Ok(approved) = hkcu.open_subkey_with_flags(STARTUP_APPROVED_KEY, KEY_SET_VALUE) {
            let bytes = [2u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            let _ = approved.set_raw_value(PRODUCT, &winreg::RegValue { bytes: bytes.to_vec(), vtype: REG_BINARY });
        }
    } else if let Ok(run) = hkcu.open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE) {
        let _ = run.delete_value(PRODUCT);
    }
    Ok(())
}

/// Forgets where Stellar was installed, which the installer keeps for next time.
pub fn forget_install() {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let maker = concat!(r"Software\", env!("STELLAR_PUBLISHER"));
    let _ = hkcu.delete_subkey_all(format!(r"{maker}\{PRODUCT}"));
    // Only goes when nothing else is in it.
    if hkcu.open_subkey(maker).is_ok_and(|k| k.enum_keys().next().is_none() && k.enum_values().next().is_none()) {
        let _ = hkcu.delete_subkey(maker);
    }
}

/// Every running Stellar, wherever it was started from, including tray and older copies.
fn app_pids() -> Vec<u32> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
    };
    let target = format!("{MAIN_BINARY}.exe").to_lowercase();
    let mut out = vec![];
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e) != 0;
        while ok {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            if String::from_utf16_lossy(&e.szExeFile[..len]).to_lowercase() == target {
                out.push(e.th32ProcessID);
            }
            ok = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    out
}

/// Is Stellar running? The setup closes it before installing (the welcome page says so).
pub fn app_running() -> bool {
    !app_pids().is_empty()
}

/// Closes every running Stellar before the install, or an older copy in the tray would stay running.
pub fn close_app() {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE},
    };
    for pid in app_pids() {
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
            if h.is_null() {
                continue;
            }
            if TerminateProcess(h, 0) != 0 {
                WaitForSingleObject(h, 5000);
            }
            CloseHandle(h);
        }
    }
}

/// Free bytes on the drive that holds `dir` (or its nearest existing parent).
pub fn free_space(dir: &Path) -> Option<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut probe = dir.to_path_buf();
    while !probe.exists() {
        probe = probe.parent()?.to_path_buf();
    }
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide(&probe).as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

pub fn open_url(url: &str) {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    unsafe {
        ShellExecuteW(std::ptr::null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL);
    }
}

/// Where windows can go on the main screen, without the taskbar: left, top, width and height in pixels.
pub fn work_area() -> Option<(i32, i32, u32, u32)> {
    use windows_sys::Win32::{Foundation::RECT, UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETWORKAREA}};
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: this call fills in one RECT.
    let ok = unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut r as *mut _ as *mut _, 0) } != 0;
    (ok && r.right > r.left && r.bottom > r.top).then(|| (r.left, r.top, (r.right - r.left) as u32, (r.bottom - r.top) as u32))
}

/// Windows 11 rounded corners for the frameless window (ignored on Windows 10).
pub fn round_corners(hwnd: isize) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
    let pref = DWMWCP_ROUND;
    unsafe {
        DwmSetWindowAttribute(hwnd as _, DWMWA_WINDOW_CORNER_PREFERENCE as u32, &pref as *const _ as _, std::mem::size_of_val(&pref) as u32);
    }
}

/// 1 Yes, 2 No, 0 Cancel. Only used when WebView2 is missing and our own UI cannot show.
pub fn ask_yes_no_cancel(title: &str, text: &str) -> u8 {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDNO, IDYES, MB_ICONINFORMATION, MB_YESNOCANCEL};
    match unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_YESNOCANCEL | MB_ICONINFORMATION) } {
        IDYES => 1,
        IDNO => 2,
        _ => 0,
    }
}

/// Compares dotted versions ("1.2.0", "1.3.0-beta.1"); a pre-release sorts before its release.
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |v: &str| {
        let (core, pre) = v.trim().trim_start_matches('v').split_once('-').map_or((v.trim().trim_start_matches('v'), None), |(c, p)| (c, Some(p.to_string())));
        let nums: Vec<u64> = core.split('.').map(|s| s.parse().unwrap_or(0)).collect();
        (nums, pre)
    };
    let (an, ap) = parse(a);
    let (bn, bp) = parse(b);
    for i in 0..an.len().max(bn.len()) {
        let o = an.get(i).unwrap_or(&0).cmp(bn.get(i).unwrap_or(&0));
        if o.is_ne() {
            return o;
        }
    }
    match (ap, bp) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(x), Some(y)) => x.cmp(&y),
    }
}
