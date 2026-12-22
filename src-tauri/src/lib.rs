//! Stellar desktop core.

mod analytics;
mod commands;
mod db;
mod discord;
mod discover;
mod error;
mod extras;
mod gta;
mod launcher;
mod localuser;
mod metadata;
mod models;
mod notifications;
mod pcsetup;
mod perf;
mod platforms;
mod safe;
mod scanner;
mod state;
mod store;
mod tray;
mod updater;
#[cfg(windows)]
mod win;
mod worlds;

use state::{AppState, Paths};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

pub fn run() {
    // Started again by itself with administrator rights, only to change one Windows setting.
    if let Some(code) = pcsetup::fix_from_args(std::env::args().skip(1)) {
        std::process::exit(code);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            tray::show_main(app);
            // A desktop shortcut for a GTA VI build, opened while Stellar is already running.
            gta::extras::play_arg(app, &args);
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: Some("stellar".into()) }))
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout))
                .max_file_size(2_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::new()
            .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE)
            .build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .setup(|app| {
            let handle = app.handle().clone();
            let resolver = app.path();
            let data = resolver.app_data_dir()?;
            let cache = resolver.app_cache_dir()?;
            let logs = resolver.app_log_dir()?;
            for d in [&data, &cache, &logs] {
                std::fs::create_dir_all(d)?;
            }
            // Grant the webview read access to the artwork cache at runtime; the static glob is unreliable.
            let art = metadata::artwork_dir(&cache);
            std::fs::create_dir_all(&art)?;
            app.asset_protocol_scope().allow_directory(&art, true)?;
            // Also allow the real path when Windows redirects AppData inside a packaged app's container.
            if let Ok(real) = std::fs::canonicalize(&art) {
                app.asset_protocol_scope().allow_directory(real, true)?;
            }
            let db_path = data.join("stellar.db");
            let db::Opened { conn, restored, lost } = db::open(&db_path).unwrap_or_else(|e| {
                log::error!("the library can't be opened: {}", e.0);
                tell(&format!("Stellar couldn't open your library so it changed nothing. Restart your PC and try again.\n\n{}", e.0));
                std::process::exit(1)
            });
            db::close_orphan_sessions(&conn).ok();
            let retention = db::setting_i64(&conn, "retentionDays", 0);
            analytics::apply_retention(&conn, retention).ok();
            let minimize_to_tray = db::setting_bool(&conn, "minimizeToTray", false);
            let close_to_tray = db::setting_bool(&conn, "closeToTray", true);
            let track_background = db::setting_bool(&conn, "trackInBackground", true);
            let open_at_sign_in = db::setting_bool(&conn, "launchOnStartup", false);
            // Background tracking starts with Windows and then follows what Windows says.
            let first_background = track_background && !db::setting_bool(&conn, "backgroundSetUp", false);
            if first_background {
                let _ = db::set_setting(&conn, "backgroundSetUp", &serde_json::Value::Bool(true));
            }
            let confirm_exit = db::setting_bool(&conn, "confirmExit", false);
            let start_minimized = db::setting_bool(&conn, "startMinimized", false);
            let scan_on_startup = db::setting_bool(&conn, "scanOnStartup", true);

            let http = reqwest::Client::builder()
                .user_agent(concat!("StellarGames/", env!("CARGO_PKG_VERSION"), " (Windows game launcher)"))
                .connect_timeout(Duration::from_secs(10))
                .build()?;

            app.manage(AppState {
                db: Mutex::new(conn),
                paths: Paths { data, cache, logs, db: db_path },
                scan: Mutex::new(Default::default()),
                scan_cancel: AtomicBool::new(false),
                platform_status: Mutex::new(vec![]),
                running: Mutex::new(HashMap::new()),
                launching: Mutex::new(HashMap::new()),
                minimize_to_tray: AtomicBool::new(minimize_to_tray),
                close_to_tray: AtomicBool::new(close_to_tray),
                track_background: AtomicBool::new(track_background),
                confirm_exit: AtomicBool::new(confirm_exit),
                quitting: AtomicBool::new(false),
                http,
            });
            app.manage(updater::PendingUpdate(Mutex::new(None)));
            app.manage(updater::ReadyUpdate(Mutex::new(None)));

            let updated = updater::record_version(&handle);
            notifications::prune(&handle);
            if let Some(at) = restored {
                let when = chrono::DateTime::from_timestamp_millis(at).map(|t| t.with_timezone(&chrono::Local).format("%-d %B at %H:%M").to_string()).unwrap_or_default();
                notifications::notify(&handle, "system", "Your library is back", &format!("It was damaged, most likely by a crash, so Stellar restored its copy from {when}"), None);
            }
            if lost.is_some() {
                notifications::notify(&handle, "system", "Your library was damaged", "There was no good copy so Stellar started a new one and kept the old file in its data folder", Some("/settings/data"));
            }
            tray::setup(&handle)?;

            if first_background {
                use tauri_plugin_autostart::ManagerExt;
                let _ = handle.autolaunch().enable();
            }
            let launched_minimized = std::env::args().any(|a| a == "--minimized");
            // Autostart passes --minimized, and so does an update, though the player was just looking at Stellar then.
            let background = launched_minimized && !updated && (start_minimized || !open_at_sign_in);
            if !background {
                tray::show_main(&handle);
            }

            discord::start();
            launcher::start_monitor(handle.clone());
            gta::refresh_library_size(&handle);
            gta::tidy(&handle);
            let h = handle.clone();
            std::thread::spawn(move || gta::saves::settle(&h));
            gta::extras::play_arg(&handle, &std::env::args().collect::<Vec<_>>());
            if scan_on_startup {
                scanner::start(&handle, None);
            } else {
                metadata::enrich_in_background(handle.clone());
            }
            start_background_jobs(handle);
            log::info!("Stellar {} started", env!("CARGO_PKG_VERSION"));
            Ok(())
        })
        .on_window_event(tray::on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::list_games,
            commands::update_game,
            commands::add_standalone_game,
            commands::remove_game,
            commands::start_scan,
            commands::cancel_scan,
            commands::get_scan_progress,
            commands::get_platform_status,
            commands::find_duplicates,
            commands::merge_games,
            commands::unmerge_game,
            commands::dismiss_duplicate,
            commands::launch_game,
            commands::stop_game,
            commands::get_running_games,
            commands::get_running_since,
            commands::open_platform_client,
            commands::open_store_page,
            commands::open_install_folder,
            commands::open_external_url,
            commands::open_path,
            commands::list_collections,
            commands::create_collection,
            commands::update_collection,
            commands::delete_collection,
            commands::set_collection_games,
            commands::toggle_collection_game,
            commands::list_sessions,
            commands::add_manual_session,
            commands::delete_session,
            commands::clear_sessions,
            commands::analytics_summary,
            commands::list_activity,
            commands::list_notifications,
            commands::mark_notifications_read,
            commands::clear_notifications,
            commands::push_notification,
            commands::get_settings,
            commands::set_setting,
            commands::reset_settings,
            commands::list_downloads,
            commands::list_drives,
            commands::install_game,
            commands::game_extras,
            gta::gta_info,
            gta::gta_hub,
            gta::gta_check_updates,
            gta::gta_releases,
            gta::gta_set_settings,
            gta::gta_set_favorite,
            gta::gta_set_project_options,
            gta::gta_install,
            gta::gta_cancel,
            gta::gta_uninstall,
            gta::gta_adopt,
            gta::gta_identify_folder,
            gta::extras::gta_custom_starts,
            gta::extras::gta_custom_add,
            gta::extras::gta_move,
            gta::extras::gta_shortcut,
            gta::extras::gta_help_report,
            gta::doctor::gta_health,
            gta::doctor::gta_build_advice,
            gta::rollback::gta_rollback,
            gta::rollback::gta_forget_previous,
            localuser::local_user,
            gta::gta_launch,
            gta::multiplayer::gta_mp,
            gta::multiplayer::gta_mp_servers,
            gta::multiplayer::gta_mp_install,
            gta::multiplayer::gta_mp_join,
            gta::multiplayer::gta_mp_name,
            gta::multiplayer::gta_mp_open,
            gta::multiplayer::gta_mp_add,
            gta::multiplayer::gta_mp_forget,
            gta::gta_stop,
            gta::gta_leftover,
            gta::gta_close_leftover,
            gta::gta_send_input,
            gta::gta_accepts_input,
            pcsetup::gta_pc_checks,
            pcsetup::gta_pc_fix,
            gta::gta_running,
            gta::gta_log,
            gta::gta_setup,
            gta::gta_companion,
            gta::saves::gta_saves,
            gta::saves::gta_save_use,
            gta::saves::gta_save_new,
            gta::saves::gta_save_rename,
            gta::saves::gta_save_duplicate,
            gta::saves::gta_save_copy_into,
            gta::saves::gta_save_delete,
            gta::saves::gta_save_versions,
            gta::saves::gta_save_restore_version,
            gta::saves::gta_save_health,
            gta::saves::gta_save_repair,
            gta::saves::gta_save_seen,
            gta::saves::gta_save_import,
            gta::saves::gta_save_export,
            gta::saves::gta_community_saves,
            gta::saves::gta_community_save_get,
            gta::saves::gta_found_saves,
            gta::saves::gta_found_save_import,
            gta::saves::gta_found_save_update,
            perf::perf_live,
            gta::portwatch::gta_portwatch_mods,
            gta::portwatch::gta_portwatch_install,
            gta::portwatch::gta_portwatch_installed,
            gta::portwatch::gta_portwatch_open,
            gta::portwatch::gta_portwatch_latest,
            gta::portwatch::gta_portwatch_toggle,
            gta::portwatch::gta_portwatch_remove,
            gta::gta_build_config,
            gta::gta_foreign_builds,
            gta::launchers::gta_launchers,
            gta::launchers::gta_bring_over,
            gta::gta_import_cache,
            gta::gta_add_to_library,
            gta::gta_library_id,
            gta::gta_build_config_set,
            gta::options::gta_build_options,
            gta::options::gta_build_option_set,
            gta::options::gta_build_options_share,
            gta::options::profiles::gta_profiles,
            gta::options::profiles::gta_profile_save,
            gta::options::profiles::gta_profile_rename,
            gta::options::profiles::gta_profile_delete,
            gta::options::profiles::gta_profile_use,
            gta::options::profiles::gta_profile_back,
            gta::options::profiles::gta_profile_code,
            gta::options::profiles::gta_code_read,
            gta::options::profiles::gta_code_add,
            gta::gta_mods,
            gta::gta_mod_toggle,
            gta::gta_mod_remove,
            gta::gta_mod_add,
            gta::gta_mod_install_catalog,
            gta::gta_mod_status,
            gta::gta_folders,
            gta::gta_folder_size,
            gta::gta_open,
            gta::gta_clear_cache,
            gta::gta_port_status,
            worlds::fortnite_islands,
            worlds::fortnite_island,
            worlds::roblox_sorts,
            worlds::roblox_search,
            worlds::roblox_experience,
            worlds::roblox_servers,
            worlds::roblox_join,
            commands::open_launcher_downloads,
            commands::cache_image,
            commands::cache_thumb,
            commands::cache_logo,
            commands::clear_cache,
            commands::store_deals,
            commands::store_search,
            commands::store_game,
            commands::store_list,
            commands::store_discover,
            commands::store_for_you,
            commands::store_install_steam,
            worlds::fortnite_island_art,
            worlds::fortnite_discover,
            commands::store_app,
            commands::store_by_steam_app,
            commands::wishlist_list,
            commands::wishlist_add,
            commands::wishlist_remove,
            commands::wishlist_update,
            commands::wishlist_refresh,
            commands::app_info,
            commands::read_logs,
            commands::diagnostics_report,
            commands::write_text_file,
            commands::export_data,
            commands::backup_database,
            commands::restore_database,
            commands::delete_all_data,
            commands::quit_app,
            commands::page_ready,
            updater::check_update,
            updater::download_update,
            updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Stellar");
}

/// A message from Windows itself, for when Stellar can't show its own window.
fn tell(text: &str) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_SETFOREGROUND};
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        // SAFETY: both strings are NUL-terminated and live across the call.
        unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide("Stellar").as_ptr(), MB_ICONERROR | MB_SETFOREGROUND) };
    }
    #[cfg(not(windows))]
    eprintln!("{text}");
}

/// Periodic background work: library rescans, wishlist price checks, retention.
fn start_background_jobs(app: tauri::AppHandle) {
    std::thread::Builder::new()
        .name("background-jobs".into())
        .spawn(move || {
            let mut minutes: u64 = 0;
            loop {
                std::thread::sleep(Duration::from_secs(60));
                minutes += 1;
                if minutes % 10 == 2 {
                    let state = app.state::<AppState>();
                    let conn = state.db.lock().unwrap();
                    if let Err(e) = db::back_up_if_due(&conn, &state.paths.db) {
                        log::warn!("couldn't keep a copy of the library: {}", e.0);
                    }
                }
                let (scan_every, store_on, retention) = {
                    let state = app.state::<AppState>();
                    let conn = state.db.lock().unwrap();
                    (
                        db::setting_i64(&conn, "backgroundScanMinutes", 30).max(0) as u64,
                        db::setting_bool(&conn, "storeEnabled", true),
                        db::setting_i64(&conn, "retentionDays", 0),
                    )
                };
                if scan_every > 0 && minutes.is_multiple_of(scan_every) {
                    scanner::start(&app, None);
                }
                if store_on && minutes.is_multiple_of(360) {
                    let a = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = store::refresh(&a).await;
                    });
                }
                if minutes.is_multiple_of(720) {
                    let state = app.state::<AppState>();
                    let conn = state.db.lock().unwrap();
                    let _ = analytics::apply_retention(&conn, retention);
                    drop(conn);
                    notifications::prune(&app);
                }
            }
        })
        .ok();
}
