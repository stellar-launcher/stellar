use crate::models::{PlatformStatus, ScanProgress};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

pub struct Paths {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub logs: PathBuf,
    pub db: PathBuf,
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub paths: Paths,
    pub scan: Mutex<ScanProgress>,
    pub scan_cancel: AtomicBool,
    pub platform_status: Mutex<Vec<PlatformStatus>>,
    /// game id → open session id (None when tracking is disabled for the game)
    pub running: Mutex<HashMap<i64, Option<i64>>>,
    /// games launched from Stellar that are still starting (game id → launch time ms)
    pub launching: Mutex<HashMap<i64, i64>>,
    pub minimize_to_tray: AtomicBool,
    pub close_to_tray: AtomicBool,
    /// Keep tracking with the window closed: closing hides it, and an autostart opens no window.
    pub track_background: AtomicBool,
    pub confirm_exit: AtomicBool,
    pub quitting: AtomicBool,
    pub http: reqwest::Client,
}
