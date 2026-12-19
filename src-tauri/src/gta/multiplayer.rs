//! Multiplayer from the hub: FasterMP and ReVIvedMP join right from Stellar, SixM through its own launcher.

use super::{load_state, mod_dirs, norm, play_dirs, play_programs, portwatch, update_state, HubState, RUNNING};
use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Their ids in the mod market.
pub(super) const FASTER: &str = "fastermp";
const SIXM: &str = "sixm-sixm-win";
const REVIVED: &str = "revivedmp";
/// Just ReVIvedMP's mod, without its launcher, as its docs let other launchers use it.
const REVIVED_HERE: &str = "revivedmp.here";

/// The server a start of the game is for.
pub(super) enum Online {
    /// FasterMP's line for it.
    Faster(String),
    /// A ReVIvedMP server and the player's name there.
    Revived(SavedServer, String),
}

pub const EV_ONLINE: &str = "gta://online";

/// What a server said when it didn't let the player stay.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct OnlineNews {
    title: String,
    body: &'static str,
}

const FASTER_LIST: &str = "https://sixm-servers.vercel.app/api/servers";
const SIXM_LIST: &str = "https://auth.sixm.win/v1/community/servers";
/// The only server SixM's launcher takes from outside.
const SIXM_OFFICIAL: &str = "sixm-official-online";
const LIST_TTL_MS: i64 = 30_000;
const MAX_LIST_BYTES: usize = 8 * 1024 * 1024;

/// A ReVIvedMP server the player added: its launcher shares its public list with nobody else.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SavedServer {
    pub host: String,
    pub port: u16,
    pub name: String,
    /// Its id on ReVIvedMP's list, when the link had one.
    pub server: Option<String>,
}

impl SavedServer {
    fn id(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MpServer {
    id: String,
    name: String,
    description: String,
    players: Option<u32>,
    max: Option<u32>,
    region: Option<String>,
    mode: Option<String>,
    tags: Vec<String>,
    official: bool,
    /// Joins from Stellar; otherwise the player picks it in its launcher.
    direct: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MpPlatform {
    id: &'static str,
    /// Ready to join from Stellar: the mod is in the build, or for SixM its launcher is on this PC.
    installed: bool,
    /// Its own launcher is on this PC.
    launcher: bool,
    /// That launcher has a build to play with.
    set_up: bool,
    /// The player's name on its servers when they join without an account.
    name: String,
    /// The build it plays with, or would.
    build: Option<String>,
    /// That build can't load mods.
    no_mods: bool,
    /// What its launcher asks for the first time.
    build_dir: Option<String>,
    game_dir: Option<String>,
}

// ------------------------------------------------------------------ what's typed by someone else

static HOST: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$").unwrap());
static HEX64: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"^[0-9a-fA-F]{64}$").unwrap());
static UUID: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$").unwrap());

/// "host:port" as two parts, only when it's plainly an address.
fn address(text: &str, default_port: Option<u16>) -> Option<(String, u16)> {
    let t = text.trim();
    let (host, port) = match t.rsplit_once(':') {
        Some((h, p)) => (h, p.parse().ok().filter(|p| *p > 0)?),
        None => (t, default_port?),
    };
    HOST.is_match(host).then(|| (host.to_string(), port))
}

/// Text from a server's owner, on one line and no longer than it has room for.
fn plain(text: &str, most: usize) -> String {
    let one = text.chars().map(|c| if c.is_control() || c.is_whitespace() { ' ' } else { c }).collect::<String>();
    one.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ").chars().take(most).collect()
}

/// A ReVIvedMP join link, or a plain address, as the player pasted it.
fn read_link(text: &str) -> AppResult<SavedServer> {
    let wrong = || AppError::msg("That isn't a ReVIvedMP join link. In its launcher pick a server and choose Copy join link");
    let t = text.trim();
    if t.len() > 1024 {
        return Err(wrong());
    }
    if !t.to_lowercase().starts_with("revivedmp:") {
        let t = t.strip_prefix("udp://").unwrap_or(t).trim_end_matches('/');
        let (host, port) = address(t, Some(7777)).filter(|(h, _)| h.contains('.')).ok_or_else(wrong)?;
        return Ok(SavedServer { name: host.clone(), host, port, server: None });
    }
    let url = tauri::Url::parse(t).map_err(|_| wrong())?;
    let part = |k: &str| url.query_pairs().find(|(q, _)| q == k).map(|(_, v)| v.into_owned());
    if url.host_str() != Some("join") {
        return Err(wrong());
    }
    let (host, port) = part("host").and_then(|h| address(&h, Some(7777))).ok_or_else(wrong)?;
    let name = part("name").map(|n| plain(&n, 64)).filter(|n| !n.is_empty()).unwrap_or_else(|| host.clone());
    Ok(SavedServer { host, port, name, server: part("server").filter(|s| UUID.is_match(s)) })
}

/// The link its launcher takes, made afresh from checked parts.
fn revived_link(s: &SavedServer) -> String {
    let mut url = tauri::Url::parse("revivedmp://join").expect("a fixed address");
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("host", &s.id()).append_pair("name", &s.name);
        if let Some(id) = &s.server {
            q.append_pair("server", id);
        }
    }
    url.into()
}

/// How FasterMP is told which listed server to join: one line it checks against its own list.
fn faster_line(join: &str, fingerprint: &str, name: &str) -> Option<String> {
    let (host, port) = address(join, None)?;
    if !HEX64.is_match(fingerprint) || join != format!("{host}:{port}") {
        return None;
    }
    let n = name.trim_end().to_ascii_lowercase();
    let mode = if n.ends_with(" (free roam)") { "free" } else if n.ends_with(" (story mode)") { "story" } else { "any" };
    Some(format!("{join} {} {mode}", fingerprint.to_lowercase()))
}

// ------------------------------------------------------------------ their server lists

fn tags(v: &serde_json::Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|t| t.as_str()).map(|t| plain(t, 24)).filter(|t| !t.is_empty()).take(6).collect()
}

/// FasterMP's list; each server with the line that joins it.
fn read_faster(v: &serde_json::Value) -> Vec<(MpServer, String)> {
    let rows = v["servers"].as_array().cloned().unwrap_or_default();
    rows.iter()
        .filter_map(|s| {
            let (join, print, full) = (s["join"].as_str()?, s["fingerprint"].as_str()?, s["name"].as_str()?.trim_end());
            let line = faster_line(join, print, full)?;
            let named = s["players"].as_array().map(|p| p.len() as u64).unwrap_or(0);
            // The mode is said beside it, so it isn't repeated in the name.
            let lower = full.to_ascii_lowercase();
            let cut = [" (free roam)", " (story mode)"].iter().find(|m| lower.ends_with(*m)).map(|m| full.len() - m.len()).unwrap_or(full.len());
            let server = MpServer {
                id: format!("{join} {print}"),
                name: plain(&full[..cut], 80),
                description: plain(s["description"].as_str().unwrap_or(""), 300),
                players: Some(s["player_count"].as_u64().unwrap_or(0).max(named) as u32),
                max: s["max_players"].as_u64().map(|m| m as u32),
                region: None,
                mode: Some(if line.ends_with(" story") { "Story mode" } else { "Free roam" }.into()),
                tags: tags(&s["tags"]),
                official: lower.starts_with("faster mp official"),
                direct: true,
            };
            Some((server, line))
        })
        .collect()
}

fn read_sixm(v: &serde_json::Value) -> Vec<(MpServer, String)> {
    let text = |s: &serde_json::Value, k: &str, n: usize| s[k].as_str().map(|t| plain(t, n)).filter(|t| !t.is_empty());
    let rows = v["servers"].as_array().cloned().unwrap_or_default();
    rows.iter()
        .filter_map(|s| {
            let id = s["id"].as_str().filter(|i| i.len() < 80)?;
            let official = id == SIXM_OFFICIAL && s["official"] == true;
            let server = MpServer {
                id: id.into(),
                name: text(s, "name", 80)?,
                description: text(s, "description", 300).unwrap_or_default(),
                players: s["players"].as_u64().map(|p| p as u32),
                max: s["capacity"].as_u64().map(|p| p as u32),
                region: text(s, "region", 24),
                mode: text(s, "gamemode", 24),
                tags: tags(&s["tags"]),
                official,
                direct: official,
            };
            Some((server, String::new()))
        })
        .collect()
}

type Listed = (i64, Vec<(MpServer, String)>);
static LISTS: Lazy<Mutex<HashMap<&'static str, Listed>>> = Lazy::new(Default::default);

async fn get_json(app: &AppHandle, url: &str) -> AppResult<serde_json::Value> {
    let busy = || AppError::msg("The server list doesn't answer right now so try again in a moment");
    let http = app.state::<AppState>().http.clone();
    let res = http.get(url).header("Accept", "application/json").timeout(Duration::from_secs(15)).send().await.map_err(|_| busy())?;
    if !res.status().is_success() || res.content_length().is_some_and(|n| n as usize > MAX_LIST_BYTES) {
        return Err(busy());
    }
    let body = res.bytes().await.map_err(|_| busy())?;
    if body.len() > MAX_LIST_BYTES {
        return Err(busy());
    }
    serde_json::from_slice(&body).map_err(|_| busy())
}

async fn servers(app: &AppHandle, platform: &str, force: bool) -> AppResult<Vec<(MpServer, String)>> {
    let key = match platform {
        FASTER => FASTER,
        SIXM => SIXM,
        _ => return Err(AppError::msg("That one has no list")),
    };
    if let Some((at, list)) = LISTS.lock().unwrap().get(key) {
        if !force && (0..LIST_TTL_MS).contains(&(now_ms() - at)) {
            return Ok(list.clone());
        }
    }
    crate::store::ensure_enabled(app)?;
    let mut list = if key == FASTER {
        read_faster(&get_json(app, FASTER_LIST).await?)
    } else {
        let mut all = vec![];
        let mut url = tauri::Url::parse(SIXM_LIST).expect("a fixed address");
        // A few pages at most, whatever it says about there being more.
        for _ in 0..5 {
            let page = get_json(app, url.as_str()).await?;
            all.extend(read_sixm(&page));
            let Some(next) = page["nextCursor"].as_str().filter(|c| !c.is_empty() && c.len() < 300) else { break };
            url.query_pairs_mut().clear().append_pair("after", next);
        }
        all
    };
    list.sort_by_key(|(s, _)| (!s.official, std::cmp::Reverse(s.players.unwrap_or(0))));
    LISTS.lock().unwrap().insert(key, (now_ms(), list.clone()));
    Ok(list)
}

#[tauri::command]
pub async fn gta_mp_servers(app: AppHandle, platform: String, force: bool) -> AppResult<Vec<MpServer>> {
    if platform == REVIVED {
        let row = |s: SavedServer| MpServer { id: s.id(), name: s.name, description: String::new(), players: None, max: None, region: None, mode: None, tags: vec![], official: false, direct: true };
        return Ok(load_state(&app).mp_servers.into_iter().map(row).collect());
    }
    Ok(servers(&app, &platform, force).await?.into_iter().map(|(s, _)| s).collect())
}

// ------------------------------------------------------------------ what's on this PC

/// The program Windows opens a kind of link with, when it's really that launcher and still there.
fn handler(scheme: &str, program: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(format!(r"Software\Classes\{scheme}\shell\open\command")).ok()?;
        let exe = program_of(&key.get_value::<String, _>("").ok()?)?;
        return (exe.file_name()?.to_string_lossy().eq_ignore_ascii_case(program) && exe.is_file()).then_some(exe);
    }
    #[allow(unreachable_code)]
    {
        let _ = (scheme, program);
        None
    }
}

/// The program in a command line such as `"C:\x\SixM.exe" --from-browser "%1"`.
fn program_of(command: &str) -> Option<PathBuf> {
    let c = command.trim();
    let exe = match c.strip_prefix('"') {
        Some(rest) => rest.split('"').next()?,
        None => c.split(" \"").next()?.split(" %").next()?,
    };
    (!exe.is_empty()).then(|| PathBuf::from(exe))
}

fn sixm() -> Option<PathBuf> {
    handler("sixm", "SixM.exe")
}

/// ReVIvedMP's launcher: as it told Windows itself, or the one Stellar unpacked and that never ran yet.
fn revived(st: &HubState) -> Option<PathBuf> {
    handler("revivedmp", "ReVIved-Launcher.exe").or_else(|| st.mod_versions.get(&format!("pw:{REVIVED}|app")).and_then(|v| v.open.as_ref()).map(PathBuf::from).filter(|p| p.is_file()))
}

/// The folder ReVIvedMP plays from, read from its settings; those are its own, so Stellar never writes them.
fn revived_folder(toml: &str) -> Option<PathBuf> {
    let line = toml.lines().take_while(|l| !l.trim_start().starts_with('[')).find_map(|l| l.trim().strip_prefix("larp_root")?.trim_start().strip_prefix('='))?.trim();
    let quoted = |q: char| line.strip_prefix(q).and_then(|r| r.strip_suffix(q));
    let path = quoted('\'').map(str::to_string).or_else(|| quoted('"').map(|p| p.replace(r"\\", r"\")))?;
    (!path.is_empty()).then(|| PathBuf::from(path))
}

/// Whether SixM has a build prepared, from its own settings.
fn sixm_prepared(json: &serde_json::Value) -> bool {
    json["installs"].as_array().is_some_and(|l| l.iter().any(|i| i["host_dir"].as_str().is_some_and(|d| !d.is_empty())))
}

fn own_settings(var: &str, rest: &[&str]) -> Option<String> {
    let mut p = PathBuf::from(std::env::var_os(var)?);
    p.extend(rest);
    std::fs::read_to_string(p).ok()
}

/// The build multiplayer plays with: the one Play starts.
fn build_of(st: &HubState) -> Option<String> {
    let chosen = st.settings.default_project.clone().filter(|d| st.installed.contains_key(d));
    chosen.or_else(|| st.installed.iter().max_by_key(|(_, i)| i.last_played.unwrap_or(0)).map(|(id, _)| id.clone()))
}

/// A build's mods folder, when it loads mods.
async fn mods_of(app: &AppHandle, build: &str) -> Option<PathBuf> {
    mod_dirs(app).await.into_iter().find(|(_, ids)| ids.iter().any(|i| i == build)).map(|(d, _)| d)
}

#[tauri::command]
pub async fn gta_mp(app: AppHandle) -> Vec<MpPlatform> {
    let st = load_state(&app);
    let build = build_of(&st);
    let mods = match &build {
        Some(b) => mods_of(&app, b).await,
        None => None,
    };
    let build_dir = build.as_ref().and_then(|b| st.installed.get(b)).map(|i| i.dir.clone());
    let game_dir = super::check_game(&st.settings).dir;
    let make = |id, installed, launcher, set_up| MpPlatform { id, installed, launcher, set_up, name: st.mp_name.clone(), build: build.clone(), no_mods: build.is_some() && mods.is_none(), build_dir: build_dir.clone(), game_dir: game_dir.clone() };
    let here = |id| mods.as_ref().is_some_and(|d| portwatch::here(&st, id, d));
    let theirs = own_settings("APPDATA", &["ReVIved", "launcher.toml"]).and_then(|t| revived_folder(&t));
    let ours = theirs.is_some_and(|d| st.installed.values().any(|i| norm(Path::new(&i.dir)) == norm(&d)));
    let prepared = own_settings("LOCALAPPDATA", &["SixM", "Launcher", "launcher.json"]).and_then(|t| serde_json::from_str(&t).ok()).is_some_and(|j| sixm_prepared(&j));
    let own = sixm().is_some();
    vec![make(FASTER, here(FASTER), false, true), make(SIXM, own, own, prepared), make(REVIVED, here(REVIVED_HERE), revived(&st).is_some(), ours)]
}

// ------------------------------------------------------------------ playing

/// Nobody joins with the game already open: it has to start with the multiplayer in it.
async fn game_closed(app: &AppHandle) -> AppResult<()> {
    let dirs = play_dirs(app);
    let open = !RUNNING.lock().unwrap().is_empty() || tauri::async_runtime::spawn_blocking(move || !play_programs(&dirs).is_empty()).await.unwrap_or(false);
    if open { Err(AppError::msg("GTA VI is still open so close it first. It has to start with multiplayer in it")) } else { Ok(()) }
}

fn start(exe: &Path, args: &[&str]) -> AppResult<()> {
    let dir = exe.parent().unwrap_or(exe);
    std::process::Command::new(exe).args(args).current_dir(dir).spawn().map(|_| ()).map_err(|e| AppError::msg(format!("Its launcher didn't start ({e})")))
}

const NO_MODS: &str = "This build can't load mods so choose another one under Builds";

/// ReVIvedMP's mod in its download, not the libraries of its launcher.
pub(super) fn is_client(path: &str) -> bool {
    static CLIENT: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"(?i)(^|/)mods/revived-\d[0-9.]*(-lan)?\.dll$").unwrap());
    CLIENT.is_match(path)
}

/// Adds a mod to the build Play starts. It stays off until a server is joined, so Play keeps starting the story.
async fn add(app: &AppHandle, platform: &str, dir: &Path) -> AppResult<()> {
    match platform {
        FASTER => {
            let got = portwatch::gta_portwatch_install(app.clone(), FASTER.into(), dir.to_string_lossy().into_owned(), None).await?;
            if got.kind == "mod" { Ok(()) } else { Err(AppError::msg("FasterMP has no download for this build right now")) }
        }
        REVIVED => portwatch::add_part(app, REVIVED, REVIVED_HERE, dir, is_client).await,
        _ => Err(AppError::msg("Unknown multiplayer")),
    }
}

/// The build Play starts and its mods folder.
async fn where_to(app: &AppHandle) -> AppResult<(String, PathBuf)> {
    let build = build_of(&load_state(app)).ok_or_else(|| AppError::msg("Install a build first"))?;
    let dir = mods_of(app, &build).await.ok_or_else(|| AppError::msg(NO_MODS))?;
    Ok((build, dir))
}

#[tauri::command]
pub async fn gta_mp_install(app: AppHandle, platform: String) -> AppResult<()> {
    game_closed(&app).await?;
    let (_, dir) = where_to(&app).await?;
    add(&app, &platform, &dir).await?;
    if platform == FASTER {
        update_state(&app, |s| s.online_only = true)?;
    }
    portwatch::turn(&app, if platform == FASTER { FASTER } else { REVIVED_HERE }, &dir, false)
}

/// Servers turn away old versions, so a newer one goes in first; without one, what's there gets its try.
async fn keep_new(app: &AppHandle, platform: &str, id: &str, dir: &Path) {
    if portwatch::behind(app, platform, id, dir).await == Some(true) {
        if let Err(e) = add(app, platform, dir).await {
            log::warn!("couldn't update {platform} before joining: {e}");
        }
    }
}

/// The name as their servers take it: up to 24 bytes on one line.
fn player_name(text: &str) -> Option<String> {
    let mut name = plain(text, 24);
    while name.len() > 24 {
        name.pop();
    }
    let name = name.trim().to_string();
    (!name.is_empty()).then_some(name)
}

#[tauri::command]
pub fn gta_mp_name(app: AppHandle, name: String) -> AppResult<()> {
    update_state(&app, |s| s.mp_name = player_name(&name).unwrap_or_default())
}

/// Joins a server. "playing" when the game starts, "launcher" when its launcher takes it from here.
#[tauri::command]
pub async fn gta_mp_join(app: AppHandle, platform: String, server: String, account: bool) -> AppResult<&'static str> {
    game_closed(&app).await?;
    let st = load_state(&app);
    match platform.as_str() {
        FASTER => {
            let line = servers(&app, FASTER, false).await?.into_iter().find(|(s, _)| s.id == server).map(|(_, l)| l);
            let line = line.ok_or_else(|| AppError::msg("That server isn't online any more so pick another one"))?;
            let (build, dir) = where_to(&app).await?;
            keep_new(&app, FASTER, FASTER, &dir).await;
            super::launch(app, build, Some(Online::Faster(line))).await?;
            Ok("playing")
        }
        SIXM => {
            let exe = sixm().ok_or_else(|| AppError::msg("SixM's launcher isn't on this PC any more"))?;
            let link = ["--from-browser", "sixm://join/official-online"];
            start(&exe, if server == SIXM_OFFICIAL { &link } else { &[] })?;
            Ok("launcher")
        }
        REVIVED => {
            let s = st.mp_servers.iter().find(|s| s.id() == server).cloned().ok_or_else(|| AppError::msg("That server isn't in your list any more"))?;
            if account {
                let exe = revived(&st).ok_or_else(|| AppError::msg("ReVIvedMP's launcher isn't on this PC any more"))?;
                start(&exe, &[&revived_link(&s)])?;
                return Ok("launcher");
            }
            let name = player_name(&st.mp_name).ok_or_else(|| AppError::msg("Choose a name to play with first"))?;
            let (build, dir) = where_to(&app).await?;
            keep_new(&app, REVIVED, REVIVED_HERE, &dir).await;
            let status = status_file(&app);
            let _ = std::fs::remove_file(&status);
            let called = s.name.clone();
            super::launch(app.clone(), build.clone(), Some(Online::Revived(s, name))).await?;
            tauri::async_runtime::spawn(follow(app, build, called, status));
            Ok("playing")
        }
        _ => Err(AppError::msg("Unknown multiplayer")),
    }
}

fn status_file(app: &AppHandle) -> PathBuf {
    super::hub_dir(app).join("logs").join("revivedmp-status.json")
}

/// What to tell the player when a server turned them away; `stayed` is how long they were in, if at all.
fn turned_away(status: &serde_json::Value, server: &str, stayed: Option<Duration>) -> Option<OnlineNews> {
    if let Some(why) = status["refused"].as_str() {
        let body = match why.split(':').next().unwrap_or_default() {
            "Password" => "It wants a password so join it with your account in ReVIvedMP's launcher",
            "Full" => "It's full right now",
            "NameTaken" => "Somebody there already has your name so choose another one",
            "WrongVersion" | "WrongBuild" => "It runs another version of ReVIvedMP",
            _ => "It didn't say why",
        };
        return Some(OnlineNews { title: format!("{server} didn't let you in"), body });
    }
    // Servers for signed in players only let go of the others 20 seconds after they come in.
    let soon = stayed.is_some_and(|t| t < Duration::from_secs(60));
    (status["phase"] == "closed" && soon).then(|| OnlineNews { title: format!("{server} ended the connection"), body: "Some servers only take players with an account. Switch to With your account and join again" })
}

/// Reads what ReVIvedMP says about the connection while the game is open.
async fn follow(app: AppHandle, build: String, server: String, status: PathBuf) {
    let mut joined: Option<std::time::Instant> = None;
    while RUNNING.lock().unwrap().contains_key(&build) {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let Some(v) = std::fs::read(&status).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) else { continue };
        if v["phase"] == "joined" {
            joined.get_or_insert_with(std::time::Instant::now);
        }
        if let Some(news) = turned_away(&v, &server, joined.map(|t| t.elapsed())) {
            let _ = app.emit(EV_ONLINE, news);
            break;
        }
    }
}

/// Opens a launcher by itself, to sign in and choose the build.
#[tauri::command]
pub fn gta_mp_open(app: AppHandle, platform: String) -> AppResult<()> {
    let exe = match platform.as_str() {
        SIXM => sixm(),
        REVIVED => revived(&load_state(&app)),
        _ => None,
    };
    start(&exe.ok_or_else(|| AppError::msg("Its launcher isn't on this PC any more"))?, &[])
}

/// Adds a ReVIvedMP server from its join link; returns its name.
#[tauri::command]
pub fn gta_mp_add(app: AppHandle, link: String) -> AppResult<String> {
    let s = read_link(&link)?;
    let name = s.name.clone();
    update_state(&app, |st| {
        st.mp_servers.retain(|x| x.id() != s.id());
        st.mp_servers.insert(0, s);
        st.mp_servers.truncate(50);
    })?;
    Ok(name)
}

#[tauri::command]
pub fn gta_mp_forget(app: AppHandle, server: String) -> AppResult<()> {
    update_state(&app, |st| st.mp_servers.retain(|x| x.id() != server))
}

/// Puts the right mod in before a build starts and the others out; returns what tells the game where to go.
pub(super) async fn before_start(app: &AppHandle, build: &str, online: Option<&Online>) -> AppResult<Vec<(String, String)>> {
    let Some(dir) = mods_of(app, build).await else {
        return if online.is_some() { Err(AppError::msg(NO_MODS)) } else { Ok(vec![]) };
    };
    let (mine, others) = match online {
        Some(Online::Faster(_)) => (Some(FASTER), vec![REVIVED_HERE]),
        Some(Online::Revived(..)) => (Some(REVIVED_HERE), vec![FASTER]),
        None if load_state(app).online_only => (None, vec![FASTER, REVIVED_HERE]),
        None => (None, vec![REVIVED_HERE]),
    };
    for id in others {
        if let Err(e) = portwatch::turn(app, id, &dir, false) {
            // Two of them at once wouldn't work; for the story it does nothing until a server is joined.
            if online.is_some() {
                return Err(e);
            }
            log::warn!("couldn't take {id} out for the story: {e}");
        }
    }
    if let Some(id) = mine {
        portwatch::turn(app, id, &dir, true)?;
    }
    match online {
        Some(Online::Faster(line)) => {
            let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).ok_or_else(|| AppError::msg("Windows didn't say where app data is"))?;
            write_choice(&base.join("larp").join("mods-data").join("sixm"), line)?;
            Ok(vec![("SIXM_LAUNCH_JOIN".into(), "1".into())])
        }
        Some(Online::Revived(s, name)) => {
            let ours = load_state(app).mod_versions.iter().filter(|(k, _)| k.starts_with(&format!("pw:{REVIVED_HERE}|"))).flat_map(|(_, v)| v.files.clone()).collect::<Vec<_>>();
            one_client(&dir, &ours)?;
            Ok(revived_settings(s, name, &status_file(app)))
        }
        None => Ok(vec![]),
    }
}

/// Moves other versions of ReVIvedMP's mod aside, where its own launcher puts them too: only one may load.
fn one_client(mods: &Path, ours: &[String]) -> AppResult<()> {
    let Ok(rd) = std::fs::read_dir(mods) else { return Ok(()) };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !is_client(&format!("mods/{name}")) || ours.iter().any(|o| o.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let off = mods.with_file_name("mods-off");
        std::fs::create_dir_all(&off)?;
        let to = if off.join(&name).exists() { off.join(format!("{}-{name}", now_ms())) } else { off.join(&name) };
        std::fs::rename(e.path(), to)?;
    }
    Ok(())
}

/// The settings their docs name for starting the game on a server, with the values their own launcher uses.
fn revived_settings(s: &SavedServer, name: &str, status: &Path) -> Vec<(String, String)> {
    let log = status.with_file_name("revivedmp.log");
    let (server, status, log) = (s.id(), status.to_string_lossy().into_owned(), log.to_string_lossy().into_owned());
    let own = [("SERVER", server.as_str()), ("NAME", name), ("PASSWORD", ""), ("CLIENT_STATUS", &status), ("LOG", &log)];
    let fixed = [("ENABLED", "1"), ("PUPPETS", "1"), ("DEDICATED", "1"), ("OVERLAY", "0"), ("GAME_THREAD", "0"), ("AMBIENT", "1"), ("AMBIENT_PEDS", "1")];
    own.into_iter().chain(fixed).map(|(k, v)| (format!("REVIVED_{k}"), v.to_string())).collect()
}

fn write_choice(dir: &Path, line: &str) -> AppResult<()> {
    std::fs::create_dir_all(dir)?;
    crate::safe::replace(&dir.join("launch-join.txt"), line)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_links_are_read_and_made_afresh() {
        let s = read_link(" revivedmp://join?server=0b5e9f4e-8a62-4c3e-9b1d-2f6a7c1d3e55&host=rp.example.org:7780&name=SixLife%20RP&run=calc ").unwrap();
        assert_eq!((s.host.as_str(), s.port, s.name.as_str(), s.server.is_some()), ("rp.example.org", 7780, "SixLife RP", true));
        assert_eq!(read_link(&revived_link(&s)).unwrap(), s);
        assert!(!revived_link(&s).contains("calc"), "nothing unknown is passed on");
        assert_eq!(read_link("revivedmp://join?host=1.2.3.4").unwrap().id(), "1.2.3.4:7777");
        assert_eq!(read_link("de.relay.revivedmp.online:30003").unwrap().port, 30003);
        assert_eq!(read_link("udp://1.2.3.4:7000/").unwrap().id(), "1.2.3.4:7000");
        for bad in ["", "hello", "https://example.org", "revivedmp://join?name=x", "revivedmp://run?host=a.b", "revivedmp://join?host=a.b%22%20--x", "revivedmp://join?host=-a.b:1", "a.b:0", "a.b:99999", "a b.c:1"] {
            assert!(read_link(bad).is_err(), "{bad}");
        }
        let odd = read_link("revivedmp://join?host=a.b:1&name=x%0Ay%22%20--do&server=nope").unwrap();
        assert_eq!((odd.name.as_str(), odd.server), ("x y\" --do", None));
    }

    #[test]
    fn fastermp_gets_one_plain_line() {
        let print = "D7A0799AFBD3DA7F9FA385FE4E0B2851203372BF6F4D6FA3F6A4EEA4533A750F";
        assert_eq!(faster_line("a.ply.gg:14684", print, "[EU] KiwiRP (Free Roam)").unwrap(), format!("a.ply.gg:14684 {} free", print.to_lowercase()));
        assert!(faster_line("a.ply.gg:14684", print, "Docks (story mode)").unwrap().ends_with(" story"));
        assert!(faster_line("a.ply.gg:14684", print, "Docks").unwrap().ends_with(" any"));
        for (join, p) in [("a.ply.gg", print), ("a.b:1 x", print), ("a.b:1\nx", print), ("a.b:1\n", print), ("a.b:1", "short")] {
            assert!(faster_line(join, p, "x").is_none(), "{join:?}");
        }
        let list = serde_json::json!({ "store": "x", "servers": [
            { "name": "KiwiRP (free roam)", "description": "Fast\nRP", "tags": ["roleplay"], "join": "a.b:1", "fingerprint": print, "players": ["x", "y"], "max_players": 64 },
            { "name": "No address", "join": "x", "fingerprint": print }
        ]});
        let got = read_faster(&list);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].0.name.as_str(), got[0].0.description.as_str(), got[0].0.players, got[0].0.mode.as_deref()), ("KiwiRP", "Fast RP", Some(2), Some("Free roam")));
        let dir = std::env::temp_dir().join(format!("stellar-mp-{}", std::process::id()));
        write_choice(&dir, &got[0].1).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("launch-join.txt")).unwrap().split_ascii_whitespace().count(), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn revivedmp_starts_right_from_stellar() {
        assert!(is_client("ReVIved-0.1.173/mods/revived-0.1.173-lan.dll"));
        for other in ["ReVIved-0.1.173/WebView2Loader.dll", "x/mods/revived-probe-1.dll", "x/revived-0.1.173-lan.dll", "x/mods/revived-loadscreen.exe"] {
            assert!(!is_client(other), "{other}");
        }
        assert_eq!(player_name("  Ann\tLee \n").unwrap(), "Ann Lee");
        assert!(player_name(&"ü".repeat(30)).unwrap().len() <= 24);
        assert!(player_name(" \n ").is_none());
        let s = read_link("revivedmp://join?host=rp.example.org:7780&name=X").unwrap();
        let env: HashMap<_, _> = revived_settings(&s, "Ann", Path::new("C:/s/status.json")).into_iter().collect();
        assert_eq!((env["REVIVED_SERVER"].as_str(), env["REVIVED_NAME"].as_str(), env["REVIVED_ENABLED"].as_str()), ("rp.example.org:7780", "Ann", "1"));
    }

    #[test]
    fn says_why_a_server_turned_you_away() {
        let j = |t: &str| serde_json::from_str::<serde_json::Value>(t).unwrap();
        let secs = |n| Some(Duration::from_secs(n));
        assert!(turned_away(&j(r#"{"phase":"refused","refused":"NameTaken: no"}"#), "X", None).unwrap().body.contains("name"));
        assert!(turned_away(&j(r#"{"phase":"closed"}"#), "X", secs(21)).unwrap().body.contains("account"));
        assert_eq!(turned_away(&j(r#"{"phase":"closed"}"#), "X", secs(900)), None);
        assert_eq!(turned_away(&j(r#"{"phase":"closed"}"#), "X", None), None);
        assert_eq!(turned_away(&j(r#"{"phase":"joined"}"#), "X", secs(5)), None);
    }

    #[test]
    fn only_one_revivedmp_loads() {
        let root = std::env::temp_dir().join(format!("stellar-mp1-{}", std::process::id()));
        let mods = root.join("mods");
        std::fs::create_dir_all(&mods).unwrap();
        for f in ["revived-0.1.169-lan.dll", "revived-0.1.173-lan.dll", "vi_radio.asi"] {
            std::fs::write(mods.join(f), f).unwrap();
        }
        one_client(&mods, &["revived-0.1.173-lan.dll".into()]).unwrap();
        assert!(mods.join("revived-0.1.173-lan.dll").exists() && mods.join("vi_radio.asi").exists());
        assert!(!mods.join("revived-0.1.169-lan.dll").exists() && root.join("mods-off").join("revived-0.1.169-lan.dll").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_sixms_own_server_joins_from_outside() {
        let list = serde_json::json!({ "servers": [
            { "id": "sixm-official-online", "name": "SixM Online", "official": true, "players": 6, "capacity": 64 },
            { "id": "srv_1", "name": "Italia", "official": false, "region": "Italy", "players": 0, "capacity": 64, "description": "" },
            { "id": "srv_2", "name": "Fake", "official": true }
        ]});
        let got: Vec<(String, bool)> = read_sixm(&list).into_iter().map(|(s, _)| (s.id, s.direct)).collect();
        assert_eq!(got, [("sixm-official-online".into(), true), ("srv_1".into(), false), ("srv_2".into(), false)]);
    }

    #[test]
    fn their_own_settings_are_only_read() {
        assert_eq!(revived_folder("larp_root = 'C:\\Users\\a\\vodka'\nname = \"\"\n").unwrap(), PathBuf::from("C:\\Users\\a\\vodka"));
        assert_eq!(revived_folder("larp_root = \"C:\\\\x\\\\y\"").unwrap(), PathBuf::from("C:\\x\\y"));
        assert!(revived_folder("name = \"x\"\n[hosting]\nlarp_root = 'C:\\no'").is_none());
        assert!(sixm_prepared(&serde_json::json!({ "installs": [{ "host_dir": "" }, { "host_dir": "C:\\p" }] })));
        assert!(!sixm_prepared(&serde_json::json!({ "installs": [{ "host_dir": "" }] })));
        assert_eq!(program_of("\"C:\\Program Files\\SixM Launcher\\SixM.exe\" --from-browser \"%1\"").unwrap(), PathBuf::from("C:\\Program Files\\SixM Launcher\\SixM.exe"));
        assert_eq!(program_of("C:\\x\\SixM.exe %1").unwrap(), PathBuf::from("C:\\x\\SixM.exe"));
    }
}
