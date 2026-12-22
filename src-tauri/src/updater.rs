//! Self-update via tauri-plugin-updater; packages are signed and verified against the public key in tauri.conf.json.

use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where Stellar learns about updates. A build can point elsewhere to try one out.
const STABLE_URL: &str = match option_env!("STELLAR_UPDATE_URL") {
    Some(u) => u,
    None => "https://github.com/stellar-launcher/stellar/releases/latest/download/latest.json",
};
const BETA_URL: &str = match option_env!("STELLAR_UPDATE_URL_BETA") {
    Some(u) => u,
    None => "https://github.com/stellar-launcher/stellar/releases/download/updater-beta/latest.json",
};

pub struct PendingUpdate(pub Mutex<Option<Update>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
    date: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
    phase: &'static str,
}

#[tauri::command]
pub async fn check_update(app: AppHandle, channel: String) -> AppResult<Option<UpdateInfo>> {
    {
        let state = app.state::<AppState>();
        let conn = state.db.lock().unwrap();
        if !db::setting_bool(&conn, "updateChecks", true) {
            return Err(AppError::msg("Update checks are turned off in Settings → Privacy"));
        }
    }
    let url = if channel == "beta" { BETA_URL } else { STABLE_URL };
    let closing = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![url.parse().map_err(|_| AppError::msg("The update address isn't valid"))?])
        .map_err(|e| AppError::msg(e.to_string()))?
        // The installer ends Stellar right away, so what's being played is written down first.
        .on_before_exit(move || {
            crate::launcher::close_all_sessions(&closing);
            closing.cleanup_before_exit();
        })
        .build()
        .map_err(|e| AppError::msg(e.to_string()))?;
    let update = updater.check().await.map_err(|e| {
        log::warn!("update check failed: {e}");
        AppError::msg("Couldn't check for updates so try again later")
    })?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *app.state::<PendingUpdate>().0.lock().unwrap() = update;
    Ok(info)
}

/// An update downloaded ahead of time, so installing it is quick: its version and its bytes.
pub struct ReadyUpdate(pub Mutex<Option<(String, Vec<u8>)>>);

/// Downloads the update found by the last check without installing it; emits `stellar://update-progress`.
#[tauri::command]
pub async fn download_update(app: AppHandle) -> AppResult<()> {
    let update = app.state::<PendingUpdate>().0.lock().unwrap().clone().ok_or_else(|| AppError::msg("No update is ready so check for updates first"))?;
    if app.state::<ReadyUpdate>().0.lock().unwrap().as_ref().map(|(v, _)| v == &update.version).unwrap_or(false) {
        let _ = app.emit("stellar://update-progress", UpdateProgress { downloaded: 0, total: None, phase: "ready" });
        return Ok(());
    }
    let mut downloaded: u64 = 0;
    let app2 = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = app2.emit("stellar://update-progress", UpdateProgress { downloaded, total, phase: "downloading" });
            },
            || {},
        )
        .await
        .map_err(|e| {
            log::error!("update download failed: {e}");
            AppError::msg("The update couldn't be downloaded so check your connection and try again")
        })?;
    *app.state::<ReadyUpdate>().0.lock().unwrap() = Some((update.version.clone(), bytes));
    let _ = app.emit("stellar://update-progress", UpdateProgress { downloaded: 0, total: None, phase: "ready" });
    Ok(())
}

/// Installs the update (downloading first if needed) after checking its signature; Stellar then restarts.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> AppResult<()> {
    let update = app.state::<PendingUpdate>().0.lock().unwrap().clone().ok_or_else(|| AppError::msg("No update is ready so check for updates first"))?;
    if crate::gta::hub_running() {
        return Err(AppError::msg("Close GTA VI first so its progress is kept and then update"));
    }
    if crate::gta::hub_busy() {
        return Err(AppError::msg("The GTA VI hub is still working so update once that's done"));
    }
    let ready = app.state::<ReadyUpdate>().0.lock().unwrap().take().filter(|(v, _)| v == &update.version).map(|(_, b)| b);
    let bytes = match ready {
        Some(b) => b,
        None => {
            download_update(app.clone()).await?;
            app.state::<ReadyUpdate>().0.lock().unwrap().take().map(|(_, b)| b).ok_or_else(|| AppError::msg("The update couldn't be downloaded"))?
        }
    };
    {
        // Its notes, for the history once the new version really starts.
        let state = app.state::<AppState>();
        let conn = state.db.lock().unwrap();
        let _ = db::set_setting(&conn, PENDING_NOTES, &serde_json::json!({ "version": update.version, "notes": update.body }));
    }
    let _ = app.emit("stellar://update-progress", UpdateProgress { downloaded: 0, total: None, phase: "installing" });
    // The installer closes Stellar right away, so the update screen first gets a moment to say what's happening.
    tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
    update.install(bytes).map_err(|e| {
        log::error!("update install failed: {e}");
        AppError::msg("The update couldn't be installed and nothing was changed")
    })?;
    let _ = app.emit("stellar://update-progress", UpdateProgress { downloaded: 0, total: None, phase: "installed" });
    Ok(())
}

/// The setting that keeps an update's notes while it installs.
const PENDING_NOTES: &str = "pendingUpdateNotes";

/// Records a new version at its first start, however it was installed. True after an update from inside Stellar.
pub fn record_version(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    let current = app.package_info().version.to_string();
    let last = db::setting_str(&conn, "lastRunVersion", "");
    let mut updated = false;
    if last != current {
        let pending = db::get_setting(&conn, PENDING_NOTES).filter(|p| p["version"] == current.as_str());
        updated = pending.is_some();
        let exists: bool = conn
            .query_row("SELECT COUNT(*) FROM update_history WHERE version = ?1", [&current], |r| r.get::<_, i64>(0))
            .map(|n| n > 0)
            .unwrap_or(false);
        if !exists {
            let notes = pending.and_then(|p| p["notes"].as_str().map(String::from));
            let _ = conn.execute(
                "INSERT INTO update_history (version, from_version, installed_at, notes) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![current, if last.is_empty() { None } else { Some(last) }, now_ms(), notes],
            );
        }
        let _ = db::set_setting(&conn, "lastRunVersion", &serde_json::json!(current));
    }
    updated
}
