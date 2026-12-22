//! Uninstalling with Stellar's own screens: runs the NSIS uninstaller silently and deletes only the data the player chose.
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use serde_json::{json, Value};

use crate::sys;

/// The folder of this run in the temporary folder; only one with this name is ever cleared.
const TEMP: &str = "StellarUninstall-";
const COPY: &str = "Uninstall Stellar.exe";
/// Added to a folder that's about to be deleted, so it goes as a whole or not at all.
const ASIDE: &str = ".removing";

pub struct Choice {
    pub library: bool,
    pub hub: bool,
}

/// Where Stellar keeps things, apart from its program: the library, and the GTA VI hub's builds and saves.
pub struct Data {
    roaming: PathBuf,
    local: PathBuf,
}

impl Data {
    pub fn here() -> Option<Self> {
        let at = |v: &str| std::env::var_os(v).map(|d| PathBuf::from(d).join(env!("STELLAR_ID")));
        Some(Self { roaming: at("APPDATA")?, local: at("LOCALAPPDATA")? })
    }

    fn hub(&self) -> Vec<PathBuf> {
        [self.roaming.join("gta6"), self.local.join("gta6"), self.local.join("mod-downloads")].into_iter().filter(|d| d.is_dir()).collect()
    }

    /// Everything else in both folders.
    fn library(&self) -> Vec<PathBuf> {
        let hub = [self.roaming.join("gta6"), self.local.join("gta6"), self.local.join("mod-downloads")];
        let inside = |d: &Path| fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
        let mut all = inside(&self.roaming);
        all.extend(inside(&self.local));
        all.retain(|p| !hub.contains(p) && !p.to_string_lossy().ends_with(ASIDE));
        all
    }

    /// Builds in folders the player chose, which are never touched here.
    fn builds_elsewhere(&self) -> bool {
        let Some(state) = fs::read(self.roaming.join("gta6").join("state.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return false };
        let own = self.local.to_string_lossy().to_lowercase();
        state["installed"].as_object().is_some_and(|m| m.values().filter_map(|i| i["dir"].as_str()).any(|d| !d.to_lowercase().replace('/', "\\").starts_with(&own)))
    }

    /// What there is to delete, for the screen. Takes a moment with big builds.
    pub fn describe(&self) -> Value {
        let size = |l: Vec<PathBuf>| l.iter().map(|p| size_of(p)).sum::<u64>();
        json!({ "type": "data", "library": size(self.library()), "hub": size(self.hub()), "hasHub": !self.hub().is_empty(), "elsewhere": self.builds_elsewhere() })
    }
}

/// Goes on from a copy, or Stellar's own folder could never go. Returns the folder to remove once this is that copy.
pub fn hand_over() -> Option<PathBuf> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(dir) = args.iter().find_map(|a| a.strip_prefix("--from=")) {
        return Some(PathBuf::from(dir));
    }
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    // An installer asking the usual way gets the usual answer.
    if args.iter().any(|a| a.starts_with('/') || a.starts_with("_?=")) {
        let status = Command::new(dir.join("uninstall.exe")).raw_arg(args.join(" ")).status();
        std::process::exit(status.ok().and_then(|s| s.code()).unwrap_or(2));
    }
    let temp = std::env::temp_dir().join(format!("{TEMP}{}", std::process::id()));
    let copy = temp.join(COPY);
    let gone = fs::create_dir_all(&temp).and_then(|_| fs::copy(&exe, &copy)).and_then(|_| Command::new(&copy).arg(format!("--from={}", dir.display())).current_dir(&temp).spawn());
    if gone.is_err() {
        classic(&dir);
    }
    None
}

/// The plain uninstaller, for when Stellar's own screens can't show.
pub fn classic(dir: &Path) {
    let _ = Command::new(dir.join("uninstall.exe")).spawn();
}

/// This run's own folder, when it runs from one.
pub fn temp() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    dir.file_name()?.to_str()?.starts_with(TEMP).then_some(dir)
}

/// Clears what earlier runs left in the temporary folder; this one's copy can't delete itself and goes next time.
pub fn clear_old() {
    clear_old_in(&std::env::temp_dir(), temp().as_deref());
}

fn clear_old_in(folder: &Path, own: Option<&Path>) {
    for e in fs::read_dir(folder).into_iter().flatten().flatten() {
        let p = e.path();
        if e.file_name().to_string_lossy().starts_with(TEMP) && own != Some(p.as_path()) {
            // One that's open right now keeps its program locked, so nothing of it goes.
            if fs::remove_file(p.join(COPY)).is_ok() || !p.join(COPY).exists() {
                remove(&p, &mut |_| {});
            }
        }
    }
}

pub fn run(dir: &Path, choice: &Choice, preview: bool, emit: impl Fn(Value)) {
    let progress = |value: f64, step: &str| emit(json!({ "type": "progress", "value": value.clamp(0.0, 1.0), "step": step }));
    let result = if preview { simulate(&progress) } else { uninstall(dir, choice, &progress) };
    match result {
        Ok(left) => emit(json!({ "type": "done", "left": left })),
        Err(message) => emit(json!({ "type": "error", "message": message })),
    }
}

fn simulate(progress: &impl Fn(f64, &str)) -> Result<bool, String> {
    for k in 0..=50 {
        progress(k as f64 / 50.0, if k < 8 { "Closing Stellar" } else { "Removing Stellar" });
        std::thread::sleep(Duration::from_millis(60));
    }
    Ok(false)
}

/// Returns whether some of the data that should go was in use and is still there.
fn uninstall(dir: &Path, choice: &Choice, progress: &impl Fn(f64, &str)) -> Result<bool, String> {
    progress(0.04, "Closing Stellar");
    let plain = dir.join("uninstall.exe");
    if !plain.is_file() {
        return Err("Some of Stellar's files are missing so install it again first and then uninstall it".into());
    }
    sys::close_app();
    let data = Data::here().ok_or("Windows didn't say where Stellar's data is so restart your PC and try again")?;

    // The builds and saves are set aside first: if the game is open this can't work, and nothing has been touched yet.
    let hub = if choice.hub { set_aside(&data.hub()).map_err(|_| "Close GTA VI and anything from its folder and try again. Nothing was removed yet".to_string())? } else { vec![] };

    progress(0.12, "Removing Stellar");
    // NSIS needs `_?=` last and unquoted; with it the uninstaller works in place and can be waited for.
    let done = Command::new(&plain).arg("/S").raw_arg(format!("_?={}", dir.display())).current_dir(std::env::temp_dir()).status();
    if !done.as_ref().is_ok_and(|s| s.success()) || sys::main_exe(dir).exists() {
        put_back(&hub);
        return Err("Windows didn't let Stellar go so restart your PC and try again".into());
    }
    for own in ["uninstall.exe", "Uninstall Stellar.exe"] {
        let _ = fs::remove_file(dir.join(own));
    }
    // Only an empty folder goes: anything else in it belongs to the player.
    let _ = fs::remove_dir(dir);
    if let Some(desktop) = sys::desktop_dir() {
        remove_build_shortcuts(&desktop);
    }
    progress(0.3, "Removing Stellar");

    let mut going: Vec<PathBuf> = hub.into_iter().map(|(_, aside)| aside).collect();
    if choice.library {
        going.extend(data.library());
        sys::forget_install();
    }
    let total = going.iter().map(|p| size_of(p)).sum::<u64>().max(1);
    let mut gone = 0;
    for p in &going {
        // What Stellar's window just had open can take a moment to be let go.
        for wait in [0, 400, 1200, 2500] {
            std::thread::sleep(Duration::from_millis(wait));
            remove(p, &mut |n| {
                gone += n;
                progress(0.3 + 0.68 * (gone as f64 / total as f64).min(1.0), "Deleting your data");
            });
            if fs::symlink_metadata(p).is_err() {
                break;
            }
        }
    }
    for root in [&data.roaming, &data.local] {
        let _ = fs::remove_dir(root);
    }
    progress(1.0, "Finishing");
    std::thread::sleep(Duration::from_millis(250));
    Ok(going.iter().any(|p| fs::symlink_metadata(p).is_ok()))
}

/// Renames folders out of the way, all or none. A folder with something open in it can't be renamed.
fn set_aside(dirs: &[PathBuf]) -> std::io::Result<Vec<(PathBuf, PathBuf)>> {
    let mut moved = vec![];
    for d in dirs {
        let aside = PathBuf::from(format!("{}{ASIDE}", d.display()));
        // One from a run that was cut off had already been chosen to go.
        remove(&aside, &mut |_| {});
        let mut done = fs::rename(d, &aside);
        for _ in 0..8 {
            if done.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(400));
            done = fs::rename(d, &aside);
        }
        if let Err(e) = done {
            put_back(&moved);
            return Err(e);
        }
        moved.push((d.clone(), aside));
    }
    Ok(moved)
}

fn put_back(moved: &[(PathBuf, PathBuf)]) {
    for (d, aside) in moved {
        let _ = fs::rename(aside, d);
    }
}

fn size_of(p: &Path) -> u64 {
    let Ok(m) = fs::symlink_metadata(p) else { return 0 };
    if !m.is_dir() {
        return m.len();
    }
    fs::read_dir(p).into_iter().flatten().flatten().map(|e| size_of(&e.path())).sum()
}

/// Deletes a file or folder as far as it can. A link to another folder goes, never what's behind it.
fn remove(p: &Path, gone: &mut dyn FnMut(u64)) {
    let Ok(m) = fs::symlink_metadata(p) else { return };
    if m.is_dir() {
        for e in fs::read_dir(p).into_iter().flatten().flatten() {
            remove(&e.path(), gone);
        }
        let _ = fs::remove_dir(p);
        return;
    }
    if m.file_type().is_symlink() {
        let _ = fs::remove_file(p).or_else(|_| fs::remove_dir(p));
        return;
    }
    let mut done = fs::remove_file(p);
    if done.is_err() && m.permissions().readonly() {
        let mut open = m.permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        open.set_readonly(false);
        done = fs::set_permissions(p, open).and_then(|_| fs::remove_file(p));
    }
    if done.is_ok() {
        gone(m.len());
    }
}

/// Desktop shortcuts Stellar made for GTA VI builds, which open nothing without it.
fn remove_build_shortcuts(desktop: &Path) {
    let start: Vec<u8> = "--gta-play ".encode_utf16().flat_map(u16::to_le_bytes).collect();
    for e in fs::read_dir(desktop).into_iter().flatten().flatten() {
        let p = e.path();
        let named = e.file_name().to_string_lossy().starts_with("GTA VI ") && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"));
        if named && fs::read(&p).is_ok_and(|b| b.windows(start.len()).any(|w| w == start)) {
            let _ = fs::remove_file(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(name: &str) -> (PathBuf, Data) {
        let d = std::env::temp_dir().join(format!("stellar-uninstall-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let data = Data { roaming: d.join("roaming"), local: d.join("local") };
        for f in ["roaming/stellar.db", "roaming/gta6/saves/a/0", "roaming/gta6/state.json", "local/artwork/x.png", "local/gta6/projects/larpcity/larp.exe", "local/mod-downloads/m.zip"] {
            fs::create_dir_all(d.join(f).parent().unwrap()).unwrap();
            fs::write(d.join(f), b"12345").unwrap();
        }
        (d, data)
    }

    #[test]
    fn the_library_never_includes_builds_and_saves() {
        let (d, data) = home("split");
        let mut names: Vec<String> = data.library().iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["artwork", "stellar.db"]);
        assert_eq!(data.hub().len(), 3);
        let v = data.describe();
        assert_eq!((v["library"].as_u64(), v["hub"].as_u64()), (Some(10), Some(20)));
        for p in data.library() {
            remove(&p, &mut |_| {});
        }
        assert!(d.join("roaming/gta6/saves/a/0").is_file() && d.join("local/gta6/projects/larpcity/larp.exe").is_file());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn only_old_copies_of_the_uninstaller_are_cleared() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = std::env::temp_dir().join(format!("stellar-uninstall-old-{}", std::process::id()));
        let names = ["StellarUninstall-1", "StellarUninstall-2", "StellarUninstall-3", "Someone else"];
        for n in names {
            fs::create_dir_all(d.join(n).join("web")).unwrap();
            fs::write(d.join(n).join(COPY), b"1").unwrap();
            fs::write(d.join(n).join("web/x"), b"1").unwrap();
        }
        // The second is this run's own and the third is open, as a running program is.
        let open = fs::OpenOptions::new().read(true).share_mode(1).open(d.join("StellarUninstall-3").join(COPY)).unwrap();
        clear_old_in(&d, Some(&d.join("StellarUninstall-2")));
        assert_eq!(names.map(|n| d.join(n).join("web/x").exists()), [false, true, true, true]);
        assert!(!d.join("StellarUninstall-1").exists());
        drop(open);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn with_the_game_open_nothing_of_it_is_touched() {
        let (d, data) = home("open");
        // Open the way a running program holds its files.
        let held = fs::File::open(d.join("local/gta6/projects/larpcity/larp.exe")).unwrap();
        assert!(set_aside(&data.hub()).is_err());
        assert!(d.join("roaming/gta6/saves/a/0").is_file(), "what was set aside already is back");
        drop(held);
        let moved = set_aside(&data.hub()).unwrap();
        assert!(!d.join("roaming/gta6").exists());
        put_back(&moved);
        assert_eq!(data.hub().len(), 3);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn links_and_write_protected_files() {
        let (d, data) = home("links");
        let mine = d.join("my games");
        fs::create_dir_all(&mine).unwrap();
        fs::write(mine.join("keep.txt"), b"mine").unwrap();
        let link = d.join("local").join("gta6").join("projects").join("link");
        let made = Command::new("cmd").args(["/c", "mklink", "/J"]).arg(link.to_string_lossy().replace('/', "\\")).arg(&mine).status().unwrap();
        assert!(made.success());
        let locked = d.join("local/gta6/projects/larpcity/larp.exe");
        let mut p = fs::metadata(&locked).unwrap().permissions();
        p.set_readonly(true);
        fs::set_permissions(&locked, p).unwrap();
        for p in data.hub() {
            remove(&p, &mut |_| {});
        }
        assert!(data.hub().is_empty(), "all of it went");
        assert!(mine.join("keep.txt").is_file(), "the player's own folder behind a link stays");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn builds_in_other_folders_are_noticed() {
        let (d, data) = home("elsewhere");
        let state = |dir: &Path| fs::write(d.join("roaming/gta6/state.json"), json!({ "installed": { "a": { "dir": dir.display().to_string() } } }).to_string()).unwrap();
        state(&d.join("local/gta6/projects/larpcity"));
        assert!(!data.builds_elsewhere());
        state(Path::new("E:\\Builds\\larpcity"));
        assert!(data.builds_elsewhere());
        let _ = fs::remove_dir_all(&d);
    }
}
