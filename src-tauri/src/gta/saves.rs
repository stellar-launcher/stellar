//! Saves: named playthroughs Stellar keeps, put into the build on Play and updated when the game closes.

use super::savefix::{damage, mend, patch, whole};
use super::*;

static SAVES_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

/// The fingerprint of every save folder a playing build might use, taken just before start, by project id.
static WATCHED: Lazy<Mutex<BTreeMap<String, Vec<(PathBuf, PathBuf, String)>>>> = Lazy::new(|| Mutex::new(BTreeMap::new()));

/// Builds whose progress went into their save while they were still running, so its end doesn't keep one more version.
static KEPT: Lazy<Mutex<std::collections::HashSet<String>>> = Lazy::new(|| Mutex::new(Default::default()));

/// The save folders under a data folder that a build may write, each with its data folder.
fn watch_points(roots: &[PathBuf]) -> Vec<(PathBuf, PathBuf)> {
    roots.iter().flat_map(|r| [(r.clone(), r.join(GAME_TITLE).join("saves")), (r.clone(), r.join("saves"))]).collect()
}

/// Earlier versions kept per save: those from playing, and those from other changes.
const KEEP_PLAYED: usize = 8;
const KEEP_OTHER: usize = 8;
/// Copies of damaged files kept per save.
const KEEP_DAMAGED: usize = 3;

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SaveMeta {
    pub id: String,
    pub name: String,
    pub created: i64,
    /// When its progress last changed.
    pub updated: i64,
    /// Goes up whenever its files change, so a build's folder can tell it's behind.
    pub rev: u64,
    pub played_with: Option<String>,
    pub played_at: Option<i64>,
    /// Where it came from: "new", "copy", "imported", "americas", "found", or the first build played.
    pub origin: String,
    /// For a save added from American's Launcher, its name in their list.
    pub source: Option<String>,
    /// For saves found on this PC: the source folder or zip and how new it was, so newer progress can come in again.
    pub from_path: Option<String>,
    pub from_at: Option<i64>,
    /// The launcher those were in, by its id.
    pub launcher: Option<String>,
    /// What Stellar did after a crash damaged it, until the player has seen it.
    pub repair: Option<Repair>,
    /// Damaged, with nothing on this PC to repair it from by itself.
    pub broken: bool,
    /// Damaged files the player keeps as they are; only new damage counts from then on.
    pub accepted: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Repair {
    pub at: i64,
    /// "game" (from its folder), "mended", "version", "kept" (the game's copy was damaged), "part" (some slots) or "name".
    pub how: String,
    /// Its progress goes up to here.
    pub until: i64,
}

/// What a build's save folder holds: which save, its fingerprint, and the save's revision at that moment.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveSave {
    pub save: String,
    pub stamp: String,
    pub rev: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveVersion {
    pub file: String,
    /// When that progress was saved, and when it was replaced.
    pub at: i64,
    pub replaced: i64,
    /// Why it was kept: "played", "copy", "restore", "uninstall", "start" or "kept".
    pub reason: String,
    pub bytes: u64,
    /// Its file can be opened; one cut off by a crash can't.
    pub ok: bool,
}

// ================================================================== fingerprints

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn files_of(dir: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(dir).map(|r| r.flatten().collect::<Vec<_>>()).unwrap_or_default() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else {
                out.push(p);
            }
        }
    }
    let mut out = vec![];
    walk(dir, &mut out);
    out
}

fn rel_key(base: &Path, f: &Path) -> String {
    f.strip_prefix(base).unwrap_or(f).to_string_lossy().replace('\\', "/").to_lowercase()
}

/// A quick fingerprint of a folder's files: their names, sizes and times. Empty when it has none.
pub(crate) fn stamp(dir: &Path) -> String {
    let mut lines: Vec<String> = files_of(dir)
        .iter()
        .map(|f| {
            let m = std::fs::metadata(f).ok();
            let size = m.as_ref().map(|m| m.len()).unwrap_or(0);
            let time = m.and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
            format!("{}|{size}|{time}", rel_key(dir, f))
        })
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    lines.sort();
    hex(&Sha256::digest(lines.join("\n").as_bytes())[..12])
}

/// A fingerprint of what a folder's files contain, whatever their times.
fn content_hash(dir: &Path) -> String {
    let mut files = files_of(dir);
    files.sort_by_key(|f| rel_key(dir, f));
    let mut h = Sha256::new();
    for f in files {
        h.update(rel_key(dir, &f).as_bytes());
        h.update([0]);
        if let Ok(b) = std::fs::read(&f) {
            h.update(&b);
        }
        h.update([1]);
    }
    hex(&h.finalize()[..12])
}

// ================================================================== folders

fn beside_dir(p: &Path, tag: &str) -> PathBuf {
    let mut n = p.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    n.push(format!(".stellar-{tag}"));
    p.with_file_name(n)
}

/// Has Windows put every file on the disk for real, so a crash right after can't leave them blank.
fn sync_files(dir: &Path) -> std::io::Result<()> {
    files_of(dir).iter().try_for_each(|f| crate::safe::sync(f))
}

/// Finishes a swap of `dest` that a crash cut short: the new copy if it's whole, else the old one goes back.
fn recover_dir(dest: &Path) {
    let (new, old) = (beside_dir(dest, "new"), beside_dir(dest, "old"));
    // The old copy is only moved away once the new one is complete and on the disk.
    if dest.exists() || !old.is_dir() {
        return;
    }
    let from = if new.is_dir() && damage(&new).is_empty() { &new } else { &old };
    match std::fs::rename(from, dest) {
        Ok(()) => log::warn!("finished replacing {} after a crash", dest.display()),
        Err(e) => log::warn!("couldn't finish replacing {}: {e}", dest.display()),
    }
}

/// Whether a folder has damage the player hasn't accepted for its save.
fn newly_hurt(dir: &Path, m: Option<&SaveMeta>) -> bool {
    damage(dir).iter().any(|f| m.is_none_or(|m| !m.accepted.contains(&rel_key(dir, f))))
}

/// Whether two folders hold exactly the same files.
fn same_files(a: &Path, b: &Path) -> bool {
    let list = |d: &Path| {
        let mut l: Vec<(String, u64, PathBuf)> = files_of(d).into_iter().map(|f| (rel_key(d, &f), std::fs::metadata(&f).map(|m| m.len()).unwrap_or(0), f)).collect();
        l.sort();
        l
    };
    let (x, y) = (list(a), list(b));
    let alike = !x.is_empty() && x.len() == y.len() && x.iter().zip(&y).all(|(p, q)| p.0 == q.0 && p.1 == q.1);
    alike && x.iter().zip(&y).all(|(p, q)| matches!((std::fs::read(&p.2), std::fs::read(&q.2)), (Ok(m), Ok(n)) if m == n))
}

/// Replaces what `dest` holds with a copy of `from` (or nothing), swapped in so a failure leaves `dest` as it was.
fn replace_dir(dest: &Path, from: Option<&Path>) -> AppResult<()> {
    recover_dir(dest);
    let (new, old) = (beside_dir(dest, "new"), beside_dir(dest, "old"));
    let _ = std::fs::remove_dir_all(&new);
    let _ = std::fs::remove_dir_all(&old);
    std::fs::create_dir_all(&new)?;
    if let Some(f) = from.filter(|f| f.is_dir()) {
        if let Err(e) = copy_tree(f, &new).and_then(|_| sync_files(&new)) {
            let _ = std::fs::remove_dir_all(&new);
            return Err(e.into());
        }
    }
    if dest.exists() {
        if let Err(e) = std::fs::rename(dest, &old) {
            let _ = std::fs::remove_dir_all(&new);
            return Err(AppError::msg(format!("{} is in use so close the game and try again ({e})", dest.display())));
        }
    }
    if let Err(e) = std::fs::rename(&new, dest) {
        let _ = std::fs::rename(&old, dest);
        let _ = std::fs::remove_dir_all(&new);
        return Err(e.into());
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

/// Unpacks a save zip, taking off any `saves`, `data` or title folder that wraps the files.
fn unzip_save(zip_path: &Path, dest: &Path) -> AppResult<()> {
    extract_zip(zip_path, dest, None)?;
    for _ in 0..3 {
        let inner = single_root(dest);
        let name = inner.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if inner == dest || !(name == "saves" || name == "data" || name == GAME_TITLE.to_lowercase()) {
            break;
        }
        let tmp = beside_dir(dest, "unwrap");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::rename(&inner, &tmp)?;
        std::fs::remove_dir_all(dest)?;
        std::fs::rename(&tmp, dest)?;
    }
    Ok(())
}

// ================================================================== the store

pub(crate) struct Store {
    pub root: PathBuf,
}

/// The copy of a save's info from before its last change.
const PREV_META: &str = "save.prev.json";

/// Whether a zip can be opened at all.
fn opens(zip: &Path) -> bool {
    std::fs::File::open(zip).ok().is_some_and(|f| zip::ZipArchive::new(f).is_ok())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn clean_name(name: &str) -> String {
    name.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(60).collect()
}

impl Store {
    pub fn at(root: PathBuf) -> Store {
        Store { root }
    }

    fn dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    pub fn files(&self, id: &str) -> PathBuf {
        self.dir(id).join("files")
    }

    fn history_dir(&self, id: &str) -> PathBuf {
        self.dir(id).join("history")
    }

    fn read_meta(&self, id: &str, file: &str) -> Option<SaveMeta> {
        let m: SaveMeta = serde_json::from_str(&std::fs::read_to_string(self.dir(id).join(file)).ok()?).ok()?;
        (m.id == id).then_some(m)
    }

    pub fn get(&self, id: &str) -> Option<SaveMeta> {
        if !valid_id(id) {
            return None;
        }
        self.read_meta(id, "save.json").or_else(|| self.read_meta(id, PREV_META))
    }

    /// Looks after every save and brings back those a crash damaged. `live` are the build folders and what they hold.
    pub fn heal(&self, live: &[(PathBuf, LiveSave)]) -> Vec<SaveMeta> {
        let ids: Vec<String> = std::fs::read_dir(&self.root).map(|r| r.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| valid_id(n)).collect()).unwrap_or_default();
        ids.iter().filter_map(|id| self.heal_one(id, live, false)).collect()
    }

    /// Repairs one save if it's damaged, from the newest good copy there is; `again` also tries one given up on before.
    fn heal_one(&self, id: &str, live: &[(PathBuf, LiveSave)], again: bool) -> Option<SaveMeta> {
        let files = self.files(id);
        recover_dir(&files);
        let known = self.get(id);
        let count = files_of(&files).len();
        let hurt = newly_hurt(&files, known.as_ref());
        if known.as_ref().is_some_and(|m| !hurt || (m.broken && !again)) {
            return None;
        }
        let changed = newest_mtime(&files).unwrap_or_else(now_ms);
        let held: Vec<&(PathBuf, LiveSave)> = live.iter().filter(|(_, l)| l.save == id).collect();
        let known_rev = known.as_ref().map(|m| m.rev).or(held.iter().map(|(_, l)| l.rev).max()).unwrap_or(1);
        // What it's repaired with: how, up to when its progress goes, and its revision from now on.
        let mut done = (!hurt && count > 0).then_some(("name", changed, known_rev));
        if done.is_none() {
            let tmp = self.dir(id).join(".restore");
            let game = || {
                let (dir, l) = held.iter().filter(|(d, l)| l.rev >= known_rev && whole(d)).max_by_key(|(d, l)| (l.rev, newest_mtime(d)))?;
                self.put_right(id, dir).then(|| ("game", newest_mtime(dir).unwrap_or(changed), l.rev))
            };
            let mended = || {
                let _ = std::fs::remove_dir_all(&tmp);
                (hurt && copy_tree(&files, &tmp).is_ok() && mend(&tmp) && self.put_right(id, &tmp)).then_some(("mended", changed, known_rev))
            };
            let version = || {
                let v = self.versions(id).into_iter().find(|v| {
                    let _ = std::fs::remove_dir_all(&tmp);
                    // Unpacking checks every file against the zip's own checksums.
                    unzip_save(Path::new(&v.file), &tmp).is_ok() && whole(&tmp)
                })?;
                // Higher than any build's folder remembers, so none of them takes this for the progress it holds.
                self.put_right(id, &tmp).then(|| ("version", v.at, known_rev.max(1000) + 1))
            };
            done = game().or_else(mended).or_else(version);
            let _ = std::fs::remove_dir_all(&tmp);
        }
        // A folder with nothing in it and nothing to fill it from isn't a save.
        if done.is_none() && count == 0 {
            return None;
        }
        let made = u64::from_str_radix(id.trim_start_matches('s').split('-').next().unwrap_or(""), 16).ok().map(|n| n as i64).filter(|n| *n > 1_600_000_000_000).unwrap_or(changed);
        let had_broken = known.as_ref().is_some_and(|m| m.broken);
        let mut m = known.unwrap_or_else(|| SaveMeta { id: id.into(), name: self.unique_name("Recovered save"), created: made, updated: changed, rev: known_rev, origin: "recovered".into(), ..Default::default() });
        match done {
            Some((how, until, rev)) => {
                m.repair = Some(Repair { at: now_ms(), how: how.into(), until });
                (m.rev, m.broken, m.updated) = (rev, false, until);
                log::warn!("brought back the save {id} as {} ({how})", m.name);
            }
            None if had_broken => return None,
            None => {
                m.broken = true;
                log::warn!("the save {id} is damaged and there's no good copy of it");
            }
        }
        self.put(&m).ok().map(|_| m)
    }

    /// Puts good files in a damaged save's place. What was there is set aside first, never thrown away.
    fn put_right(&self, id: &str, from: &Path) -> bool {
        self.set_aside(id, &self.files(id)).and_then(|_| replace_dir(&self.files(id), Some(from))).is_ok()
    }

    /// Keeps a copy of damaged files in the save's folder, the last few of them.
    fn set_aside(&self, id: &str, from: &Path) -> AppResult<()> {
        if files_of(from).is_empty() {
            return Ok(());
        }
        copy_tree(from, &self.dir(id).join(format!("files.damaged-{}", now_ms())))?;
        for (_, old) in self.damaged_copies(id).iter().skip(KEEP_DAMAGED) {
            let _ = std::fs::remove_dir_all(old);
        }
        Ok(())
    }

    /// The damaged files set aside, newest first.
    fn damaged_copies(&self, id: &str) -> Vec<(i64, PathBuf)> {
        let at = |n: &std::ffi::OsStr| n.to_string_lossy().strip_prefix("files.damaged-")?.parse().ok();
        let mut out: Vec<(i64, PathBuf)> = std::fs::read_dir(self.dir(id)).map(|r| r.flatten().filter_map(|e| Some((at(&e.file_name())?, e.path()))).collect()).unwrap_or_default();
        out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        out
    }

    /// The player has seen what happened to a save; one that's still damaged is taken as it is from now on.
    pub fn seen(&self, id: &str) -> AppResult<()> {
        let mut m = self.need(id)?;
        if m.broken {
            let files = self.files(id);
            m.accepted = damage(&files).iter().map(|f| rel_key(&files, f)).collect();
        }
        (m.broken, m.repair) = (false, None);
        self.put(&m)
    }

    fn need(&self, id: &str) -> AppResult<SaveMeta> {
        self.get(id).ok_or_else(|| AppError::msg("That save isn't there any more"))
    }

    /// Every save, the one played last first.
    pub fn list(&self) -> Vec<SaveMeta> {
        let mut out: Vec<SaveMeta> = std::fs::read_dir(&self.root)
            .map(|r| r.flatten().filter_map(|e| self.get(&e.file_name().to_string_lossy())).collect())
            .unwrap_or_default();
        out.sort_by_key(|m| std::cmp::Reverse(m.played_at.unwrap_or(0).max(m.updated).max(m.created)));
        out
    }

    fn put(&self, m: &SaveMeta) -> AppResult<()> {
        let dir = self.dir(&m.id);
        std::fs::create_dir_all(&dir)?;
        // The info as it was stays beside the new one, in case that gets damaged.
        if let Some(old) = self.read_meta(&m.id, "save.json") {
            let _ = crate::safe::replace(&dir.join(PREV_META), serde_json::to_vec_pretty(&old)?);
        }
        crate::safe::replace(&dir.join("save.json"), serde_json::to_vec_pretty(m)?)?;
        Ok(())
    }

    /// A name no other save has: "LarpCity save", then "LarpCity save 2".
    pub fn unique_name(&self, base: &str) -> String {
        let base = clean_name(base);
        let base = if base.is_empty() { "My save".to_string() } else { base };
        let taken: Vec<String> = self.list().into_iter().map(|m| m.name.to_lowercase()).collect();
        if !taken.contains(&base.to_lowercase()) {
            return base;
        }
        (2..).map(|n| format!("{base} {n}")).find(|n| !taken.contains(&n.to_lowercase())).unwrap()
    }

    fn new_id(&self) -> String {
        let base = format!("s{:x}", now_ms());
        if !self.dir(&base).exists() {
            return base;
        }
        (2..).map(|n| format!("{base}-{n}")).find(|id| !self.dir(id).exists()).unwrap()
    }

    /// A new save with a copy of `from`'s files, or empty for a new game.
    pub fn create(&self, name: &str, origin: &str, from: Option<&Path>) -> AppResult<SaveMeta> {
        std::fs::create_dir_all(&self.root)?;
        let id = self.new_id();
        std::fs::create_dir_all(self.dir(&id))?;
        if let Err(e) = replace_dir(&self.files(&id), from) {
            let _ = std::fs::remove_dir_all(self.dir(&id));
            return Err(e);
        }
        let now = now_ms();
        let m = SaveMeta { name: self.unique_name(name), id, created: now, updated: now, rev: 1, origin: origin.into(), ..Default::default() };
        self.put(&m)?;
        Ok(m)
    }

    /// A new save from a zip.
    pub fn create_from_zip(&self, name: &str, origin: &str, zip_path: &Path) -> AppResult<SaveMeta> {
        std::fs::create_dir_all(&self.root)?;
        let tmp = self.root.join(format!(".unzip-{}", now_ms()));
        let _ = std::fs::remove_dir_all(&tmp);
        let res = unzip_save(zip_path, &tmp).and_then(|_| self.create(name, origin, Some(&tmp)));
        let _ = std::fs::remove_dir_all(&tmp);
        res
    }

    fn has_files(&self, id: &str) -> bool {
        !files_of(&self.files(id)).is_empty()
    }

    /// Keeps the save's files as they are now among its earlier versions.
    pub fn snapshot(&self, id: &str, reason: &str) -> AppResult<()> {
        let m = self.need(id)?;
        if !self.has_files(id) {
            return Ok(());
        }
        let dir = self.history_dir(id);
        std::fs::create_dir_all(&dir)?;
        // Always newer than the ones before it, also when the clock was set back.
        let mut made = self.versions(id).first().map_or(0, |v| v.replaced + 1).max(now_ms());
        while dir.join(format!("{made}~{}~{reason}.zip", m.updated)).exists() {
            made += 1;
        }
        // Under another name until it's whole, so a full drive never leaves half a version.
        let part = dir.join("new.part");
        if let Err(e) = zip_folder(&self.files(id), &part).and_then(|_| Ok(std::fs::rename(&part, dir.join(format!("{made}~{}~{reason}.zip", m.updated)))?)) {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
        self.prune(id);
        Ok(())
    }

    fn prune(&self, id: &str) {
        let all = self.versions(id);
        // One that can't be opened never takes the place of one that can.
        let (good, bad): (Vec<&SaveVersion>, Vec<&SaveVersion>) = all.iter().partition(|v| v.ok);
        let (played, other): (Vec<&SaveVersion>, Vec<&SaveVersion>) = good.into_iter().partition(|v| v.reason == "played");
        for v in played.iter().skip(KEEP_PLAYED).chain(other.iter().skip(KEEP_OTHER)).chain(&bad) {
            let _ = std::fs::remove_file(&v.file);
        }
    }

    /// Earlier versions, newest first.
    pub fn versions(&self, id: &str) -> Vec<SaveVersion> {
        if !valid_id(id) {
            return vec![];
        }
        let mut out: Vec<SaveVersion> = std::fs::read_dir(self.history_dir(id))
            .map(|r| {
                r.flatten()
                    .filter_map(|e| {
                        let name = e.file_name().to_string_lossy().into_owned();
                        let stem = name.strip_suffix(".zip")?;
                        let mut parts = stem.splitn(3, '~');
                        let replaced: i64 = parts.next()?.parse().ok()?;
                        let at: i64 = parts.next().and_then(|t| t.parse().ok()).unwrap_or(replaced);
                        let reason = parts.next().unwrap_or("kept").to_string();
                        Some(SaveVersion { file: e.path().to_string_lossy().into_owned(), at, replaced, reason, bytes: e.metadata().map(|m| m.len()).unwrap_or(0), ok: opens(&e.path()) })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.sort_by_key(|v| std::cmp::Reverse(v.replaced));
        out
    }

    fn bump(&self, mut m: SaveMeta) -> AppResult<SaveMeta> {
        m.rev += 1;
        m.updated = now_ms();
        m.broken = false;
        self.put(&m)?;
        Ok(m)
    }

    /// Replaces the save's files with a copy of `from`, first keeping the old ones as a version if `keep` says so.
    pub fn set_files(&self, id: &str, from: &Path, reason: &str, keep: bool) -> AppResult<SaveMeta> {
        let m = self.need(id)?;
        if keep {
            self.snapshot(id, reason)?;
        }
        replace_dir(&self.files(id), Some(from))?;
        self.bump(m)
    }

    /// Brings an earlier version back. What the save has now becomes an earlier version itself.
    pub fn restore(&self, id: &str, file: &str, keep: bool) -> AppResult<SaveMeta> {
        let m = self.need(id)?;
        let v = self.versions(id).into_iter().find(|v| v.file.eq_ignore_ascii_case(file)).ok_or_else(|| AppError::msg("That version isn't there any more"))?;
        let tmp = self.dir(id).join(".restore");
        let _ = std::fs::remove_dir_all(&tmp);
        if unzip_save(Path::new(&v.file), &tmp).is_err() || !(damage(&tmp).is_empty() || mend(&tmp)) {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(AppError::msg("That version is damaged too so pick another one"));
        }
        if keep && !m.broken {
            self.snapshot(id, "restore")?;
        }
        // A damaged save is set aside as it is, outside the versions, so none of those is a damaged one.
        let aside = if m.broken { self.set_aside(id, &self.files(id)) } else { Ok(()) };
        let res = aside.and_then(|_| replace_dir(&self.files(id), Some(&tmp)));
        let _ = std::fs::remove_dir_all(&tmp);
        res?;
        self.bump(SaveMeta { repair: None, accepted: vec![], ..m })
    }

    pub fn rename(&self, id: &str, name: &str) -> AppResult<SaveMeta> {
        let mut m = self.need(id)?;
        let name = clean_name(name);
        if name.is_empty() {
            return Err(AppError::msg("Give the save a name"));
        }
        m.name = if name.eq_ignore_ascii_case(&m.name) { name } else { self.unique_name(&name) };
        self.put(&m)?;
        Ok(m)
    }

    /// A copy of a save as a save of its own, under `name` or "<name> copy".
    pub fn duplicate(&self, id: &str, name: Option<&str>) -> AppResult<SaveMeta> {
        let m = self.need(id)?;
        let name = name.map(clean_name).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("{} copy", m.name));
        let mut c = self.create(&name, "copy", Some(&self.files(id)))?;
        c.played_with = m.played_with.clone();
        self.put(&c)?;
        Ok(c)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        self.need(id)?;
        // Out of the list in one step, so one that's partly in use is never left half deleted.
        let gone = self.root.join(format!(".trash-{id}"));
        let _ = std::fs::remove_dir_all(&gone);
        std::fs::rename(self.dir(id), &gone).map_err(|e| AppError::msg(format!("Something has it open so close that and try again ({e})")))?;
        let _ = std::fs::remove_dir_all(&gone);
        Ok(())
    }

    pub fn mark_played(&self, id: &str, build: &str) -> AppResult<()> {
        let mut m = self.need(id)?;
        m.played_with = Some(build.into());
        m.played_at = Some(now_ms());
        self.put(&m)
    }
}

// ================================================================== a build's save folder

/// What happened when a build's save folder was looked at.
#[derive(Debug, PartialEq)]
pub(crate) enum Taken {
    /// Nothing new in it.
    Same,
    /// Its progress went into the save it holds.
    Stored,
    /// It held progress Stellar didn't have, now kept as a new save.
    New,
}

/// Takes in a changed build save folder: into its save, or a new save when it holds none or the save changed too.
pub(crate) fn capture(store: &Store, live: &Path, rec: Option<&LiveSave>, new_name: &str, origin: &str, keep: bool) -> AppResult<(Option<LiveSave>, Taken)> {
    recover_dir(live);
    let now = stamp(live);
    if let Some(r) = rec.filter(|r| r.stamp == now) {
        return Ok((Some(r.clone()), Taken::Same));
    }
    if now.is_empty() {
        // Emptied: the save keeps its progress, and the folder gets it again next time.
        return Ok((rec.map(|r| LiveSave { stamp: now, rev: 0, save: r.save.clone() }), Taken::Same));
    }
    let held = rec.and_then(|r| store.get(&r.save));
    if !newly_hurt(live, held.as_ref()) {
        return take(store, live, now, rec, new_name, origin, keep).map(|(r, t)| (Some(r), t));
    }
    // A crash left blanks in it. What can be written back is, and either way it's filled again before it's played.
    std::fs::create_dir_all(&store.root)?;
    let tmp = store.root.join(".mend");
    let _ = std::fs::remove_dir_all(&tmp);
    copy_tree(live, &tmp)?;
    let mended = mend(&tmp);
    let held = held.filter(|m| whole(&store.files(&m.id)));
    let res = match held {
        // Some slots are damaged and others fine: the good ones come in, and the save keeps its own for the rest.
        Some(m) if !mended && store.set_aside(&m.id, &tmp).is_ok() && patch(&tmp, &store.files(&m.id)) => {
            take(store, &tmp, now, rec, new_name, origin, keep).map(|(r, t)| {
                if let Some(mut m) = store.get(&r.save) {
                    m.repair = Some(Repair { at: now_ms(), how: if t == Taken::Same { "kept" } else { "part" }.into(), until: m.updated });
                    let _ = store.put(&m);
                }
                (LiveSave { rev: 0, ..r }, t)
            })
        }
        Some(mut m) if !mended => {
            // Damaged progress never goes over a good save. It was set aside above.
            m.repair = Some(Repair { at: now_ms(), how: "kept".into(), until: m.updated });
            store.put(&m)?;
            Ok((LiveSave { save: m.id, stamp: now, rev: 0 }, Taken::Same))
        }
        _ => take(store, &tmp, now, rec, new_name, origin, keep).map(|(r, t)| (LiveSave { rev: 0, ..r }, t)),
    };
    let _ = std::fs::remove_dir_all(&tmp);
    res.map(|(r, t)| (Some(r), t))
}

/// Puts progress in the save it belongs to. `now` is the fingerprint of the build's folder it comes from.
fn take(store: &Store, from: &Path, now: String, rec: Option<&LiveSave>, new_name: &str, origin: &str, keep: bool) -> AppResult<(LiveSave, Taken)> {
    let held = rec.and_then(|r| store.get(&r.save).map(|m| (r, m)));
    // Exactly what a save has already, such as when a crash came before Stellar noted what it put there.
    if let Some(m) = held.iter().map(|(_, m)| m.clone()).chain(store.list()).find(|m| same_files(from, &store.files(&m.id))) {
        return Ok((LiveSave { save: m.id, stamp: now, rev: m.rev }, Taken::Same));
    }
    let (meta, taken) = match held {
        Some((r, m)) if r.rev == m.rev => (store.set_files(&m.id, from, "played", keep && !m.broken)?, Taken::Stored),
        _ => (store.create(new_name, origin, Some(from))?, Taken::New),
    };
    Ok((LiveSave { save: meta.id, stamp: now, rev: meta.rev }, taken))
}

/// A fingerprint from folder listings alone, so a running game never finds one of its files open. None while it's saving.
fn quiet_stamp(dir: &Path) -> Option<String> {
    fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) -> bool {
        let Ok(list) = std::fs::read_dir(dir) else { return dir == base };
        list.flatten().all(|e| {
            // One a build is still writing, such as "v42.new".
            let name = e.file_name().to_string_lossy().to_lowercase();
            if [".new", ".tmp", ".part"].iter().any(|x| name.ends_with(x)) {
                return false;
            }
            let Ok(m) = e.metadata() else { return false };
            if m.is_dir() {
                return walk(&e.path(), base, out);
            }
            let time = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
            out.push(format!("{}|{}|{time}", rel_key(base, &e.path()), m.len()));
            true
        })
    }
    let mut lines = vec![];
    walk(dir, dir, &mut lines).then(|| {
        lines.sort();
        lines.join("\n")
    })
}

/// Copies a folder a running game may write to: its files are opened so the game can still replace or delete them.
fn copy_shared(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if src.is_dir() {
            copy_shared(&src, &dst)?;
            continue;
        }
        let mut r = std::fs::File::open(&src)?;
        let time = r.metadata()?.modified()?;
        let mut w = std::fs::File::create(&dst)?;
        std::io::copy(&mut r, &mut w)?;
        w.set_modified(time)?;
    }
    Ok(())
}

/// Takes in progress while the game still runs, so a crash can't take it; none if there's nothing new or it's busy.
pub(crate) fn checkpoint(store: &Store, live: &Path, rec: Option<&LiveSave>, new_name: &str, origin: &str, keep: bool) -> AppResult<Option<(LiveSave, Taken)>> {
    let Some(quiet) = quiet_stamp(live).filter(|q| !q.is_empty()) else { return Ok(None) };
    let now = stamp(live);
    if rec.is_some_and(|r| r.stamp == now) {
        return Ok(None);
    }
    std::fs::create_dir_all(&store.root)?;
    let tmp = store.root.join(".playing");
    let _ = std::fs::remove_dir_all(&tmp);
    let res = match copy_shared(live, &tmp) {
        // Only a copy of one moment counts: nothing changed in the meantime and no part is blank.
        Ok(()) if quiet_stamp(live).as_ref() == Some(&quiet) && stamp(live) == now && !newly_hurt(&tmp, rec.and_then(|r| store.get(&r.save)).as_ref()) => take(store, &tmp, now, rec, new_name, origin, keep).map(Some),
        _ => Ok(None),
    };
    let _ = std::fs::remove_dir_all(&tmp);
    res
}

/// Puts a save's files in a build's save folder, or empties it for a new game.
pub(crate) fn fill(store: &Store, live: &Path, save: Option<&str>) -> AppResult<Option<LiveSave>> {
    let Some(id) = save else {
        replace_dir(live, None)?;
        return Ok(None);
    };
    let meta = store.need(id)?;
    replace_dir(live, Some(&store.files(id)))?;
    Ok(Some(LiveSave { save: meta.id, stamp: stamp(live), rev: meta.rev }))
}

/// Readies a build's save folder to play `current`, taking in new progress first; returns the record and save in use.
pub(crate) fn prepare(store: &Store, live: &Path, rec: Option<&LiveSave>, current: Option<&str>, new_name: &str, origin: &str, keep: bool) -> AppResult<(Option<LiveSave>, Option<String>)> {
    let (rec, _) = capture(store, live, rec, new_name, origin, keep)?;
    // With no save chosen, the one this folder holds is the one to go on with.
    let made = rec.as_ref().map(|r| r.save.clone()).filter(|id| store.get(id).is_some());
    let found = current.filter(|id| store.get(id).is_some()).map(String::from).or(made);
    // The save in use is gone, which only damage does: what the build's folder holds may be the last copy, so keep it.
    let (rec, current) = match found {
        None if current.is_some() && !stamp(live).is_empty() => {
            let (rec, _) = capture(store, live, None, new_name, origin, true)?;
            let id = rec.as_ref().map(|r| r.save.clone());
            (rec, id)
        }
        found => (rec, found),
    };
    let Some(cur) = current else {
        // A new game: the folder starts empty.
        if !stamp(live).is_empty() {
            fill(store, live, None)?;
        }
        return Ok((None, None));
    };
    let meta = store.need(&cur)?;
    if rec.as_ref().map(|r| r.save == cur && r.rev == meta.rev).unwrap_or(false) {
        return Ok((rec, Some(cur)));
    }
    Ok((fill(store, live, Some(&cur))?, Some(cur)))
}

// ================================================================== in the hub

pub(crate) fn store(app: &AppHandle) -> Store {
    Store::at(hub_dir(app).join("saves"))
}

/// The folder a build plays its saves in, when it keeps any.
fn live_folder(app: &AppHandle, st: &HubState, p: &Project) -> Option<PathBuf> {
    if p.saves.is_empty() || !st.installed.contains_key(&p.id) {
        return None;
    }
    // Seen saving exactly there.
    if let Some(at) = st.installed.get(&p.id).and_then(|i| i.saves_at.as_ref()) {
        return Some(PathBuf::from(at));
    }
    // A build with a `dataEnv` plays there only; a save in another build's same-named folder isn't the one it loads.
    let told = data_dir_env(st, p).map(|(_, root)| norm(&root));
    let slots: Vec<_> = save_slots(app, st, p).into_iter().filter(|s| told.as_ref().is_none_or(|r| norm(Path::new(&s.path)).starts_with(&format!("{r}\\")))).collect();
    if let Some(s) = slots.iter().find(|s| s.title.eq_ignore_ascii_case(GAME_TITLE)).or(slots.first()) {
        return Some(PathBuf::from(&s.path));
    }
    Some(save_roots(st, p).into_iter().next()?.join(GAME_TITLE).join("saves"))
}

fn sync_projects(st: &HubState) -> Vec<Project> {
    let mut all = bundled_catalog().projects;
    let own: Vec<Project> = st.custom.iter().filter(|c| !all.iter().any(|p| p.id == c.id)).cloned().collect();
    all.extend(own);
    all
}

fn new_save_name(store: &Store, p: &Project) -> String {
    if store.list().is_empty() {
        "My save".into()
    } else {
        format!("{} save", p.name)
    }
}

/// Before a build starts: the save in use goes into its save folder.
pub fn before_play(app: &AppHandle, p: &Project) -> AppResult<()> {
    let _g = SAVES_LOCK.lock().unwrap();
    migrate(app);
    let st = load_state(app);
    let Some(live) = live_folder(app, &st, p) else { return Ok(()) };
    let key = norm(&live);
    let store = store(app);
    KEPT.lock().unwrap().remove(&p.id);
    if let Some(m) = st.current_save.as_deref().and_then(|c| store.get(c)).filter(|m| m.broken) {
        return Err(AppError::msg(format!("“{}” is damaged so repair it under Saves or use another save", m.name)));
    }
    let (rec, current) = prepare(&store, &live, held_in(&st, &key).as_ref(), st.current_save.as_deref(), &new_save_name(&store, p), &p.id, st.settings.auto_backup)?;
    update_state(app, |s| {
        s.current_save = current;
        match rec {
            Some(r) => s.live_saves.insert(key, r),
            None => s.live_saves.remove(&key),
        };
    })?;
    // Watch every other place it might save, to notice if it doesn't use this one.
    let others: Vec<(PathBuf, PathBuf, String)> = watch_points(&data_candidates(&st, p))
        .into_iter()
        .filter(|(_, f)| norm(f) != norm(&live))
        .map(|(root, f)| {
            let s = stamp(&f);
            (root, f, s)
        })
        .collect();
    WATCHED.lock().unwrap().insert(p.id.clone(), others);
    Ok(())
}

/// Seconds between looks at a running game's save folder. New progress goes in once it has been still for one look.
const LOOK_EVERY: u64 = 15;

/// While a build runs: its progress goes into its save soon after the game saves, not only when it closes.
pub fn while_playing(app: &AppHandle, p: &Project, started: i64) {
    let (app, p) = (app.clone(), p.clone());
    std::thread::spawn(move || {
        let playing = || RUNNING.lock().unwrap().get(&p.id).is_some_and(|r| r.started == started);
        let Some(live) = live_folder(&app, &load_state(&app), &p) else { return };
        let key = norm(&live);
        let mut taken = quiet_stamp(&live);
        let (mut last, mut tries) = (taken.clone(), 0);
        loop {
            for _ in 0..LOOK_EVERY {
                std::thread::sleep(Duration::from_secs(1));
                if !playing() {
                    return;
                }
            }
            let now = quiet_stamp(&live);
            let still = now == last;
            if !still {
                tries = 0;
            }
            last = now.clone();
            if !still || now == taken || now.is_none() || tries >= 5 {
                continue;
            }
            let _g = SAVES_LOCK.lock().unwrap();
            // Closed in the meantime: what comes after a session takes it from here.
            if !playing() {
                return;
            }
            let (st, store) = (load_state(&app), store(&app));
            let keep = st.settings.auto_backup && !KEPT.lock().unwrap().contains(&p.id);
            match checkpoint(&store, &live, held_in(&st, &key).as_ref(), &new_save_name(&store, &p), &p.id, keep) {
                Ok(Some((r, how))) => {
                    taken = now;
                    if how != Taken::Same {
                        KEPT.lock().unwrap().insert(p.id.clone());
                    }
                    note_held(&app, &store, &key, r);
                    changed(&app);
                }
                Ok(None) => tries += 1,
                Err(e) => {
                    tries += 1;
                    log::warn!("couldn't keep the progress of {} while it runs: {e}", p.id);
                }
            }
        }
    });
}

/// Notes which save a build's folder holds now; it's the one in use when there isn't one.
fn note_held(app: &AppHandle, store: &Store, key: &str, r: LiveSave) {
    let noted = update_state(app, |s| {
        if s.current_save.as_deref().is_none_or(|c| store.get(c).is_none()) {
            s.current_save = Some(r.save.clone());
        }
        s.live_saves.insert(key.to_string(), r.clone());
    });
    let mut kept = UNNOTED.lock().unwrap();
    match noted {
        Ok(()) => kept.remove(key),
        Err(_) => kept.insert(key.to_string(), r),
    };
}

/// What a build's folder holds, when it couldn't be written down yet.
static UNNOTED: Lazy<Mutex<HashMap<String, LiveSave>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Which save a build's folder holds.
fn held_in(st: &HubState, key: &str) -> Option<LiveSave> {
    UNNOTED.lock().unwrap().get(key).or_else(|| st.live_saves.get(key)).cloned()
}

/// When Stellar starts: progress from a session it didn't see the end of (the PC crashed) goes into its save.
pub fn settle(app: &AppHandle) {
    let _g = SAVES_LOCK.lock().unwrap();
    migrate(app);
    if hub_running() {
        return;
    }
    // Still being played from before Stellar closed: its progress comes in once the game does.
    if play_process_alive(&play_dirs(app)) {
        let app = app.clone();
        std::thread::spawn(move || {
            while !hub_running() && play_process_alive(&play_dirs(&app)) {
                std::thread::sleep(Duration::from_secs(5));
            }
            settle(&app);
        });
        return;
    }
    let st = load_state(app);
    let store = store(app);
    let mut any = false;
    for p in sync_projects(&st) {
        let Some(live) = live_folder(app, &st, &p) else { continue };
        let key = norm(&live);
        let rec = st.live_saves.get(&key);
        let played = st.installed.get(&p.id).is_some_and(|i| i.last_played.is_some());
        // With no note of what the folder holds, only a first session that never ended is taken in here.
        if rec.is_none() && !(played && store.list().is_empty()) {
            continue;
        }
        match capture(&store, &live, rec, &new_save_name(&store, &p), &p.id, st.settings.auto_backup) {
            Ok((Some(r), taken)) if rec != Some(&r) => {
                any = true;
                log::info!("took in what {} left in its save folder ({taken:?})", p.id);
                note_held(app, &store, &key, r);
            }
            Ok(_) => {}
            Err(e) => log::warn!("couldn't take in what {} left in its save folder: {e}", p.id),
        }
    }
    if any {
        changed(app);
    }
}

/// After a session where only another folder changed: remember it for the build and keep its progress as a save.
fn learn_save_folder(app: &AppHandle, store: &Store, p: &Project, untouched: bool) -> Option<PathBuf> {
    let watched = WATCHED.lock().unwrap().remove(&p.id)?;
    if !untouched {
        return None;
    }
    let (root, folder) = watched
        .into_iter()
        .filter(|(_, f, before)| {
            let now = stamp(f);
            !now.is_empty() && &now != before
        })
        .max_by_key(|(_, f, _)| newest_mtime(f))
        .map(|(r, f, _)| (r, f))?;
    log::info!("{} saved in {} instead of the folder Stellar filled", p.id, folder.display());
    let name = format!("{} progress", p.name);
    let key = norm(&folder);
    let taken = capture(store, &folder, held_in(&load_state(app), &key).as_ref(), &name, &p.id, true);
    let _ = update_state(app, |s| {
        if let Some(i) = s.installed.get_mut(&p.id) {
            i.saves_dir = Some(root.to_string_lossy().into_owned());
            i.saves_at = Some(folder.to_string_lossy().into_owned());
        }
        log_history(s, &p.id, "setup", format!("Found where {} keeps its saves, your chosen save goes there from now on", p.name));
    });
    if let Ok((Some(r), _)) = taken {
        let _ = store.mark_played(&r.save, &p.id);
        note_held(app, store, &key, r);
    }
    Some(folder)
}

/// After a build closes: its progress goes back into the save it played.
pub fn after_play(app: &AppHandle, p: &Project) {
    let _g = SAVES_LOCK.lock().unwrap();
    migrate(app);
    let st = load_state(app);
    let Some(live) = live_folder(app, &st, p) else { return };
    let key = norm(&live);
    let store = store(app);
    let kept = KEPT.lock().unwrap().remove(&p.id);
    let result = capture(&store, &live, held_in(&st, &key).as_ref(), &new_save_name(&store, p), &p.id, st.settings.auto_backup && !kept);
    let untouched = !kept && matches!(result, Ok((_, Taken::Same)));
    learn_save_folder(app, &store, p, untouched);
    match result {
        Ok((Some(r), _)) => {
            let _ = store.mark_played(&r.save, &p.id);
            note_held(app, &store, &key, r);
        }
        Ok((None, _)) => {}
        Err(e) => log::warn!("couldn't keep the progress of {}: {e}", p.id),
    }
}

/// Before a build's folder is removed: progress kept inside it goes into its save first.
pub fn before_uninstall(app: &AppHandle, st: &HubState, p: &Project, dir: &Path) -> AppResult<()> {
    let _g = SAVES_LOCK.lock().unwrap();
    migrate(app);
    let Some(live) = live_folder(app, st, p).filter(|l| within(l, dir)) else { return Ok(()) };
    let key = norm(&live);
    let store = store(app);
    capture(&store, &live, st.live_saves.get(&key), &format!("{} save", p.name), &p.id, true)?;
    update_state(app, |s| {
        s.live_saves.remove(&key);
    })?;
    Ok(())
}

// ------------------------------------------------------------------ from before saves were kept this way

/// Each build's save folder and what it holds.
fn held_by_builds(st: &HubState) -> Vec<(PathBuf, LiveSave)> {
    st.live_saves.iter().map(|(dir, l)| (PathBuf::from(dir), l.clone())).collect()
}

/// Says what happened to a save a crash damaged.
fn tell(app: &AppHandle, m: &SaveMeta) {
    let (title, body) = if m.broken {
        (format!("“{}” is damaged", m.name), "Open Saves in the GTA VI hub to see what can be brought back")
    } else {
        (format!("“{}” is repaired", m.name), "It was damaged, most likely by a crash, and Stellar brought it back")
    };
    crate::notifications::notify(app, "launch", &title, body, Some("/gta6/saves"));
}

/// First run: each build's save folder becomes a save and old "Saved progress" copies become saves or versions.
fn migrate(app: &AppHandle) {
    let store = store(app);
    let st = load_state(app);
    for e in std::fs::read_dir(&store.root).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(".trash-")) {
        let _ = std::fs::remove_dir_all(e.path());
    }
    for m in store.heal(&held_by_builds(&st)) {
        tell(app, &m);
    }
    let marker = store.root.join(".from-backups");
    // Builds already know which save they hold, so the move was made even if a crash took the note of it.
    if marker.exists() || !st.live_saves.is_empty() {
        return;
    }
    let projects = sync_projects(&st);
    let old = hub_dir(app).join("save-backups");
    match migrate_into(&store, &st, &projects, &old, |p| live_folder(app, &st, p)) {
        Ok((live, current)) => {
            let _ = update_state(app, |s| {
                for (k, v) in live {
                    s.live_saves.entry(k).or_insert(v);
                }
                if s.current_save.is_none() {
                    s.current_save = current;
                }
            });
            let _ = std::fs::create_dir_all(&store.root);
            let _ = crate::safe::replace(&marker, now_ms().to_string());
        }
        Err(e) => log::warn!("saves weren't moved to the new layout yet: {e}"),
    }
}

fn reason_of(label: &str) -> &'static str {
    match label {
        "After playing" => "played",
        "Before copying saves in" => "copy",
        "Before restore" => "restore",
        "Before uninstall" => "uninstall",
        l if l.starts_with("Before ") => "kept",
        _ => "",
    }
}

/// A save from one of the old copies; one that can't be read stays where it is and doesn't hold up the others.
fn from_old_zip(store: &Store, name: &str, origin: &str, path: &Path) -> Option<SaveMeta> {
    store.create_from_zip(name, origin, path).inspect_err(|e| log::warn!("left {} where it was: {e}", path.display())).ok()
}

type OldCopy = (String, i64, String, PathBuf);

pub(crate) fn migrate_into(store: &Store, st: &HubState, projects: &[Project], old: &Path, live_of: impl Fn(&Project) -> Option<PathBuf>) -> AppResult<(BTreeMap<String, LiveSave>, Option<String>)> {
    std::fs::create_dir_all(&store.root)?;
    let mut by_hash: HashMap<String, String> = HashMap::new();
    let mut by_build: HashMap<String, String> = HashMap::new();
    let mut live: BTreeMap<String, LiveSave> = BTreeMap::new();
    let mut newest: Option<(i64, String)> = None;
    for p in projects.iter().filter(|p| st.installed.contains_key(&p.id)) {
        let Some(dir) = live_of(p) else { continue };
        if files_of(&dir).is_empty() {
            continue;
        }
        let key = norm(&dir);
        let id = if let Some(r) = live.get(&key) {
            r.save.clone()
        } else {
            let h = content_hash(&dir);
            let id = match by_hash.get(&h) {
                Some(id) => id.clone(),
                None => {
                    let mut m = store.create(&format!("{} save", p.name), &p.id, Some(&dir))?;
                    m.played_with = Some(p.id.clone());
                    m.played_at = st.installed.get(&p.id).and_then(|i| i.last_played);
                    m.updated = newest_mtime(&dir).unwrap_or(m.updated);
                    store.put(&m)?;
                    by_hash.insert(h, m.id.clone());
                    m.id
                }
            };
            let rev = store.get(&id).map(|m| m.rev).unwrap_or(1);
            live.insert(key, LiveSave { save: id.clone(), stamp: stamp(&dir), rev });
            id
        };
        by_build.insert(p.id.clone(), id.clone());
        let when = st.installed.get(&p.id).and_then(|i| i.last_played).unwrap_or(0);
        if newest.as_ref().map(|(t, _)| when > *t).unwrap_or(true) {
            newest = Some((when, id));
        }
    }
    // The old copies: <project>~<title>~<ms>~<label>.zip.
    let mut zips: Vec<OldCopy> = std::fs::read_dir(old)
        .map(|r| {
            r.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let stem = name.strip_suffix(".zip")?.to_string();
                    let mut parts = stem.splitn(4, '~');
                    let project = parts.next()?.to_string();
                    let _title = parts.next();
                    let ms: i64 = parts.next().and_then(|t| t.parse().ok()).unwrap_or(0);
                    let label = parts.next().unwrap_or("").to_string();
                    Some((project, ms, label, e.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    zips.sort_by_key(|z| std::cmp::Reverse(z.1));
    let is_build = |id: &str| projects.iter().any(|p| p.id == id);
    // A build's own copies go with its save; with no save, the newest becomes it and the rest its versions.
    for (project, ms, label, path) in zips.iter().filter(|z| is_build(&z.0) && !reason_of(&z.2).is_empty()) {
        let Some(id) = by_build.get(project).cloned() else {
            let name = projects.iter().find(|p| &p.id == project).map(|p| format!("{} save", p.name)).unwrap_or_else(|| "Earlier save".into());
            let Some(mut m) = from_old_zip(store, &name, project, path) else { continue };
            m.created = *ms;
            m.updated = *ms;
            m.played_with = Some(project.clone());
            store.put(&m)?;
            by_build.insert(project.clone(), m.id.clone());
            if newest.is_none() {
                newest = Some((*ms, m.id.clone()));
            }
            let dir = store.history_dir(&m.id);
            std::fs::create_dir_all(&dir)?;
            if let Err(e) = std::fs::rename(path, dir.join(format!("{ms}~{ms}~start.zip"))) {
                log::warn!("left {} where it was: {e}", path.display());
            }
            continue;
        };
        let dir = store.history_dir(&id);
        std::fs::create_dir_all(&dir)?;
        if let Err(e) = std::fs::rename(path, dir.join(format!("{ms}~{ms}~{}.zip", reason_of(label)))) {
            log::warn!("left {} where it was: {e}", path.display());
        }
    }
    // Everything else becomes a save of its own, its zip kept as its first version.
    for (project, ms, label, path) in zips.iter().filter(|z| z.3.exists()) {
        let origin = match project.as_str() {
            "americas" | "found" | "imported" => project.clone(),
            p if is_build(p) => p.to_string(),
            _ => "imported".into(),
        };
        let name = if label.trim().is_empty() { "Imported save".to_string() } else { label.clone() };
        let Some(mut m) = from_old_zip(store, &name, &origin, path) else { continue };
        m.created = *ms;
        m.updated = *ms;
        if origin == "americas" {
            m.source = Some(label.clone());
        }
        store.put(&m)?;
        let dir = store.history_dir(&m.id);
        std::fs::create_dir_all(&dir)?;
        if let Err(e) = std::fs::rename(path, dir.join(format!("{ms}~{ms}~start.zip"))) {
            log::warn!("left {} where it was: {e}", path.display());
        }
    }
    let _ = std::fs::remove_dir(old);
    // In use: the save of the build played last, else the newest save.
    let current = newest.map(|(_, id)| id).or_else(|| store.list().first().map(|m| m.id.clone()));
    Ok((live, current))
}

// ================================================================== what the Saves tab shows

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SaveView {
    pub id: String,
    pub name: String,
    pub created: i64,
    pub updated: i64,
    pub played_with: Option<String>,
    pub played_at: Option<i64>,
    pub origin: String,
    pub launcher: Option<String>,
    pub files: u64,
    pub bytes: u64,
    pub versions: usize,
    pub path: String,
    /// In a build that is running right now.
    pub playing: bool,
    /// "fine", "repaired" (until the player has seen it) or "damaged".
    pub health: &'static str,
    pub repair: Option<Repair>,
    pub story: Option<story::Story>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BuildSave {
    pub project: String,
    pub save: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SavesView {
    pub saves: Vec<SaveView>,
    pub current: Option<String>,
    pub dir: String,
    /// Which save each installed build's folder holds.
    pub builds: Vec<BuildSave>,
}

/// The saves held by builds that are running now: those can't be changed until the game closes.
fn playing_saves(app: &AppHandle, st: &HubState, projects: &[Project]) -> Vec<String> {
    let running: Vec<String> = RUNNING.lock().unwrap().keys().cloned().collect();
    projects
        .iter()
        .filter(|p| running.contains(&p.id))
        .filter_map(|p| live_folder(app, st, p))
        .filter_map(|l| st.live_saves.get(&norm(&l)).map(|r| r.save.clone()))
        .collect()
}

fn not_while_playing(app: &AppHandle, ids: &[&str]) -> AppResult<()> {
    let st = load_state(app);
    let playing = playing_saves(app, &st, &sync_projects(&st));
    if ids.iter().any(|id| playing.iter().any(|p| p == id)) {
        return Err(AppError::msg("That save is being played so close the game first"));
    }
    Ok(())
}

#[tauri::command]
pub async fn gta_saves(app: AppHandle) -> AppResult<SavesView> {
    let (cat, _) = catalog(&app).await;
    tauri::async_runtime::spawn_blocking(move || {
        let _g = SAVES_LOCK.lock().unwrap();
        migrate(&app);
        let st = load_state(&app);
        let store = store(&app);
        let playing = playing_saves(&app, &st, &cat.projects);
        let saves = store
            .list()
            .into_iter()
            .map(|m| {
                let files = store.files(&m.id);
                SaveView {
                    files: count_files(&files),
                    bytes: dir_size(&files),
                    versions: store.versions(&m.id).len(),
                    path: files.to_string_lossy().into_owned(),
                    playing: playing.contains(&m.id),
                    health: if m.broken { "damaged" } else if m.repair.is_some() { "repaired" } else { "fine" },
                    repair: m.repair,
                    story: story::of(&files),
                    id: m.id,
                    name: m.name,
                    created: m.created,
                    updated: m.updated,
                    played_with: m.played_with,
                    played_at: m.played_at,
                    origin: m.origin,
                    launcher: m.launcher,
                }
            })
            .collect::<Vec<_>>();
        let current = st.current_save.clone().filter(|c| saves.iter().any(|s| &s.id == c));
        let builds = cat
            .projects
            .iter()
            .filter(|p| st.installed.contains_key(&p.id))
            .map(|p| BuildSave { project: p.id.clone(), save: live_folder(&app, &st, p).and_then(|l| st.live_saves.get(&norm(&l)).map(|r| r.save.clone())) })
            .collect();
        Ok(SavesView { saves, current, dir: store.root.to_string_lossy().into_owned(), builds })
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?
}

/// Runs a change to the saves away from the window's thread, one at a time.
async fn with_store<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle, &Store) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _g = SAVES_LOCK.lock().unwrap();
        migrate(&app);
        let s = store(&app);
        f(&app, &s)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?
}

fn changed(app: &AppHandle) {
    let _ = app.emit(EV_CHANGED, "saves");
}

/// The save Play uses from now on, with any build.
#[tauri::command]
pub async fn gta_save_use(app: AppHandle, id: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        let m = s.need(&id)?;
        update_state(app, |st| st.current_save = Some(m.id.clone()))?;
        changed(app);
        Ok(())
    })
    .await
}

/// A new, empty save: a new game from the start.
#[tauri::command]
pub async fn gta_save_new(app: AppHandle, name: String, use_it: bool) -> AppResult<String> {
    with_store(&app, move |app, s| {
        let m = s.create(if name.trim().is_empty() { "New game" } else { &name }, "new", None)?;
        if use_it {
            update_state(app, |st| st.current_save = Some(m.id.clone()))?;
        }
        changed(app);
        Ok(m.id)
    })
    .await
}

#[tauri::command]
pub async fn gta_save_rename(app: AppHandle, id: String, name: String) -> AppResult<()> {
    with_store(&app, move |_, s| s.rename(&id, &name).map(|_| ())).await
}

/// A copy of a save, such as a backup before another save is used or copied in.
#[tauri::command]
pub async fn gta_save_duplicate(app: AppHandle, id: String, name: Option<String>) -> AppResult<String> {
    with_store(&app, move |app, s| {
        let m = s.duplicate(&id, name.as_deref())?;
        changed(app);
        Ok(m.id)
    })
    .await
}

/// Puts one save's progress into another. What the other had is kept as an earlier version.
#[tauri::command]
pub async fn gta_save_copy_into(app: AppHandle, from: String, to: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        if from == to {
            return Err(AppError::msg("Pick another save to copy into"));
        }
        not_while_playing(app, &[&to])?;
        let src = s.need(&from)?;
        let keep = load_state(app).settings.backup_before_restore;
        s.set_files(&to, &s.files(&src.id), "copy", keep)?;
        Ok(())
    })
    .await
}

/// Deletes a save; if it was in use, the most recently played one is used, else a new game.
#[tauri::command]
pub async fn gta_save_delete(app: AppHandle, id: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        not_while_playing(app, &[&id])?;
        s.delete(&id)?;
        if load_state(app).current_save.as_deref() == Some(id.as_str()) {
            let next = s.list().first().map(|m| m.id.clone());
            update_state(app, |st| st.current_save = next)?;
        }
        changed(app);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn gta_save_versions(app: AppHandle, id: String) -> AppResult<Vec<SaveVersion>> {
    with_store(&app, move |_, s| Ok(s.versions(&id))).await
}

#[tauri::command]
pub async fn gta_save_restore_version(app: AppHandle, id: String, file: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        not_while_playing(app, &[&id])?;
        let keep = load_state(app).settings.backup_before_restore;
        s.restore(&id, &file, keep).map(|_| ())
    })
    .await
}

/// A full look at one save: its files, every earlier version and the copy in the game's folder.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SaveHealth {
    pub files: usize,
    pub damaged: usize,
    pub versions: usize,
    /// The versions that can't be brought back, by file.
    pub bad_versions: Vec<String>,
    /// The build whose folder holds it, and whether that copy is "same", "newer", "damaged" or "behind".
    pub game: Option<(String, &'static str)>,
    /// Where damaged files were set aside.
    pub aside: Option<String>,
}

fn examine(s: &Store, id: &str, held: &[(String, PathBuf, LiveSave)]) -> SaveHealth {
    let files = s.files(id);
    let tmp = s.dir(id).join(".restore");
    let versions = s.versions(id);
    let comes_back = |v: &SaveVersion| {
        let _ = std::fs::remove_dir_all(&tmp);
        v.ok && unzip_save(Path::new(&v.file), &tmp).is_ok() && (damage(&tmp).is_empty() || mend(&tmp))
    };
    let bad_versions = versions.iter().filter(|v| !comes_back(v)).map(|v| v.file.clone()).collect();
    let _ = std::fs::remove_dir_all(&tmp);
    let rev = s.get(id).map(|m| m.rev).unwrap_or(0);
    let game = held.iter().filter(|(_, d, l)| l.save == id && !files_of(d).is_empty()).max_by_key(|(_, _, l)| l.rev).map(|(p, d, l)| {
        let is = if !damage(d).is_empty() {
            "damaged"
        } else if same_files(d, &files) {
            "same"
        } else if l.rev < rev {
            "behind"
        } else {
            "newer"
        };
        (p.clone(), is)
    });
    let aside = s.damaged_copies(id).first().map(|(_, p)| p.to_string_lossy().into_owned());
    SaveHealth { files: files_of(&files).len(), damaged: damage(&files).len(), versions: versions.len(), bad_versions, game, aside }
}

#[tauri::command]
pub async fn gta_save_health(app: AppHandle, id: String) -> AppResult<SaveHealth> {
    with_store(&app, move |app, s| {
        s.need(&id)?;
        let st = load_state(app);
        let held: Vec<(String, PathBuf, LiveSave)> = sync_projects(&st)
            .iter()
            .filter_map(|p| {
                let l = live_folder(app, &st, p)?;
                st.live_saves.get(&norm(&l)).map(|r| (p.id.clone(), l, r.clone()))
            })
            .collect();
        Ok(examine(s, &id, &held))
    })
    .await
}

/// Tries again to bring a damaged save back from any good copy of it on this PC.
#[tauri::command]
pub async fn gta_save_repair(app: AppHandle, id: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        not_while_playing(app, &[&id])?;
        s.need(&id)?;
        s.heal_one(&id, &held_by_builds(&load_state(app)), true);
        changed(app);
        if s.need(&id)?.broken {
            return Err(AppError::msg("No good copy of it is left on this PC"));
        }
        Ok(())
    })
    .await
}

/// The player has seen a repair, or keeps a damaged save as it is.
#[tauri::command]
pub async fn gta_save_seen(app: AppHandle, id: String) -> AppResult<()> {
    with_store(&app, move |app, s| {
        s.seen(&id)?;
        changed(app);
        Ok(())
    })
    .await
}

/// A save from a zip, such as one shared by a friend.
#[tauri::command]
pub async fn gta_save_import(app: AppHandle, zip_path: String, name: String) -> AppResult<String> {
    with_store(&app, move |app, s| {
        let src = Path::new(&zip_path);
        if !zip_path.to_lowercase().ends_with(".zip") || !src.is_file() {
            return Err(AppError::msg("Choose a .zip file"));
        }
        zip::ZipArchive::new(std::fs::File::open(src)?).map_err(|_| AppError::msg("That file isn't a valid zip"))?;
        let name = if name.trim().is_empty() { src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported save".into()) } else { name };
        let m = s.create_from_zip(&name, "imported", src)?;
        // A first save is the one to play.
        if load_state(app).current_save.is_none_or(|c| s.get(&c).is_none()) {
            update_state(app, |st| st.current_save = Some(m.id.clone()))?;
        }
        Ok(m.id)
    })
    .await
}

#[tauri::command]
pub async fn gta_save_export(app: AppHandle, id: String, dest: String) -> AppResult<()> {
    with_store(&app, move |_, s| {
        s.need(&id)?;
        // Made beside it first, so a file that was there before is only replaced by a whole one.
        let tmp = PathBuf::from(format!("{dest}.stellar-tmp"));
        let done = zip_folder(&s.files(&id), &tmp).and_then(|_| Ok(std::fs::rename(&tmp, &dest)?));
        if done.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        done
    })
    .await
}

// ------------------------------------------------------------------ saves shared by American's Launcher

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CommunitySave {
    pub name: String,
    pub label: String,
    /// A save made from it already.
    pub added: bool,
}

#[tauri::command]
pub async fn gta_community_saves(app: AppHandle) -> AppResult<Vec<CommunitySave>> {
    let names = community_index(&app).await?;
    let mine = with_store(&app, |_, s| Ok(s.list())).await?;
    Ok(names
        .into_iter()
        .map(|n| {
            let label = save_label(&n);
            let added = mine.iter().any(|m| m.origin == "americas" && m.source.as_deref().map(|x| x == n || x == label || x == sanitize(&label)).unwrap_or(false));
            CommunitySave { name: n, label, added }
        })
        .collect())
}

/// Downloads one of American's Launcher's saves as a save; the download is kept so it isn't fetched twice.
#[tauri::command]
pub async fn gta_community_save_get(app: AppHandle, name: String) -> AppResult<String> {
    if !community_index(&app).await?.contains(&name) {
        return Err(AppError::msg("That save isn't in American's Launcher's list"));
    }
    let dir = store(&app).root.join(".downloads");
    std::fs::create_dir_all(&dir)?;
    let zip_path = dir.join(format!("{}.zip", sanitize(&name)));
    if !opens(&zip_path) {
        let url = format!("{AMERICAS_SAVES}{}", name.bytes().map(|c| if c.is_ascii_alphanumeric() || b"-._~".contains(&c) { (c as char).to_string() } else { format!("%{c:02X}") }).collect::<String>());
        let tmp = dir.join(format!("{}.part", sanitize(&name)));
        let cancel = AtomicBool::new(false);
        download(&app, &format!("save:{name}"), &url, &tmp, 0, &cancel).await?;
        zip::ZipArchive::new(std::fs::File::open(&tmp)?).map_err(|_| {
            let _ = std::fs::remove_file(&tmp);
            AppError::msg("The download wasn't a valid save")
        })?;
        std::fs::rename(&tmp, &zip_path)?;
    }
    let label = save_label(&name);
    with_store(&app, move |app, s| {
        let mut m = s.create_from_zip(&label, "americas", &zip_path)?;
        m.source = Some(name.clone());
        s.put(&m)?;
        changed(app);
        Ok(m.id)
    })
    .await
}

// ------------------------------------------------------------------ saves found elsewhere on this PC

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FoundSave {
    /// The build these saves belong to, as far as the folder tells.
    pub label: String,
    /// The launcher they're from by its id ("americas", "vilauncher"), or "pc" for a build's own folder.
    pub source: String,
    /// That launcher's name, empty for a build's own folder.
    pub from: String,
    pub path: String,
    pub files: u64,
    pub bytes: u64,
    pub modified: Option<i64>,
    pub zip: bool,
    /// The save Stellar made from these, if there is one.
    pub save: Option<String>,
    pub save_name: Option<String>,
    /// They have progress that save doesn't have yet.
    pub newer: bool,
    /// That save was played in Stellar since they were brought in.
    pub played_since: bool,
}

/// Finds the save made from each save found on this PC, known by the name given ("<label> saves") if older.
fn link_found(s: &Store, found: &mut [FoundSave]) {
    let saves = s.list();
    for f in found.iter_mut() {
        let name = format!("{} saves", f.label);
        let made = saves.iter().find(|m| m.from_path.as_deref().is_some_and(|p| p.eq_ignore_ascii_case(&f.path))).or_else(|| {
            let mut named = saves.iter().filter(|m| m.origin == "found" && m.from_path.is_none() && m.name.eq_ignore_ascii_case(&name));
            match (named.next(), named.next()) {
                (Some(m), None) => Some(m),
                _ => None,
            }
        });
        // The very same progress under another name is there already.
        let twin = saves.iter().find(|m| !f.zip && same_files(Path::new(&f.path), &s.files(&m.id)));
        let made = made.or(twin);
        let Some(m) = made else { continue };
        let since = m.from_at.unwrap_or(m.created);
        // A couple of seconds of slack: copying can leave times a moment apart.
        f.newer = twin.is_none() && f.modified.is_some_and(|t| t > since + 2000);
        f.played_since = m.played_at.is_some_and(|t| t > since);
        f.save = Some(m.id.clone());
        f.save_name = Some(m.name.clone());
    }
}

/// Saves on this PC that no build in Stellar plays from: those of other launchers first, then a build's own.
fn found_saves(app: &AppHandle, projects: &[Project]) -> Vec<FoundSave> {
    let st = load_state(app);
    let ours: std::collections::HashSet<String> = projects.iter().filter(|p| st.installed.contains_key(&p.id)).flat_map(|p| save_slots(app, &st, p)).map(|s| norm(Path::new(&s.path))).collect();
    let home = launchers::Home::here();
    let theirs = launchers::all(&home, projects).into_iter().flat_map(|l| l.saves.into_iter().map(move |s| (l.id, l.name, s)));
    let alone = launchers::by_themselves(&home).into_iter().map(|s| ("pc", "", s));
    let mut out: Vec<FoundSave> = vec![];
    for (source, from, s) in theirs.chain(alone) {
        if ours.contains(&norm(&s.path)) || out.iter().any(|f| norm(Path::new(&f.path)) == norm(&s.path)) {
            continue;
        }
        out.push(FoundSave { label: s.label, source: source.into(), from: from.into(), files: count_files(&s.path), bytes: dir_size(&s.path), modified: newest_mtime(&s.path), path: s.path.to_string_lossy().into_owned(), zip: s.zip, save: None, save_name: None, newer: false, played_since: false });
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.modified));
    out
}

/// Makes a save of one found elsewhere. The original stays as it is.
fn add_found(s: &Store, f: &FoundSave) -> AppResult<SaveMeta> {
    let name = if f.zip { f.label.clone() } else { format!("{} saves", f.label) };
    let mut m = if f.zip { s.create_from_zip(&name, "found", Path::new(&f.path))? } else { s.create(&name, "found", Some(Path::new(&f.path)))? };
    m.from_path = Some(f.path.clone());
    m.from_at = f.modified.or(Some(now_ms()));
    m.launcher = (f.source != "pc").then(|| f.source.clone());
    s.put(&m)?;
    Ok(m)
}

/// Adds a launcher's saves Stellar doesn't have, using the newest if there was none. Returns how many worked and failed.
pub(super) async fn bring_over(app: &AppHandle, launcher: &str, projects: Vec<Project>) -> AppResult<(usize, usize)> {
    let launcher = launcher.to_string();
    with_store(app, move |app, s| {
        let mut list = found_saves(app, &projects);
        link_found(s, &mut list);
        let none_yet = load_state(app).current_save.is_none_or(|c| s.get(&c).is_none());
        let (mut added, mut failed): (Vec<SaveMeta>, usize) = (vec![], 0);
        for f in list.iter().filter(|f| f.source == launcher && f.save.is_none()) {
            // The same progress kept twice, such as in two launchers, comes over once.
            if !f.zip && s.list().iter().any(|m| same_files(Path::new(&f.path), &s.files(&m.id))) {
                continue;
            }
            match add_found(s, f) {
                Ok(m) => added.push(m),
                Err(e) => {
                    failed += 1;
                    log::warn!("couldn't bring over {}: {e}", f.path);
                }
            }
        }
        // The list is newest first.
        if let Some(m) = added.first().filter(|_| none_yet) {
            update_state(app, |st| st.current_save = Some(m.id.clone()))?;
        }
        changed(app);
        Ok((added.len(), failed))
    })
    .await
}

#[tauri::command]
pub async fn gta_found_saves(app: AppHandle) -> AppResult<Vec<FoundSave>> {
    let (cat, _) = catalog(&app).await;
    with_store(&app, move |app, s| {
        let mut list = found_saves(app, &cat.projects);
        link_found(s, &mut list);
        Ok(list)
    })
    .await
}

/// Makes a save of saves found elsewhere on this PC. The originals stay as they are.
#[tauri::command]
pub async fn gta_found_save_import(app: AppHandle, path: String) -> AppResult<String> {
    let (cat, _) = catalog(&app).await;
    with_store(&app, move |app, s| {
        let f = found_saves(app, &cat.projects).into_iter().find(|f| f.path.eq_ignore_ascii_case(&path)).ok_or_else(|| AppError::msg("Those saves aren't there any more"))?;
        let m = add_found(s, &f)?;
        changed(app);
        Ok(m.id)
    })
    .await
}

/// Brings newer progress from saves found on this PC into their save, keeping the old one as a version first.
#[tauri::command]
pub async fn gta_found_save_update(app: AppHandle, path: String) -> AppResult<String> {
    let (cat, _) = catalog(&app).await;
    with_store(&app, move |app, s| {
        let mut list = found_saves(app, &cat.projects);
        link_found(s, &mut list);
        let f = list.into_iter().find(|f| f.path.eq_ignore_ascii_case(&path)).ok_or_else(|| AppError::msg("Those saves aren't there any more"))?;
        let id = f.save.clone().ok_or_else(|| AppError::msg("Those saves aren't a save in Stellar yet"))?;
        not_while_playing(app, &[id.as_str()])?;
        update_from(s, &id, &f)?;
        changed(app);
        Ok(id)
    })
    .await
}

fn update_from(s: &Store, id: &str, f: &FoundSave) -> AppResult<SaveMeta> {
    if f.zip {
        let tmp = s.root.join(format!(".unzip-{}", now_ms()));
        let _ = std::fs::remove_dir_all(&tmp);
        let res = unzip_save(Path::new(&f.path), &tmp).and_then(|_| s.set_files(id, &tmp, "update", true));
        let _ = std::fs::remove_dir_all(&tmp);
        res?;
    } else {
        s.set_files(id, Path::new(&f.path), "update", true)?;
    }
    let mut m = s.need(id)?;
    m.from_path = Some(f.path.clone());
    m.from_at = f.modified.or(Some(now_ms()));
    s.put(&m)?;
    Ok(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-saves-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(dir: &Path, files: &[(&str, &str)]) {
        for (f, text) in files {
            let p = dir.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
    }

    fn read(dir: &Path, f: &str) -> Option<String> {
        std::fs::read_to_string(dir.join(f)).ok()
    }

    /// A tester's PC crashed after a session: his save vanished from the list and Play started a new game over it.
    #[test]
    fn a_crash_never_hides_a_save_or_wipes_the_builds_copy() {
        let d = tmp("crash");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        put(&live, &[("0009/SARC0000", "evening")]);
        let a = s.create("My save", "vodka", Some(&live)).unwrap();
        s.set_files(&a.id, &live, "played", true).unwrap();
        put(&live, &[("0009/SARC0000", "midnight")]);
        let a = s.set_files(&a.id, &live, "played", true).unwrap();
        let rec = LiveSave { save: a.id.clone(), stamp: stamp(&live), rev: a.rev };
        let info = s.dir(&a.id).join("save.json");

        // Only the info file blank: the copy from before is used.
        std::fs::write(&info, [0u8; 300]).unwrap();
        assert_eq!(s.list().len(), 1);
        assert_eq!(s.get(&a.id).unwrap().name, "My save");

        // Both gone, as on his PC: the save comes back with its newest progress.
        std::fs::write(s.dir(&a.id).join(PREV_META), [0u8; 300]).unwrap();
        assert!(s.list().is_empty());
        // Even unhealed, Play keeps what the build's folder holds instead of starting over it.
        let (_, cur) = prepare(&s, &live, Some(&rec), Some(&a.id), "My save", "vodka", true).unwrap();
        assert_eq!(read(&live, "0009/SARC0000").as_deref(), Some("midnight"));
        assert_eq!(read(&s.files(&cur.unwrap()), "0009/SARC0000").as_deref(), Some("midnight"));
        let back = s.heal(&[]);
        assert_eq!((back.len(), back[0].id.as_str(), back[0].name.as_str()), (1, a.id.as_str(), "Recovered save"));
        assert_eq!(read(&s.files(&a.id), "0009/SARC0000").as_deref(), Some("midnight"));
        assert!(s.heal(&[]).is_empty(), "nothing left to bring back");
        // A new game that's still empty, and one deleted, are left alone.
        let n = s.create("New game", "new", None).unwrap();
        s.delete(&a.id).unwrap();
        assert!(s.heal(&[]).is_empty() && s.get(&n.id).is_some() && s.get(&a.id).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// What was really left on that PC: the info and every small file blank, the big ones fine.
    #[test]
    fn a_save_with_some_files_blank_comes_back_whole() {
        let d = tmp("blank");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        let progress = |when: &str| put(&live, &[("SARC0015/v42/0", when), ("SARC0015/v42/1", "about"), ("SARC0015/v42/blobs", "2"), ("SARC0015/v42/manifest", "0,1")]);
        progress("evening");
        let a = s.create("My save", "vodka", Some(&live)).unwrap();
        progress("midnight");
        s.set_files(&a.id, &live, "played", true).unwrap();
        // The newest version was being written in that same moment, so it's cut short.
        s.snapshot(&a.id, "played").unwrap();
        let cut = s.versions(&a.id)[0].file.clone();
        let half = std::fs::metadata(&cut).unwrap().len() / 2;
        std::fs::OpenOptions::new().write(true).open(&cut).unwrap().set_len(half).unwrap();
        let crash = || {
            for f in ["1", "blobs", "manifest"] {
                let f = s.files(&a.id).join("SARC0015/v42").join(f);
                let n = std::fs::metadata(&f).unwrap().len() as usize;
                std::fs::write(&f, vec![0u8; n]).unwrap();
            }
            for f in ["save.json", PREV_META] {
                std::fs::write(s.dir(&a.id).join(f), [0u8; 246]).unwrap();
            }
        };

        // The build's own folder still has it all: nothing is lost.
        crash();
        assert_eq!(s.heal(&[(live.clone(), LiveSave { save: a.id.clone(), stamp: stamp(&live), rev: 2 })]).len(), 1);
        assert_eq!(s.get(&a.id).unwrap().repair.unwrap().how, "game");
        assert_eq!(read(&s.files(&a.id), "SARC0015/v42/0").as_deref(), Some("midnight"));
        assert_eq!(read(&s.files(&a.id), "SARC0015/v42/manifest").as_deref(), Some("0,1"));

        // Nothing but the versions left: the newest one that's whole, with the damaged files kept beside it.
        crash();
        assert_eq!(s.heal(&[(live.clone(), LiveSave { save: "another".into(), ..Default::default() })]).len(), 1);
        assert_eq!(s.get(&a.id).unwrap().repair.unwrap().how, "version");
        assert_eq!(read(&s.files(&a.id), "SARC0015/v42/0").as_deref(), Some("evening"));
        assert!(whole(&s.files(&a.id)));
        let aside: Vec<PathBuf> = std::fs::read_dir(s.dir(&a.id)).unwrap().flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().contains("files.damaged-")).collect();
        assert!(aside.iter().any(|p| read(p, "SARC0015/v42/0").as_deref() == Some("midnight")));

        // A healthy save of another build that simply has one blank file is never touched.
        let b = s.create("Other", "new", Some(&live)).unwrap();
        std::fs::write(s.files(&b.id).join("SARC0015/notes"), [0u8; 4]).unwrap();
        assert!(s.heal(&[]).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    use crate::gta::savefix::tests::{blank, slot};

    fn data(dir: &Path, name: &str, v: u32) -> Vec<u8> {
        std::fs::read(dir.join(format!("u/0/{name}~0123456789abcdef/v{v}/0"))).unwrap_or_default()
    }

    fn has(dir: &Path, text: &str) -> bool {
        files_of(dir).iter().any(|f| std::fs::read(f).is_ok_and(|b| b.ends_with(text.as_bytes())))
    }

    /// The power goes at every point of replacing a folder: it always ends up whole, with the old contents or the new.
    #[test]
    fn a_power_cut_at_any_step_of_a_swap_leaves_a_whole_folder() {
        let d = tmp("swap");
        let dest = d.join("files");
        let (new, old) = (beside_dir(&dest, "new"), beside_dir(&dest, "old"));
        type Step<'a> = (&'a str, &'a dyn Fn(), &'a str);
        let half = || {
            slot(&dest, "SARC0000", 1, "before");
            let v = slot(&new, "SARC0000", 1, "after");
            std::fs::remove_file(v.join("manifest")).unwrap();
            blank(&v.join("0"));
        };
        let between = || {
            slot(&old, "SARC0000", 1, "before");
            slot(&new, "SARC0000", 1, "after");
        };
        let torn = || {
            slot(&old, "SARC0000", 1, "before");
            blank(&slot(&new, "SARC0000", 1, "after").join("0"));
        };
        let only_old = || {
            slot(&old, "SARC0000", 1, "before");
        };
        let tidying = || {
            slot(&dest, "SARC0000", 1, "after");
            slot(&old, "SARC0000", 1, "before");
        };
        let steps: [Step; 5] = [("while copying", &half, "before"), ("between the renames", &between, "after"), ("with a torn copy", &torn, "before"), ("with the copy gone", &only_old, "before"), ("while tidying up", &tidying, "after")];
        for (when, make, want) in steps {
            let _ = std::fs::remove_dir_all(&d);
            make();
            recover_dir(&dest);
            assert!(whole(&dest) && has(&dest, want), "{when}");
            // And the next change works as if nothing had happened.
            let next = d.join("next");
            slot(&next, "SARC0000", 2, "next");
            replace_dir(&dest, Some(&next)).unwrap();
            assert!(whole(&dest) && has(&dest, "next") && !new.exists() && !old.exists(), "{when}");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The power goes after files moved but before Stellar noted it: no save gets another one's progress or a twin.
    #[test]
    fn a_power_cut_before_the_note_never_mixes_saves_up() {
        let d = tmp("note");
        let s = Store::at(d.join("saves"));
        let (live, b_src) = (d.join("live"), d.join("b"));
        slot(&live, "SARC0000", 1, "story");
        slot(&b_src, "SARC0000", 1, "second run");
        let (rec, cur) = prepare(&s, &live, None, None, "My save", "vodka", true).unwrap();
        let a = cur.unwrap();
        let b = s.create("Second run", "new", Some(&b_src)).unwrap().id;
        // Switching to the second save: its files are in the build's folder, the note still says the first.
        fill(&s, &live, Some(&b)).unwrap();
        let (now, cur) = prepare(&s, &live, rec.as_ref(), Some(&b), "x", "vodka", true).unwrap();
        assert_eq!((cur.as_deref(), now.as_ref().unwrap().save.as_str(), s.list().len()), (Some(b.as_str()), b.as_str(), 2));
        assert!(has(&s.files(&a), "story") && has(&s.files(&b), "second run") && has(&live, "second run"));
        // Progress stored at the end of a session, the note still from before it.
        slot(&live, "SARC0000", 1, "second run, later");
        capture(&s, &live, now.as_ref(), "x", "vodka", true).unwrap();
        let (again, taken) = capture(&s, &live, now.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!((taken, again.unwrap().save, s.list().len()), (Taken::Same, b.clone(), 2));
        assert!(has(&s.files(&b), "second run, later"));
        // With the note lost altogether and no save chosen, what the folder holds is still the save to play.
        let (_, cur) = prepare(&s, &live, None, None, "x", "vodka", true).unwrap();
        assert_eq!((cur, s.list().len()), (Some(b), 2));
        assert!(has(&live, "second run, later"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The power goes while playing: the newest progress is kept, and damage in the game's folder never reaches a good save.
    #[test]
    fn a_power_cut_while_playing_keeps_the_newest_good_progress() {
        let d = tmp("playing");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        slot(&live, "SARC0000", 1, "mission 1");
        let (rec, cur) = prepare(&s, &live, None, None, "My save", "vodka", true).unwrap();
        let id = cur.unwrap();
        // The game saved twice more and the PC died: Stellar takes it in when it starts.
        slot(&live, "SARC0000", 1, "mission 3");
        let (rec, taken) = capture(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!(taken, Taken::Stored);
        assert!(has(&s.files(&id), "mission 3"));

        // Only the small files of the last save went blank: they're written back and nothing is lost.
        let v = slot(&live, "SARC0000", 1, "mission 4");
        ["1", "blobs", "manifest"].iter().for_each(|p| blank(&v.join(p)));
        let (rec, taken) = capture(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!(taken, Taken::Stored);
        assert!(has(&s.files(&id), "mission 4") && whole(&s.files(&id)));
        let (rec, cur) = prepare(&s, &live, rec.as_ref(), Some(&id), "x", "vodka", true).unwrap();
        assert!(cur.as_deref() == Some(id.as_str()) && whole(&live) && has(&live, "mission 4"));

        // The progress itself went blank: the good save stays, the player is told, and the folder is filled again.
        let v = slot(&live, "SARC0000", 1, "mission 5");
        blank(&v.join("0"));
        let (rec, taken) = capture(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!(taken, Taken::Same);
        assert_eq!(s.get(&id).unwrap().repair.unwrap().how, "kept");
        assert!(has(&s.files(&id), "mission 4") && whole(&s.files(&id)) && s.damaged_copies(&id).len() == 1);
        let (_, cur) = prepare(&s, &live, rec.as_ref(), Some(&id), "x", "vodka", true).unwrap();
        assert!(cur.as_deref() == Some(id.as_str()) && whole(&live) && has(&live, "mission 4"));
        assert_eq!(s.list().len(), 1);
        s.seen(&id).unwrap();
        assert!(s.get(&id).unwrap().repair.is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Hours played while Stellar was closed, then a crash in the middle of one autosave: the other slots are newer and stay.
    #[test]
    fn one_damaged_slot_never_takes_the_others_with_it() {
        let d = tmp("slots");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        slot(&live, "SARC0000", 1, "story 1");
        slot(&live, "SARC0015", 1, "autosave 1");
        let (rec, cur) = prepare(&s, &live, None, None, "My save", "vodka", true).unwrap();
        let id = cur.unwrap();
        slot(&live, "SARC0000", 1, "story 9");
        blank(&slot(&live, "SARC0015", 1, "autosave 9").join("0"));
        let (rec, taken) = capture(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!((taken, s.get(&id).unwrap().repair.unwrap().how.as_str()), (Taken::Stored, "part"));
        assert!(whole(&s.files(&id)) && has(&s.files(&id), "story 9") && has(&s.files(&id), "autosave 1"));
        prepare(&s, &live, rec.as_ref(), Some(&id), "x", "vodka", true).unwrap();
        assert!(whole(&live) && has(&live, "story 9"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A damaged slot the player keeps doesn't stop the next sessions, and new damage is still noticed.
    #[test]
    fn damage_kept_as_it_is_stays_accepted() {
        let d = tmp("accepted");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        slot(&live, "SARC0000", 1, "story 1");
        blank(&slot(&live, "SARC0007", 1, "old slot").join("0"));
        let id = s.create("My save", "vodka", Some(&live)).unwrap().id;
        assert!(s.heal(&[])[0].broken);
        s.seen(&id).unwrap();
        let rec = fill(&s, &live, Some(&id)).unwrap();
        slot(&live, "SARC0000", 1, "story 2");
        let (rec, taken) = checkpoint(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap().unwrap();
        assert_eq!(taken, Taken::Stored);
        assert!(s.heal(&[]).is_empty() && has(&s.files(&id), "story 2"));
        slot(&live, "SARC0000", 1, "story 3");
        let (_, taken) = capture(&s, &live, Some(&rec), "x", "vodka", false).unwrap();
        assert!(taken == Taken::Stored && s.heal(&[]).is_empty());
        std::fs::remove_dir_all(s.history_dir(&id)).unwrap();
        blank(&s.files(&id).join("u/0/SARC0000~0123456789abcdef/v1/0"));
        assert!(s.heal(&[])[0].broken);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn versions_survive_a_full_drive_a_wrong_clock_and_a_write_protected_file() {
        let d = tmp("odd");
        let s = Store::at(d.join("saves"));
        let src = d.join("src");
        put(&src, &[("a", "0")]);
        let mut p = std::fs::metadata(src.join("a")).unwrap().permissions();
        p.set_readonly(true);
        std::fs::set_permissions(src.join("a"), p).unwrap();
        let id = s.create("A", "new", Some(&src)).unwrap().id;
        // Eight versions from a clock a year ahead, and one a full drive cut short.
        let h = s.history_dir(&id);
        std::fs::create_dir_all(&h).unwrap();
        let ahead = now_ms() + 365 * 86_400_000;
        for n in 0..8 {
            zip_folder(&src, &h.join(format!("{}~1~played.zip", ahead + n))).unwrap();
        }
        std::fs::write(h.join(format!("{}~1~played.zip", ahead + 9)), "half").unwrap();
        s.snapshot(&id, "played").unwrap();
        let v = s.versions(&id);
        assert!(v.len() == KEEP_PLAYED && v.iter().all(|v| v.ok) && v[0].at != 1, "the newest is the one just made");
        // Deleting takes it out of the list in one step.
        s.delete(&id).unwrap();
        assert!(s.list().is_empty() && !s.dir(&id).exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn progress_goes_into_the_save_while_the_game_still_runs() {
        let d = tmp("checkpoint");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        slot(&live, "SARC0000", 1, "mission 1");
        let (rec, cur) = prepare(&s, &live, None, None, "My save", "vodka", true).unwrap();
        let id = cur.unwrap();
        assert!(checkpoint(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap().is_none(), "nothing new");
        // The game is in the middle of saving.
        slot(&live, "SARC0000", 2, "mission 2");
        let writing = live.join("u/0/SARC0000~0123456789abcdef/v3.new");
        std::fs::create_dir_all(&writing).unwrap();
        assert!(checkpoint(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap().is_none());
        std::fs::remove_dir_all(&writing).unwrap();
        // Part of it is still blank: it waits.
        let part = live.join("u/0/SARC0000~0123456789abcdef/v2/blobs");
        blank(&part);
        assert!(checkpoint(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap().is_none());
        std::fs::write(&part, 2u32.to_le_bytes()).unwrap();
        let (r1, taken) = checkpoint(&s, &live, rec.as_ref(), "x", "vodka", true).unwrap().unwrap();
        assert_eq!((taken, r1.save.as_str()), (Taken::Stored, id.as_str()));
        assert_eq!(data(&s.files(&id), "SARC0000", 2), data(&live, "SARC0000", 2));
        // Later ones in the same session keep no version of their own, nor does its end.
        slot(&live, "SARC0000", 2, "mission 3");
        let (r2, _) = checkpoint(&s, &live, Some(&r1), "x", "vodka", false).unwrap().unwrap();
        slot(&live, "SARC0000", 2, "mission 4");
        let (r3, taken) = capture(&s, &live, Some(&r2), "x", "vodka", false).unwrap();
        assert_eq!(taken, Taken::Stored);
        assert_eq!(s.versions(&id).len(), 1);
        assert!(has(&s.files(&id), "mission 4"));
        // The next Play finds it all in place and changes nothing.
        let (r4, _) = prepare(&s, &live, r3.as_ref(), Some(&id), "x", "vodka", true).unwrap();
        assert_eq!((r4, s.list().len()), (r3, 1));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A game that holds its save files open, or replaces them mid-copy, is never in the way and never gets in trouble.
    #[test]
    fn a_running_game_can_replace_its_files_while_they_are_copied() {
        let d = tmp("shared");
        let live = d.join("live");
        let v = slot(&live, "SARC0000", 1, "mission 1");
        let open = std::fs::File::open(v.join("0")).unwrap();
        copy_shared(&live, &d.join("copy")).unwrap();
        assert!(same_files(&live, &d.join("copy")));
        // What Stellar holds open can still be deleted by the game.
        std::fs::remove_file(v.join("0")).unwrap();
        drop(open);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_save_with_no_good_copy_says_so_and_can_still_be_brought_back() {
        let d = tmp("broken");
        let s = Store::at(d.join("saves"));
        let src = d.join("src");
        slot(&src, "SARC0000", 1, "mission 1");
        let id = s.create("My save", "vodka", Some(&src)).unwrap().id;
        let hit = || blank(&s.files(&id).join("u/0/SARC0000~0123456789abcdef/v1/0"));
        hit();
        let m = s.heal(&[]);
        assert!(m.len() == 1 && m[0].broken && m[0].repair.is_none());
        assert!(s.heal(&[]).is_empty(), "said once");
        let h = examine(&s, &id, &[]);
        assert_eq!((h.files, h.damaged, h.versions), (4, 1, 0));
        // Trying again finds nothing until a good copy turns up.
        assert!(s.heal_one(&id, &[], true).is_none() && s.get(&id).unwrap().broken);
        let held = LiveSave { save: id.clone(), stamp: String::new(), rev: 1 };
        assert_eq!(examine(&s, &id, &[("vodka".into(), src.clone(), held.clone())]).game, Some(("vodka".into(), "newer")));
        assert_eq!(s.heal_one(&id, &[(src.clone(), held)], true).unwrap().repair.unwrap().how, "game");
        assert!(whole(&s.files(&id)) && !s.get(&id).unwrap().broken);
        // An earlier version brought back by hand: the damaged files go aside, never among the versions.
        s.snapshot(&id, "played").unwrap();
        let good = s.versions(&id)[0].file.clone();
        hit();
        let mut m = s.get(&id).unwrap();
        (m.broken, m.repair) = (true, None);
        s.put(&m).unwrap();
        s.restore(&id, &good, true).unwrap();
        assert!(whole(&s.files(&id)) && s.versions(&id).len() == 1 && !s.damaged_copies(&id).is_empty());
        // A version cut short says so, and bringing it back changes nothing.
        std::fs::OpenOptions::new().write(true).open(&good).unwrap().set_len(60).unwrap();
        assert!(!s.versions(&id)[0].ok && s.restore(&id, &good, true).is_err() && whole(&s.files(&id)));
        assert_eq!(examine(&s, &id, &[]).bad_versions, vec![good]);
        // Kept as it is when the player says so.
        hit();
        std::fs::remove_dir_all(s.history_dir(&id)).unwrap();
        assert!(s.heal(&[])[0].broken);
        s.seen(&id).unwrap();
        assert!(s.heal(&[]).is_empty() && !s.get(&id).unwrap().broken);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_save_can_be_made_renamed_copied_and_brought_back() {
        let d = tmp("store");
        let s = Store::at(d.join("saves"));
        let src = d.join("src");
        put(&src, &[("0009/SARC0000", "mission 1")]);
        let a = s.create("Story", "new", Some(&src)).unwrap();
        assert_eq!(read(&s.files(&a.id), "0009/SARC0000").as_deref(), Some("mission 1"));
        // Names stay unique, and renaming to the same name in other letters is fine.
        let b = s.create("Story", "new", None).unwrap();
        assert_eq!(b.name, "Story 2");
        assert_eq!(s.rename(&b.id, "Story").unwrap().name, "Story 3");
        assert_eq!(s.rename(&a.id, "story").unwrap().name, "story");
        assert!(s.rename(&a.id, "   ").is_err());
        // A copy is its own save.
        let c = s.duplicate(&a.id, None).unwrap();
        assert_eq!(c.name, "story copy");
        // A backup under a name of its own.
        assert_eq!(s.duplicate(&a.id, Some("Before the heist")).unwrap().name, "Before the heist");
        put(&s.files(&c.id), &[("0009/SARC0000", "mission 5")]);
        assert_eq!(read(&s.files(&a.id), "0009/SARC0000").as_deref(), Some("mission 1"));
        // Copying one into another keeps what the other had as an earlier version.
        let before = s.need(&a.id).unwrap().rev;
        s.set_files(&a.id, &s.files(&c.id), "copy", true).unwrap();
        assert_eq!(read(&s.files(&a.id), "0009/SARC0000").as_deref(), Some("mission 5"));
        assert_eq!(s.need(&a.id).unwrap().rev, before + 1);
        let v = s.versions(&a.id);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].reason, "copy");
        // Bringing it back keeps the newer one as a version too.
        s.restore(&a.id, &v[0].file, true).unwrap();
        assert_eq!(read(&s.files(&a.id), "0009/SARC0000").as_deref(), Some("mission 1"));
        assert_eq!(s.versions(&a.id).len(), 2);
        // Deleting removes only that save.
        s.delete(&c.id).unwrap();
        assert!(s.get(&c.id).is_none() && s.get(&a.id).is_some());
        // Ids from outside can't point anywhere else.
        assert!(s.get("..\\..\\windows").is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn only_the_newest_versions_are_kept() {
        let d = tmp("prune");
        let s = Store::at(d.join("saves"));
        let src = d.join("src");
        put(&src, &[("a", "0")]);
        let a = s.create("A", "new", Some(&src)).unwrap();
        for n in 1..=12 {
            put(&src, &[("a", &n.to_string())]);
            s.set_files(&a.id, &src, "played", true).unwrap();
        }
        s.set_files(&a.id, &src, "copy", true).unwrap();
        let v = s.versions(&a.id);
        assert_eq!(v.iter().filter(|v| v.reason == "played").count(), KEEP_PLAYED);
        assert_eq!(v.iter().filter(|v| v.reason == "copy").count(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn play_puts_the_save_in_use_in_and_takes_progress_back() {
        let d = tmp("live");
        let s = Store::at(d.join("saves"));
        let larp = d.join("larpcity").join("saves");
        let vodka = d.join("vodka").join("saves");
        // A first start with nothing saved: a new game, and nothing is made yet.
        let (rec, cur) = prepare(&s, &larp, None, None, "My save", "larpcity", true).unwrap();
        assert_eq!((rec.clone(), cur), (None, None));
        // Playing makes the first save.
        put(&larp, &[("u/SARC0000", "mission 1")]);
        let (rec, taken) = capture(&s, &larp, rec.as_ref(), "My save", "larpcity", true).unwrap();
        assert_eq!(taken, Taken::New);
        let story = rec.clone().unwrap().save;
        assert_eq!(s.need(&story).unwrap().name, "My save");
        // Playing on goes into the same save, keeping the version before it.
        put(&larp, &[("u/SARC0000", "mission 2")]);
        let (larp_rec, taken) = capture(&s, &larp, rec.as_ref(), "x", "larpcity", true).unwrap();
        assert_eq!(taken, Taken::Stored);
        assert_eq!(read(&s.files(&story), "u/SARC0000").as_deref(), Some("mission 2"));
        assert_eq!(s.versions(&story).len(), 1);
        // Another build plays the same save: it's put there first.
        let (vrec, cur) = prepare(&s, &vodka, None, Some(&story), "x", "vodka", true).unwrap();
        assert_eq!(cur.as_deref(), Some(story.as_str()));
        assert_eq!(read(&vodka, "u/SARC0000").as_deref(), Some("mission 2"));
        put(&vodka, &[("u/SARC0000", "mission 3")]);
        let (_, taken) = capture(&s, &vodka, vrec.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!(taken, Taken::Stored);
        // Back in LarpCity, its folder is behind and gets mission 3.
        let (larp_rec, _) = prepare(&s, &larp, larp_rec.as_ref(), Some(&story), "x", "larpcity", true).unwrap();
        assert_eq!(read(&larp, "u/SARC0000").as_deref(), Some("mission 3"));
        // Switching to another save swaps the files, and switching back brings them back.
        let fresh = s.create("Second run", "new", None).unwrap();
        let (larp_rec, _) = prepare(&s, &larp, larp_rec.as_ref(), Some(&fresh.id), "x", "larpcity", true).unwrap();
        assert!(stamp(&larp).is_empty());
        put(&larp, &[("u/SARC0000", "prologue")]);
        let (larp_rec, _) = capture(&s, &larp, larp_rec.as_ref(), "x", "larpcity", true).unwrap();
        assert_eq!(read(&s.files(&fresh.id), "u/SARC0000").as_deref(), Some("prologue"));
        prepare(&s, &larp, larp_rec.as_ref(), Some(&story), "x", "larpcity", true).unwrap();
        assert_eq!(read(&larp, "u/SARC0000").as_deref(), Some("mission 3"));
        assert_eq!(read(&s.files(&fresh.id), "u/SARC0000").as_deref(), Some("prologue"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn progress_made_outside_stellar_is_never_lost() {
        let d = tmp("outside");
        let s = Store::at(d.join("saves"));
        let live = d.join("live");
        // Progress already in a build's folder before Stellar kept saves becomes a save, in use.
        put(&live, &[("u/SARC0000", "old progress")]);
        let (rec, cur) = prepare(&s, &live, None, None, "LarpCity save", "larpcity", true).unwrap();
        let first = cur.unwrap();
        assert_eq!(read(&s.files(&first), "u/SARC0000").as_deref(), Some("old progress"));
        assert_eq!(rec.as_ref().unwrap().save, first);
        // Played outside Stellar and changed in Stellar too: both are kept, the folder's progress as a new save.
        put(&live, &[("u/SARC0000", "played outside")]);
        let other = d.join("other");
        put(&other, &[("u/SARC0000", "copied in")]);
        s.set_files(&first, &other, "copy", true).unwrap();
        let (rec, taken) = capture(&s, &live, rec.as_ref(), "LarpCity save", "larpcity", true).unwrap();
        assert_eq!(taken, Taken::New);
        let second = rec.unwrap().save;
        assert_ne!(second, first);
        assert_eq!(read(&s.files(&first), "u/SARC0000").as_deref(), Some("copied in"));
        assert_eq!(read(&s.files(&second), "u/SARC0000").as_deref(), Some("played outside"));
        // An emptied folder leaves the save alone and gets it back next time.
        let live2 = d.join("live2");
        let (rec2, _) = prepare(&s, &live2, None, Some(&first), "x", "vodka", true).unwrap();
        std::fs::remove_dir_all(&live2).unwrap();
        std::fs::create_dir_all(&live2).unwrap();
        let (rec2, _) = capture(&s, &live2, rec2.as_ref(), "x", "vodka", true).unwrap();
        assert_eq!(read(&s.files(&first), "u/SARC0000").as_deref(), Some("copied in"));
        prepare(&s, &live2, rec2.as_ref(), Some(&first), "x", "vodka", true).unwrap();
        assert_eq!(read(&live2, "u/SARC0000").as_deref(), Some("copied in"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_save_zip_from_elsewhere_loses_its_wrapping() {
        let d = tmp("zip");
        let src = d.join("src");
        put(&src, &[("saves/0009/SARC0000", "x")]);
        let z = d.join("s.zip");
        zip_folder(&src, &z).unwrap();
        let s = Store::at(d.join("saves"));
        let m = s.create_from_zip("Shared", "imported", &z).unwrap();
        assert_eq!(read(&s.files(&m.id), "0009/SARC0000").as_deref(), Some("x"));
        // The game's own folders are kept.
        let src2 = d.join("src2");
        put(&src2, &[("0009/SARC0000", "y")]);
        let z2 = d.join("s2.zip");
        zip_folder(&src2, &z2).unwrap();
        let m2 = s.create_from_zip("Mine", "imported", &z2).unwrap();
        assert_eq!(read(&s.files(&m2.id), "0009/SARC0000").as_deref(), Some("y"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn old_copies_become_saves_and_versions() {
        let d = tmp("migrate");
        let s = Store::at(d.join("saves"));
        let old = d.join("save-backups");
        std::fs::create_dir_all(&old).unwrap();
        let zip = |name: &str, text: &str| {
            let src = d.join(format!("z-{text}"));
            put(&src, &[("0009/SARC0000", text)]);
            zip_folder(&src, &old.join(name)).unwrap();
        };
        zip("larpcity~7952987A~100~After playing.zip", "larp old");
        zip("vodka~7952987A~200~Before copying saves in.zip", "vodka old");
        zip("americas~7952987A~300~100% Story.zip", "complete");
        zip("found~7952987A~400~LarpCity saves.zip", "found");
        let larp_live = d.join("larp-live");
        let vodka_live = d.join("vodka-live");
        put(&larp_live, &[("0009/SARC0000", "larp now")]);
        put(&vodka_live, &[("0009/SARC0000", "larp now")]);
        let projects: Vec<Project> = bundled_catalog().projects.into_iter().filter(|p| p.id == "larpcity" || p.id == "vodka").collect();
        let mut st = HubState::default();
        for (id, at) in [("larpcity", 10), ("vodka", 20)] {
            st.installed.insert(id.into(), Installed { last_played: Some(at), ..Default::default() });
        }
        let (live, current) = migrate_into(&s, &st, &projects, &old, |p| Some(if p.id == "larpcity" { larp_live.clone() } else { vodka_live.clone() })).unwrap();
        let list = s.list();
        let names: Vec<&str> = list.iter().map(|m| m.name.as_str()).collect();
        // The two folders hold the same progress: one save. Then the two kept under a name.
        assert_eq!(list.len(), 3, "{names:?}");
        assert!(names.contains(&"LarpCity save") && names.contains(&"100% Story") && names.contains(&"LarpCity saves"), "{names:?}");
        let larp = list.iter().find(|m| m.name == "LarpCity save").unwrap();
        assert_eq!(live.len(), 2);
        assert!(live.values().all(|r| r.save == larp.id));
        assert_eq!(current.as_deref(), Some(larp.id.as_str()));
        // Both builds' old copies are versions of that save; the named ones keep their zip too.
        let reasons: Vec<String> = s.versions(&larp.id).into_iter().map(|v| v.reason).collect();
        assert_eq!(reasons.len(), 2, "{reasons:?}");
        let story = list.iter().find(|m| m.name == "100% Story").unwrap();
        assert_eq!(read(&s.files(&story.id), "0009/SARC0000").as_deref(), Some("complete"));
        assert_eq!(story.origin, "americas");
        // Nothing is left behind, and nothing was deleted.
        assert!(!old.exists());
        assert_eq!(s.list().iter().map(|m| s.versions(&m.id).len()).sum::<usize>(), 4);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn saves_still_played_elsewhere_can_be_brought_up_to_date() {
        let d = tmp("found-update");
        let s = Store::at(d.join("saves"));
        let src = d.join("larp").join("saves");
        put(&src, &[("0009/SARC0000", "mission 3")]);
        let found = |modified: i64| FoundSave {
            label: "LarpCity".into(),
            source: "americas".into(),
            from: "American's Launcher".into(),
            path: src.to_string_lossy().into_owned(),
            files: 1,
            bytes: 1,
            modified: Some(modified),
            zip: false,
            save: None,
            save_name: None,
            newer: false,
            played_since: false,
        };
        // Added before Stellar remembered where it came from: known by its name.
        let m = s.create("LarpCity saves", "found", Some(&src)).unwrap();
        let mut list = vec![found(m.created + 60_000)];
        link_found(&s, &mut list);
        assert!(!list[0].newer, "the same progress is never newer, whatever its date");
        put(&src, &[("0009/SARC0000", "mission 7")]);
        link_found(&s, &mut list);
        assert_eq!(list[0].save.as_deref(), Some(m.id.as_str()));
        assert!(list[0].newer && !list[0].played_since);

        // Played on elsewhere: the newer progress comes in, the old stays as a version.
        put(&src, &[("0009/SARC0000", "mission 9")]);
        let m2 = update_from(&s, &m.id, &list[0]).unwrap();
        assert_eq!(read(&s.files(&m.id), "0009/SARC0000").as_deref(), Some("mission 9"));
        assert_eq!(m2.from_path.as_deref(), Some(list[0].path.as_str()));
        let v = s.versions(&m.id);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].reason, "update");

        // Up to date now, until it changes there again.
        let mut again = vec![found(list[0].modified.unwrap())];
        link_found(&s, &mut again);
        assert!(!again[0].newer);
        let mut later = vec![found(list[0].modified.unwrap() + 60_000)];
        put(&src, &[("0009/SARC0000", "mission 10")]);
        link_found(&s, &mut later);
        assert!(later[0].newer);
        let _ = std::fs::remove_dir_all(&d);
    }
}
