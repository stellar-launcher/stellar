//! Runs the embedded NSIS installer silently; progress is estimated from bytes written to the install folder.
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant, SystemTime},
};

use serde_json::{json, Value};

use crate::sys;

mod payload {
    include!(concat!(env!("OUT_DIR"), "/payload.rs"));
}

pub fn installer_bytes() -> &'static [u8] {
    payload::INSTALLER
}

const PAYLOAD_BYTES: u64 = parse_u64(env!("STELLAR_PAYLOAD_BYTES"));
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const fn parse_u64(s: &str) -> u64 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut n = 0u64;
    while i < b.len() {
        n = n * 10 + (b[i] - b'0') as u64;
        i += 1;
    }
    n
}

pub struct Options {
    pub dir: PathBuf,
    pub desktop: bool,
    pub autostart: bool,
}

pub struct Preview {
    pub fail: bool,
}

/// Steps shown under the progress line, and the share of the line each one fills.
const PREPARE_END: f64 = 0.08;
const COPY_END: f64 = 0.92;

pub fn run(opts: Options, preview: Option<Preview>, emit: impl Fn(Value)) {
    let progress = |value: f64, step: &str| emit(json!({ "type": "progress", "value": value.clamp(0.0, 1.0), "step": step }));
    let result = match preview {
        Some(p) => simulate(&p, &progress),
        None => install(&opts, &progress),
    };
    match result {
        Ok(()) => emit(json!({ "type": "done", "dir": opts.dir.display().to_string() })),
        Err(message) => emit(json!({ "type": "error", "message": message })),
    }
}

fn simulate(p: &Preview, progress: &impl Fn(f64, &str)) -> Result<(), String> {
    let steps: [(&str, f64, f64, u64); 3] = [("Preparing", 0.0, PREPARE_END, 900), ("Copying files", PREPARE_END, COPY_END, 3800), ("Finishing", COPY_END, 1.0, 1300)];
    for (i, (step, from, to, ms)) in steps.iter().enumerate() {
        let n = ms / 60;
        for k in 0..=n {
            let t = k as f64 / n as f64;
            progress(from + (to - from) * t, step);
            if p.fail && i == 1 && t > 0.55 {
                return Err(friendly_exit(2));
            }
            std::thread::sleep(Duration::from_millis(60));
        }
    }
    Ok(())
}

fn install(opts: &Options, progress: &impl Fn(f64, &str)) -> Result<(), String> {
    progress(0.0, "Preparing");
    if payload::INSTALLER.is_empty() {
        return Err("This copy only shows a preview so grab the full setup to install".into());
    }
    check_folder(&opts.dir)?;

    // 1. Write the embedded installer to a private temp folder.
    let temp = std::env::temp_dir().join(format!("StellarSetup-{}", std::process::id()));
    let _cleanup = TempDir(temp.clone());
    fs::create_dir_all(&temp).map_err(|_| "Setup couldn't use the temporary folder so restart your PC and try again".to_string())?;
    let exe = temp.join(format!("{}-installer.exe", sys::PRODUCT));
    {
        let mut f = fs::File::create(&exe).map_err(|_| "Setup couldn't prepare the files so check your antivirus and try again".to_string())?;
        let total = payload::INSTALLER.len();
        for (i, chunk) in payload::INSTALLER.chunks(512 * 1024).enumerate() {
            f.write_all(chunk).map_err(|_| "Setup needs a little more free space on your system drive".to_string())?;
            progress(PREPARE_END * ((i + 1) * 512 * 1024).min(total) as f64 / total as f64 * 0.9, "Preparing");
        }
        f.sync_all().ok();
    }

    let shortcut = sys::desktop_shortcut();
    // Every Stellar that's open closes first, from any folder, so the new one is what opens next.
    sys::close_app();
    // An old desktop shortcut may point at an earlier copy; the installer makes a fresh one. It's put back if that fails.
    let mut old_shortcut = OldShortcut::take(shortcut.as_deref());
    let before = snapshot(&opts.dir);

    // 2. Run silently: /S then /D=<dir> (NSIS needs it last, unquoted); /NS and /UPDATE skip the Start menu shortcut.
    let mut cmd = Command::new(&exe);
    cmd.arg("/S");
    cmd.raw_arg(format!("/D={}", opts.dir.display())).current_dir(&temp).creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| {
        if e.raw_os_error() == Some(225) || e.raw_os_error() == Some(5) {
            "Windows blocked the installer so check your antivirus and try again".to_string()
        } else {
            format!("Setup couldn't start the installer ({e}) so try again")
        }
    })?;

    let started = Instant::now();
    let mut touched: HashSet<PathBuf> = HashSet::new();
    let mut shown = PREPARE_END;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "Setup lost track of the installer so try again".to_string())? {
            break status;
        }
        let written = written_bytes(&opts.dir, &before, &mut touched);
        let by_bytes = written as f64 / PAYLOAD_BYTES.max(1) as f64;
        // Floor that eases towards 90% of the copy step over a few seconds.
        let by_time = 0.9 * (1.0 - (-started.elapsed().as_secs_f64() / 4.0).exp());
        let frac = by_bytes.max(by_time).min(1.0);
        let uninstaller = opts.dir.join("uninstall.exe");
        let finishing = frac >= 0.98 || touched.contains(&uninstaller);
        let (value, step) = if finishing {
            // Registry entries and shortcuts: creep towards the end.
            let v = shown.max(COPY_END) + (0.985 - shown.max(COPY_END)) * 0.08;
            (v, "Finishing")
        } else {
            (PREPARE_END + (COPY_END - PREPARE_END) * frac, "Copying files")
        };
        shown = shown.max(value);
        progress(shown, step);
        std::thread::sleep(Duration::from_millis(100));
    };

    if !status.success() {
        return Err(friendly_exit(status.code().unwrap_or(-1)));
    }
    if !sys::main_exe(&opts.dir).exists() {
        return Err("Stellar isn't in the folder yet so try again or pick another folder".into());
    }

    old_shortcut.0 = None;
    // 3. The installer always adds a desktop shortcut, so remove it if the switch is off.
    progress(shown.max(0.985), "Finishing");
    if !opts.desktop {
        if let Some(lnk) = shortcut {
            let _ = fs::remove_file(lnk);
        }
    }
    let _ = sys::set_autostart(&sys::main_exe(&opts.dir), opts.autostart);
    progress(1.0, "Finishing");
    std::thread::sleep(Duration::from_millis(250));
    Ok(())
}

fn friendly_exit(code: i32) -> String {
    match code {
        1 => "The install was cancelled".into(),
        2 => "Close Stellar if it's open and try again".into(),
        _ => format!("The installer stopped with error {code} so try again after a restart"),
    }
}

/// Install folders must be writable without admin rights (Stellar installs per user).
fn check_folder(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err("Pick a full folder path like one in your user folder".into());
    }
    if let Some(free) = sys::free_space(dir) {
        if free < PAYLOAD_BYTES * 2 + 50 * 1024 * 1024 {
            return Err("That drive needs more free space or pick another folder".into());
        }
    }
    let denied = || "That folder needs admin rights so pick one in your user folder".to_string();
    fs::create_dir_all(dir).map_err(|_| denied())?;
    let probe = dir.join(format!(".stellar-setup-{}", std::process::id()));
    fs::write(&probe, b"").map_err(|_| denied())?;
    let _ = fs::remove_file(probe);
    Ok(())
}

type Snapshot = HashMap<PathBuf, (u64, Option<SystemTime>)>;

fn walk(dir: &Path, out: &mut Vec<(PathBuf, fs::Metadata)>, depth: u32) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() {
            if depth < 4 {
                walk(&e.path(), out, depth + 1);
            }
        } else {
            out.push((e.path(), m));
        }
    }
}

fn snapshot(dir: &Path) -> Snapshot {
    let mut files = Vec::new();
    walk(dir, &mut files, 0);
    files.into_iter().map(|(p, m)| (p, (m.len(), m.modified().ok()))).collect()
}

/// Bytes in files the installer has (re)written since it started, even if NSIS restores the old timestamp.
fn written_bytes(dir: &Path, before: &Snapshot, touched: &mut HashSet<PathBuf>) -> u64 {
    let mut files = Vec::new();
    walk(dir, &mut files, 0);
    let mut sum = 0;
    for (p, m) in files {
        if !touched.contains(&p) {
            let changed = match before.get(&p) {
                None => true,
                Some((len, time)) => *len != m.len() || *time != m.modified().ok(),
            };
            if !changed {
                continue;
            }
            touched.insert(p.clone());
        }
        sum += m.len();
    }
    sum
}

/// The desktop shortcut from before, written back unless the install worked out.
struct OldShortcut(Option<(PathBuf, Vec<u8>)>);

impl OldShortcut {
    fn take(lnk: Option<&Path>) -> Self {
        let kept = lnk.and_then(|l| Some((l.to_path_buf(), fs::read(l).ok()?)));
        if let Some((l, _)) = &kept {
            let _ = fs::remove_file(l);
        }
        OldShortcut(kept)
    }
}

impl Drop for OldShortcut {
    fn drop(&mut self) {
        if let Some((lnk, bytes)) = self.0.take().filter(|(l, _)| !l.exists()) {
            let _ = fs::write(lnk, bytes);
        }
    }
}

struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        for _ in 0..10 {
            if fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}
