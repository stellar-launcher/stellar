//! Tauri IPC commands. Every command validates its input; the UI gets no raw filesystem, registry or process access.

use crate::error::{AppError, AppResult};
use crate::models::*;
use crate::state::AppState;
use crate::{analytics, db, launcher, metadata, platforms, scanner, store};
use rusqlite::params;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

type S<'a> = State<'a, AppState>;

// ------------------------------------------------------------------ library

#[tauri::command]
pub fn list_games(state: S) -> AppResult<Vec<Game>> {
    db::list_games(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn update_game(app: AppHandle, state: S, id: i64, patch: GamePatch) -> AppResult<Game> {
    let conn = state.db.lock().unwrap();
    for p in [&patch.exe_path, &patch.working_dir].into_iter().flatten().flatten() {
        if !p.trim().is_empty() && !Path::new(p.trim()).exists() {
            return Err(AppError::msg(format!("{p} doesn't exist")));
        }
    }
    let fav_before = db::get_game(&conn, id)?.map(|g| g.favorite);
    db::apply_patch(&conn, id, &patch)?;
    if let (Some(true), Some(false)) = (patch.favorite, fav_before) {
        let _ = db::add_activity(&conn, Some(id), "favorited", None);
    }
    let g = db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?;
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(g)
}

#[tauri::command]
pub fn add_standalone_game(app: AppHandle, state: S, exe_path: String, title: Option<String>) -> AppResult<Game> {
    let d = platforms::standalone::detected_from_exe(&exe_path, title).map_err(AppError)?;
    let conn = state.db.lock().unwrap();
    let (id, _, _) = db::upsert_detected(&conn, &d, now_ms())?;
    db::add_activity(&conn, Some(id), "detected", Some("standalone"))?;
    let g = db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?;
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(g)
}

/// Removes a game from the Stellar library only. Never touches files on disk.
#[tauri::command]
pub fn remove_game(app: AppHandle, state: S, id: i64) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    let g = db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?;
    if g.installed && g.source != "standalone" {
        return Err(AppError::msg("Installed games come back on the next scan so hide it or uninstall it from its launcher"));
    }
    conn.execute("UPDATE games SET merged_into = NULL WHERE merged_into = ?1", [id])?;
    conn.execute("DELETE FROM games WHERE id = ?1", [id])?;
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(())
}

// ------------------------------------------------------------------ scanning

#[tauri::command]
pub fn start_scan(app: AppHandle, platforms: Option<Vec<String>>) -> AppResult<()> {
    if let Some(p) = &platforms {
        if p.iter().any(|x| !platforms::ALL.contains(&x.as_str())) {
            return Err(AppError::msg("Unknown platform"));
        }
    }
    if !scanner::start(&app, platforms) {
        return Err(AppError::msg("A scan is already running"));
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_scan(state: S) {
    state.scan_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn get_scan_progress(state: S) -> ScanProgress {
    state.scan.lock().unwrap().clone()
}

#[tauri::command]
pub fn get_platform_status(state: S) -> Vec<PlatformStatus> {
    let list = state.platform_status.lock().unwrap().clone();
    let conn = state.db.lock().unwrap();
    platforms::ALL
        .iter()
        .map(|p| {
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM games WHERE source = ?1 AND installed = 1", [p], |r| r.get(0))
                .unwrap_or(0);
            list.iter().find(|s| s.platform == *p).cloned().map(|mut s| {
                s.game_count = count;
                s
            }).unwrap_or(PlatformStatus { platform: p.to_string(), detected: false, client_path: None, game_count: count, note: Some("Not scanned yet".into()) })
        })
        .collect()
}

// ------------------------------------------------------------------ duplicates

#[derive(serde::Serialize)]
pub struct DuplicateGroup {
    key: String,
    games: Vec<Game>,
}

#[tauri::command]
pub fn find_duplicates(state: S) -> AppResult<Vec<DuplicateGroup>> {
    let conn = state.db.lock().unwrap();
    let dismissed: Vec<String> = conn
        .prepare("SELECT key FROM duplicate_dismissals")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let mut groups: HashMap<String, Vec<Game>> = HashMap::new();
    for g in db::list_games(&conn)? {
        if g.merged_into.is_some() || g.hidden {
            continue;
        }
        groups.entry(normalize_title(&g.title)).or_default().push(g);
    }
    let mut out: Vec<DuplicateGroup> = groups
        .into_iter()
        .filter(|(k, v)| !k.is_empty() && v.len() > 1 && !dismissed.contains(k))
        .filter(|(_, v)| {
            let first = &v[0].source;
            v.iter().any(|g| &g.source != first)
        })
        .map(|(key, games)| DuplicateGroup { key, games })
        .collect();
    out.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(out)
}

#[tauri::command]
pub fn merge_games(app: AppHandle, state: S, keep_id: i64, merge_ids: Vec<i64>) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    let tx = conn.unchecked_transaction()?;
    for id in merge_ids.iter().filter(|i| **i != keep_id) {
        // Children of the merged entry move to the new primary.
        tx.execute("UPDATE games SET merged_into = ?1 WHERE merged_into = ?2", params![keep_id, id])?;
        tx.execute("UPDATE games SET merged_into = ?1 WHERE id = ?2", params![keep_id, id])?;
        tx.execute(
            "INSERT OR IGNORE INTO collection_games (collection_id, game_id, position) SELECT collection_id, ?1, position FROM collection_games WHERE game_id = ?2",
            params![keep_id, id],
        )?;
        tx.execute("UPDATE games SET favorite = 1 WHERE id = ?1 AND (SELECT favorite FROM games WHERE id = ?2) = 1", params![keep_id, id])?;
    }
    tx.execute("UPDATE games SET merged_into = NULL WHERE id = ?1", [keep_id])?;
    tx.commit()?;
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(())
}

#[tauri::command]
pub fn unmerge_game(app: AppHandle, state: S, id: i64) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE games SET merged_into = NULL WHERE id = ?1", [id])?;
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(())
}

#[tauri::command]
pub fn dismiss_duplicate(state: S, key: String) -> AppResult<()> {
    state.db.lock().unwrap().execute("INSERT OR IGNORE INTO duplicate_dismissals (key) VALUES (?1)", [key])?;
    Ok(())
}

// ------------------------------------------------------------------ launching

/// Off the window's own thread: Windows can ask about administrator rights first, or wake a sleeping disk.
#[tauri::command(async)]
pub fn launch_game(app: AppHandle, id: i64) -> AppResult<()> {
    launcher::launch(&app, id)
}

/// Closes a running game. False when it's still open and only `force` would end it.
#[tauri::command]
pub async fn stop_game(app: AppHandle, id: i64, force: bool) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || launcher::stop(&app, id, force)).await.map_err(|e| AppError::msg(e.to_string()))?
}

#[tauri::command]
pub fn get_running_games(app: AppHandle) -> Vec<i64> {
    launcher::running_ids(&app)
}

/// Running games with when each sitting started, in ms.
#[tauri::command]
pub fn get_running_since(app: AppHandle) -> Vec<(i64, i64)> {
    launcher::running_since(&app)
}

#[tauri::command]
pub fn open_platform_client(platform: String) -> AppResult<()> {
    let target = platforms::client_open_target(&platform).ok_or_else(|| AppError::msg("That launcher isn't installed on this PC."))?;
    if target.to_lowercase().starts_with("shell:") {
        std::process::Command::new("explorer.exe").arg(&target).spawn()?;
        return Ok(());
    }
    if target.contains("://") {
        tauri_plugin_opener::open_url(&target, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
    } else {
        tauri_plugin_opener::open_path(&target, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
    }
}

/// The launcher's own install link for a game (it handles sign-in, ownership and the download).
pub fn install_uri(launch_uri: &str) -> Option<String> {
    if let Some(id) = launch_uri.strip_prefix("steam://rungameid/") {
        let id: String = id.chars().take_while(|c| c.is_ascii_digit()).collect();
        return (!id.is_empty()).then(|| format!("steam://install/{id}"));
    }
    if launch_uri.starts_with("com.epicgames.launcher://apps/") {
        let base = launch_uri.split('?').next()?;
        return Some(format!("{base}?action=install"));
    }
    // Ubisoft Connect: uplay://launch/<id>/0 → uplay://install/<id>
    if let Some(rest) = launch_uri.strip_prefix("uplay://launch/") {
        let id: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        return (!id.is_empty()).then(|| format!("uplay://install/{id}"));
    }
    // EA app: the same launch link with its download switched on.
    if launch_uri.starts_with("origin2://game/launch?") {
        return Some(launch_uri.replace("autoDownload=0", "autoDownload=1"));
    }
    // Battle.net opens the game's page, where its Install button is.
    if launch_uri.starts_with("battlenet://") {
        return Some(launch_uri.to_string());
    }
    None
}

/// System requirements, languages, socials and links for the game page, from public store data.
#[tauri::command]
pub async fn game_extras(app: AppHandle, id: i64) -> AppResult<crate::extras::GameExtras> {
    crate::extras::game_extras(&app, id).await
}

/// Installs a game through its launcher's install link; falls back to the store page or the launcher.
#[tauri::command]
pub fn install_game(app: AppHandle, state: S, id: i64) -> AppResult<String> {
    let game = {
        let conn = state.db.lock().unwrap();
        db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?
    };
    if let Some(uri) = game.launch_uri.as_deref().and_then(install_uri) {
        tauri_plugin_opener::open_url(&uri, None::<&str>).map_err(|e| AppError::msg(e.to_string()))?;
        tuck_launcher_away(app, game.source.clone(), game.source_id.clone());
        // Only Steam and Epic downloads can be followed in Stellar's Downloads page.
        return Ok(if matches!(game.source.as_str(), "steam" | "epic") { "started" } else { "launcher" }.into());
    }
    // GOG Galaxy: the game's view in Galaxy has the Install button.
    if game.source == "gog" {
        if let Some(url) = game.store_url.as_deref().filter(|u| u.starts_with("goggalaxy://openGameView/")) {
            tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| AppError::msg(e.to_string()))?;
            return Ok("launcher".into());
        }
    }
    // Riot Client installs a missing game itself when asked to start it.
    if game.source == "riot" {
        if let (Some(exe), Some(args)) = (game.exe_path.as_deref(), game.launch_args.as_deref()) {
            if std::path::Path::new(exe).file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case("RiotClientServices.exe")).unwrap_or(false) {
                std::process::Command::new(exe).args(args.split_whitespace().filter(|a| a.starts_with("--launch-"))).spawn()?;
                return Ok("launcher".into());
            }
        }
    }
    if game.store_url.is_some() {
        open_store_page(state, id)?;
        return Ok("store".into());
    }
    open_platform_client(game.source)?;
    Ok("client".into())
}

/// Once the launcher's download runs, minimise it and bring Stellar back to the front.
fn tuck_launcher_away(app: AppHandle, source: String, source_id: String) {
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        while started.elapsed() < std::time::Duration::from_secs(300) {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let items = match source.as_str() {
                "steam" => platforms::steam::downloads(),
                "epic" => platforms::epic::downloads(),
                _ => return,
            };
            let running = items
                .iter()
                .any(|d| d.detail.as_deref() == Some(source_id.as_str()) && matches!(d.state.as_str(), "downloading" | "incomplete" | "queued"));
            if running {
                // Give the launcher a moment to close its dialog first.
                std::thread::sleep(std::time::Duration::from_millis(1200));
                let exes: &[&str] = match source.as_str() {
                    "steam" => &["steam.exe", "steamwebhelper.exe"],
                    _ => &["epicgameslauncher.exe", "epicwebhelper.exe"],
                };
                minimize_windows_of(exes);
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                return;
            }
        }
    });
}

/// Minimises the visible top-level windows that belong to the named executables.
#[cfg(windows)]
fn minimize_windows_of(exes: &[&str]) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible, ShowWindow, SW_MINIMIZE};
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let pids: std::collections::HashSet<u32> = sys
        .processes()
        .iter()
        .filter(|(_, p)| exes.iter().any(|e| p.name().to_string_lossy().eq_ignore_ascii_case(e)))
        .map(|(pid, _)| pid.as_u32())
        .collect();
    if pids.is_empty() {
        return;
    }
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> i32 {
        let pids = &*(lparam as *const std::collections::HashSet<u32>);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pids.contains(&pid) && IsWindowVisible(hwnd) != 0 {
            ShowWindow(hwnd, SW_MINIMIZE);
        }
        1
    }
    unsafe {
        EnumWindows(Some(each), &pids as *const _ as LPARAM);
    }
}

#[cfg(not(windows))]
fn minimize_windows_of(_exes: &[&str]) {}

/// Installs a Steam game through Steam's install link; Steam checks the licence.
#[tauri::command]
pub fn store_install_steam(app: AppHandle, appid: u64) -> AppResult<()> {
    if platforms::steam::client_path().is_none() {
        return Err(AppError::msg("Steam isn't installed on this PC."));
    }
    tauri_plugin_opener::open_url(format!("steam://install/{appid}"), None::<&str>).map_err(|e| AppError::msg(e.to_string()))?;
    tuck_launcher_away(app, "steam".into(), appid.to_string());
    Ok(())
}

/// Opens the launcher's own downloads view (to pause, cancel or reorder there).
#[tauri::command]
pub fn open_launcher_downloads(platform: String) -> AppResult<()> {
    let uri = match platform.as_str() {
        "steam" => "steam://open/downloads".to_string(),
        "epic" => "com.epicgames.launcher://apps".to_string(),
        _ => return open_platform_client(platform),
    };
    tauri_plugin_opener::open_url(&uri, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

#[tauri::command]
pub fn open_store_page(state: S, id: i64) -> AppResult<()> {
    let url = {
        let conn = state.db.lock().unwrap();
        db::get_game(&conn, id)?.and_then(|g| g.store_url).ok_or_else(|| AppError::msg("No store page is known for this game"))?
    };
    let ok = url.starts_with("https://")
        || url.starts_with("com.epicgames.launcher://")
        || url.starts_with("goggalaxy://")
        || url.starts_with("uplay://")
        || url.starts_with("ms-windows-store://");
    if !ok {
        return Err(AppError::msg("Unsupported store link"));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

#[tauri::command]
pub fn open_install_folder(state: S, id: i64) -> AppResult<()> {
    let path = {
        let conn = state.db.lock().unwrap();
        db::get_game(&conn, id)?.and_then(|g| g.install_path).ok_or_else(|| AppError::msg("No install folder is known"))?
    };
    if !Path::new(&path).is_dir() {
        return Err(AppError::msg("The install folder no longer exists"));
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

/// Opens web links in the default browser. Only http(s) is allowed.
#[tauri::command]
pub fn open_external_url(url: String) -> AppResult<()> {
    // Windows Update's own page, for PC setup's "Windows is too old".
    if url == "ms-settings:windowsupdate" {
        return tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| AppError::msg(e.to_string()));
    }
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(AppError::msg("Only web links can be opened"));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

#[tauri::command]
pub fn open_path(state: S, path: String) -> AppResult<()> {
    // Only Stellar's own folders may be opened this way.
    let p = PathBuf::from(&path);
    let plain = p.components().all(|c| !matches!(c, std::path::Component::ParentDir));
    let allowed = plain && [&state.paths.data, &state.paths.cache, &state.paths.logs].iter().any(|root| p.starts_with(root));
    if !allowed {
        return Err(AppError::msg("That folder can't be opened from here"));
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

// ------------------------------------------------------------------ collections

fn validate_name(name: &str) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(AppError::msg("Give the collection a name"));
    }
    if n.chars().count() > 80 {
        return Err(AppError::msg("Collection names can be up to 80 characters"));
    }
    Ok(n.to_string())
}

#[tauri::command]
pub fn list_collections(state: S) -> AppResult<Vec<Collection>> {
    db::list_collections(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn create_collection(state: S, name: String, description: Option<String>, rules: Option<serde_json::Value>) -> AppResult<Collection> {
    let name = validate_name(&name)?;
    let conn = state.db.lock().unwrap();
    conn.execute(
        "INSERT INTO collections (name, description, rules, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![name, description.filter(|d| !d.trim().is_empty()), rules.map(|r| r.to_string()), now_ms()],
    )?;
    let id = conn.last_insert_rowid();
    db::list_collections(&conn)?.into_iter().find(|c| c.id == id).ok_or_else(|| AppError::msg("Collection not found"))
}

#[tauri::command]
pub fn update_collection(state: S, id: i64, name: String, description: Option<String>, rules: Option<serde_json::Value>) -> AppResult<()> {
    let name = validate_name(&name)?;
    state.db.lock().unwrap().execute(
        "UPDATE collections SET name = ?1, description = ?2, rules = ?3 WHERE id = ?4",
        params![name, description.filter(|d| !d.trim().is_empty()), rules.map(|r| r.to_string()), id],
    )?;
    Ok(())
}

#[tauri::command]
pub fn delete_collection(state: S, id: i64) -> AppResult<()> {
    state.db.lock().unwrap().execute("DELETE FROM collections WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn set_collection_games(state: S, id: i64, game_ids: Vec<i64>) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM collection_games WHERE collection_id = ?1", [id])?;
    for (pos, g) in game_ids.iter().enumerate() {
        tx.execute("INSERT OR IGNORE INTO collection_games (collection_id, game_id, position) VALUES (?1, ?2, ?3)", params![id, g, pos as i64])?;
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub fn toggle_collection_game(state: S, id: i64, game_id: i64, present: bool) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    if present {
        conn.execute(
            "INSERT OR IGNORE INTO collection_games (collection_id, game_id, position)
             VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM collection_games WHERE collection_id = ?1))",
            params![id, game_id],
        )?;
    } else {
        conn.execute("DELETE FROM collection_games WHERE collection_id = ?1 AND game_id = ?2", params![id, game_id])?;
    }
    Ok(())
}

// ------------------------------------------------------------------ sessions & analytics

#[tauri::command]
pub fn list_sessions(state: S, game_id: Option<i64>) -> AppResult<Vec<Session>> {
    db::list_sessions(&state.db.lock().unwrap(), game_id)
}

#[tauri::command]
pub fn add_manual_session(state: S, game_id: i64, started_at: i64, duration_sec: i64) -> AppResult<()> {
    if !(60..=24 * 3600).contains(&duration_sec) {
        return Err(AppError::msg("A manual session must be between 1 minute and 24 hours"));
    }
    if started_at > now_ms() {
        return Err(AppError::msg("A session can't start in the future"));
    }
    state.db.lock().unwrap().execute(
        "INSERT INTO sessions (game_id, started_at, ended_at, duration_sec, kind) VALUES (?1, ?2, ?3, ?4, 'manual')",
        params![game_id, started_at, started_at + duration_sec * 1000, duration_sec],
    )?;
    Ok(())
}

#[tauri::command]
pub fn delete_session(state: S, id: i64) -> AppResult<()> {
    state.db.lock().unwrap().execute("DELETE FROM sessions WHERE id = ?1 AND ended_at IS NOT NULL", [id])?;
    Ok(())
}

#[tauri::command]
pub fn clear_sessions(state: S) -> AppResult<()> {
    state.db.lock().unwrap().execute("DELETE FROM sessions WHERE ended_at IS NOT NULL", [])?;
    Ok(())
}

#[tauri::command]
pub fn analytics_summary(state: S, since_ms: Option<i64>) -> AppResult<analytics::Summary> {
    analytics::summary(&state.db.lock().unwrap(), since_ms)
}

// ------------------------------------------------------------------ activity & notifications

#[tauri::command]
pub fn list_activity(state: S, limit: i64, game_id: Option<i64>) -> AppResult<Vec<ActivityEvent>> {
    db::list_activity(&state.db.lock().unwrap(), limit.clamp(1, 500), game_id)
}

#[tauri::command]
pub fn list_notifications(state: S) -> AppResult<Vec<AppNotification>> {
    db::list_notifications(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn mark_notifications_read(state: S, ids: Option<Vec<i64>>) -> AppResult<()> {
    let conn = state.db.lock().unwrap();
    match ids {
        Some(ids) => {
            for id in ids {
                conn.execute("UPDATE notifications SET read = 1 WHERE id = ?1", [id])?;
            }
        }
        None => {
            conn.execute("UPDATE notifications SET read = 1", [])?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn clear_notifications(state: S) -> AppResult<()> {
    state.db.lock().unwrap().execute("DELETE FROM notifications", [])?;
    Ok(())
}

#[tauri::command]
pub fn push_notification(app: AppHandle, category: String, title: String, body: String, link: Option<String>) {
    const CATS: &[&str] = &["newGames", "wishlist", "scan", "launch", "appUpdates", "system"];
    if CATS.contains(&category.as_str()) {
        crate::notifications::notify(&app, &category, &title, &body, link.as_deref());
    }
}

// ------------------------------------------------------------------ settings

#[tauri::command]
pub fn get_settings(state: S) -> AppResult<serde_json::Map<String, serde_json::Value>> {
    db::all_settings(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn set_setting(app: AppHandle, state: S, key: String, value: serde_json::Value) -> AppResult<()> {
    if key.is_empty() || key.len() > 64 || !key.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::msg("Invalid setting name"));
    }
    let conn = state.db.lock().unwrap();
    db::set_setting(&conn, &key, &value)?;
    match key.as_str() {
        "minimizeToTray" => state.minimize_to_tray.store(value.as_bool().unwrap_or(false), Ordering::SeqCst),
        "closeToTray" => state.close_to_tray.store(value.as_bool().unwrap_or(true), Ordering::SeqCst),
        "trackInBackground" => state.track_background.store(value.as_bool().unwrap_or(true), Ordering::SeqCst),
        "confirmExit" => state.confirm_exit.store(value.as_bool().unwrap_or(false), Ordering::SeqCst),
        "retentionDays" => {
            let _ = analytics::apply_retention(&conn, value.as_i64().unwrap_or(0));
        }
        // A shorter time takes effect now, not at the next start or twelve hours later.
        "notificationRetentionDays" => {
            drop(conn);
            crate::notifications::prune(&app);
        }
        "fetchArtwork" | "onboardingDone" | "artworkChosen" if value.as_bool() == Some(true) => {
            drop(conn);
            metadata::enrich_in_background(app);
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn reset_settings(state: S) -> AppResult<()> {
    // What Stellar notes for itself isn't a setting: the welcome stays done and its version stays known.
    state.db.lock().unwrap().execute("DELETE FROM settings WHERE key NOT IN ('onboardingDone', 'backgroundSetUp', 'lastRunVersion', 'pendingUpdateNotes')", [])?;
    state.minimize_to_tray.store(false, Ordering::SeqCst);
    state.close_to_tray.store(true, Ordering::SeqCst);
    state.track_background.store(true, Ordering::SeqCst);
    state.confirm_exit.store(false, Ordering::SeqCst);
    Ok(())
}

// ------------------------------------------------------------------ downloads

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    /// e.g. "C:\\"
    root: String,
    label: String,
    free_bytes: u64,
    total_bytes: u64,
    /// Installed games in the library whose install folder is on this drive.
    games: u32,
}

/// Fixed drives on this PC with their free space, read locally (nothing leaves the PC).
#[tauri::command]
pub fn list_drives(state: S) -> AppResult<Vec<DriveInfo>> {
    let games = db::list_games(&state.db.lock().unwrap())?;
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
        const DRIVE_FIXED: u32 = 3;
        let mask = unsafe { GetLogicalDrives() };
        for i in 0..26u32 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = (b'A' + i as u8) as char;
            let root = format!("{letter}:\\");
            let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            if unsafe { GetDriveTypeW(wide.as_ptr()) } != DRIVE_FIXED {
                continue;
            }
            let (mut free, mut total) = (0u64, 0u64);
            if unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), std::ptr::null_mut(), &mut total, &mut free) } == 0 {
                continue;
            }
            let mut name = [0u16; 261];
            let ok = unsafe {
                GetVolumeInformationW(wide.as_ptr(), name.as_mut_ptr(), name.len() as u32, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0)
            };
            let label = if ok != 0 {
                let n = name.iter().position(|&c| c == 0).unwrap_or(0);
                String::from_utf16_lossy(&name[..n])
            } else {
                String::new()
            };
            let prefix = format!("{letter}:");
            let count = games
                .iter()
                .filter(|g| g.installed && g.install_path.as_deref().is_some_and(|p| p.len() >= 2 && p[..2].eq_ignore_ascii_case(&prefix)))
                .count() as u32;
            out.push(DriveInfo { root, label, free_bytes: free, total_bytes: total, games: count });
        }
    }
    let _ = &games;
    Ok(out)
}

#[tauri::command(async)]
pub fn list_downloads(state: S) -> AppResult<Vec<DownloadItem>> {
    let mut items = platforms::steam::downloads();
    items.extend(platforms::epic::downloads());
    let conn = state.db.lock().unwrap();
    for it in &mut items {
        let id: Option<i64> = conn
            .query_row("SELECT id FROM games WHERE source = ?1 AND source_id = ?2", params![it.source, it.detail], |r| r.get(0))
            .ok();
        it.game_id = id;
    }
    Ok(items)
}

// ------------------------------------------------------------------ artwork

#[tauri::command]
pub async fn cache_image(app: AppHandle, url: String) -> AppResult<Option<String>> {
    metadata::cache_image(&app, &url).await
}

#[tauri::command]
pub async fn cache_thumb(app: AppHandle, url: String, width: u32) -> AppResult<Option<String>> {
    metadata::cache_thumb(&app, &url, width).await
}

#[tauri::command]
pub async fn cache_logo(app: AppHandle, url: String) -> AppResult<Option<String>> {
    metadata::cache_logo(&app, &url).await
}

#[tauri::command]
pub fn clear_cache(state: S) -> AppResult<()> {
    metadata::clear_cache(&state.paths.cache)
}

// ------------------------------------------------------------------ store & wishlist

#[tauri::command]
pub async fn store_deals(app: AppHandle, params: HashMap<String, String>) -> AppResult<serde_json::Value> {
    store::deals(&app, params).await
}

#[tauri::command]
pub async fn store_search(app: AppHandle, title: String) -> AppResult<serde_json::Value> {
    store::search(&app, &title).await
}

#[tauri::command]
pub async fn store_game(app: AppHandle, game_id: String) -> AppResult<serde_json::Value> {
    store::game(&app, &game_id).await
}

#[tauri::command]
pub async fn store_list(app: AppHandle) -> AppResult<serde_json::Value> {
    store::stores(&app).await
}

#[tauri::command]
pub async fn store_for_you(app: AppHandle, tags: Vec<String>) -> AppResult<Vec<crate::discover::Item>> {
    crate::discover::for_you(&app, tags).await
}

#[tauri::command]
pub async fn store_discover(app: AppHandle, refresh: Option<bool>) -> AppResult<crate::discover::Discover> {
    crate::discover::discover(&app, refresh.unwrap_or(false)).await
}

#[tauri::command]
pub async fn store_app(app: AppHandle, appid: u64) -> AppResult<crate::discover::StoreApp> {
    crate::discover::app_details(&app, appid).await
}

#[tauri::command]
pub async fn store_by_steam_app(app: AppHandle, appid: u64) -> AppResult<serde_json::Value> {
    store::by_steam_app(&app, appid).await
}

#[tauri::command]
pub fn wishlist_list(state: S) -> AppResult<Vec<store::WishlistItem>> {
    store::list(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn wishlist_add(state: S, deal_game_id: String, title: String, thumb: Option<String>, price: Option<f64>) -> AppResult<()> {
    if !deal_game_id.chars().all(|c| c.is_ascii_digit()) || deal_game_id.is_empty() {
        return Err(AppError::msg("Invalid game"));
    }
    let conn = state.db.lock().unwrap();
    let added = conn.execute(
        "INSERT OR IGNORE INTO wishlist (deal_game_id, title, thumb, current_price, lowest_seen, added_at, last_checked_at)
         VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?5)",
        params![deal_game_id, title.trim(), thumb, price, now_ms()],
    )?;
    if let Some(p) = price.filter(|_| added == 1) {
        let id = conn.last_insert_rowid();
        conn.execute("INSERT INTO price_history (wishlist_id, price, checked_at) VALUES (?1, ?2, ?3)", params![id, p, now_ms()])?;
    }
    Ok(())
}

#[tauri::command]
pub fn wishlist_remove(state: S, id: i64) -> AppResult<()> {
    state.db.lock().unwrap().execute("DELETE FROM wishlist WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn wishlist_update(state: S, id: i64, target_price: Option<f64>, notes: Option<String>) -> AppResult<()> {
    if let Some(t) = target_price {
        if !(0.0..=10_000.0).contains(&t) {
            return Err(AppError::msg("Enter a target price between 0 and 10,000"));
        }
    }
    state.db.lock().unwrap().execute(
        "UPDATE wishlist SET target_price = ?1, notes = ?2 WHERE id = ?3",
        params![target_price, notes.filter(|n| !n.trim().is_empty()), id],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn wishlist_refresh(app: AppHandle) -> AppResult<i64> {
    store::refresh(&app).await
}

// ------------------------------------------------------------------ system

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    name: String,
    os: String,
    os_version: String,
    arch: String,
    data_dir: String,
    log_dir: String,
    cache_dir: String,
    db_path: String,
    db_size_bytes: u64,
    cache_size_bytes: u64,
    game_count: i64,
    session_count: i64,
    schema_version: i64,
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: S) -> AppResult<AppInfo> {
    let conn = state.db.lock().unwrap();
    let game_count: i64 = conn.query_row("SELECT COUNT(*) FROM games", [], |r| r.get(0))?;
    let session_count: i64 = conn.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0))?;
    let db_size = std::fs::metadata(&state.paths.db).map(|m| m.len()).unwrap_or(0)
        + std::fs::metadata(state.paths.db.with_extension("db-wal")).map(|m| m.len()).unwrap_or(0);
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        name: app.package_info().name.clone(),
        os: sysinfo::System::name().unwrap_or_else(|| "Windows".into()),
        os_version: sysinfo::System::long_os_version().unwrap_or_default(),
        arch: std::env::consts::ARCH.into(),
        data_dir: state.paths.data.to_string_lossy().into_owned(),
        log_dir: state.paths.logs.to_string_lossy().into_owned(),
        cache_dir: state.paths.cache.to_string_lossy().into_owned(),
        db_path: state.paths.db.to_string_lossy().into_owned(),
        db_size_bytes: db_size,
        cache_size_bytes: metadata::cache_size(&state.paths.cache),
        game_count,
        session_count,
        schema_version: db::schema_version(&conn),
    })
}

fn latest_log(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "log").unwrap_or(false))
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())
        .map(|e| e.path())
}

#[tauri::command]
pub fn read_logs(state: S, lines: usize) -> AppResult<String> {
    let Some(path) = latest_log(&state.paths.logs) else { return Ok(String::new()) };
    let txt = std::fs::read_to_string(path)?;
    let all: Vec<&str> = txt.lines().collect();
    let start = all.len().saturating_sub(lines.clamp(10, 5000));
    Ok(all[start..].join("\n"))
}

fn redact(s: &str) -> String {
    let mut out = s.to_string();
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let h = home.to_string_lossy().to_string();
        out = out.replace(&h, "%USERPROFILE%").replace(&h.replace('\\', "/"), "%USERPROFILE%");
    }
    if let Ok(user) = std::env::var("USERNAME") {
        if user.len() > 2 {
            out = out.replace(&user, "<user>");
        }
    }
    out
}

/// Plain-text diagnostic report. Personal paths are redacted unless the user opts in.
#[tauri::command]
pub fn diagnostics_report(app: AppHandle, state: S, include_paths: bool) -> AppResult<String> {
    let info = app_info(app.clone(), state.clone())?;
    let statuses = get_platform_status(state.clone());
    let logs = read_logs(state.clone(), 200).unwrap_or_default();
    let scan = state.scan.lock().unwrap().clone();
    let mut r = String::new();
    r.push_str("Stellar diagnostic report\n=======================\n");
    r.push_str(&format!("Generated: {}\n", chrono::Local::now().to_rfc3339()));
    r.push_str(&format!("Version: {}\nOS: {} {} ({})\n", info.version, info.os, info.os_version, info.arch));
    r.push_str(&format!("Database schema: v{}\nGames: {}\nSessions: {}\nDB size: {} bytes\nArtwork cache: {} bytes\n", info.schema_version, info.game_count, info.session_count, info.db_size_bytes, info.cache_size_bytes));
    if include_paths {
        r.push_str(&format!("Data dir: {}\nLog dir: {}\n", info.data_dir, info.log_dir));
    }
    r.push_str("\nPlatforms\n---------\n");
    for s in statuses {
        r.push_str(&format!(
            "{:<11} detected={:<5} installed_games={:<4} {}\n",
            s.platform,
            s.detected,
            s.game_count,
            if include_paths { s.client_path.unwrap_or_default() } else { String::new() }
        ));
    }
    r.push_str(&format!("\nLast scan: phase={} found={} added={} removed={} errors={}\n", scan.phase, scan.found, scan.added, scan.removed, scan.errors.len()));
    for e in &scan.errors {
        r.push_str(&format!("  {}: {}\n", e.platform, e.message));
    }
    r.push_str("\nRecent log (last 200 lines)\n---------------------------\n");
    r.push_str(&logs);
    Ok(if include_paths { r } else { redact(&r) })
}

fn ensure_writable_target(path: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(AppError::msg("Choose a full file path"));
    }
    if let Some(parent) = p.parent() {
        if !parent.is_dir() {
            return Err(AppError::msg("That folder doesn't exist"));
        }
    }
    Ok(p)
}

/// Writes text chosen by the user through a Save dialog (diagnostic reports, CSV exports).
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> AppResult<()> {
    let p = ensure_writable_target(&path)?;
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !["txt", "json", "csv", "log"].contains(&ext.as_str()) {
        return Err(AppError::msg("Only .txt, .json, .csv or .log files can be written"));
    }
    crate::safe::replace(&p, contents)?;
    Ok(())
}

#[tauri::command]
pub fn export_data(state: S, path: String) -> AppResult<()> {
    let p = ensure_writable_target(&path)?;
    let conn = state.db.lock().unwrap();
    let mut out = serde_json::Map::new();
    out.insert("exportedAt".into(), serde_json::json!(now_ms()));
    out.insert("format".into(), serde_json::json!("stellar-export-v1"));
    for table in ["games", "sessions", "collections", "collection_games", "activity", "notifications", "settings", "wishlist", "price_history", "update_history"] {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table}"))?;
        let cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
        let rows: Vec<serde_json::Value> = stmt
            .query_map([], |r| {
                let mut m = serde_json::Map::new();
                for (i, c) in cols.iter().enumerate() {
                    let v = match r.get_ref(i)? {
                        rusqlite::types::ValueRef::Null => serde_json::Value::Null,
                        rusqlite::types::ValueRef::Integer(n) => serde_json::json!(n),
                        rusqlite::types::ValueRef::Real(f) => serde_json::json!(f),
                        rusqlite::types::ValueRef::Text(t) => serde_json::json!(String::from_utf8_lossy(t)),
                        rusqlite::types::ValueRef::Blob(_) => serde_json::Value::Null,
                    };
                    m.insert(c.clone(), v);
                }
                Ok(serde_json::Value::Object(m))
            })?
            .collect::<Result<_, _>>()?;
        out.insert(table.into(), serde_json::Value::Array(rows));
    }
    crate::safe::replace(&p, serde_json::to_string_pretty(&out)?)?;
    Ok(())
}

#[tauri::command]
pub fn backup_database(state: S, path: String) -> AppResult<()> {
    let p = ensure_writable_target(&path)?;
    let conn = state.db.lock().unwrap();
    db::back_up_to(&conn, &p)?;
    Ok(())
}

#[tauri::command]
pub fn restore_database(app: AppHandle, state: S, path: String) -> AppResult<()> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(AppError::msg("Backup file not found"));
    }
    // Validate the backup before touching the live database.
    {
        let check = rusqlite::Connection::open_with_flags(&p, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| AppError::msg("That file isn't a Stellar backup"))?;
        let v = db::schema_version(&check);
        let has_games: bool = check
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='games'", [], |r| r.get::<_, i64>(0))
            .map(|n| n > 0)
            .unwrap_or(false);
        if v < 1 || !has_games {
            return Err(AppError::msg("That file isn't a Stellar backup"));
        }
        if v > db::SCHEMA_VERSION {
            return Err(AppError::msg("That backup is from a newer Stellar so update Stellar first"));
        }
    }
    if !db::is_whole(&p) {
        return Err(AppError::msg("That backup is damaged so your library stays as it is"));
    }
    // Games being played have sessions in the library that's about to go: they start new ones in the other.
    let mut running = state.running.lock().unwrap();
    let mut conn = state.db.lock().unwrap();
    db::back_up_to(&conn, &db::before_restore(&state.paths.db))?;
    conn.restore(rusqlite::MAIN_DB, &p, None::<fn(rusqlite::backup::Progress)>)?;
    db::configure(&conn)?;
    db::migrate(&conn)?;
    db::close_orphan_sessions(&conn)?;
    running.clear();
    drop(running);
    // The tray settings live in memory too, so they follow the restored ones at once.
    state.minimize_to_tray.store(db::setting_bool(&conn, "minimizeToTray", false), Ordering::SeqCst);
    state.close_to_tray.store(db::setting_bool(&conn, "closeToTray", true), Ordering::SeqCst);
    state.track_background.store(db::setting_bool(&conn, "trackInBackground", true), Ordering::SeqCst);
    state.confirm_exit.store(db::setting_bool(&conn, "confirmExit", false), Ordering::SeqCst);
    drop(conn);
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(())
}

#[tauri::command]
pub fn delete_all_data(app: AppHandle, state: S) -> AppResult<()> {
    {
        let conn = state.db.lock().unwrap();
        conn.execute_batch(
            "DELETE FROM collection_games; DELETE FROM collections; DELETE FROM sessions; DELETE FROM activity;
             DELETE FROM notifications; DELETE FROM price_history; DELETE FROM wishlist;
             DELETE FROM duplicate_dismissals; DELETE FROM games; DELETE FROM settings; DELETE FROM update_history;
             VACUUM;",
        )?;
    }
    db::remove_copies(&state.paths.db);
    state.running.lock().unwrap().clear();
    // A picture that's in use stays; the data is gone either way.
    let _ = metadata::clear_cache(&state.paths.cache);
    let _ = app.emit(scanner::EV_LIBRARY, ());
    Ok(())
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: S) {
    state.quitting.store(true, Ordering::SeqCst);
    launcher::close_all_sessions(&app);
    app.exit(0);
}

/// The window can listen now. Returns the page the tray asked for while it was still opening, or "exit".
#[tauri::command]
pub fn page_ready() -> Option<String> {
    crate::tray::page_ready()
}

#[cfg(test)]
mod install_tests {
    use super::install_uri;

    #[test]
    fn builds_official_install_links() {
        assert_eq!(install_uri("steam://rungameid/359550").as_deref(), Some("steam://install/359550"));
        assert_eq!(
            install_uri("com.epicgames.launcher://apps/fn%3A4fe7%3AFortnite?action=launch&silent=true").as_deref(),
            Some("com.epicgames.launcher://apps/fn%3A4fe7%3AFortnite?action=install")
        );
        assert_eq!(install_uri("riotclient://x"), None);
        assert_eq!(install_uri("uplay://launch/635/0").as_deref(), Some("uplay://install/635"));
        assert_eq!(
            install_uri("origin2://game/launch?offerIds=OFB-EAST:1,Origin.OFR.50.0001&autoDownload=0").as_deref(),
            Some("origin2://game/launch?offerIds=OFB-EAST:1,Origin.OFR.50.0001&autoDownload=1")
        );
        assert_eq!(install_uri("battlenet://Pro").as_deref(), Some("battlenet://Pro"));
    }
}
