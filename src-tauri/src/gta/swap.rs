//! Changing a build's folder without losing what's in it: an install, update or going back is done whole or not at all.

use super::*;

/// The folder or file Stellar keeps beside a build while it changes it ("vodka.stellar-new").
pub(super) fn beside(target: &Path, suffix: &str) -> Option<PathBuf> {
    let name = target.file_name()?.to_string_lossy().into_owned();
    Some(target.parent()?.join(format!("{name}.stellar-{suffix}")))
}

/// Folders that hold more than one thing: drives, Windows' own and a user's, and whatever is above them.
fn is_general(dir: &Path) -> bool {
    let n = norm(dir);
    let var = |v: &str| std::env::var(v).ok().map(|p| norm(Path::new(&p))).filter(|p| !p.is_empty());
    let mut known: Vec<String> = ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "PUBLIC", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "WINDIR", "OneDrive", "TEMP"].iter().filter_map(|v| var(v)).collect();
    for home in ["USERPROFILE", "OneDrive", "PUBLIC"].iter().filter_map(|v| var(v)) {
        known.extend(["desktop", "documents", "downloads", "pictures", "videos", "music", "saved games"].iter().map(|f| format!("{home}\\{f}")));
    }
    let depth = dir.components().count();
    depth < 3 || n.is_empty() || known.iter().any(|k| *k == n || k.starts_with(&format!("{n}\\")))
}

/// A folder that isn't a build's own: a general one, or the one with the game in it.
pub(super) fn is_general_folder(dir: &Path, st: &HubState) -> bool {
    !safe_to_delete(dir, st)
}

/// Whether Stellar may replace or remove a build's whole folder: never a general one or one with the game in it.
pub(super) fn safe_to_delete(dir: &Path, st: &HubState) -> bool {
    let n = norm(dir);
    let game = st.settings.game_dir.as_deref().map(|g| norm(Path::new(g))).unwrap_or_default();
    !is_general(dir) && n != game && !game.starts_with(&format!("{n}\\")) && find_game_exe(dir, &st.settings.game_exe).is_none()
}

/// Whether a build's folder is Stellar's own. One the player added stays theirs: it's read and played from, never changed.
pub(super) fn is_ours(app: &AppHandle, st: &HubState, p: &Project, i: &Installed) -> bool {
    !i.asset.is_empty() || fresh_dir(app, st, p).is_some_and(|d| norm(&d) == norm(Path::new(&i.dir)))
}

/// What's being carried between two folders, noted beside the build so a cut-off change can be undone.
#[derive(Serialize, Deserialize, Default)]
struct Carry {
    keep: Vec<String>,
    /// Where those files go, until the folder itself is in place.
    to: String,
}

/// Takes the player's files along: each is renamed in one step, or copied and left where it was when something has it open.
fn carry(from: &Path, to: &Path, keep: &[String]) -> std::io::Result<()> {
    for k in keep {
        let (src, dst) = (from.join(k), to.join(k));
        if !src.exists() {
            continue;
        }
        if dst.is_dir() {
            std::fs::remove_dir_all(&dst)?;
        } else if dst.exists() {
            std::fs::remove_file(&dst)?;
        }
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)?;
        }
        if std::fs::rename(&src, &dst).is_err() {
            copy_tree(&src, &dst)?;
        }
    }
    Ok(())
}

/// Gives back what `carry` took, as far as it's missing. False when something couldn't go back: both copies stay.
fn give_back(from: &Path, to: &Path, keep: &[String]) -> bool {
    keep.iter().all(|k| {
        let (there, here) = (to.join(k), from.join(k));
        if here.exists() || !there.exists() {
            return true;
        }
        let _ = here.parent().map(std::fs::create_dir_all);
        std::fs::rename(&there, &here).is_ok() || copy_tree(&there, &here).is_ok()
    })
}

/// Puts a build right after a crash cut a change short: the old version comes back with everything it had.
pub(super) fn recover_swap(target: &Path) {
    let Some(note) = beside(target, "carry") else { return };
    let carried: Carry = std::fs::read_to_string(&note).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    // "old" is an update's, "swap" going back to an earlier version.
    for suffix in ["old", "swap"] {
        let Some(old) = beside(target, suffix).filter(|o| o.is_dir()) else { continue };
        if !target.exists() {
            if !carried.to.is_empty() && !give_back(&old, Path::new(&carried.to), &carried.keep) {
                log::warn!("couldn't give {} back everything yet", target.display());
                return;
            }
            if let Err(e) = std::fs::rename(&old, target) {
                log::warn!("couldn't put {} back: {e}", target.display());
                return;
            }
        } else if suffix == "swap" {
            // The versions had changed places already: the newer one is what's kept for going forward again.
            if let Some(prev) = beside(target, "prev").filter(|p| !p.exists()) {
                let _ = std::fs::rename(&old, prev);
            }
        }
    }
    let _ = std::fs::remove_file(note);
}

/// A folder of an install that was cut off and that nothing needs any more. `.stellar-new` may still hold a player's files.
pub(super) fn is_leftover(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let of = |suffix: &str| name.strip_suffix(suffix).map(|n| path.with_file_name(n));
    if name.ends_with(".stellar-trash") {
        return true;
    }
    if let Some(target) = of(".stellar-new") {
        return target.is_dir() || !beside(&target, "old").is_some_and(|o| o.exists());
    }
    if let Some(target) = of(".stellar-old") {
        return target.is_dir();
    }
    of(".stellar-prev").is_some_and(|t| !t.is_dir() && !beside(&t, "swap").is_some_and(|s| s.exists()))
}

/// Moves `target` aside to `old` and puts `next` in its place with the player's files; on any failure all is as it was.
pub(super) fn exchange(target: &Path, old: &Path, next: &Path, keep: &[String]) -> AppResult<()> {
    let note = beside(target, "carry").ok_or_else(|| AppError::msg("Invalid install folder"))?;
    crate::safe::replace(&note, serde_json::to_vec(&Carry { keep: keep.to_vec(), to: next.to_string_lossy().into_owned() })?)?;
    // Moving the old version aside first fails harmlessly if anything in it is still open.
    if let Err(e) = std::fs::rename(target, old) {
        let _ = std::fs::remove_file(&note);
        return Err(AppError::msg(format!("Something in it is still open so close the game and its windows and try again ({e})")));
    }
    if let Err(e) = carry(old, next, keep).and_then(|_| std::fs::rename(next, target)) {
        // Something made a folder there in between: out of the way, or the old version couldn't come back.
        if let Some(stray) = beside(target, "trash").filter(|_| target.exists()) {
            let _ = std::fs::remove_dir_all(&stray);
            let _ = std::fs::rename(target, stray);
        }
        if give_back(old, next, keep) && std::fs::rename(old, target).is_ok() {
            let _ = std::fs::remove_file(&note);
            return Err(AppError::msg(format!("Couldn't put the other version in place so nothing changed ({e})")));
        }
        // Both folders and the note stay, so the next start can finish giving everything back.
        return Err(AppError::msg(format!("Couldn't put the other version in place so restart Stellar to get yours back ({e})")));
    }
    let _ = std::fs::remove_file(&note);
    Ok(())
}

/// What an install does with the version that's there, and where the player's files come from.
#[derive(Default)]
pub(super) struct Swap<'a> {
    pub preserve: &'a [String],
    /// Keeps the replaced version here, for going back to it.
    pub keep: Option<&'a Path>,
    /// The player's own copy of the build: their files are copied from it, and it stays as it is.
    pub copy_from: Option<&'a Path>,
}

/// Unpacks a build beside the installed one and swaps it in; returns whether the replaced version was kept.
pub(super) fn swap_in(zip: &Path, target: &Path, how: &Swap, step: &mut dyn FnMut(u64, u64) -> bool) -> AppResult<bool> {
    let (Some(staging), Some(old)) = (beside(target, "new"), beside(target, "old")) else { return Err(AppError::msg("Invalid install folder")) };
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    recover_swap(target);
    if !target.exists() && old.exists() {
        return Err(AppError::msg("The last change to this build didn't finish so restart Stellar and try again"));
    }
    let _ = std::fs::remove_dir_all(&staging);
    let unpacked = extract_zip_with(zip, &staging, None, step).and_then(|_| {
        let root = single_root(&staging);
        for k in how.copy_from.iter().flat_map(|_| how.preserve) {
            let src = how.copy_from.unwrap().join(k);
            if src.exists() {
                copy_tree(&src, &root.join(k))?;
            }
        }
        Ok(root)
    });
    let root = match unpacked {
        Ok(root) => root,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(e);
        }
    };
    if !target.is_dir() {
        std::fs::rename(&root, target)?;
        let _ = std::fs::remove_dir_all(&staging);
        return Ok(false);
    }
    let _ = std::fs::remove_dir_all(&old);
    if let Err(e) = exchange(target, &old, &root, how.preserve) {
        if target.is_dir() {
            let _ = std::fs::remove_dir_all(&staging);
        }
        return Err(e);
    }
    let kept = how.keep.is_some_and(|k| {
        let _ = std::fs::remove_dir_all(k);
        std::fs::rename(&old, k).is_ok()
    });
    if !kept {
        let _ = std::fs::remove_dir_all(&old);
    }
    let _ = std::fs::remove_dir_all(&staging);
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-swap-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    fn read(p: &Path) -> String {
        std::fs::read_to_string(p).unwrap_or_default()
    }

    fn keep() -> Vec<String> {
        ["data", "mods", "options.ini"].map(String::from).to_vec()
    }

    /// An installed build with a player's files, and a new version unpacked beside it with its own defaults.
    fn build(d: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let t = d.join("vodka");
        let (old, new) = (beside(&t, "old").unwrap(), beside(&t, "new").unwrap());
        for (f, text) in [("game.txt", "v1"), ("data/save", "mine"), ("mods/a.asi", "mod"), ("options.ini", "my options")] {
            write(&t.join(f), text);
        }
        write(&new.join("game.txt"), "v2");
        write(&new.join("options.ini"), "default");
        (t, old, new)
    }

    fn all_there(t: &Path, version: &str) {
        assert_eq!([read(&t.join("game.txt")), read(&t.join("data/save")), read(&t.join("mods/a.asi")), read(&t.join("options.ini"))], [version, "mine", "mod", "my options"].map(String::from));
    }

    /// The PC dies after any number of steps of an update: the next start has the old version or the new one, with everything.
    #[test]
    fn a_cut_off_update_never_loses_the_players_files() {
        for step in 0..=4 {
            let d = scratch(&format!("cut-{step}"));
            let (t, old, new) = build(&d);
            let note = beside(&t, "carry").unwrap();
            std::fs::write(&note, serde_json::to_vec(&Carry { keep: keep(), to: new.to_string_lossy().into_owned() }).unwrap()).unwrap();
            if step >= 1 {
                std::fs::rename(&t, &old).unwrap();
                carry(&old, &new, &keep()[..step.min(4) - 1]).unwrap();
            }
            recover_swap(&t);
            all_there(&t, "v1");
            assert!(!old.exists() && !note.exists() && is_leftover(&new), "step {step}");
            let _ = std::fs::remove_dir_all(&d);
        }
        // Cut off once the new version was in place.
        let d = scratch("cut-late");
        let (t, old, new) = build(&d);
        std::fs::rename(&t, &old).unwrap();
        carry(&old, &new, &keep()).unwrap();
        std::fs::rename(&new, &t).unwrap();
        recover_swap(&t);
        all_there(&t, "v2");
        assert!(is_leftover(&old));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn what_still_holds_a_players_files_is_never_a_leftover() {
        let d = scratch("leftover");
        let (t, old, new) = build(&d);
        std::fs::rename(&t, &old).unwrap();
        assert!(!is_leftover(&new) && !is_leftover(&old));
        std::fs::rename(&old, &t).unwrap();
        assert!(is_leftover(&new) && is_leftover(&d.join("x.stellar-trash")) && !is_leftover(&t));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file another program has open can't be moved: it's copied, and the one left behind isn't touched.
    #[cfg(windows)]
    #[test]
    fn a_file_in_use_is_copied_and_nothing_is_half_deleted() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = scratch("open");
        let (t, old, new) = build(&d);
        std::fs::rename(&t, &old).unwrap();
        // Others may read it but not delete or rename it.
        let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(old.join("mods/a.asi")).unwrap();
        carry(&old, &new, &keep()).unwrap();
        assert_eq!((read(&new.join("mods/a.asi")), read(&old.join("mods/a.asi"))), ("mod".into(), "mod".into()));
        assert!(give_back(&old, &new, &keep()));
        drop(held);
        std::fs::rename(&old, &t).unwrap();
        all_there(&t, "v1");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_players_own_copy_is_only_read() {
        let d = scratch("own");
        let mine = d.join("My builds").join("LarpCity");
        write(&mine.join("data/save"), "mine");
        write(&mine.join("holiday.jpg"), "photo");
        write(&d.join("src/game.txt"), "v2");
        let zip = d.join("v2.zip");
        zip_folder(&d.join("src"), &zip).unwrap();
        let t = d.join("projects").join("larpcity");
        swap_in(&zip, &t, &Swap { preserve: &keep(), copy_from: Some(&mine), ..Default::default() }, &mut |_, _| true).unwrap();
        assert_eq!((read(&t.join("game.txt")), read(&t.join("data/save"))), ("v2".into(), "mine".into()));
        assert_eq!((read(&mine.join("data/save")), read(&mine.join("holiday.jpg"))), ("mine".into(), "photo".into()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn general_folders_and_the_game_are_never_replaced() {
        let d = scratch("safe");
        let home = PathBuf::from(std::env::var("USERPROFILE").unwrap());
        let mut st = HubState::default();
        for bad in [PathBuf::from("D:\\"), PathBuf::from("C:\\Users"), home.clone(), home.join("Desktop"), home.join("Downloads"), home.join("AppData").join("Local"), PathBuf::from("C:\\Windows"), PathBuf::from("C:\\Program Files")] {
            assert!(!safe_to_delete(&bad, &st), "{}", bad.display());
        }
        let b = d.join("LarpCity");
        std::fs::create_dir_all(&b).unwrap();
        assert!(safe_to_delete(&b, &st));
        // The game in it, or in a folder of it, even when Stellar is set to another one.
        write(&b.join("GTA VI").join(&st.settings.game_exe), "x");
        assert!(!safe_to_delete(&b, &st));
        st.settings.game_dir = Some(d.join("Games").join("GTA").to_string_lossy().into_owned());
        assert!(!safe_to_delete(&d.join("Games"), &st));
        let _ = std::fs::remove_dir_all(&d);
    }
}
