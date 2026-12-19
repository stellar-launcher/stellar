//! PC setup for the GTA VI hub: checks what builds need, with a fix for each; downloads are signature-checked.

use crate::error::{AppError, AppResult};
use crate::gta;
use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The Visual C++ 2015-2022 runtime, from Microsoft's permanent link for the latest x64 build.
const VC_REDIST_URL: &str = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
/// Builds made with a recent Visual Studio crash at start on an older runtime.
const MIN_VC_MINOR: u32 = 40;
/// The oldest NVIDIA driver the builds are tested with (DLSS 4 and frame generation).
const MIN_NVIDIA_DRIVER: (u32, u32) = (572, 16);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PcFix {
    pub label: String,
    /// "run": Stellar fixes it. "link": a page to open, for things only their maker can install.
    pub kind: &'static str,
    pub url: Option<String>,
    /// Windows asks for permission first.
    pub admin: bool,
    /// Takes effect after Windows restarts.
    pub reboot: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PcCheck {
    pub id: String,
    /// "needed" (builds don't start without it), "runtimes" (a build's own files) or "recommended".
    pub group: &'static str,
    /// For runtimes: the build they belong to, shown as their heading.
    pub section: Option<String>,
    /// For runtimes: the folder they live in, for an Open folder button.
    pub folder: Option<String>,
    /// For runtimes: every file matches the SHA-256 its publisher pinned.
    pub verified: bool,
    pub title: String,
    /// "ok", "missing" (needed and absent), "warn" or "info".
    pub status: &'static str,
    pub detail: String,
    pub fix: Option<PcFix>,
}

impl PcCheck {
    fn new(id: impl Into<String>, group: &'static str, title: impl Into<String>, status: &'static str, detail: impl Into<String>) -> Self {
        Self { id: id.into(), group, section: None, folder: None, verified: false, title: title.into(), status, detail: detail.into(), fix: None }
    }
    fn run(mut self, label: &str, admin: bool, reboot: bool) -> Self {
        if self.status != "ok" {
            self.fix = Some(PcFix { label: label.into(), kind: "run", url: None, admin, reboot });
        }
        self
    }
    fn link(mut self, label: &str, url: &str) -> Self {
        if self.status != "ok" {
            self.fix = Some(PcFix { label: label.into(), kind: "link", url: Some(url.into()), admin: false, reboot: false });
        }
        self
    }
}

// ------------------------------------------------------------------ helpers

fn quiet(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// What a program printed, or None if it took too long and was ended.
fn output_within(cmd: &mut std::process::Command, time: std::time::Duration) -> Option<std::process::Output> {
    use std::process::Stdio;
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let until = std::time::Instant::now() + time;
    while child.try_wait().ok()?.is_none() {
        if std::time::Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    child.wait_with_output().ok()
}

/// Whether Stellar itself runs with administrator rights.
fn is_admin() -> bool {
    #[cfg(windows)]
    // SAFETY: takes nothing and only reads this process's token.
    return unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 };
    #[cfg(not(windows))]
    false
}

/// Runs a program with administrator rights through Windows' prompt; returns its exit code, 1223 if declined.
fn elevated(program: &Path, args: &[&str]) -> AppResult<i32> {
    let q = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let list = if args.is_empty() { String::new() } else { format!(" -ArgumentList {}", args.iter().map(|a| q(a)).collect::<Vec<_>>().join(",")) };
    let script = format!(
        "try {{ $p = Start-Process -FilePath {}{list} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop }} catch {{ exit 1223 }}; if (-not $p) {{ exit 1223 }}; exit $p.ExitCode",
        q(&program.to_string_lossy())
    );
    let status = quiet(std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &script]))
        .status()
        .map_err(|e| AppError::msg(format!("Couldn't ask Windows for permission: {e}")))?;
    Ok(status.code().unwrap_or(-1))
}

/// PowerShell's -EncodedCommand form: the script as UTF-16LE, in base64.
fn base64_utf16(script: &str) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn declined(code: i32) -> AppError {
    AppError::msg(if code == 1223 { "Windows didn't get permission so nothing changed".into() } else { format!("It didn't finish (code {code})") })
}

/// A PowerShell script with no window; its trimmed output.
fn ps(script: &str) -> Option<String> {
    let out = quiet(std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script])).output().ok()?;
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(windows)]
fn hklm(path: &str) -> Option<winreg::RegKey> {
    winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE).open_subkey(path).ok()
}

#[cfg(windows)]
fn free_gb(path: &Path) -> Option<f64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut p = path.to_path_buf();
    while !p.exists() {
        p = p.parent()?.to_path_buf();
    }
    let wide: Vec<u16> = p.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
    let mut free: u64 = 0;
    // SAFETY: a valid, NUL-terminated path and a u64 out pointer.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then(|| free as f64 / (1u64 << 30) as f64)
}
#[cfg(not(windows))]
fn free_gb(_path: &Path) -> Option<f64> {
    None
}

// ------------------------------------------------------------------ checks

/// The Visual C++ runtime's version (major, minor, build), when it's installed.
fn vc_runtime() -> Option<(u32, u32, u32)> {
    #[cfg(windows)]
    for key in [r"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\X64", r"SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\X64"] {
        if let Some(k) = hklm(key) {
            let installed: u32 = k.get_value("Installed").unwrap_or(0);
            if installed == 1 {
                return Some((k.get_value("Major").unwrap_or(0), k.get_value("Minor").unwrap_or(0), k.get_value("Bld").unwrap_or(0)));
            }
        }
    }
    None
}

fn check_vc() -> PcCheck {
    let title = "Microsoft Visual C++ runtime";
    match vc_runtime() {
        Some((14, minor, bld)) if minor >= MIN_VC_MINOR => PcCheck::new("vcredist", "needed", title, "ok", format!("Version 14.{minor}.{bld}")),
        Some((major, minor, _)) => PcCheck::new("vcredist", "needed", title, "missing", format!("Version {major}.{minor} is too old for the builds")).run("Update", true, false),
        None => PcCheck::new("vcredist", "needed", title, "missing", "Builds won't start without it").run("Install", true, false),
    }
}

fn windows_build() -> (u32, String) {
    #[cfg(windows)]
    if let Some(k) = hklm(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") {
        let build: String = k.get_value("CurrentBuildNumber").unwrap_or_default();
        let display: String = k.get_value("DisplayVersion").unwrap_or_default();
        return (build.parse().unwrap_or(0), display);
    }
    (0, String::new())
}

fn check_windows() -> PcCheck {
    let (build, display) = windows_build();
    let name = if build >= 22000 { "Windows 11" } else { "Windows 10" };
    let title = "Windows";
    if build == 0 {
        return PcCheck::new("windows", "needed", title, "info", "Couldn't read the version");
    }
    let what = if display.is_empty() { format!("{name}, build {build}") } else { format!("{name} {display}") };
    if build >= 19041 {
        PcCheck::new("windows", "needed", title, "ok", what)
    } else {
        PcCheck::new("windows", "needed", title, "missing", format!("{what} is too old for Direct3D 12 builds")).link("Get updates", "ms-settings:windowsupdate")
    }
}

struct Adapter {
    name: String,
    vendor: &'static str,
    driver: String,
}

fn adapters() -> Vec<Adapter> {
    let mut out = vec![];
    #[cfg(windows)]
    if let Some(class) = hklm(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}") {
        for sub in class.enum_keys().flatten() {
            let Ok(d) = class.open_subkey(&sub) else { continue };
            let name: String = d.get_value("DriverDesc").unwrap_or_default();
            let Some(vendor) = gta::vendor_of(&name) else { continue };
            let driver: String = d.get_value("DriverVersion").unwrap_or_default();
            if !out.iter().any(|a: &Adapter| a.name == name) {
                out.push(Adapter { name: name.trim().to_string(), vendor, driver });
            }
        }
    }
    out
}

/// NVIDIA's version from Windows' driver version: 32.0.15.7216 is 572.16.
fn nvidia_version(driver: &str) -> Option<(u32, u32)> {
    let parts: Vec<u32> = driver.split('.').filter_map(|p| p.parse().ok()).collect();
    if parts.len() != 4 {
        return None;
    }
    let joined = (parts[2] % 10) * 10000 + parts[3];
    Some((joined / 100, joined % 100))
}

fn check_driver(main: Option<&Adapter>) -> PcCheck {
    let title = "Graphics driver";
    let Some(a) = main else {
        return PcCheck::new("driver", "recommended", title, "info", "No graphics card found");
    };
    match a.vendor {
        "nvidia" => match nvidia_version(&a.driver) {
            Some(v) if v >= MIN_NVIDIA_DRIVER => PcCheck::new("driver", "recommended", title, "ok", format!("{}, driver {}.{:02}", a.name, v.0, v.1)),
            Some(v) => PcCheck::new(
                "driver",
                "recommended",
                title,
                "warn",
                format!("Driver {}.{:02} is older than {}.{:02} so DLSS and frame generation may fail", v.0, v.1, MIN_NVIDIA_DRIVER.0, MIN_NVIDIA_DRIVER.1),
            )
            .link("Get the driver", "https://www.nvidia.com/en-us/drivers/"),
            None => PcCheck::new("driver", "recommended", title, "info", a.name.clone()),
        },
        "amd" => PcCheck::new("driver", "recommended", title, "info", format!("{}, keep Adrenalin up to date", a.name)).link("AMD drivers", "https://www.amd.com/en/support/download/drivers.html"),
        _ => PcCheck::new("driver", "recommended", title, "info", a.name.clone()),
    }
}

fn ram_gb() -> f64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.total_memory() as f64 / (1u64 << 30) as f64
}

enum Pagefile {
    Managed,
    Custom(u64),
    Off,
}

/// The pagefiles as Windows keeps them, one "C:\pagefile.sys 4096 8192" each.
fn pagefile_entries() -> Option<Vec<String>> {
    #[cfg(windows)]
    return hklm(r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management")?.get_value("PagingFiles").ok();
    #[cfg(not(windows))]
    None
}

/// The same files on the same drives, with the size left to Windows. Without any, one on Windows' drive.
fn managed_pagefiles(now: &[String], system_drive: &str) -> Vec<String> {
    let files: Vec<String> = now.iter().filter_map(|e| Some(format!("{} 0 0", e.split_whitespace().next()?))).collect();
    if files.is_empty() { vec![format!("{system_drive}\\pagefile.sys 0 0")] } else { files }
}

fn pagefile() -> Option<Pagefile> {
    #[cfg(windows)]
    {
        let entries = pagefile_entries()?;
        let entries: Vec<&str> = entries.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        if entries.is_empty() {
            return Some(Pagefile::Off);
        }
        let mut max_mb = 0u64;
        for e in &entries {
            let parts: Vec<&str> = e.split_whitespace().collect();
            // "?:\pagefile.sys" or "C:\pagefile.sys 0 0": Windows manages the size.
            if e.starts_with("?:") || parts.len() < 3 || (parts[1] == "0" && parts[2] == "0") {
                return Some(Pagefile::Managed);
            }
            max_mb += parts[2].parse::<u64>().unwrap_or(0);
        }
        return Some(Pagefile::Custom(max_mb));
    }
    #[allow(unreachable_code)]
    None
}

fn check_pagefile(ram: f64) -> PcCheck {
    let title = "Windows pagefile";
    // Shader compiling and the game together want about 36 GB of memory Windows can hand out.
    let wanted_mb = ((36.0 - ram).max(16.0) * 1024.0) as u64;
    match pagefile() {
        Some(Pagefile::Managed) => PcCheck::new("pagefile", "recommended", title, "ok", "Managed by Windows"),
        Some(Pagefile::Custom(mb)) if mb >= wanted_mb => PcCheck::new("pagefile", "recommended", title, "ok", format!("Up to {} GB", mb / 1024)),
        Some(Pagefile::Custom(mb)) => PcCheck::new("pagefile", "recommended", title, "warn", format!("Only {} GB so building shaders can run out of memory and crash", mb / 1024))
            .run("Let Windows manage it", true, true),
        Some(Pagefile::Off) => PcCheck::new("pagefile", "recommended", title, "warn", "Turned off so the game is likely to crash").run("Let Windows manage it", true, true),
        None => PcCheck::new("pagefile", "recommended", title, "info", "Couldn't read it"),
    }
}

fn check_hags() -> Option<PcCheck> {
    #[cfg(windows)]
    {
        let mode: u32 = hklm(r"SYSTEM\CurrentControlSet\Control\GraphicsDrivers")?.get_value("HwSchMode").ok()?;
        let title = "Hardware-accelerated GPU scheduling";
        return Some(match mode {
            2 => PcCheck::new("hags", "recommended", title, "ok", "On"),
            _ => PcCheck::new("hags", "recommended", title, "warn", "Off, and DLSS frame generation needs it").run("Turn on", true, true),
        });
    }
    #[allow(unreachable_code)]
    None
}

/// The program of an installed build that can set NVIDIA's shader heap, and how it's asked.
fn heap_tool(dir: &str) -> Option<(PathBuf, bool)> {
    let d = Path::new(dir);
    for (rel, larp) in [("bin\\larp.exe", true), ("larp.exe", true), ("vodka.exe", false)] {
        let p = d.join(rel);
        if p.is_file() {
            return Some((p, larp));
        }
    }
    None
}

/// Whether NVIDIA's driver gives this program the raised shader heap. None when it can't tell.
fn heap_raised(exe: &Path, larp: bool) -> Option<bool> {
    // Asked with administrator rights vodka.exe would set it: a check never changes the PC.
    if !larp && is_admin() {
        return None;
    }
    let mut cmd = std::process::Command::new(exe);
    cmd.current_dir(exe.parent()?).arg(if larp { "nv-profile" } else { "nvprofile" });
    let out = output_within(quiet(&mut cmd), std::time::Duration::from_secs(10))?;
    if larp {
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase() + &String::from_utf8_lossy(&out.stderr).to_lowercase();
        if text.contains("not set") {
            return Some(false);
        }
        if text.contains("shader heap") && (text.contains("1024") || text.contains("2048")) {
            return Some(true);
        }
        None
    } else {
        // vodka.exe: 0 set, 2 it needs administrator rights to set it, so it isn't yet.
        match out.status.code() {
            Some(0) => Some(true),
            Some(2) => Some(false),
            _ => None,
        }
    }
}

fn check_heaps(st: &gta::HubState, names: &std::collections::BTreeMap<String, String>) -> Vec<PcCheck> {
    let mut out = vec![];
    let mut seen: Vec<String> = vec![];
    for (id, i) in &st.installed {
        let Some((exe, larp)) = heap_tool(&i.dir) else { continue };
        let file = exe.file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
        // The driver keys the setting on the file name, so one check per program name.
        if seen.contains(&file) {
            continue;
        }
        seen.push(file);
        let name = names.get(id).cloned().unwrap_or_else(|| id.clone());
        let title = format!("NVIDIA shader heap for {name}");
        let c = match heap_raised(&exe, larp) {
            Some(true) => PcCheck::new(format!("heap:{id}"), "recommended", title, "ok", "Raised to prevent device-removed crashes"),
            Some(false) => PcCheck::new(format!("heap:{id}"), "recommended", title, "warn", "At the driver's 512 MB which often causes device-removed crashes (0x887A0005)")
                .run("Raise it", true, false),
            None => continue,
        };
        out.push(c);
    }
    out
}

fn check_space(st: &gta::HubState, ram: f64) -> PcCheck {
    let mut warn = false;
    let mut notes = vec![];
    if ram > 0.0 {
        if ram < 15.0 {
            warn = true;
            notes.push(format!("{ram:.0} GB of RAM where 16 GB works best"));
        } else {
            notes.push(format!("{ram:.0} GB of RAM"));
        }
    }
    let dir = st.installed.values().next().map(|i| PathBuf::from(&i.dir)).or_else(|| st.settings.projects_dir.as_ref().map(PathBuf::from));
    if let Some(free) = dir.as_deref().and_then(free_gb) {
        if free < 20.0 {
            warn = true;
            notes.push(format!("only {free:.0} GB free for shaders where 20 GB is best"));
        } else {
            notes.push(format!("{free:.0} GB free for shaders"));
        }
    }
    PcCheck::new("space", "recommended", "Memory and disk space", if warn { "warn" } else { "ok" }, capitalize(&notes.join(", ")))
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

const OVERLAYS: &[(&str, &str)] = &[("rtss.exe", "RivaTuner Statistics Server"), ("msiafterburner.exe", "MSI Afterburner")];
const REMAPPERS: &[(&str, &str)] = &[("ds4windows.exe", "DS4Windows"), ("dsx.exe", "DSX"), ("rewasd.exe", "reWASD"), ("x360ce.exe", "x360ce"), ("joytokey.exe", "JoyToKey")];

fn check_background() -> Option<PcCheck> {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing());
    let running: Vec<String> = sys.processes().values().map(|p| p.name().to_string_lossy().to_lowercase()).collect();
    let find = |list: &[(&str, &'static str)]| {
        let mut v: Vec<&'static str> = list.iter().filter(|(exe, _)| running.iter().any(|r| r == exe)).map(|(_, n)| *n).collect();
        v.dedup();
        v
    };
    let overlays = find(OVERLAYS);
    let remappers = find(REMAPPERS);
    if overlays.is_empty() && remappers.is_empty() {
        return None;
    }
    let mut notes = vec![];
    if !overlays.is_empty() {
        notes.push(format!("{} can crash frame generation", overlays.join(" and ")));
    }
    if !remappers.is_empty() {
        notes.push(format!("{} can swap or double controller buttons", remappers.join(" and ")));
    }
    Some(PcCheck::new("background", "recommended", "Apps running in the background", "warn", format!("{} so close them while you play", capitalize(&notes.join(" and ")))))
}

// ------------------------------------------------------------------ a build's runtimes

/// One runtime a build downloads for itself, as its own runtime script lists it.
#[derive(Debug, PartialEq)]
struct Runtime {
    key: String,
    label: String,
    folder: String,
    /// File (relative to the folder) and the SHA-256 its publisher pinned.
    files: Vec<(String, String)>,
    /// Not in the script's default set: an extra the player can add.
    optional: bool,
}

/// The build's runtime script (VODKA's scripts\get-runtimes.ps1), so fingerprints match that build.
fn runtime_script(dir: &str) -> Option<PathBuf> {
    let p = Path::new(dir).join("scripts").join("get-runtimes.ps1");
    p.is_file().then_some(p)
}

fn parse_runtimes(text: &str) -> Vec<Runtime> {
    let start = regex::Regex::new(r"^\s{4}(\w+)\s*=\s*@\{\s*$").unwrap();
    let label = regex::Regex::new(r"^\s*Label\s*=\s*'([^']*)'").unwrap();
    let folder = regex::Regex::new(r"^\s*Folder\s*=\s*'([^']*)'").unwrap();
    let file = regex::Regex::new(r"New-RuntimeFile\s+'([^']+)'\s+'([0-9A-Fa-f]{64})'").unwrap();
    let defaults = regex::Regex::new(r"\$Components\s*=\s*@\(([^)]*)\)").unwrap();
    let default: Vec<String> = defaults
        .captures(text)
        .map(|c| c[1].split(',').map(|x| x.trim().trim_matches('\'').to_string()).filter(|x| !x.is_empty()).collect())
        .unwrap_or_default();
    let mut out: Vec<Runtime> = vec![];
    let mut in_table = false;
    for line in text.lines() {
        if line.trim_start().starts_with("$runtimes") {
            in_table = true;
            continue;
        }
        if !in_table {
            continue;
        }
        if line.starts_with('}') {
            break;
        }
        if let Some(c) = start.captures(line) {
            let key = c[1].to_string();
            out.push(Runtime { optional: !default.is_empty() && !default.contains(&key), key, label: String::new(), folder: String::new(), files: vec![] });
        } else if let Some(r) = out.last_mut() {
            if let Some(c) = label.captures(line) {
                // "Universal MFG-Unlocker 1.7.3 (dashdogy/MFG-Unlocker)": the name, without where it's from.
                r.label = c[1].split(" (").next().unwrap_or(&c[1]).trim().to_string();
            } else if let Some(c) = folder.captures(line) {
                r.folder = c[1].to_string();
            } else if let Some(c) = file.captures(line) {
                r.files.push((c[1].replace('/', "\\"), c[2].to_uppercase()));
            }
        }
    }
    out.retain(|r| !r.files.is_empty());
    out
}

/// What each runtime does in a few words, lower-cased ("DLSS upscaling" stays).
fn lower_first(s: &str) -> String {
    let mut c = s.chars();
    match (c.next(), c.next()) {
        (Some(a), Some(b)) if !b.is_uppercase() => a.to_lowercase().chain(s[a.len_utf8()..].chars()).collect(),
        _ => s.to_string(),
    }
}

fn runtime_blurb(key: &str) -> &'static str {
    match key {
        "D3D12" => "Microsoft's Direct3D 12 runtime",
        "SDL3" => "Window and controller support",
        "DLSS" => "DLSS upscaling for GeForce RTX",
        "DLSSRR" => "Less noise in reflections and lighting on RTX cards",
        "DLSSINT8" => "Faster DLSS on RTX 20 and 30 series cards",
        "Streamline" => "DLSS frame generation and NVIDIA Reflex",
        "MFG" => "Frame generation on RTX 20, 30 and 40 series cards",
        "FSR" => "FSR upscaling and frame generation",
        "XeSS" => "XeSS upscaling and frame generation",
        _ => "",
    }
}

/// A file's SHA-256, remembered by size and change time so checking again is instant.
fn sha256_of(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    use std::collections::HashMap;
    use std::io::Read;
    /// Size, change time and hash of each file already read.
    type Seen = HashMap<PathBuf, (u64, std::time::SystemTime, String)>;
    static SEEN: once_cell::sync::Lazy<std::sync::Mutex<Seen>> = once_cell::sync::Lazy::new(Default::default);
    let meta = std::fs::metadata(path).ok()?;
    let stamp = (meta.len(), meta.modified().ok()?);
    if let Some((len, at, hash)) = SEEN.lock().unwrap().get(path) {
        if (*len, *at) == stamp {
            return Some(hash.clone());
        }
    }
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let hash = format!("{:X}", h.finalize());
    SEEN.lock().unwrap().insert(path.to_path_buf(), (stamp.0, stamp.1, hash.clone()));
    Some(hash)
}

fn check_runtimes(id: &str, name: &str, dir: &str) -> Option<Vec<PcCheck>> {
    let script = runtime_script(dir)?;
    let list = parse_runtimes(&std::fs::read_to_string(&script).ok()?);
    if list.is_empty() {
        return None;
    }
    let section = format!("{name} runtimes");
    Some(
        list.into_iter()
            .map(|r| {
                let folder = if r.folder.is_empty() { PathBuf::from(dir) } else { Path::new(dir).join(&r.folder) };
                let mut missing = 0;
                let mut wrong = 0;
                for (f, sha) in &r.files {
                    match sha256_of(&folder.join(f)) {
                        None => missing += 1,
                        Some(h) if &h != sha => wrong += 1,
                        _ => {}
                    }
                }
                let blurb = runtime_blurb(&r.key);
                let (status, detail) = if missing == 0 && wrong == 0 {
                    ("ok", blurb.to_string())
                } else if wrong > 0 {
                    ("warn", "A file doesn't match its published SHA-256 so download it again".to_string())
                } else if r.optional {
                    ("info", if blurb.is_empty() { "Optional".to_string() } else { format!("Optional for {}", lower_first(blurb)) })
                } else {
                    ("missing", if missing == r.files.len() { "Not downloaded yet".to_string() } else { "Some of its files are missing".to_string() })
                };
                let mut c = PcCheck::new(format!("rt:{id}:{}", r.key), "runtimes", r.label.clone(), status, detail);
                c.section = Some(section.clone());
                c.folder = Some(folder.to_string_lossy().into_owned());
                c.verified = status == "ok";
                c.run(if wrong > 0 { "Download again" } else { "Download" }, false, false)
            })
            .collect(),
    )
}

/// Runs the build's runtime script for one runtime, or its default set, without a window.
fn fetch_runtimes(dir: &str, key: Option<&str>) -> AppResult<()> {
    let script = runtime_script(dir).ok_or_else(|| AppError::msg("This build has no runtime script"))?;
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script).arg("-Destination").arg(dir);
    if let Some(k) = key {
        cmd.arg("-Components").arg(k);
    }
    let out = quiet(&mut cmd).current_dir(dir).output().map_err(|e| AppError::msg(format!("Couldn't run the runtime script: {e}")))?;
    if out.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&out.stderr).to_string() + &String::from_utf8_lossy(&out.stdout);
    let why = text.lines().map(str::trim).rfind(|l| !l.is_empty() && !l.starts_with('+') && !l.starts_with("At ")).unwrap_or("It stopped with an error");
    Err(AppError::msg(why.chars().take(220).collect::<String>()))
}

/// Every check, needed ones first.
#[tauri::command]
pub async fn gta_pc_checks(app: AppHandle) -> AppResult<Vec<PcCheck>> {
    let st = gta::load_state(&app);
    let mut names = std::collections::BTreeMap::new();
    let mut builds = vec![];
    let mut runtime_rows: Vec<(String, String, String)> = vec![];
    for (id, i) in &st.installed {
        if let Ok(p) = gta::project(&app, id).await {
            names.insert(id.clone(), p.name.clone());
            if runtime_script(&i.dir).is_some() {
                // Listed one by one below, each with its own fingerprint check.
                runtime_rows.push((id.clone(), p.name.clone(), i.dir.clone()));
            } else if gta::setup_pending(&p, i, &st) {
                let label = p.setup.as_ref().and_then(|s| s.label.clone()).unwrap_or_else(|| "its setup".into()).to_lowercase();
                builds.push(PcCheck::new(format!("setup:{id}"), "needed", format!("{}'s runtime files", p.name), "missing", format!("Not downloaded yet ({label})")).run("Download", false, false));
            }
        }
    }
    let checks = tauri::async_runtime::spawn_blocking(move || {
        let ram = ram_gb();
        let gpus = adapters();
        let main = gpus.iter().find(|a| a.vendor == "nvidia").or_else(|| gpus.iter().find(|a| a.vendor == "amd")).or_else(|| gpus.first());
        let nvidia = main.map(|a| a.vendor == "nvidia").unwrap_or(false);
        let mut v = vec![check_vc(), check_windows()];
        v.extend(builds);
        for (id, name, dir) in &runtime_rows {
            v.extend(check_runtimes(id, name, dir).unwrap_or_default());
        }
        v.push(check_driver(main));
        v.push(check_pagefile(ram));
        if nvidia {
            v.extend(check_hags());
            v.extend(check_heaps(&st, &names));
        }
        v.push(check_space(&st, ram));
        v.extend(check_background());
        v
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?;
    Ok(checks)
}

/// Downloads the Visual C++ runtime from Microsoft, makes sure Microsoft signed it, and installs it.
async fn install_vc(app: &AppHandle) -> AppResult<String> {
    let pid = "pc:vcredist";
    let http = app.state::<AppState>().http.clone();
    let mut res = http
        .get(VC_REDIST_URL)
        .timeout(std::time::Duration::from_secs(300))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::msg(format!("Couldn't download it from Microsoft: {e}")))?;
    // Read as it comes, so the button fills up as it downloads.
    let total = res.content_length().unwrap_or(0);
    let mut bytes: Vec<u8> = Vec::with_capacity(total as usize);
    let mut told = std::time::Instant::now();
    gta::progress(app, pid, "download", 0, total, None);
    while let Some(chunk) = res.chunk().await.map_err(|e| AppError::msg(format!("The download stopped: {e}")))? {
        bytes.extend_from_slice(&chunk);
        if told.elapsed() >= std::time::Duration::from_millis(120) {
            told = std::time::Instant::now();
            gta::progress(app, pid, "download", bytes.len() as u64, total, None);
        }
    }
    gta::progress(app, pid, "download", bytes.len() as u64, total.max(bytes.len() as u64), None);
    let dir = std::env::temp_dir().join("stellar-runtimes");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("vc_redist.x64.exe");
    std::fs::write(&file, &bytes)?;
    let f2 = file.clone();
    let app2 = app.clone();
    let code = tauri::async_runtime::spawn_blocking(move || -> AppResult<i32> {
        gta::progress(&app2, pid, "verify", 0, 0, None);
        let lit = f2.to_string_lossy().replace('\'', "''");
        let sig = ps(&format!("$s = Get-AuthenticodeSignature -LiteralPath '{lit}'; \"$($s.Status)|$($s.SignerCertificate.Subject)\"")).unwrap_or_default();
        if !(sig.starts_with("Valid|") && sig.contains("O=Microsoft Corporation")) {
            let _ = std::fs::remove_file(&f2);
            return Err(AppError::msg("The download isn't signed by Microsoft so Stellar didn't run it"));
        }
        gta::progress(&app2, pid, "install", 0, 0, None);
        elevated(&f2, &["/install", "/quiet", "/norestart"])
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))??;
    let _ = std::fs::remove_file(&file);
    match code {
        0 | 1638 => Ok("The Visual C++ runtime is installed".into()),
        3010 => Ok("Restart Windows to finish installing the Visual C++ runtime".into()),
        c => Err(declined(c)),
    }
}

/// Applies the fix of one check, reporting progress as `pc:<check id>` on the hub's progress channel.
#[tauri::command]
pub async fn gta_pc_fix(app: AppHandle, id: String) -> AppResult<String> {
    let pid = format!("pc:{id}");
    let first = if id == "vcredist" || id.starts_with("setup:") || id.starts_with("rt:") { "download" } else { "apply" };
    gta::progress(&app, &pid, first, 0, 0, None);
    let r = fix(&app, &id).await;
    gta::progress(&app, &pid, if r.is_ok() { "done" } else { "error" }, 0, 0, None);
    r
}

async fn fix(app: &AppHandle, id: &str) -> AppResult<String> {
    let app = app.clone();
    let id = id.to_string();
    if id == "vcredist" {
        return install_vc(&app).await;
    }
    if let Some(pid) = id.strip_prefix("setup:") {
        let p = gta::project(&app, pid).await?;
        let st = gta::load_state(&app);
        let i = st.installed.get(pid).cloned().ok_or_else(|| AppError::msg("That build isn't installed"))?;
        let log = gta::log_path(&app, pid);
        if let Some(d) = log.parent() {
            std::fs::create_dir_all(d)?;
        }
        gta::auto_setup(&app, &p, &i, &st, &log).await?;
        return Ok(format!("{}'s runtime files are downloaded", p.name));
    }
    if let Some(rest) = id.strip_prefix("rt:") {
        let (pid, key) = rest.split_once(':').ok_or_else(|| AppError::msg("Unknown runtime"))?;
        let st = gta::load_state(&app);
        let dir = st.installed.get(pid).map(|i| i.dir.clone()).ok_or_else(|| AppError::msg("That build isn't installed"))?;
        let k = (key != "*").then(|| key.to_string());
        tauri::async_runtime::spawn_blocking(move || fetch_runtimes(&dir, k.as_deref())).await.map_err(|e| AppError::msg(e.to_string()))??;
        return Ok(if key == "*" { "The runtimes are downloaded and verified".into() } else { "Downloaded and verified".into() });
    }
    if let Some(pid) = id.strip_prefix("heap:") {
        let st = gta::load_state(&app);
        let i = st.installed.get(pid).ok_or_else(|| AppError::msg("That build isn't installed"))?;
        let (exe, larp) = heap_tool(&i.dir).ok_or_else(|| AppError::msg("This build can't set it"))?;
        let code = tauri::async_runtime::spawn_blocking(move || {
            if larp {
                elevated(&exe, &["nv-profile", "--mb", "2048"])
            } else {
                elevated(&exe, &["nvprofile"])
            }
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))??;
        return if code == 0 { Ok("The shader heap is raised from the next start".into()) } else { Err(declined(code)) };
    }
    let script = match id.as_str() {
        "pagefile" => {
            let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
            let before = pagefile_entries().unwrap_or_default();
            log::info!("the pagefile was set to {before:?}");
            let files = managed_pagefiles(&before, &drive).iter().map(|f| format!("'{}'", f.replace('\'', "''"))).collect::<Vec<_>>().join(",");
            format!("Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management' -Name PagingFiles -Type MultiString -Value @({files})")
        }
        "hags" => "Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name HwSchMode -Type DWord -Value 2".to_string(),
        _ => return Err(AppError::msg("Stellar can't fix that one")),
    };
    // Encoded, so the script reaches the elevated PowerShell whole, spaces and quotes included.
    let encoded = base64_utf16(&script);
    let code = tauri::async_runtime::spawn_blocking(move || elevated(Path::new("powershell.exe"), &["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded]))
        .await
        .map_err(|e| AppError::msg(e.to_string()))??;
    if code != 0 {
        return Err(declined(code));
    }
    Ok("Done and it works after you restart Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_nvidia_versions() {
        assert_eq!(nvidia_version("32.0.15.7216"), Some((572, 16)));
        assert_eq!(nvidia_version("32.0.15.6094"), Some((560, 94)));
        assert_eq!(nvidia_version("bad"), None);
    }

    #[test]
    fn reads_a_runtime_script() {
        let text = r#"param(
    [string[]]$Components = @('D3D12', 'SDL3'),
)
$runtimes = @{
    D3D12 = @{
        Label = 'Microsoft Direct3D 12 Agility SDK 1.620.2'
        Folder = 'D3D12'
        Files = @(
            (New-RuntimeFile 'D3D12Core.dll' '70A6D47D335B4A15180544C01A35B84474522A369DC582D85FE057313A3AEAA0' 'build/native/bin/x64/D3D12Core.dll')
        )
    }
    DLSSINT8 = @{
        Label = 'DLSS INT8 Accelerator 0.4.3'
        Folder = 'dlss-int8'
        Files = @(
            (New-RuntimeFile 'dlssg_sm86/sr/nvngx_dlss.dll' '858ccff96360c3098db9264cd6f13d04a027e09b6ce7ad5bbc297570e824b4f2')
        )
    }
    SDL3 = @{
        Label = 'SDL3 3.4.20'
        Files = @(
            (New-RuntimeFile 'SDL3.dll' '66844F10251CC1C10619ED5D8E4E3224F564900EE6D69BA87D63DE782ADDAE40')
        )
    }
}
function Save-It { }"#;
        let list = parse_runtimes(text);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].key, "D3D12");
        assert_eq!(list[0].folder, "D3D12");
        assert!(!list[0].optional);
        assert!(list[1].optional);
        assert_eq!(list[1].files[0].0, "dlssg_sm86\\sr\\nvngx_dlss.dll");
        assert_eq!(list[1].files[0].1, "858CCFF96360C3098DB9264CD6F13D04A027E09B6CE7AD5BBC297570E824B4F2");
        assert_eq!(list[2].folder, "");
    }

    #[test]
    fn encodes_scripts_for_powershell() {
        // [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('ab'))
        assert_eq!(base64_utf16("ab"), "YQBiAA==");
        assert_eq!(base64_utf16("abc"), "YQBiAGMA");
    }

    #[test]
    fn a_pagefile_keeps_its_drive() {
        let now = ["D:\\pagefile.sys 4096 8192".to_string()];
        assert_eq!(managed_pagefiles(&now, "C:"), ["D:\\pagefile.sys 0 0"]);
        assert_eq!(managed_pagefiles(&[], "C:"), ["C:\\pagefile.sys 0 0"]);
        assert_eq!(managed_pagefiles(&[String::new()], "C:"), ["C:\\pagefile.sys 0 0"]);
    }

    #[test]
    fn fixes_only_show_when_something_is_wrong() {
        assert!(PcCheck::new("a", "needed", "A", "ok", "").run("Fix", false, false).fix.is_none());
        assert!(PcCheck::new("a", "needed", "A", "missing", "").run("Fix", false, false).fix.is_some());
    }
}

