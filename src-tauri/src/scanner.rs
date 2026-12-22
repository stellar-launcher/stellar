//! Library scanning: runs every platform adapter in the background, upserts into SQLite and reports progress.

use crate::models::*;
use crate::state::AppState;
use crate::{db, notifications, platforms};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

pub const EV_PROGRESS: &str = "stellar://scan-progress";
pub const EV_LIBRARY: &str = "stellar://library-changed";

fn emit(app: &AppHandle, p: &ScanProgress) {
    let _ = app.emit(EV_PROGRESS, p.clone());
}

pub fn start(app: &AppHandle, only: Option<Vec<String>>) -> bool {
    let state = app.state::<AppState>();
    {
        let mut p = state.scan.lock().unwrap();
        if p.running {
            return false;
        }
        *p = ScanProgress { running: true, phase: "Starting".into(), started_at: Some(now_ms()), ..Default::default() };
    }
    state.scan_cancel.store(false, Ordering::SeqCst);
    let app = app.clone();
    std::thread::Builder::new()
        .name("library-scan".into())
        .spawn(move || run(&app, only))
        .ok();
    true
}

fn run(app: &AppHandle, only: Option<Vec<String>>) {
    let state = app.state::<AppState>();
    let enabled: Vec<String> = {
        let conn = state.db.lock().unwrap();
        db::get_setting(&conn, "enabledPlatforms")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
            .unwrap_or_else(|| platforms::ALL.iter().map(|s| s.to_string()).collect())
    };
    let targets: Vec<String> = platforms::ALL
        .iter()
        .map(|s| s.to_string())
        .filter(|p| enabled.contains(p))
        .filter(|p| only.as_ref().map(|o| o.contains(p)).unwrap_or(true))
        .collect();

    let mut new_titles: Vec<String> = vec![];
    let mut statuses: Vec<PlatformStatus> = state.platform_status.lock().unwrap().clone();
    {
        let mut p = state.scan.lock().unwrap();
        p.total = targets.len();
        emit(app, &p);
    }

    for (i, platform) in targets.iter().enumerate() {
        if state.scan_cancel.load(Ordering::SeqCst) {
            break;
        }
        {
            let mut p = state.scan.lock().unwrap();
            p.phase = "Scanning".into();
            p.platform = Some(platform.clone());
            p.done = i;
            emit(app, &p);
        }
        let result = if platform == "standalone" { refresh_standalone(app) } else { platforms::detect(platform) };
        match result {
            Ok(det) => {
                let found_anything = det.found_anything();
                let mut seen = vec![];
                let mut added = 0usize;
                let mut removed = 0usize;
                // Looked at without holding the library: a network drive that's off can take a while to answer.
                let stored = db::install_paths(&state.db.lock().unwrap(), platform).unwrap_or_default();
                let drives = Drives::look(det.games.iter().filter_map(|g| g.install_path.as_deref()).chain(stored.iter().map(String::as_str)), &drive_there);
                {
                    let conn = state.db.lock().unwrap();
                    let now = now_ms();
                    let tx = conn.unchecked_transaction();
                    for g in &det.games {
                        // Its launcher lists it but the drive it's on is unplugged: that isn't uninstalled.
                        if !g.installed && g.install_path.as_deref().is_some_and(|p| !drives.there(p)) {
                            if let Ok(Some(id)) = db::seen_away(&conn, g, now) {
                                seen.push(id);
                                continue;
                            }
                        }
                        match db::upsert_detected(&conn, g, now) {
                            Ok((id, is_new, reinstalled)) => {
                                seen.push(id);
                                if is_new {
                                    added += 1;
                                    new_titles.push(g.title.clone());
                                    let _ = db::add_activity(&conn, Some(id), "detected", Some(platform));
                                } else if reinstalled {
                                    let _ = db::add_activity(&conn, Some(id), "installed", Some(platform));
                                }
                            }
                            Err(e) => log::warn!("upsert failed for {}: {e}", g.title),
                        }
                    }
                    // Only mark games missing when the platform itself was found, else keep the previous state.
                    if found_anything && platform != "standalone" {
                        if let Ok(missing) = db::mark_missing_uninstalled(&conn, platform, &seen, &|p| drives.there(p)) {
                            for (id, _) in &missing {
                                let _ = db::add_activity(&conn, Some(*id), "removed", Some(platform));
                            }
                            removed = missing.len();
                        }
                    }
                    if let Ok(tx) = tx {
                        let _ = tx.commit();
                    }
                }
                let count = det.games.len() as i64;
                statuses.retain(|s| &s.platform != platform);
                statuses.push(PlatformStatus {
                    platform: platform.clone(),
                    detected: found_anything || platform == "standalone",
                    client_path: det.client_path.clone(),
                    game_count: count,
                    note: det.note.clone(),
                });
                // Their covers are looked up right away instead of after the whole scan.
                if added > 0 {
                    crate::metadata::enrich_in_background(app.clone());
                }
                let mut p = state.scan.lock().unwrap();
                p.found += det.games.len();
                p.added += added;
                p.removed += removed;
            }
            Err(e) => {
                log::warn!("{platform} detection failed: {e}");
                let mut p = state.scan.lock().unwrap();
                p.errors.push(ScanError { platform: platform.clone(), message: e });
            }
        }
    }

    let cancelled = state.scan_cancel.load(Ordering::SeqCst);
    *state.platform_status.lock().unwrap() = statuses;
    let summary = {
        let mut p = state.scan.lock().unwrap();
        p.running = false;
        p.done = p.total;
        p.phase = if cancelled { "Cancelled".into() } else { "Complete".into() };
        p.platform = None;
        p.finished_at = Some(now_ms());
        emit(app, &p);
        p.clone()
    };
    platforms::demo::seed_history(&state.db.lock().unwrap());
    let _ = app.emit(EV_LIBRARY, ());

    if !new_titles.is_empty() {
        let body = if new_titles.len() <= 3 {
            new_titles.join(", ")
        } else {
            format!("{}, {} and {} more", new_titles[0], new_titles[1], new_titles.len() - 2)
        };
        notifications::notify(app, "newGames", &format!("{} new game{} found", new_titles.len(), if new_titles.len() == 1 { "" } else { "s" }), &body, Some("/library"));
    }
    if !summary.errors.is_empty() {
        let names: Vec<String> = summary.errors.iter().map(|e| e.platform.clone()).collect();
        notifications::notify(app, "scan", "Some platforms couldn't be scanned", &format!("Problems with {} in Library settings", names.join(", ")), Some("/settings/library"));
    }
    crate::metadata::enrich_in_background(app.clone());
}

/// Which drives and network folders are there right now, each looked at once.
struct Drives(std::collections::HashMap<String, bool>);

impl Drives {
    fn look<'a>(paths: impl Iterator<Item = &'a str>, there: &dyn Fn(&str) -> bool) -> Self {
        let mut map = std::collections::HashMap::new();
        for p in paths {
            map.entry(root_of(p)).or_insert_with(|| there(p));
        }
        Drives(map)
    }

    fn there(&self, path: &str) -> bool {
        self.0.get(&root_of(path)).copied().unwrap_or(true)
    }
}

fn root_of(path: &str) -> String {
    match std::path::Path::new(path).components().next() {
        Some(std::path::Component::Prefix(p)) => p.as_os_str().to_string_lossy().to_lowercase(),
        _ => String::new(),
    }
}

/// Whether the drive or network folder a path is on can be reached right now.
fn drive_there(path: &str) -> bool {
    use std::path::{Component, Path};
    match Path::new(path).components().next() {
        Some(Component::Prefix(p)) => Path::new(p.as_os_str()).join("\\").exists(),
        _ => true,
    }
}

/// Re-check that standalone executables still exist.
fn refresh_standalone(app: &AppHandle) -> Result<platforms::Detection, String> {
    let state = app.state::<AppState>();
    let rows: Vec<(i64, Option<String>)> = {
        let conn = state.db.lock().unwrap();
        let mut stmt = conn
            // GTA VI from its hub has no program of its own: the hub starts it.
            .prepare("SELECT id, COALESCE(u_exe_path, exe_path) FROM games WHERE source = 'standalone' AND source_id <> 'stellar:gta6'")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        rows.filter_map(Result::ok).collect()
    };
    // Looked at without holding the library: a network drive that's off can take a while to answer.
    let checked: Vec<(i64, bool)> = rows
        .into_iter()
        .filter(|(_, exe)| exe.as_deref().is_none_or(drive_there))
        .map(|(id, exe)| (id, exe.as_deref().is_some_and(platforms::standalone::exists)))
        .collect();
    let conn = state.db.lock().unwrap();
    for (id, ok) in checked {
        let _ = conn.execute("UPDATE games SET installed = ?1 WHERE id = ?2", rusqlite::params![ok as i64, id]);
    }
    Ok(platforms::Detection { client_path: None, games: vec![], note: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_drive_is_looked_at_once() {
        let looks = std::cell::Cell::new(0);
        let games: Vec<String> = (0..50).map(|i| format!("Z:\\Games\\{i}")).chain(["c:\\a".into(), "C:\\b".into()]).collect();
        let d = Drives::look(games.iter().map(String::as_str), &|p| {
            looks.set(looks.get() + 1);
            !p.starts_with('Z')
        });
        assert_eq!(looks.get(), 2);
        assert!(!d.there("z:\\Games\\new") && d.there("C:\\x") && d.there("D:\\never looked at"));
    }
}
