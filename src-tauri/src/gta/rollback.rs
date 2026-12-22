//! Going back to the version a build had before its last update, in one click.

use super::swap::exchange;
use super::*;

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Previous {
    pub version: String,
    pub asset: String,
    pub verified: bool,
    /// Where it's kept: the folder beside the build, or the folder with copies of its files.
    pub path: String,
    /// For a build of single files: where each kept file goes back to.
    pub files: Vec<String>,
    pub kept_at: i64,
    pub bytes: u64,
}

/// The folder an update keeps the version it replaced in.
pub fn prev_dir(target: &Path) -> Option<PathBuf> {
    beside(target, "prev")
}

/// Where copies of a single-file build's previous version are kept.
pub(crate) fn prev_store(app: &AppHandle, id: &str) -> PathBuf {
    local_dir(app).join("previous").join(sanitize(id))
}

/// Swaps a build's folder with the kept version, carrying `preserve` files along; any failure restores everything.
pub fn swap_folders(target: &Path, prev: &Path, preserve: &[String]) -> AppResult<()> {
    recover_swap(target);
    if !prev.is_dir() {
        return Err(AppError::msg("The earlier version isn't there any more"));
    }
    let tmp = beside(target, "swap").filter(|t| !t.exists()).ok_or_else(|| AppError::msg("The last change to this build didn't finish so restart Stellar and try again"))?;
    exchange(target, &tmp, prev, preserve)?;
    if std::fs::rename(&tmp, prev).is_err() {
        log::warn!("the newer version stays in {} until the next start", tmp.display());
    }
    Ok(())
}

/// Swaps single files with their kept copies; the replaced file is kept instead.
pub fn swap_files(files: &[String], store: &Path) -> AppResult<()> {
    let names: Vec<(PathBuf, PathBuf)> = files
        .iter()
        .filter_map(|f| {
            let live = PathBuf::from(f);
            let kept = store.join(live.file_name()?);
            Some((live, kept))
        })
        .collect();
    if names.is_empty() || names.iter().any(|(_, k)| !k.is_file()) {
        return Err(AppError::msg("The earlier version isn't there any more"));
    }
    for (live, kept) in &names {
        let tmp = PathBuf::from(format!("{}.stellar-swap", live.display()));
        if live.is_file() {
            std::fs::rename(live, &tmp).map_err(|e| AppError::msg(format!("{} is still open so close the game first ({e})", live.display())))?;
        }
        if let Err(e) = std::fs::copy(kept, live) {
            let _ = std::fs::rename(&tmp, live);
            return Err(AppError::msg(format!("Couldn't put the earlier version back. ({e})")));
        }
        if tmp.is_file() {
            let _ = move_path(&tmp, kept);
        } else {
            let _ = std::fs::remove_file(kept);
        }
    }
    Ok(())
}

/// Keeps a copy of a single-file build's file before an update replaces it. It waits beside the one kept until now:
/// `settle` puts it in place once the update worked, so a failed one never costs the earlier version.
pub(crate) fn keep_file(live: &Path, store: &Path) -> Option<u64> {
    if !live.is_file() {
        return None;
    }
    let waiting = waiting(store);
    let _ = std::fs::remove_dir_all(&waiting);
    std::fs::create_dir_all(&waiting).ok()?;
    std::fs::copy(live, waiting.join(live.file_name()?)).ok()
}

fn waiting(store: &Path) -> PathBuf {
    let mut name = store.file_name().unwrap_or_default().to_os_string();
    name.push(".waiting");
    store.with_file_name(name)
}

pub(crate) fn settle(store: &Path) -> bool {
    let _ = std::fs::remove_dir_all(store);
    std::fs::rename(waiting(store), store).is_ok()
}

/// Removes the kept version from disk.
pub(crate) fn discard(prev: &Previous) {
    let p = Path::new(&prev.path);
    if p.as_os_str().is_empty() || !p.exists() {
        return;
    }
    let ok = p.file_name().map(|n| n.to_string_lossy().ends_with(".stellar-prev")).unwrap_or(false) || p.components().any(|c| c.as_os_str() == "previous");
    if ok {
        let _ = std::fs::remove_dir_all(p);
    }
}

/// After a build moved: its kept version moves along when it can (same drive), else is dropped.
pub(crate) fn follow_move(app: &AppHandle, id: &str, from: &Path, to: &Path) {
    let st = load_state(app);
    let Some(prev) = st.installed.get(id).and_then(|i| i.previous.clone()) else { return };
    if !prev.files.is_empty() {
        return;
    }
    let (Some(a), Some(b)) = (prev_dir(from), prev_dir(to)) else { return };
    let moved = norm(Path::new(&prev.path)) == norm(&a) && std::fs::rename(&a, &b).is_ok();
    let _ = update_state(app, |s| {
        if let Some(i) = s.installed.get_mut(id) {
            if moved {
                if let Some(p) = i.previous.as_mut() {
                    p.path = b.to_string_lossy().into_owned();
                }
            } else {
                if let Some(p) = &i.previous {
                    discard(p);
                }
                i.previous = None;
            }
        }
    });
}

/// Back to the version kept before the last update; the current one is kept in its place.
#[tauri::command]
pub async fn gta_rollback(app: AppHandle, id: String) -> AppResult<String> {
    let p = project(&app, &id).await?;
    let st = load_state(&app);
    let i = st.installed.get(&id).cloned().ok_or_else(|| AppError::msg("Install it first"))?;
    let prev = i.previous.clone().ok_or_else(|| AppError::msg("There's no earlier version kept for this build"))?;
    if RUNNING.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg("Close the game first"));
    }
    let (guard, _) = claim(&id)?;
    progress(&app, &id, "extract", 0, 0, Some(format!("Going back to {}", prev.version)));
    let _ = app.emit(EV_CHANGED, &id);
    let (dir, prev2) = (PathBuf::from(&i.dir), prev.clone());
    if prev.files.is_empty() && !safe_to_delete(&dir, &st) {
        progress(&app, &id, "error", 0, 0, None);
        return Err(AppError::msg("That folder holds more than this build so Stellar won't replace it"));
    }
    let mut preserve = keep_list(&p, &st.settings, &dir, Some(&i));
    preserve.extend(super::portwatch::kept_beside(&st, &dir));
    let files = i.files.clone();
    let swapped = tauri::async_runtime::spawn_blocking(move || -> AppResult<u64> {
        if prev2.files.is_empty() {
            swap_folders(&dir, Path::new(&prev2.path), &preserve)?;
            Ok(dir_size(Path::new(&prev2.path)))
        } else {
            swap_files(&files, Path::new(&prev2.path))?;
            Ok(dir_size(Path::new(&prev2.path)))
        }
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))
    .and_then(|r| r);
    let res = swapped.and_then(|bytes| {
        update_state(&app, |s| {
            if let Some(x) = s.installed.get_mut(&id) {
                let now = Previous { version: x.version.clone(), asset: x.asset.clone(), verified: x.verified, path: prev.path.clone(), files: prev.files.clone(), kept_at: now_ms(), bytes };
                x.version = prev.version.clone();
                x.asset = prev.asset.clone();
                x.verified = prev.verified;
                x.installed_at = now_ms();
                x.previous = Some(now.clone());
                log_history(s, &id, "install", format!("Went back {} → {}", now.version, prev.version));
            }
        })?;
        Ok(prev.version.clone())
    });
    progress(&app, &id, if res.is_ok() { "done" } else { "error" }, 0, 0, None);
    drop(guard);
    let _ = app.emit(EV_CHANGED, &id);
    res
}

/// Lets go of the kept version, to free its space.
#[tauri::command(async)]
pub fn gta_forget_previous(app: AppHandle, id: String) -> AppResult<()> {
    let (_guard, _) = claim(&id)?;
    let gone = update_state(&app, |s| s.installed.get_mut(&id).and_then(|i| i.previous.take()))?;
    if let Some(p) = gone {
        discard(&p);
    }
    drop(_guard);
    let _ = app.emit(EV_CHANGED, &id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-rollback-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn going_back_swaps_the_versions_and_keeps_the_players_files() {
        let d = scratch("folders");
        let target = d.join("build");
        let prev = prev_dir(&target).unwrap();
        write(&target.join("bin").join("game.txt"), "v2");
        write(&target.join("data").join("save.dat"), "mine");
        write(&target.join("cache").join("s.bin"), "built");
        write(&prev.join("bin").join("game.txt"), "v1");
        let keep = vec!["data".to_string(), "cache".to_string()];
        swap_folders(&target, &prev, &keep).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("bin").join("game.txt")).unwrap(), "v1");
        assert_eq!(std::fs::read_to_string(target.join("data").join("save.dat")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(target.join("cache").join("s.bin")).unwrap(), "built");
        // The newer version is kept in its place, without the player's files.
        assert_eq!(std::fs::read_to_string(prev.join("bin").join("game.txt")).unwrap(), "v2");
        assert!(!prev.join("data").exists() && !prev.join("cache").exists());
        assert!(!beside(&target, "swap").unwrap().exists());
        // And forward again.
        swap_folders(&target, &prev, &keep).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("bin").join("game.txt")).unwrap(), "v2");
        assert_eq!(std::fs::read_to_string(target.join("data").join("save.dat")).unwrap(), "mine");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn going_back_without_a_kept_version_changes_nothing() {
        let d = scratch("none");
        let target = d.join("build");
        write(&target.join("game.txt"), "v2");
        assert!(swap_folders(&target, &prev_dir(&target).unwrap(), &[]).is_err());
        assert_eq!(std::fs::read_to_string(target.join("game.txt")).unwrap(), "v2");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn single_file_builds_keep_a_copy() {
        let d = scratch("files");
        let live = d.join("game").join("build.exe");
        let store = d.join("previous").join("x");
        write(&live, "v1");
        write(&store.join("build.exe"), "v0");
        assert_eq!(keep_file(&live, &store), Some(2));
        // The update hasn't worked yet, so the version kept until now is still there.
        assert_eq!(std::fs::read_to_string(store.join("build.exe")).unwrap(), "v0");
        assert!(settle(&store));
        assert_eq!(std::fs::read_to_string(store.join("build.exe")).unwrap(), "v1");
        write(&live, "v2");
        swap_files(&[live.to_string_lossy().into_owned()], &store).unwrap();
        assert_eq!(std::fs::read_to_string(&live).unwrap(), "v1");
        assert_eq!(std::fs::read_to_string(store.join("build.exe")).unwrap(), "v2");
        assert!(!PathBuf::from(format!("{}.stellar-swap", live.display())).exists());
        discard(&Previous { path: store.to_string_lossy().into_owned(), files: vec!["x".into()], ..Default::default() });
        assert!(!store.exists());
        // Never anything that isn't a kept version.
        let other = d.join("game");
        discard(&Previous { path: other.to_string_lossy().into_owned(), ..Default::default() });
        assert!(other.exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
