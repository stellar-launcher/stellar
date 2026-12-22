//! Game launching through each platform's official mechanism, plus a process monitor with heartbeat sessions.

use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::time::Duration;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Emitter, Manager};

pub const EV_LAUNCH: &str = "stellar://launch";
const MONITOR_INTERVAL: Duration = Duration::from_secs(4);
const LAUNCH_TIMEOUT_MS: i64 = 180_000;
const MIN_SESSION_SEC: i64 = 30;
/// A game found running this soon after Stellar starts continues its previous session.
const STARTUP_MS: i64 = 90_000;
const RESUME_MS: i64 = 10 * 60_000;
static APP_START: once_cell::sync::Lazy<i64> = once_cell::sync::Lazy::new(now_ms);

const ALLOWED_URI_PREFIXES: &[&str] = &[
    "steam://",
    "com.epicgames.launcher://",
    "uplay://",
    "origin2://",
    "goggalaxy://",
    "battlenet://",
    "shell:appsfolder\\",
];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LaunchEvent {
    pub game_id: i64,
    pub state: &'static str,
    pub message: Option<String>,
}

fn emit(app: &AppHandle, game_id: i64, state: &'static str, message: Option<String>) {
    let _ = app.emit(EV_LAUNCH, LaunchEvent { game_id, state, message });
}

/// Split a command line into arguments, honouring double quotes.
pub fn split_args(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut in_q = false;
    let mut has = false;
    for c in s.chars() {
        match c {
            '"' => {
                in_q = !in_q;
                has = true;
            }
            c if c.is_whitespace() && !in_q => {
                if has {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            c => {
                cur.push(c);
                has = true;
            }
        }
    }
    if has {
        out.push(cur);
    }
    out
}

pub fn uri_allowed(uri: &str) -> bool {
    let l = uri.to_lowercase();
    ALLOWED_URI_PREFIXES.iter().any(|p| l.starts_with(p))
}

fn open_uri(uri: &str) -> AppResult<()> {
    if !uri_allowed(uri) {
        return Err(AppError::msg("This game's launch link isn't a recognised platform link"));
    }
    if uri.to_lowercase().starts_with("shell:") {
        Command::new("explorer.exe").arg(uri).spawn().map_err(|e| AppError::msg(format!("Couldn't start the game: {e}")))?;
        return Ok(());
    }
    tauri_plugin_opener::open_url(uri, None::<&str>).map_err(|e| {
        log::warn!("open_url failed for {uri}: {e}");
        AppError::msg("The launcher didn't respond so check it's installed")
    })
}

/// Starts a program that asks for administrator rights, through Windows' own question.
#[cfg(windows)]
fn start_as_admin(cmd: &Command) -> Result<(), i32> {
    use crate::win::{arg_line, wide};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy()).collect();
    let (file, args) = (wide(cmd.get_program()), wide(arg_line(&args)));
    let dir = wide(cmd.get_current_dir().unwrap_or(std::path::Path::new("")));
    // SAFETY: every string is NUL-terminated and lives across the call.
    let code = unsafe { ShellExecuteW(std::ptr::null_mut(), wide("runas").as_ptr(), file.as_ptr(), args.as_ptr(), dir.as_ptr(), SW_SHOWNORMAL) } as isize;
    if code > 32 { Ok(()) } else { Err(code as i32) }
}

#[cfg(not(windows))]
fn start_as_admin(_cmd: &Command) -> Result<(), i32> {
    Err(0)
}

pub fn launch(app: &AppHandle, id: i64) -> AppResult<()> {
    let state = app.state::<AppState>();
    let (mut game, (user_exe, user_dir, user_args)) = {
        let conn = state.db.lock().unwrap();
        let g = db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?;
        let own: (Option<String>, Option<String>, Option<String>) = conn
            .query_row("SELECT u_exe_path, u_working_dir, u_launch_args FROM games WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap_or_default();
        (g, own)
    };
    if user_exe.is_some() {
        // The player's own program: the launcher's folder and arguments aren't for it.
        (game.working_dir, game.launch_args) = (user_dir, user_args);
    }
    // Battle.net's links only open a game's page; its program starts the game.
    let by_program = user_exe.is_some() || (game.source == "battlenet" && game.exe_path.as_deref().is_some_and(|e| std::path::Path::new(e).is_file()));
    // A copy merged into another game is shown and counted as that one.
    let id = game.merged_into.unwrap_or(id);
    if !game.installed {
        return Err(AppError::msg(format!("{} isn't installed so install it from its own launcher first", game.title)));
    }
    if state.running.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg(format!("{} is already running", game.title)));
    }
    // Pressed twice: the first press is still starting it.
    if state.launching.lock().unwrap().get(&id).is_some_and(|t| now_ms() - t < 5000) {
        return Ok(());
    }
    state.launching.lock().unwrap().insert(id, now_ms());
    emit(app, id, "launching", None);

    // GTA VI added from its hub: Stellar starts the hub's chosen build itself.
    let result = if game.launch_uri.as_deref() == Some(crate::gta::LIBRARY_URI) {
        crate::gta::play_from_library(app)
    } else if let Some(uri) = game.launch_uri.as_ref().filter(|_| !by_program) {
        open_uri(uri)
    } else if let Some(exe) = &game.exe_path {
        let mut cmd = Command::new(exe);
        if let Some(wd) = game.working_dir.as_ref().filter(|w| std::path::Path::new(w).is_dir()) {
            cmd.current_dir(wd);
        } else if let Some(parent) = std::path::Path::new(exe).parent() {
            cmd.current_dir(parent);
        }
        if let Some(args) = &game.launch_args {
            cmd.args(split_args(args));
        }
        let lower = exe.to_lowercase();
        if lower.ends_with(".lnk") || lower.ends_with(".url") {
            // Shortcuts are opened by the shell, like double-clicking them.
            tauri_plugin_opener::open_path(exe, None::<&str>).map_err(|e| AppError::msg(format!("Couldn't open the shortcut: {e}")))
        } else {
            match cmd.spawn() {
                Ok(_) => Ok(()),
                // 740: it only runs as administrator, which Windows asks the player about.
                Err(e) if e.raw_os_error() == Some(740) => start_as_admin(&cmd).map_err(|_| AppError::msg(format!("{} needs administrator rights and Windows didn't get your yes", game.title))),
                Err(e) => {
                    log::warn!("spawn failed for {exe}: {e}");
                    Err(AppError::msg(format!("Couldn't start {} so check the program in its launch options", game.title)))
                }
            }
        }
    } else if let Some(uri) = &game.launch_uri {
        open_uri(uri)
    } else {
        Err(AppError::msg(format!(
            "Stellar doesn't know how to start {} yet so open it from its launcher or set a program in its launch options",
            game.title
        )))
    };

    let conn = state.db.lock().unwrap();
    match &result {
        Ok(()) => {
            let _ = db::add_activity(&conn, Some(id), "launched", Some(&game.source));
        }
        Err(e) => {
            state.launching.lock().unwrap().remove(&id);
            let _ = db::add_activity(&conn, Some(id), "launch_failed", Some(&e.0));
            drop(conn);
            emit(app, id, "failed", Some(e.0.clone()));
            crate::notifications::notify(app, "launch", &format!("{} didn't start", game.title), &e.0, Some(&format!("/game/{id}")));
        }
    }
    result
}

struct Watch {
    id: i64,
    /// The folder its programs are in, or the one program itself.
    prefix: String,
    track: bool,
    title: String,
    /// The picture Discord shows for it.
    cover: Option<String>,
    /// GTA VI added from its hub: watched through the game's folder and the builds' folders.
    gta: bool,
}

struct Watches {
    list: Vec<Watch>,
    track_all: bool,
    presence: bool,
    /// The Library's GTA VI, when it's there: counted as running while a hub build runs.
    gta_id: Option<i64>,
}

fn watch_list(app: &AppHandle) -> Watches {
    let state = app.state::<AppState>();
    let (rows, track_all, presence) = {
        let conn = state.db.lock().unwrap();
        let track_all = db::setting_bool(&conn, "trackPlaytime", true);
        let presence = db::setting_bool(&conn, "discordPresence", true);
        let rows = conn
            .prepare(
                "SELECT p.id, g.install_path, p.exclude_tracking, COALESCE(p.u_title, p.title), COALESCE(p.u_cover_url, p.cover_url), g.launch_uri, p.logo_url, p.source, p.source_id,
                        COALESCE(g.u_exe_path, g.exe_path), g.u_exe_path
                 FROM games g JOIN games p ON p.id = COALESCE(g.merged_into, g.id)
                 WHERE g.installed = 1 AND (g.install_path IS NOT NULL OR g.u_exe_path IS NOT NULL OR g.launch_uri = ?1)",
            )
            .and_then(|mut stmt| {
                stmt.query_map([crate::gta::LIBRARY_URI], |r| {
                    let gta = r.get::<_, Option<String>>(5)?.as_deref() == Some(crate::gta::LIBRARY_URI);
                    // Discord picture: the logo on a clear background, else the cover.
                    let (cover, logo) = (r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(6)?);
                    let picture = if gta {
                        logo.filter(|l| l.starts_with("https://"))
                    } else {
                        crate::discord::picture(&r.get::<_, Option<String>>(7)?.unwrap_or_default(), &r.get::<_, Option<String>>(8)?.unwrap_or_default(), logo.as_deref(), cover.as_deref())
                    };
                    let exe = r.get::<_, Option<String>>(9)?;
                    Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, picture, gta, exe, r.get::<_, Option<String>>(10)?))
                })
                .map(|it| it.filter_map(Result::ok).collect::<Vec<_>>())
            })
            .unwrap_or_default();
        (rows, track_all, presence)
    };
    let mut list = vec![];
    let mut gta_id = None;
    for (id, path, excl, title, cover, gta, exe, own) in rows {
        let prefixes = if gta {
            gta_id = Some(id);
            crate::gta::play_dirs(app)
        } else {
            watched(path.as_deref(), exe.as_deref(), own.as_deref())
        };
        for prefix in prefixes {
            list.push(Watch { id, prefix, track: excl == 0, title: title.clone(), cover: cover.clone(), gta });
        }
    }
    Watches { list, track_all, presence, gta_id }
}

/// What to watch for a game: its folder, or its one program in a folder shared with others, and the player's own program.
fn watched(folder: Option<&str>, exe: Option<&str>, own: Option<&str>) -> Vec<String> {
    let clean = |p: Option<&str>| p.unwrap_or_default().to_lowercase().replace('/', "\\");
    let program = |p: Option<&str>| Some(clean(p)).filter(|p| p.ends_with(".exe"));
    let mut out = vec![];
    let mut dir = clean(folder);
    // Never a broad folder like "c:\", which would match everything.
    if dir.trim_end_matches('\\').len() >= 6 {
        if is_shared_folder(&dir) {
            // Downloads or the desktop hold other programs too: only this one is the game.
            out.extend(program(exe));
        } else {
            if !dir.ends_with('\\') {
                dir.push('\\');
            }
            out.push(dir);
        }
    }
    // A program picked in the launch options can be anywhere, like a source port of an old game.
    if let Some(own) = program(own).filter(|p| !out.iter().any(|o| p.starts_with(o))) {
        out.push(own);
    }
    out
}

/// Folders people keep all kinds of programs in: a drive, the profile, the desktop, downloads and the start menu.
pub(crate) fn is_shared_folder(dir: &str) -> bool {
    let d = dir.to_lowercase().replace('/', "\\");
    let d = d.trim_end_matches('\\');
    let var = |v: &str| std::env::var(v).ok().map(|p| p.to_lowercase());
    let homes = ["USERPROFILE", "PUBLIC", "OneDrive"].iter().filter_map(|v| var(v));
    let named = |h: String| ["", "\\desktop", "\\downloads", "\\documents"].iter().any(|f| d == format!("{h}{f}"));
    d.len() <= 3 || homes.into_iter().any(named) || d.ends_with("\\start menu") || d.contains("\\start menu\\programs") || ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(|v| var(v)).any(|p| d == p)
}

pub fn start_monitor(app: AppHandle) {
    // When Stellar started, for picking up a game's session that was going on before.
    once_cell::sync::Lazy::force(&APP_START);
    std::thread::Builder::new()
        .name("process-monitor".into())
        .spawn(move || {
            let mut sys = System::new();
            let refresh = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet);
            let mut tick: u64 = 0;
            let mut w = Watches { list: vec![], track_all: true, presence: true, gta_id: None };
            let (mut outside, mut looked) = (Outside::default(), std::time::Instant::now());
            let mut unwritten: HashMap<i64, u64> = HashMap::new();
            loop {
                if tick.is_multiple_of(8) {
                    w = watch_list(&app);
                }
                tick += 1;
                sys.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
                let mut now_running: HashSet<i64> = HashSet::new();
                // Each running game's processes, for its live graphs.
                let mut pids: HashMap<i64, Vec<u32>> = HashMap::new();
                for (pid, p) in sys.processes() {
                    let Some(exe) = p.exe() else { continue };
                    if let Some(x) = owner_of(&w.list, &exe.to_string_lossy().to_lowercase()) {
                        now_running.insert(x.id);
                        pids.entry(x.id).or_default().push(pid.as_u32());
                    }
                }
                crate::perf::watch_games(&pids);
                // A build started from the hub is running from its first second; its playtime starts once it's playable.
                let hub = crate::gta::hub_running();
                // How long this look covers. A PC that slept in between counts as a moment, not as hours played.
                let step = looked.elapsed().min(LOOK_MAX);
                let slept = (looked.elapsed() - step).as_millis() as i64;
                if slept > 0 {
                    STARTED.lock().unwrap().values_mut().for_each(|t| *t += slept);
                }
                let mut played = crate::gta::take_played();
                if let Some(id) = w.gta_id {
                    if hub {
                        now_running.insert(id);
                    } else if now_running.contains(&id) {
                        let up = pids.get(&id).is_some_and(|p| crate::gta::looks_playable(p));
                        played += outside.step(up, step);
                    }
                }
                looked = std::time::Instant::now();
                update_running(&app, &now_running, &w.list, w.track_all, w.gta_id.map(|id| (id, played)), step, &mut unwritten);
                update_presence(&app, &w);
                // Until the next look, or sooner when a game was just closed from Stellar.
                let (flag, bell) = &*WAKE;
                let (mut woken, _) = bell.wait_timeout_while(flag.lock().unwrap(), MONITOR_INTERVAL, |w| !*w).unwrap();
                *woken = false;
            }
        })
        .ok();
}

/// Playtime of a GTA VI that Stellar didn't start itself, so there's no log to say when it's playable.
#[derive(Default)]
struct Outside {
    up_secs: u64,
}

impl Outside {
    /// Seconds to count for this look: none until its window has been up without making shaders for a while.
    fn step(&mut self, playable: bool, since: Duration) -> i64 {
        let secs = since.as_secs_f32().round().min(10.0) as u64;
        self.up_secs = if playable { self.up_secs + secs } else { 0 };
        if self.up_secs > 12 { secs as i64 } else { 0 }
    }
}

/// Has the monitor look again right away.
static WAKE: once_cell::sync::Lazy<(std::sync::Mutex<bool>, std::sync::Condvar)> = once_cell::sync::Lazy::new(Default::default);

fn wake_monitor() {
    *WAKE.0.lock().unwrap() = true;
    WAKE.1.notify_all();
}

/// The game a program (lower-case path) belongs to: the closest install folder containing it.
fn owner_of<'a>(list: &'a [Watch], exe: &str) -> Option<&'a Watch> {
    list.iter()
        .filter(|x| exe.starts_with(&x.prefix) && (!x.gta || crate::gta::is_play_exe(exe, std::slice::from_ref(&x.prefix))))
        .max_by_key(|x| x.prefix.len())
}

/// How long a game gets to save and close by itself, and to be gone once it's forced.
const CLOSE_WAIT: Duration = Duration::from_secs(10);
const FORCE_WAIT: Duration = Duration::from_secs(5);

/// The programs of one game running right now. Never Stellar itself.
fn game_pids(list: &[Watch], id: i64) -> Vec<sysinfo::Pid> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    sys.processes()
        .iter()
        .filter(|(pid, p)| {
            pid.as_u32() != std::process::id() && p.exe().and_then(|e| owner_of(list, &e.to_string_lossy().to_lowercase())).is_some_and(|w| w.id == id)
        })
        .map(|(pid, _)| *pid)
        .collect()
}

/// Closes a running game like clicking its X; returns false if still open, and only `force` ends it outright.
pub fn stop(app: &AppHandle, id: i64, force: bool) -> AppResult<bool> {
    let state = app.state::<AppState>();
    if !state.running.lock().unwrap().contains_key(&id) {
        return Ok(true);
    }
    let w = watch_list(app);
    let hub = || w.gta_id == Some(id) && crate::gta::hub_running();
    let pids = game_pids(&w.list, id);
    if force {
        if hub() {
            crate::gta::stop_hub(app);
        }
        end_processes(&pids);
    } else if ask_to_close(&pids) == 0 && (!pids.is_empty() || hub()) {
        // No window to ask, such as a game still starting or one Windows keeps out of reach.
        return Ok(false);
    }
    let until = std::time::Instant::now() + if force { FORCE_WAIT } else { CLOSE_WAIT };
    while hub() || !game_pids(&w.list, id).is_empty() {
        if std::time::Instant::now() > until {
            if force {
                return Err(AppError::msg("Windows wouldn't let Stellar close it so close it from the game itself"));
            }
            return Ok(false);
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    // Back once the library knows too, so its button never shows a game that's gone.
    wake_monitor();
    for _ in 0..50 {
        if !state.running.lock().unwrap().contains_key(&id) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(true)
}

pub(crate) fn end_processes(pids: &[sysinfo::Pid]) {
    // Not sysinfo's own kill, which runs a hidden taskkill for each.
    #[cfg(windows)]
    for pid in pids {
        if let Err(e) = crate::win::end_process(pid.as_u32()) {
            log::warn!("couldn't end process {pid}: {e}");
        }
    }
    #[cfg(not(windows))]
    let _ = pids;
}

/// Asks these programs' main windows to close, as their X does. Returns how many were asked.
#[cfg(windows)]
pub(crate) fn ask_to_close(pids: &[sysinfo::Pid]) -> usize {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindow, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, GW_OWNER, WM_CLOSE};
    struct Ask {
        pids: HashSet<u32>,
        asked: usize,
    }
    // SAFETY: `ask` is the Ask passed to EnumWindows below, alive for the whole call.
    unsafe extern "system" fn each(hwnd: HWND, ask: LPARAM) -> i32 {
        let ask = &mut *(ask as *mut Ask);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if ask.pids.contains(&pid) && IsWindowVisible(hwnd) != 0 && GetWindow(hwnd, GW_OWNER).is_null() && PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0 {
            ask.asked += 1;
        }
        1
    }
    let mut ask = Ask { pids: pids.iter().map(|p| p.as_u32()).collect(), asked: 0 };
    if !ask.pids.is_empty() {
        unsafe {
            EnumWindows(Some(each), &mut ask as *mut _ as LPARAM);
        }
    }
    ask.asked
}

#[cfg(not(windows))]
pub(crate) fn ask_to_close(_pids: &[sysinfo::Pid]) -> usize {
    0
}

/// The most one look can add to a game's time.
const LOOK_MAX: Duration = Duration::from_secs(10);

/// How much play a crash of the PC can lose, in ms.
const WRITE_EVERY_MS: u64 = 15_000;

/// Starts and ends sessions for what's running. `gta` is GTA VI and the seconds it was playable since last time.
fn update_running(app: &AppHandle, now_running: &HashSet<i64>, watches: &[Watch], track_all: bool, gta: Option<(i64, i64)>, step: Duration, unwritten: &mut HashMap<i64, u64>) {
    let state = app.state::<AppState>();
    let now = now_ms();
    let titles: HashMap<i64, &Watch> = watches.iter().map(|w| (w.id, w)).collect();
    let mut running = state.running.lock().unwrap();
    let conn = state.db.lock().unwrap();

    // Started
    for id in now_running {
        if running.contains_key(id) {
            continue;
        }
        let track = track_all && titles.get(id).map(|w| w.track).unwrap_or(false);
        // Already running when Stellar started: the same sitting goes on instead of restarting.
        let resumed = if track && now - *APP_START < STARTUP_MS { db::resume_session(&conn, *id, now, RESUME_MS).ok().flatten() } else { None };
        let waits = gta.is_some_and(|(g, _)| g == *id);
        let session = if track { resumed.or_else(|| if waits { None } else { db::start_session(&conn, *id, now).ok() }) } else { None };
        if let Some(start) = resumed.and_then(|sid| db::session_start(&conn, sid, now).ok()) {
            STARTED.lock().unwrap().insert(*id, start);
        }
        running.insert(*id, session);
        state.launching.lock().unwrap().remove(id);
        emit(app, *id, "running", None);
    }
    // GTA VI's session starts once it's playable and grows only while it is.
    if let Some((id, secs)) = gta.filter(|(_, secs)| *secs > 0) {
        if let Some(session) = running.get_mut(&id) {
            if session.is_none() && track_all && titles.get(&id).is_some_and(|w| w.track) {
                let start = now - secs * 1000;
                *session = db::start_session(&conn, id, start).ok();
                STARTED.lock().unwrap().insert(id, start);
            }
            if let Some(sid) = *session {
                let _ = db::add_played(&conn, sid, secs);
            }
        }
    }
    // Everything else grows by each look, written down now and then and when it ends.
    for (id, session) in running.iter() {
        let Some(sid) = session.filter(|_| gta.is_none_or(|(g, _)| g != *id)) else { continue };
        let ms = unwritten.entry(sid).or_default();
        *ms += step.as_millis() as u64;
        if *ms >= WRITE_EVERY_MS || !now_running.contains(id) {
            let _ = db::add_played(&conn, sid, (*ms / 1000) as i64);
            *ms %= 1000;
        }
    }
    unwritten.retain(|sid, _| running.values().flatten().any(|s| s == sid));
    // Stopped
    let stopped: Vec<(i64, Option<i64>)> = running.iter().filter(|(id, _)| !now_running.contains(id)).map(|(a, b)| (*a, *b)).collect();
    for (id, session) in stopped {
        running.remove(&id);
        if let Some(sid) = session {
            if let Ok(dur) = db::end_session(&conn, sid, now) {
                if dur < MIN_SESSION_SEC {
                    let _ = conn.execute("DELETE FROM sessions WHERE id = ?1", [sid]);
                } else {
                    let mins = (dur + 30) / 60;
                    let _ = db::add_activity(&conn, Some(id), "played", Some(&format!("{mins}")));
                }
            }
        }
        emit(app, id, "closed", None);
    }
    // Launch timeouts
    let mut launching = state.launching.lock().unwrap();
    // GTA VI's first start can set a build up for longer than that.
    let setting_up = crate::gta::hub_busy().then(|| gta_id(&conn)).flatten();
    let timed_out: Vec<i64> = launching.iter().filter(|(id, t)| now - **t > LAUNCH_TIMEOUT_MS && Some(**id) != setting_up).map(|(id, _)| *id).collect();
    for id in timed_out {
        launching.remove(&id);
        let name = titles.get(&id).map(|w| w.title.clone()).or_else(|| db::get_game(&conn, id).ok().flatten().map(|g| g.title)).unwrap_or_else(|| "The game".into());
        emit(
            app,
            id,
            "closed",
            Some(format!("{name} went to its launcher but Stellar couldn't see the game so this session isn't tracked")),
        );
    }
}

/// GTA VI's id in the Library.
fn gta_id(conn: &rusqlite::Connection) -> Option<i64> {
    conn.query_row("SELECT id FROM games WHERE source = 'standalone' AND source_id = ?1", [crate::gta::LIBRARY_ID], |r| r.get(0)).ok()
}

/// A start that was asked for didn't happen: the button comes back and says why.
pub(crate) fn start_failed(app: &AppHandle, id: i64, why: &str) {
    if app.state::<AppState>().launching.lock().unwrap().remove(&id).is_some() {
        emit(app, id, "failed", Some(why.into()));
    }
}

/// When each running game was first seen, for Discord's elapsed time.
static STARTED: once_cell::sync::Lazy<std::sync::Mutex<HashMap<i64, i64>>> = once_cell::sync::Lazy::new(Default::default);

/// Tells Discord what's being played: the game that started last.
fn update_presence(app: &AppHandle, w: &Watches) {
    let running = running_ids(app);
    let mut started = STARTED.lock().unwrap();
    started.retain(|id, _| running.contains(id));
    for id in &running {
        started.entry(*id).or_insert_with(now_ms);
    }
    let now = started.iter().max_by_key(|(_, t)| **t).map(|(id, t)| (*id, *t));
    let presence = now.filter(|_| w.presence).and_then(|(id, start)| {
        let g = w.list.iter().find(|x| x.id == id)?;
        Some(crate::discord::Presence {
            title: g.title.clone(),
            state: if g.gta { crate::gta::running_build_name().map(|b| format!("With {b}")) } else { None },
            start_ms: start,
            image: g.cover.clone().filter(|c| c.starts_with("https://")),
            asset: g.gta.then(|| "gta6".to_string()),
        })
    });
    crate::discord::set(presence);
}

pub fn running_ids(app: &AppHandle) -> Vec<i64> {
    app.state::<AppState>().running.lock().unwrap().keys().cloned().collect()
}

/// Each running game with when its sitting started (session start, else first seen).
pub fn running_since(app: &AppHandle) -> Vec<(i64, i64)> {
    let state = app.state::<AppState>();
    let running = state.running.lock().unwrap();
    let conn = state.db.lock().unwrap();
    let gta = db::gta_id(&conn);
    let started = STARTED.lock().unwrap();
    running
        .iter()
        .map(|(id, sid)| {
            // GTA VI's timer is the time it was playable.
            let played = sid.filter(|_| gta == Some(*id)).and_then(|s| db::session_start(&conn, s, now_ms()).ok());
            let at = played.or_else(|| started.get(id).copied()).unwrap_or_else(now_ms);
            (*id, at)
        })
        .collect()
}

/// End any open sessions on shutdown.
pub fn close_all_sessions(app: &AppHandle) {
    let state = app.state::<AppState>();
    let running = state.running.lock().unwrap();
    let conn = state.db.lock().unwrap();
    let now = now_ms();
    for sid in running.values().flatten() {
        let _ = db::end_session(&conn, *sid, now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sessions_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE sessions (id INTEGER PRIMARY KEY, game_id INTEGER, started_at INTEGER, ended_at INTEGER, duration_sec INTEGER, kind TEXT); CREATE TABLE games (id INTEGER, source TEXT, source_id TEXT);").unwrap();
        conn
    }

    #[test]
    fn a_program_of_the_players_own_is_watched_too() {
        let doom = watched(Some("D:/Steam/Doom"), Some("C:\\GZDoom\\gzdoom.exe"), Some("C:\\GZDoom\\gzdoom.exe"));
        assert_eq!(doom, ["d:\\steam\\doom\\", "c:\\gzdoom\\gzdoom.exe"]);
        // One inside the game's folder is covered already, and other files aren't programs.
        assert_eq!(watched(Some("D:\\Steam\\Doom"), None, Some("D:\\Steam\\Doom\\bin\\x.exe")).len(), 1);
        assert!(watched(Some("C:\\"), None, Some("C:\\x.lnk")).is_empty());
        assert_eq!(watched(None, None, Some("C:\\Games\\x.exe")), ["c:\\games\\x.exe"]);
    }

    #[test]
    fn a_restart_mid_game_carries_on_the_same_session() {
        let conn = sessions_db();
        let t0 = 1_000_000_000;
        let sid = db::start_session(&conn, 7, t0).unwrap();
        // Stellar closes 20 minutes in, and opens again a minute later with the game still running.
        db::add_played(&conn, sid, 20 * 60).unwrap();
        db::end_session(&conn, sid, t0 + 20 * 60_000).unwrap();
        let again = db::resume_session(&conn, 7, t0 + 21 * 60_000, RESUME_MS).unwrap();
        assert_eq!(again, Some(sid));
        db::add_played(&conn, sid, 9 * 60).unwrap();
        let (ended, dur): (Option<i64>, i64) = conn.query_row("SELECT ended_at, duration_sec FROM sessions WHERE id = ?1", [sid], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((ended, dur), (None, 30 * 60), "the minute in between was played too");
        // Long after, it's a new sitting.
        db::end_session(&conn, sid, t0 + 31 * 60_000).unwrap();
        assert_eq!(db::resume_session(&conn, 7, t0 + 60 * 60_000, RESUME_MS).unwrap(), None);
        // Another game's session is never picked up.
        assert_eq!(db::resume_session(&conn, 8, t0 + 31 * 60_000, RESUME_MS).unwrap(), None);
    }

    /// The PC sleeps for nine hours with a game open, or Windows puts a wrong clock right.
    #[test]
    fn sleep_and_clock_changes_are_never_playtime() {
        let conn = sessions_db();
        let t0 = 1_000_000_000_000;
        let sid = db::start_session(&conn, 7, t0).unwrap();
        db::add_played(&conn, sid, 3600).unwrap();
        db::add_played(&conn, sid, Duration::from_secs(9 * 3600).min(LOOK_MAX).as_secs() as i64).unwrap();
        assert_eq!(db::end_session(&conn, sid, t0 + 10 * 3_600_000).unwrap(), 3610);
        // The clock went back a year: the session keeps its length and never ends before it started.
        assert_eq!(db::end_session(&conn, sid, t0 - 365 * 86_400_000).unwrap(), 3610);
        assert_eq!(conn.query_row("SELECT ended_at FROM sessions", [], |r| r.get::<_, i64>(0)).unwrap(), t0);
    }

    #[cfg(windows)]
    #[test]
    fn folders_for_everything_never_belong_to_one_game() {
        let home = std::env::var("USERPROFILE").unwrap();
        for d in [home.clone(), format!("{home}\\Downloads"), format!("{home}\\Desktop\\"), "D:\\".into(), "C:\\Program Files".into()] {
            assert!(is_shared_folder(&d), "{d}");
        }
        for d in [format!("{home}\\Downloads\\Hollow Knight"), "D:\\Games\\Hades".into()] {
            assert!(!is_shared_folder(&d), "{d}");
        }
        // The one program there is the game; the others aren't.
        let list = [watch(1, &format!("{}\\downloads\\game.exe", home.to_lowercase()))];
        assert!(owner_of(&list, &format!("{}\\downloads\\game.exe", home.to_lowercase())).is_some());
        assert!(owner_of(&list, &format!("{}\\downloads\\setup.exe", home.to_lowercase())).is_none());
    }

    #[test]
    fn gta_counts_only_while_it_is_playable() {
        let conn = sessions_db();
        conn.execute("INSERT INTO games VALUES (7, 'standalone', ?1)", [crate::gta::LIBRARY_ID]).unwrap();
        let t0 = 1_000_000_000;
        let sid = db::start_session(&conn, 7, t0).unwrap();
        db::add_played(&conn, sid, 60).unwrap();
        // It starts again and makes shaders for an hour, then is played for two more minutes.
        db::add_played(&conn, sid, 120).unwrap();
        assert_eq!(db::session_start(&conn, sid, t0 + 3_700_000).unwrap(), t0 + 3_700_000 - 180_000);
        assert_eq!(db::end_session(&conn, sid, t0 + 3_720_000).unwrap(), 180);

        // Started outside Stellar: counted once its window has been up for a while, and again after it was busy.
        let mut o = Outside::default();
        let secs = Duration::from_secs(4);
        assert_eq!([true, true, true, true, true, false, true, true].map(|up| o.step(up, secs)), [0, 0, 0, 4, 4, 0, 0, 0]);
    }

    fn watch(id: i64, prefix: &str) -> Watch {
        Watch { id, prefix: prefix.into(), track: true, title: String::new(), cover: None, gta: false }
    }

    #[test]
    fn a_program_belongs_to_the_game_whose_folder_it_lives_in() {
        let list = [watch(1, "d:\\games\\hades\\"), watch(2, "d:\\games\\hades\\mods\\tool\\")];
        let id = |exe: &str| owner_of(&list, exe).map(|w| w.id);
        assert_eq!(id("d:\\games\\hades\\x64\\hades.exe"), Some(1));
        assert_eq!(id("d:\\games\\hades\\mods\\tool\\tool.exe"), Some(2));
        // A folder that only starts with the same name is another game.
        assert_eq!(id("d:\\games\\hades ii\\hades2.exe"), None);
        assert_eq!(id("c:\\windows\\explorer.exe"), None);
    }

    /// Opens a real (see-through) window, so it's run by hand: cargo test -- --ignored closes_a
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn closes_a_window_politely_and_a_stubborn_one_by_force() {
        use std::os::windows::process::CommandExt;
        // Whatever happens, its window goes with the test.
        struct Open(std::process::Child);
        impl Drop for Open {
            fn drop(&mut self) {
                let _ = self.0.kill();
            }
        }
        let open = |stubborn: bool| {
            let veto = if stubborn { "$f.Add_FormClosing({ $_.Cancel = $true });" } else { "" };
            let script = format!(
                "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Opacity = 0; $f.WindowState = 'Minimized'; {veto} [Windows.Forms.Application]::Run($f)"
            );
            let nothing = std::process::Stdio::null;
            let child = Command::new("powershell").args(["-NoProfile", "-Command", &script]).creation_flags(0x0800_0000).stdin(nothing()).stdout(nothing()).stderr(nothing()).spawn().unwrap();
            (sysinfo::Pid::from_u32(child.id()), Open(child))
        };
        let gone = |c: &mut Open, secs: u64| {
            let until = std::time::Instant::now() + Duration::from_secs(secs);
            while std::time::Instant::now() < until {
                if c.0.try_wait().unwrap().is_some() {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            false
        };
        let ask = |pid| (0..150).any(|_| ask_to_close(&[pid]) > 0 || { std::thread::sleep(Duration::from_millis(100)); false });
        let (a, mut a_child) = open(false);
        let (b, mut b_child) = open(true);
        assert!(ask(a) && gone(&mut a_child, 8), "asked nicely, it closes");
        assert!(ask(b) && !gone(&mut b_child, 3), "it may refuse");
        end_processes(&[b]);
        assert!(gone(&mut b_child, 5), "forced, it ends");
        assert_eq!(ask_to_close(&[]), 0);
    }

    #[test]
    fn splits_quoted_arguments() {
        assert_eq!(split_args(r#"--exec="launch Pro" -x"#), vec!["--exec=launch Pro", "-x"]);
        assert_eq!(split_args(r#"/path="C:\Games\My Game" /x"#), vec![r"/path=C:\Games\My Game", "/x"]);
        assert!(split_args("   ").is_empty());
    }

    #[test]
    fn only_platform_uris_are_allowed() {
        assert!(uri_allowed("steam://rungameid/10"));
        assert!(uri_allowed("com.epicgames.launcher://apps/x?action=launch"));
        assert!(uri_allowed("shell:AppsFolder\\Pkg_abc!Game"));
        assert!(!uri_allowed("https://example.com"));
        assert!(!uri_allowed("file:///C:/Windows/System32/cmd.exe"));
        assert!(!uri_allowed("cmd.exe /c del"));
    }
}
