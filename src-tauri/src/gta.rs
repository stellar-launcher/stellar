//! Grand Theft Auto VI hub: catalog art, community projects from public GitHub releases, saves, mods.

use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use swap::{beside, is_general_folder, is_leftover, is_ours, recover_swap, safe_to_delete, swap_in, Swap};

/// Microsoft Store product id of the base game.
const MS_PRODUCT: &str = "9NP019G7NZXT";
const INFO_TTL_MS: i64 = 6 * 3600 * 1000;
static INFO: Lazy<Mutex<Option<(i64, GtaInfo)>>> = Lazy::new(|| Mutex::new(None));

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct GtaInfo {
    pub title: String,
    pub description: Option<String>,
    pub release_ts: Option<i64>,
    pub price: Option<String>,
    pub poster: Option<String>,
    pub hero: Option<String>,
    pub titled_hero: Option<String>,
    /// The game's wordmark. The store serves it on a black square, which the logo cache cuts out.
    pub logo: Option<String>,
    pub square: Option<String>,
    pub screenshots: Vec<String>,
    /// Official trailers as HLS streams, the newest-purpose one first.
    pub trailers: Vec<GtaTrailer>,
    pub pegi: Option<String>,
    pub store_url: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GtaTrailer {
    pub title: String,
    pub hls: String,
    pub poster: Option<String>,
}

fn ms_img(u: &str, w: u32) -> String {
    let u = if u.starts_with("//") { format!("https:{u}") } else { u.to_string() };
    format!("{u}?w={w}")
}

pub fn parse_ms_product(p: &Value) -> Option<GtaInfo> {
    let lp = p.get("LocalizedProperties")?.as_array()?.first()?;
    let images = lp.get("Images").and_then(|i| i.as_array()).cloned().unwrap_or_default();
    let find = |purpose: &str, w: u32| {
        images.iter().find_map(|i| (i.get("ImagePurpose")?.as_str()? == purpose).then(|| i.get("Uri")?.as_str().map(|u| ms_img(u, w)))?)
    };
    let mut screenshots: Vec<String> = vec![];
    for i in &images {
        if i.get("ImagePurpose").and_then(|v| v.as_str()) == Some("Screenshot") {
            if let Some(u) = i.get("Uri").and_then(|v| v.as_str()) {
                let u = ms_img(u, 1920);
                if !screenshots.contains(&u) {
                    screenshots.push(u);
                }
            }
        }
    }
    let mut trailers: Vec<GtaTrailer> = lp
        .get("CMSVideos")
        .and_then(|v| v.as_array())
        .map(|v| {
            v.iter()
                .filter_map(|x| {
                    let hls = x.get("HLS")?.as_str()?.to_string();
                    let title = x.get("Caption").and_then(|c| c.as_str()).unwrap_or("Trailer").to_string();
                    let poster = x.pointer("/PreviewImage/Uri").and_then(|u| u.as_str()).map(|u| ms_img(u, 1920));
                    Some(GtaTrailer { title, hls, poster })
                })
                .collect()
        })
        .unwrap_or_default();
    // The launch trailer leads; the short "out now" spot goes last.
    trailers.sort_by_key(|t| if t.title.to_lowercase().contains("launch") { 0 } else if t.title.to_lowercase().contains("out now") { 2 } else { 1 });
    let text = |k: &str| lp.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let market = p.get("MarketProperties").and_then(|m| m.as_array()).and_then(|m| m.first());
    let release_ts = market
        .and_then(|m| m.get("OriginalReleaseDate"))
        .and_then(|d| d.as_str())
        .and_then(|d| chrono::DateTime::parse_from_rfc3339(&d.replace(".0000000Z", "Z")).ok())
        .map(|d| d.timestamp());
    let pegi = market
        .and_then(|m| m.get("ContentRatings"))
        .and_then(|r| r.as_array())
        .and_then(|r| r.iter().find(|x| x.get("RatingSystem").and_then(|s| s.as_str()) == Some("PEGI")))
        .and_then(|r| r.get("RatingId")?.as_str().map(|s| s.trim_start_matches("PEGI:").to_string()));
    let price = p
        .pointer("/DisplaySkuAvailabilities/0/Availabilities/0/OrderManagementData/Price")
        .and_then(|pr| {
            let amount = pr.get("ListPrice")?.as_f64()?;
            let cur = pr.get("CurrencyCode")?.as_str()?;
            Some(if cur == "USD" { format!("${amount:.2}") } else { format!("{amount:.2} {cur}") })
        });
    Some(GtaInfo {
        title: text("ProductTitle").unwrap_or_else(|| "Grand Theft Auto VI".into()),
        description: text("ShortDescription").or_else(|| text("ProductDescription")).map(|d| d.chars().take(700).collect()),
        release_ts,
        price,
        poster: find("Poster", 600),
        hero: find("SuperHeroArt", 1920),
        titled_hero: find("TitledHeroArt", 1920),
        logo: find("Logo", 800),
        square: find("FeaturePromotionalSquareArt", 600).or_else(|| find("BoxArt", 600)),
        screenshots,
        trailers,
        pegi,
        store_url: format!("https://www.xbox.com/games/store/grand-theft-auto-vi/{MS_PRODUCT}"),
    })
}

/// Official GTA VI details for the store and the hub. Cached for a few hours.
#[tauri::command]
pub async fn gta_info(app: AppHandle) -> AppResult<GtaInfo> {
    crate::store::ensure_enabled(&app)?;
    if let Some((t, v)) = INFO.lock().unwrap().as_ref() {
        if now_ms() - t < INFO_TTL_MS {
            return Ok(v.clone());
        }
    }
    let http = app.state::<AppState>().http.clone();
    let v: Value = http
        .get("https://displaycatalog.mp.microsoft.com/v7.0/products")
        .query(&[("bigIds", MS_PRODUCT), ("market", "US"), ("languages", "en-US"), ("fieldsTemplate", "details")])
        .timeout(Duration::from_secs(20))
        .send()
        .await?
        .json()
        .await?;
    let info = v
        .get("Products")
        .and_then(|p| p.as_array())
        .and_then(|p| p.first())
        .and_then(parse_ms_product)
        .ok_or_else(|| AppError::msg("Couldn't read the GTA VI store listing"))?;
    *INFO.lock().unwrap() = Some((now_ms(), info.clone()));
    Ok(info)
}

// ================================================================== catalog

const BUNDLED_CATALOG: &str = include_str!("../gta_projects.json");
/// Newer catalogs are published here so projects can be added without a release; the bundled one is the fallback.
const CATALOG_URL: &str = "https://raw.githubusercontent.com/stellar-launcher/stellar/main/src-tauri/gta_projects.json";
const CATALOG_TTL_MS: i64 = 3600 * 1000;
static REMOTE_CATALOG: Lazy<Mutex<Option<(i64, Option<Catalog>)>>> = Lazy::new(|| Mutex::new(None));

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub version: u32,
    pub updated: String,
    pub projects: Vec<Project>,
    /// Builds with no download any more: offered to nobody new, still there for those who have them.
    #[serde(default, skip_serializing)]
    pub retired: Vec<Project>,
    #[serde(default)]
    pub mods: Vec<CatalogMod>,
    /// Driver versions known to crash builds, for the health check before Play.
    #[serde(default)]
    pub known_bad_drivers: Vec<doctor::KnownBadDriver>,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub host: String,
    #[serde(default)]
    pub base: Option<String>,
    pub repo: String,
}

impl Source {
    pub fn page(&self) -> String {
        match self.host.as_str() {
            "gitea" => format!("{}/{}", self.base.as_deref().unwrap_or("https://git.gtahub.st"), self.repo),
            _ => format!("https://github.com/{}", self.repo),
        }
    }

    /// What the player knows the host as, for messages.
    pub fn host_name(&self) -> &str {
        match self.host.as_str() {
            "gitea" => self.base.as_deref().unwrap_or("https://git.gtahub.st").trim_start_matches("https://").trim_end_matches('/'),
            _ => "GitHub",
        }
    }
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AssetRule {
    #[serde(default)]
    pub gpu: Option<String>,
    pub pattern: String,
    #[serde(default)]
    pub exclude: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Cmd {
    #[serde(default)]
    pub label: Option<String>,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub window: bool,
    /// Starts the build's own launcher window, where the player presses Play, not the game itself.
    #[serde(default)]
    pub launcher: bool,
    /// A file (relative to the install folder) the command needs; without it the step is skipped.
    #[serde(default)]
    pub needs: Option<String>,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub author: String,
    pub tagline: String,
    pub description: String,
    #[serde(default)]
    pub gpus: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub source: Source,
    #[serde(default)]
    pub prerelease: bool,
    pub assets: Vec<AssetRule>,
    /// "zip" or "exe".
    pub kind: String,
    /// For a zip: take only this file out of it.
    #[serde(default)]
    pub pick: Option<String>,
    /// "own" (its own folder) or "game" (beside the game executable).
    pub place: String,
    #[serde(default)]
    pub default_dir: Option<String>,
    /// Files and folders of the user's that survive an update.
    #[serde(default)]
    pub preserve: Vec<String>,
    #[serde(default)]
    pub setup: Option<Cmd>,
    pub launch: Cmd,
    /// Starts the game itself where `launch` opens the build's own launcher. Stellar before 1.0.2 only knows `launch`.
    #[serde(default)]
    pub direct: Option<Cmd>,
    #[serde(default)]
    pub companion: Option<Cmd>,
    #[serde(default)]
    pub saves: Vec<String>,
    /// Env variable the build reads its data folder from; Stellar sets it to the folder holding the save.
    #[serde(default)]
    pub data_env: Option<String>,
    /// Data folder of a portable install, relative to the build's folder; saves live there when it exists.
    #[serde(default)]
    pub portable_data: Option<String>,
    #[serde(default)]
    pub mods: Option<String>,
    #[serde(default)]
    pub caches: Vec<String>,
    #[serde(default)]
    pub portwatch: Option<String>,
    #[serde(default)]
    pub website: Option<String>,
    #[serde(default)]
    pub help: Option<String>,
    #[serde(default)]
    pub checksums: Option<String>,
    /// The project's own icon (PNG or ICO), as its authors publish it.
    #[serde(default)]
    pub icon: Option<String>,
    /// A build the player added themselves: Stellar starts it, and never downloads or deletes it.
    #[serde(default)]
    pub custom: bool,
    /// How Stellar follows it while it runs, for what the Play button says.
    #[serde(default, skip_serializing_if = "Watch::is_empty")]
    pub watch: Watch,
}

/// What Stellar needs to know to follow a running build, beyond its own folder.
#[derive(Deserialize, Serialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    /// Extra folders the build writes the game's log to; one ending in `\*` is searched a level down.
    #[serde(default)]
    pub logs: Vec<String>,
    /// The game's window shows its frame rate in its title once it draws; the build's other windows don't.
    #[serde(default)]
    pub fps_title: bool,
    /// Titles of the build's own launcher window when that's the same program as the game.
    #[serde(default)]
    pub launcher_titles: Vec<String>,
}

impl Watch {
    fn is_empty(&self) -> bool {
        self.logs.is_empty() && !self.fps_title && self.launcher_titles.is_empty()
    }
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CatalogMod {
    pub id: String,
    pub name: String,
    pub author: String,
    pub description: String,
    pub source: Source,
    pub pattern: String,
    pub file: String,
}

pub fn bundled_catalog() -> Catalog {
    let mut c: Catalog = serde_json::from_str(BUNDLED_CATALOG).expect("bundled GTA VI catalog is valid JSON");
    // Saves, settings and play tracking still have to know a retired build.
    c.projects.extend(c.retired.iter().cloned());
    c.start_directly();
    c
}

impl Catalog {
    /// Takes out the retired builds the player doesn't have.
    fn drop_retired(&mut self, have: impl Fn(&str) -> bool) {
        let retired = &self.retired;
        self.projects.retain(|p| have(&p.id) || !retired.iter().any(|r| r.id == p.id));
    }

    fn start_directly(&mut self) {
        for p in &mut self.projects {
            if let Some(d) = p.direct.take() {
                p.launch = d;
            }
        }
    }
}

async fn catalog(app: &AppHandle) -> (Catalog, &'static str) {
    let bundled = bundled_catalog();
    let cached = REMOTE_CATALOG.lock().unwrap().clone();
    let remote = match cached {
        Some((t, c)) if now_ms() - t < CATALOG_TTL_MS => c,
        _ => {
            let http = app.state::<AppState>().http.clone();
            let c = match http.get(CATALOG_URL).timeout(Duration::from_secs(8)).send().await {
                Ok(r) if r.status().is_success() => r.json::<Catalog>().await.ok(),
                _ => None,
            };
            *REMOTE_CATALOG.lock().unwrap() = Some((now_ms(), c.clone()));
            c
        }
    };
    let (mut cat, source) = match remote {
        Some(mut r) if r.version == bundled.version && r.updated > bundled.updated && !r.projects.is_empty() => {
            r.start_directly();
            // An online catalog without icons keeps the ones Stellar ships with.
            for p in r.projects.iter_mut().filter(|p| p.icon.is_none()) {
                p.icon = bundled.projects.iter().find(|b| b.id == p.id).and_then(|b| b.icon.clone());
            }
            // The same for where a build keeps its saves, which Stellar has to get exactly right.
            for p in r.projects.iter_mut() {
                if let Some(b) = bundled.projects.iter().find(|b| b.id == p.id) {
                    if p.data_env.is_none() {
                        p.data_env = b.data_env.clone();
                    }
                    if p.portable_data.is_none() {
                        p.portable_data = b.portable_data.clone();
                    }
                }
            }
            // The same for how a build is followed while it runs.
            for p in r.projects.iter_mut().filter(|p| p.watch.is_empty()) {
                p.watch = bundled.projects.iter().find(|b| b.id == p.id).map(|b| b.watch.clone()).unwrap_or_default();
            }
            // A build that's no longer listed can still be played and removed by those who have it.
            let have = load_state(app).installed;
            let gone: Vec<Project> = bundled.projects.iter().filter(|b| have.contains_key(&b.id) && !r.projects.iter().any(|p| p.id == b.id)).cloned().collect();
            r.projects.extend(gone);
            if r.known_bad_drivers.is_empty() {
                r.known_bad_drivers = bundled.known_bad_drivers.clone();
            }
            (r, "online")
        }
        _ => {
            let mut b = bundled;
            let have = load_state(app).installed;
            b.drop_retired(|id| have.contains_key(id));
            (b, "bundled")
        }
    };
    // The player's own builds come last, and can never stand in for a catalog one.
    let own: Vec<Project> = load_state(app).custom.into_iter().filter(|c| c.custom && !cat.projects.iter().any(|p| p.id == c.id)).collect();
    cat.projects.extend(own);
    (cat, source)
}

pub(crate) async fn project(app: &AppHandle, id: &str) -> AppResult<Project> {
    catalog(app).await.0.projects.into_iter().find(|p| p.id == id).ok_or_else(|| AppError::msg("That project isn't in the catalog"))
}

pub mod doctor;
pub mod extras;
pub mod gamecfg;
pub mod mod_archive;
pub mod portwatch;
pub mod rollback;
pub mod launchers;
pub mod multiplayer;
pub mod options;
mod savefix;
pub mod story;
mod swap;
pub mod saves;
#[cfg(test)]
mod status_tests;

// ================================================================== hub state

fn d_true() -> bool {
    true
}
fn d_exe() -> String {
    "game_scarlett_master.exe".into()
}
fn d_console() -> String {
    "series-s".into()
}
fn d_auto() -> String {
    "auto".into()
}
fn d_fullscreen() -> String {
    "fullscreen".into()
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HubSettings {
    #[serde(default)]
    pub game_dir: Option<String>,
    #[serde(default = "d_exe")]
    pub game_exe: String,
    /// "auto", "nvidia", "amd" or "intel".
    #[serde(default = "d_auto")]
    pub gpu: String,
    /// "series-s" or "series-x".
    #[serde(default = "d_console")]
    pub console: String,
    /// Whether the player picked the console profile; until then it's Series S, whatever an older version stored.
    #[serde(default)]
    pub console_chosen: bool,
    /// "" for the project's default, or "1920x1080".
    #[serde(default)]
    pub resolution: String,
    #[serde(default)]
    pub projects_dir: Option<String>,
    #[serde(default)]
    pub prereleases: bool,
    #[serde(default = "d_true")]
    pub check_updates: bool,
    #[serde(default)]
    pub auto_update: bool,
    #[serde(default)]
    pub show_console: bool,
    #[serde(default)]
    pub minimize_on_launch: bool,
    #[serde(default)]
    pub keep_downloads: bool,
    #[serde(default = "d_true")]
    pub backup_before_restore: bool,
    #[serde(default)]
    pub default_project: Option<String>,
    /// A Windows notification once a long first start is over and the game is playable.
    #[serde(default = "d_true")]
    pub notify_ready: bool,
    /// A copy of the saves after each session, the last few kept.
    #[serde(default = "d_true")]
    pub auto_backup: bool,
    /// Windows doesn't go to sleep while a build runs (shaders can take half an hour).
    #[serde(default = "d_true")]
    pub keep_awake: bool,
    /// The game's window gets the GTA VI icon in the taskbar and Alt+Tab (many builds have none).
    #[serde(default = "d_true")]
    pub game_icon: bool,
    /// "fullscreen" (borderless), "windowed", or "" for the build's own; Stellar applies it if the build can't.
    #[serde(default = "d_fullscreen")]
    pub window_mode: String,
    /// The frame rate cap: "30", "40", "60", or "" for the build's own.
    #[serde(default)]
    pub frame_rate: String,
    /// Frame generation: "off", "2x", or "" for the build's own.
    #[serde(default)]
    pub frame_gen: String,
    /// Upscaler quality: "native", "quality", "balanced", "performance", "ultra performance", or "" for the build's own.
    #[serde(default)]
    pub upscale: String,
}

impl Default for HubSettings {
    fn default() -> Self {
        serde_json::from_str("{}").unwrap()
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Installed {
    pub version: String,
    pub asset: String,
    pub dir: String,
    /// Files placed in the game folder (place = "game"), removed on uninstall.
    pub files: Vec<String>,
    pub installed_at: i64,
    pub verified: bool,
    pub gpu: Option<String>,
    pub setup_done: bool,
    /// The game folder the setup last ran for; a different folder means setting up again.
    pub setup_game: Option<String>,
    pub play_sec: i64,
    pub last_played: Option<i64>,
    pub launches: i64,
    pub extra_args: String,
    pub env: BTreeMap<String, String>,
    /// The hub settings this build has its own value for, by file and key (options.rs).
    pub own: BTreeMap<String, String>,
    /// The last few sessions, newest first: frame rate, length and how each ended.
    pub sessions: Vec<doctor::SessionStat>,
    /// The version the last update replaced, kept for going back to it.
    pub previous: Option<rollback::Previous>,
    /// Data folder this build was seen saving to when it differed from the expected one.
    pub saves_dir: Option<String>,
    /// The very folder of those saves.
    pub saves_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HubState {
    pub settings: HubSettings,
    pub installed: BTreeMap<String, Installed>,
    pub favorites: Vec<String>,
    pub history: Vec<HistoryEntry>,
    /// Versions of catalog mods Stellar installed, keyed by `mod id|mods folder`.
    pub mod_versions: BTreeMap<String, ModVersion>,
    /// Builds the player added themselves, shown beside the catalog's.
    pub custom: Vec<Project>,
    /// The save Play uses (saves.rs), and which save each build's save folder holds, by folder.
    pub current_save: Option<String>,
    pub live_saves: BTreeMap<String, saves::LiveSave>,
    /// ReVIvedMP servers the player added (multiplayer.rs).
    pub mp_servers: Vec<multiplayer::SavedServer>,
    /// The name the player goes by on ReVIvedMP servers joined from Stellar.
    pub mp_name: String,
    /// Setting profiles, and how each build was set before the last one was used (options/profiles.rs).
    pub profiles: Vec<options::profiles::Profile>,
    pub profile_before: BTreeMap<String, options::profiles::Profile>,
    /// FasterMP is only in the game when a server is joined: Stellar added it for multiplayer.
    pub online_only: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModVersion {
    pub version: String,
    pub installed_at: i64,
    /// The file it put in the mods folder, for mods whose file name isn't fixed (Portwatch's).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// What it put at the top of the mods folder: these turn on and off together, as the mod.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub entries: Vec<String>,
    /// Every file it wrote, under the mods folder (some may sit in another mod's folder).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// A Portwatch mod's name and icon as installed, so the list works before the catalogue is fetched.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// "app" or "files" for a mod that's a program of its own, "vise" for the VISE loader; plain mods have none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Where its files are when that isn't the mods folder: beside the game program, or its own folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    /// What opening it starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<String>,
    /// Libraries it added beside the game program (full paths), gone with the last mod that needs them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra: Vec<String>,
    /// Files that were there before under the same name, kept aside to come back when the mod goes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aside: Vec<String>,
}

fn mod_key(mod_id: &str, dir: &Path) -> String {
    format!("{mod_id}|{}", norm(dir))
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryEntry {
    pub at: i64,
    pub project: String,
    pub kind: String,
    pub text: String,
}

static STATE_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn hub_dir(app: &AppHandle) -> PathBuf {
    app.state::<AppState>().paths.data.join("gta6")
}

fn parse_state(path: &Path) -> Option<HubState> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// The copy of the state from before the last change, kept beside it.
fn prev_state(path: &Path) -> PathBuf {
    path.with_file_name("state.prev.json")
}

/// The hub's state; a damaged file (zeroed by a power cut) falls back to the copy from before the last change.
fn read_state(path: &Path) -> HubState {
    let mut st: HubState = parse_state(path).or_else(|| parse_state(&prev_state(path))).unwrap_or_default();
    if !st.settings.console_chosen {
        st.settings.console = d_console();
    }
    st
}

fn write_state(path: &Path, st: &HubState) -> AppResult<()> {
    let dir = path.parent().ok_or_else(|| AppError::msg("Invalid state folder"))?;
    let now = std::fs::read(path).ok();
    match &now {
        // The state as it was stays beside the new one.
        Some(bytes) if serde_json::from_slice::<HubState>(bytes).is_ok() => {
            let _ = crate::safe::write_synced(&prev_state(path), bytes);
        }
        // A damaged file is set aside instead of being written over, so nothing is lost for good.
        Some(bytes) if !bytes.is_empty() => {
            let _ = std::fs::rename(path, dir.join(format!("state.damaged-{}.json", now_ms())));
        }
        _ => {}
    }
    let tmp = dir.join("state.json.tmp");
    crate::safe::write_synced(&tmp, &serde_json::to_vec_pretty(st)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

pub(crate) fn load_state(app: &AppHandle) -> HubState {
    let _g = STATE_LOCK.lock().unwrap();
    read_state(&hub_dir(app).join("state.json"))
}

/// Reads, changes and writes the state under one lock, atomically on disk.
fn update_state<T>(app: &AppHandle, f: impl FnOnce(&mut HubState) -> T) -> AppResult<T> {
    let _g = STATE_LOCK.lock().unwrap();
    let dir = hub_dir(app);
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("state.json");
    let mut st = read_state(&path);
    let out = f(&mut st);
    write_state(&path, &st)?;
    Ok(out)
}

fn log_history(st: &mut HubState, project: &str, kind: &str, text: String) {
    st.history.insert(0, HistoryEntry { at: now_ms(), project: project.into(), kind: kind.into(), text });
    st.history.truncate(60);
}

// ================================================================== GPU and game folder

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub names: Vec<String>,
    /// Best guess at the card games run on: "nvidia", "amd", "intel" or "unknown".
    pub vendor: String,
    /// The first card's own memory in MB and its driver version, when Windows knows them.
    pub vram_mb: Option<u64>,
    pub driver: Option<String>,
    /// Every card with what is known of it, best first.
    #[serde(skip)]
    pub cards: Vec<GpuCard>,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct GpuCard {
    pub name: String,
    pub vendor: String,
    pub vram_mb: Option<u64>,
    pub driver: Option<String>,
}

impl GpuInfo {
    fn of(cards: Vec<GpuCard>) -> GpuInfo {
        let first = cards.first().cloned().unwrap_or_default();
        GpuInfo { names: cards.iter().map(|c| c.name.clone()).collect(), vendor: if cards.is_empty() { "unknown".into() } else { first.vendor }, vram_mb: first.vram_mb, driver: first.driver, cards }
    }

    /// The same PC seen from one maker's card; with two cards, the one the player chose comes first.
    pub fn preferring(self, vendor: &str) -> GpuInfo {
        match self.cards.iter().position(|c| c.vendor == vendor) {
            Some(i) if i > 0 => {
                let mut cards = self.cards;
                let c = cards.remove(i);
                cards.insert(0, c);
                GpuInfo::of(cards)
            }
            _ => self,
        }
    }
}

/// A card's memory in MB from its driver's registry entry; the four-byte value caps at 4 GB so it counts only below that.
pub(crate) fn card_memory_mb(full: Option<&[u8]>, old: Option<&[u8]>) -> Option<u64> {
    if let Some(b) = full.filter(|b| b.len() >= 8) {
        let n = u64::from_le_bytes(b[..8].try_into().unwrap()) / 1_048_576;
        if n > 0 {
            return Some(n);
        }
    }
    let n = old.filter(|b| b.len() >= 4).map(|b| u32::from_le_bytes(b[..4].try_into().unwrap()) as u64 / 1_048_576)?;
    (n > 0 && n < 4000).then_some(n)
}

pub fn vendor_of(name: &str) -> Option<&'static str> {
    let n = name.to_lowercase();
    if n.contains("nvidia") || n.contains("geforce") || n.contains("rtx") || n.contains("quadro") {
        Some("nvidia")
    } else if n.contains("radeon") || n.contains("amd") {
        Some("amd")
    } else if n.contains("intel") || n.contains(" arc") {
        Some("intel")
    } else {
        None
    }
}

/// The graphics cards in the PC right now, by their number in Windows' list of drivers ("0000").
#[cfg(windows)]
fn present_cards() -> Vec<String> {
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{CM_Locate_DevNodeW, CM_LOCATE_DEVNODE_NORMAL, CR_SUCCESS};
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    const DISPLAY: &str = "{4d36e968-e325-11ce-bfc1-08002be10318}\\";
    let mut out = vec![];
    let Ok(pci) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SYSTEM\\CurrentControlSet\\Enum\\PCI") else { return out };
    for device in pci.enum_keys().flatten() {
        let Ok(d) = pci.open_subkey(&device) else { continue };
        for one in d.enum_keys().flatten() {
            let driver = d.open_subkey(&one).and_then(|k| k.get_value::<String, _>("Driver")).unwrap_or_default().to_lowercase();
            let Some(number) = driver.strip_prefix(DISPLAY) else { continue };
            let id: Vec<u16> = format!("PCI\\{device}\\{one}").encode_utf16().chain(Some(0)).collect();
            let mut node = 0u32;
            // SAFETY: a NUL-terminated id and a valid out pointer; only devices that are there are found.
            if unsafe { CM_Locate_DevNodeW(&mut node, id.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) } == CR_SUCCESS {
                out.push(number.to_string());
            }
        }
    }
    out
}

pub(crate) fn detect_gpu() -> GpuInfo {
    static CACHE: Lazy<Mutex<Option<GpuInfo>>> = Lazy::new(|| Mutex::new(None));
    if let Some(g) = CACHE.lock().unwrap().clone() {
        return g;
    }
    let mut cards: Vec<GpuCard> = vec![];
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        let class = "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
        if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(class) {
            let here = present_cards();
            for sub in k.enum_keys().flatten() {
                // Windows keeps cards that were taken out of the PC.
                if !here.is_empty() && !here.contains(&sub.to_lowercase()) {
                    continue;
                }
                if let Ok(d) = k.open_subkey(&sub) {
                    if let Ok(n) = d.get_value::<String, _>("DriverDesc") {
                        let n = n.trim().to_string();
                        if !n.is_empty() && !n.to_lowercase().contains("basic display") && !cards.iter().any(|c| c.name == n) {
                            let raw = |name: &str| d.get_raw_value(name).ok().map(|v| v.bytes);
                            let vram_mb = card_memory_mb(raw("HardwareInformation.qwMemorySize").as_deref(), raw("HardwareInformation.MemorySize").as_deref());
                            cards.push(GpuCard { vendor: vendor_of(&n).unwrap_or("unknown").to_string(), name: n, vram_mb, driver: d.get_value::<String, _>("DriverVersion").ok() });
                        }
                    }
                }
            }
        }
    }
    // A discrete card wins over integrated graphics.
    let rank = |c: &GpuCard| {
        let n = c.name.to_lowercase();
        match c.vendor.as_str() {
            "nvidia" => 0,
            "amd" if !n.contains("graphics") || n.contains("rx") => 1,
            "intel" if n.contains("arc") => 2,
            "amd" => 3,
            "unknown" => 5,
            _ => 4,
        }
    };
    cards.sort_by_key(rank);
    let g = GpuInfo::of(cards);
    *CACHE.lock().unwrap() = Some(g.clone());
    g
}

fn effective_gpu(s: &HubSettings) -> String {
    if s.gpu == "auto" {
        detect_gpu().vendor
    } else {
        s.gpu.clone()
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GameCheck {
    pub dir: Option<String>,
    pub exe: Option<String>,
    pub found: bool,
    pub message: String,
}

/// Finds the game executable in `dir`, or up to two folders below it.
fn find_game_exe(dir: &Path, exe: &str) -> Option<PathBuf> {
    let direct = dir.join(exe);
    if direct.is_file() {
        return Some(direct);
    }
    let mut level: Vec<PathBuf> = vec![dir.to_path_buf()];
    for _ in 0..2 {
        let mut next = vec![];
        for d in &level {
            let Ok(rd) = std::fs::read_dir(d) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    if p.join(exe).is_file() {
                        return Some(p.join(exe));
                    }
                    next.push(p);
                }
            }
        }
        level = next;
        if level.len() > 400 {
            break;
        }
    }
    None
}

static GAME_SEARCHED: AtomicBool = AtomicBool::new(false);

/// Looks for the game on every drive in the usual game folders, a few levels deep, without needing another launcher.
fn search_game(exe: &str) -> Option<String> {
    let hint = |n: &str| {
        let n = n.to_lowercase();
        ["game", "gta", "rockstar", "xbox", "grand theft", "steamlibrary", "epic"].iter().any(|k| n.contains(k))
    };
    for letter in b'C'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\", letter as char));
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        let mut places: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().map(|n| hint(&n.to_string_lossy())).unwrap_or(false)).collect();
        for pf in ["Program Files", "Program Files (x86)"] {
            let d = root.join(pf);
            if let Ok(rd) = std::fs::read_dir(&d) {
                places.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().map(|n| hint(&n.to_string_lossy())).unwrap_or(false)));
            }
        }
        for place in places {
            if let Some(found) = find_game_exe(&place, exe) {
                return found.parent().map(|d| d.to_string_lossy().into_owned());
            }
        }
    }
    None
}

pub(crate) fn check_game(s: &HubSettings) -> GameCheck {
    let Some(dir) = s.game_dir.clone().filter(|d| !d.trim().is_empty()) else {
        return GameCheck { dir: None, exe: None, found: false, message: "Choose the folder of your own copy of the game".into() };
    };
    let p = PathBuf::from(&dir);
    if !p.is_dir() {
        return GameCheck { dir: Some(dir), exe: None, found: false, message: "That folder doesn't exist any more".into() };
    }
    match find_game_exe(&p, &s.game_exe) {
        Some(exe) => GameCheck { dir: exe.parent().map(|d| d.to_string_lossy().into_owned()), exe: Some(exe.to_string_lossy().into_owned()), found: true, message: "Game found".into() },
        None => GameCheck { dir: Some(dir), exe: None, found: false, message: format!("{} isn't in this folder", s.game_exe) },
    }
}

// ================================================================== templates

struct Ctx {
    vars: HashMap<&'static str, String>,
}

impl Ctx {
    fn new(s: &HubSettings, install: Option<&str>) -> Self {
        let game = check_game(s);
        let mut vars = HashMap::new();
        vars.insert("install", install.unwrap_or("").to_string());
        vars.insert("game", game.dir.clone().unwrap_or_default());
        vars.insert("gameExe", game.exe.clone().unwrap_or_default());
        vars.insert("console", if s.console == "series-s" { "series-s".into() } else { "series-x".into() });
        vars.insert("consoleShort", if s.console == "series-s" { "s".into() } else { "x".into() });
        vars.insert("resolution", s.resolution.clone());
        // MiniXS's play takes a switch, not a console name.
        vars.insert("seriesSFlag", if s.console == "series-s" { "--series-s".into() } else { String::new() });
        vars.insert("localappdata", std::env::var("LOCALAPPDATA").unwrap_or_default());
        vars.insert("appdata", std::env::var("APPDATA").unwrap_or_default());
        Ctx { vars }
    }
    fn expand(&self, t: &str) -> String {
        let mut out = t.to_string();
        for (k, v) in &self.vars {
            out = out.replace(&format!("{{{k}}}"), v);
        }
        out
    }
    fn get(&self, k: &str) -> &str {
        self.vars.get(k).map(|s| s.as_str()).unwrap_or("")
    }
}

/// Big files (project builds, downloads) go to Local AppData: Roaming is synced on some setups.
fn local_dir(app: &AppHandle) -> PathBuf {
    app.path().app_local_data_dir().map(|d| d.join("gta6")).unwrap_or_else(|_| hub_dir(app))
}

fn projects_root(app: &AppHandle, s: &HubSettings) -> PathBuf {
    s.projects_dir.as_ref().filter(|d| !d.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| local_dir(app).join("projects"))
}

/// Where a project lives (or would be installed).
fn install_dir(app: &AppHandle, st: &HubState, p: &Project) -> Option<PathBuf> {
    if let Some(i) = st.installed.get(&p.id) {
        return Some(PathBuf::from(&i.dir));
    }
    fresh_dir(app, st, p)
}

/// Where Stellar itself puts a project.
fn fresh_dir(app: &AppHandle, st: &HubState, p: &Project) -> Option<PathBuf> {
    if p.place == "game" {
        return check_game(&st.settings).dir.map(PathBuf::from);
    }
    if let Some(d) = &p.default_dir {
        return Some(PathBuf::from(Ctx::new(&st.settings, None).expand(d)));
    }
    Some(projects_root(app, &st.settings).join(&p.id))
}

/// Nothing there yet, or an empty folder.
fn is_free(dir: &Path) -> bool {
    std::fs::read_dir(dir).map(|mut r| r.next().is_none()).unwrap_or(!dir.exists())
}

fn sanitize(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || "-. %!(),".contains(c) { c } else { '_' }).collect::<String>().trim().chars().take(60).collect()
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// What an update or going back carries over: the catalogue's `preserve` list, the build's own player folders and user.env.
pub(crate) fn keep_list(p: &Project, s: &HubSettings, install: &Path, i: Option<&Installed>) -> Vec<String> {
    let mut out = p.preserve.clone();
    let mut add = |rel: String| {
        if !rel.is_empty() && !out.iter().any(|k| k.eq_ignore_ascii_case(&rel)) {
            out.push(rel);
        }
    };
    add("user.env".into());
    let dir = install.to_string_lossy().into_owned();
    let ctx = Ctx::new(s, Some(&dir));
    let mut inside: Vec<PathBuf> = vec![];
    if let Some(m) = &p.mods {
        let m = PathBuf::from(ctx.expand(m));
        inside.push(disabled_dir(&m));
        inside.push(m);
    }
    inside.extend(p.saves.iter().chain(&p.caches).map(|x| PathBuf::from(ctx.expand(x))));
    if let Some(rel) = &p.portable_data {
        inside.push(install.join(rel));
    }
    // Where it was seen saving, when that's not where it was expected to.
    inside.extend(i.and_then(|i| i.saves_dir.as_ref()).map(PathBuf::from));
    let root = norm(install);
    for path in inside {
        if within(&path, install) && norm(&path) != root {
            add(norm(&path)[root.len() + 1..].to_string());
        }
    }
    out
}

fn within(p: &Path, root: &Path) -> bool {
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return false;
    }
    let (a, b) = (norm(p), norm(root));
    !b.is_empty() && (a == b || a.starts_with(&format!("{b}\\")))
}

// ================================================================== releases

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
    pub digest: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub tag: String,
    pub name: String,
    pub published: Option<String>,
    pub prerelease: bool,
    pub notes: String,
    pub url: String,
    pub assets: Vec<ReleaseAsset>,
}

const RELEASES_TTL_MS: i64 = 15 * 60 * 1000;
static RELEASES: Lazy<Mutex<HashMap<String, (i64, Vec<Release>)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

pub fn parse_releases(v: &Value) -> Vec<Release> {
    let Some(arr) = v.as_array() else { return vec![] };
    arr.iter()
        .filter(|r| !r.get("draft").and_then(|d| d.as_bool()).unwrap_or(false))
        .filter_map(|r| {
            let s = |k: &str| r.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let tag = s("tag_name");
            if tag.is_empty() {
                return None;
            }
            let assets = r
                .get("assets")
                .and_then(|a| a.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| {
                            Some(ReleaseAsset {
                                name: x.get("name")?.as_str()?.to_string(),
                                url: x.get("browser_download_url")?.as_str()?.to_string(),
                                size: x.get("size").and_then(|n| n.as_u64()).unwrap_or(0),
                                digest: x.get("digest").and_then(|d| d.as_str()).and_then(|d| d.strip_prefix("sha256:")).map(|d| d.to_lowercase()),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let name = s("name");
            Some(Release {
                name: if name.trim().is_empty() { tag.clone() } else { name },
                tag,
                published: r.get("published_at").and_then(|x| x.as_str()).map(String::from),
                prerelease: r.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false),
                notes: s("body").chars().take(6000).collect(),
                url: s("html_url"),
                assets,
            })
        })
        .collect()
}

/// Saved release lists with fetch time and ETag; a conditional request doesn't count against GitHub's hourly limit.
#[derive(Serialize, Deserialize, Clone, Default)]
struct CachedReleases {
    at: i64,
    etag: Option<String>,
    list: Vec<Release>,
}

fn release_cache(app: &AppHandle) -> HashMap<String, CachedReleases> {
    let dir = hub_dir(app);
    let mut m: HashMap<String, CachedReleases> = std::fs::read_to_string(dir.join("releases-cache-v2.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    // Lists saved by older versions have no time or ETag; they still help when offline.
    if let Some(old) = std::fs::read_to_string(dir.join("releases-cache.json")).ok().and_then(|s| serde_json::from_str::<HashMap<String, Vec<Release>>>(&s).ok()) {
        for (k, list) in old {
            m.entry(k).or_insert(CachedReleases { at: 0, etag: None, list });
        }
    }
    m
}

fn save_release_cache(app: &AppHandle, url: &str, entry: CachedReleases) {
    let _g = STATE_LOCK.lock().unwrap();
    let dir = hub_dir(app);
    let path = dir.join("releases-cache-v2.json");
    let mut m: HashMap<String, CachedReleases> = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    m.insert(url.to_string(), entry);
    let _ = std::fs::create_dir_all(&dir);
    let _ = crate::safe::replace(&path, serde_json::to_vec(&m).unwrap_or_default());
}

fn html_unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

/// Release notes from the feed are HTML; keep them as the plain markdown-like text the hub shows.
fn html_to_notes(html: &str) -> String {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<[^>]+>").unwrap());
    let t = html
        .replace("<li>", "\n- ")
        .replace("</p>", "\n\n")
        .replace("<br>", "\n")
        .replace("<h1>", "\n## ")
        .replace("<h2>", "\n## ")
        .replace("<h3>", "\n### ")
        .replace("</h1>", "\n\n")
        .replace("</h2>", "\n\n")
        .replace("</h3>", "\n\n")
        .replace("</ul>", "\n\n");
    html_unescape(&TAG.replace_all(&t, "")).trim().to_string()
}

fn parse_size(s: &str) -> u64 {
    static SIZE: Lazy<Regex> = Lazy::new(|| Regex::new(r"([0-9]+(?:\.[0-9]+)?)\s*(Bytes|KB|MB|GB)").unwrap());
    SIZE.captures(s)
        .map(|c| {
            let n: f64 = c[1].parse().unwrap_or(0.0);
            let mul = match &c[2] { "KB" => 1024.0, "MB" => 1024.0 * 1024.0, "GB" => 1024.0 * 1024.0 * 1024.0, _ => 1.0 };
            (n * mul) as u64
        })
        .unwrap_or(0)
}

/// Marks the test releases in a list that doesn't say: as known before, else anything newer than the newest stable one.
fn mark_tests(list: &mut [Release], known: &[Release], newest_stable: Option<&str>) {
    let stable_at = newest_stable.and_then(|t| list.iter().position(|r| r.tag == t));
    for (i, r) in list.iter_mut().enumerate() {
        if let Some(k) = known.iter().find(|k| k.tag == r.tag) {
            r.prerelease = k.prerelease;
        } else if let Some(at) = stable_at {
            r.prerelease = i < at || (i > at && r.prerelease);
        }
    }
}

/// Releases read from github.com's public pages, which don't count against the API limit.
async fn releases_from_web(app: &AppHandle, repo: &str, known: &[Release]) -> AppResult<Vec<Release>> {
    static ENTRY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<entry>(.*?)</entry>").unwrap());
    static TAGLINK: Lazy<Regex> = Lazy::new(|| Regex::new(r#"/releases/tag/([^"]+)""#).unwrap());
    static FIELD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<(updated|title|content)[^>]*>(.*?)</(?:updated|title|content)>").unwrap());
    static PRE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(alpha|beta|[-.]rc|pre)").unwrap());
    static DIGEST: Lazy<Regex> = Lazy::new(|| Regex::new(r"sha256:([0-9a-f]{64})").unwrap());
    let http = app.state::<AppState>().http.clone();
    let feed = http.get(format!("https://github.com/{repo}/releases.atom")).timeout(Duration::from_secs(20)).send().await?;
    if !feed.status().is_success() {
        return Err(AppError::msg("GitHub's release pages didn't answer either so try again in a few minutes"));
    }
    let feed = feed.text().await?;
    let mut out = vec![];
    for (i, e) in ENTRY.captures_iter(&feed).take(8).enumerate() {
        let body = &e[1];
        let Some(tag) = TAGLINK.captures(body).map(|c| html_unescape(&c[1])) else { continue };
        let (mut updated, mut title, mut content) = (None, String::new(), String::new());
        for f in FIELD.captures_iter(body) {
            match &f[1] {
                "updated" => updated = Some(f[2].to_string()),
                "title" => title = html_unescape(&f[2]),
                _ => content = html_unescape(&f[2]),
            }
        }
        // File lists are fetched for the newest few releases only; older ones are rarely needed.
        let mut assets = vec![];
        if i < 4 {
            let page = http.get(format!("https://github.com/{repo}/releases/expanded_assets/{tag}")).timeout(Duration::from_secs(20)).send().await;
            if let Ok(page) = page {
                let html = page.text().await.unwrap_or_default();
                let marker = format!("href=\"/{repo}/releases/download/{tag}/");
                for chunk in html.split(&marker).skip(1) {
                    let Some(end) = chunk.find('"') else { continue };
                    let name = html_unescape(&chunk[..end]);
                    if assets.iter().any(|a: &ReleaseAsset| a.name == name) {
                        continue;
                    }
                    let rest = &chunk[end..chunk.floor_char_boundary(end + 4000)];
                    assets.push(ReleaseAsset {
                        url: format!("https://github.com/{repo}/releases/download/{tag}/{}", &chunk[..end]),
                        size: parse_size(rest),
                        digest: DIGEST.captures(rest).map(|c| c[1].to_string()),
                        name,
                    });
                }
            }
        }
        out.push(Release {
            name: if title.trim().is_empty() { tag.clone() } else { title },
            prerelease: PRE.is_match(&tag),
            published: updated,
            notes: html_to_notes(&content),
            url: format!("https://github.com/{repo}/releases/tag/{tag}"),
            assets,
            tag,
        });
    }
    if out.is_empty() {
        return Err(AppError::msg("No releases found on GitHub"));
    }
    // The feed doesn't say which are test releases. The newest stable one is where GitHub's "latest" link leads.
    let newest = http.get(format!("https://github.com/{repo}/releases/latest")).timeout(Duration::from_secs(20)).send().await.ok();
    let newest = newest.and_then(|r| r.url().path().rsplit_once("/releases/tag/").map(|(_, t)| t.to_string()));
    mark_tests(&mut out, known, newest.as_deref());
    Ok(out)
}

async fn releases(app: &AppHandle, src: &Source, force: bool) -> AppResult<Vec<Release>> {
    crate::store::ensure_enabled(app)?;
    let github = src.host != "gitea";
    let url = if github {
        format!("https://api.github.com/repos/{}/releases?per_page=20", src.repo)
    } else {
        format!("{}/api/v1/repos/{}/releases?limit=20", src.base.as_deref().unwrap_or("https://git.gtahub.st"), src.repo)
    };
    if !force {
        if let Some((t, v)) = RELEASES.lock().unwrap().get(&url) {
            if now_ms() - t < RELEASES_TTL_MS {
                return Ok(v.clone());
            }
        }
    }
    let cached = release_cache(app).remove(&url);
    if !force {
        if let Some(c) = cached.as_ref().filter(|c| now_ms() - c.at < RELEASES_TTL_MS) {
            RELEASES.lock().unwrap().insert(url.clone(), (c.at, c.list.clone()));
            return Ok(c.list.clone());
        }
    }
    let remember = |list: &Vec<Release>, etag: Option<String>| {
        RELEASES.lock().unwrap().insert(url.clone(), (now_ms(), list.clone()));
        save_release_cache(app, &url, CachedReleases { at: now_ms(), etag, list: list.clone() });
    };
    let host = src.host_name();
    let http = app.state::<AppState>().http.clone();
    let mut req = http.get(&url).header("Accept", "application/vnd.github+json").timeout(Duration::from_secs(20));
    if let Some(e) = cached.as_ref().and_then(|c| c.etag.clone()) {
        req = req.header("If-None-Match", e);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            log::warn!("releases {url}: {e}");
            return cached.map(|c| c.list).ok_or_else(|| AppError::msg(format!("Couldn't reach {host} so check your connection and try again")));
        }
    };
    let status = resp.status().as_u16();
    if status == 304 {
        if let Some(c) = cached {
            remember(&c.list, c.etag.clone());
            return Ok(c.list);
        }
    }
    if status == 403 || status == 429 {
        log::warn!("releases {url}: rate limited");
        if github {
            if let Ok(list) = releases_from_web(app, &src.repo, cached.as_ref().map(|c| c.list.as_slice()).unwrap_or_default()).await {
                remember(&list, None);
                return Ok(list);
            }
        }
        return cached.map(|c| c.list).ok_or_else(|| AppError::msg(format!("{host} is busy right now so try again in a few minutes")));
    }
    if status == 404 {
        return Err(AppError::msg("The project's release page is gone and may have been taken down"));
    }
    // Blocked by the host after a copyright claim: nothing of it can be downloaded any more.
    if status == 451 {
        return Err(AppError::msg(format!("{host} took this project down after a copyright claim so it can't be installed or updated")));
    }
    if !(200..300).contains(&status) {
        return cached.map(|c| c.list).ok_or_else(|| AppError::msg(format!("{host} answered {status} so try again in a few minutes")));
    }
    let etag = resp.headers().get("etag").and_then(|h| h.to_str().ok()).map(String::from);
    let v: Value = resp.json().await?;
    let list = parse_releases(&v);
    remember(&list, etag);
    Ok(list)
}

/// The asset for this GPU in a release, following the project's rules in order.
pub fn pick_asset<'a>(p: &Project, r: &'a Release, gpu: &str) -> Option<&'a ReleaseAsset> {
    // With a download of its own in the catalogue, a card never gets another card's while that one isn't up yet.
    let own = p.assets.iter().any(|r| r.gpu.as_deref() == Some(gpu));
    for rule in &p.assets {
        if rule.gpu.as_deref().map_or(own, |g| g != gpu) {
            continue;
        }
        let Ok(re) = Regex::new(&rule.pattern) else { continue };
        let ex = rule.exclude.as_deref().and_then(|e| Regex::new(e).ok());
        if let Some(a) = r.assets.iter().find(|a| re.is_match(&a.name) && !ex.as_ref().map(|x| x.is_match(&a.name)).unwrap_or(false)) {
            return Some(a);
        }
    }
    None
}

/// Newest release with a matching asset (pre-releases only when allowed).
pub fn latest<'a>(p: &Project, list: &'a [Release], gpu: &str, allow_pre: bool) -> Option<(&'a Release, &'a ReleaseAsset)> {
    list.iter().filter(|r| allow_pre || p.prerelease || !r.prerelease).find_map(|r| pick_asset(p, r, gpu).map(|a| (r, a)))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LatestView {
    pub id: String,
    pub tag: Option<String>,
    pub published: Option<String>,
    pub prerelease: bool,
    pub asset: Option<String>,
    pub size: u64,
    pub notes: String,
    pub url: Option<String>,
    pub error: Option<String>,
    /// The installed version is older than this one; a stale check can name a release older than what was just installed.
    pub behind: bool,
}

/// Whether `installed` is older than `latest` in a release list (newest first); a tag no longer listed is older than all.
pub(crate) fn is_behind(list: &[Release], latest: &str, installed: Option<&str>) -> bool {
    let Some(inst) = installed else { return false };
    if inst == latest {
        return false;
    }
    match (list.iter().position(|r| r.tag == inst), list.iter().position(|r| r.tag == latest)) {
        (Some(i), Some(l)) => i > l,
        _ => true,
    }
}

/// Latest version of every project, checked concurrently.
#[tauri::command]
pub async fn gta_check_updates(app: AppHandle, force: bool) -> AppResult<Vec<LatestView>> {
    let (cat, _) = catalog(&app).await;
    let st = load_state(&app);
    let gpu = effective_gpu(&st.settings);
    let allow_pre = st.settings.prereleases;
    let mut tasks = vec![];
    for p in cat.projects.into_iter().filter(|p| !p.custom) {
        let app = app.clone();
        let gpu = st.installed.get(&p.id).and_then(|i| i.gpu.clone()).unwrap_or_else(|| gpu.clone());
        let installed = st.installed.get(&p.id).map(|i| i.version.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            match releases(&app, &p.source, force).await {
                Ok(list) => match latest(&p, &list, &gpu, allow_pre) {
                    Some((r, a)) => LatestView {
                        id: p.id.clone(),
                        tag: Some(r.tag.clone()),
                        published: r.published.clone(),
                        prerelease: r.prerelease,
                        asset: Some(a.name.clone()),
                        size: a.size,
                        notes: r.notes.chars().take(1500).collect(),
                        url: Some(r.url.clone()),
                        error: None,
                        behind: is_behind(&list, &r.tag, installed.as_deref()),
                    },
                    None => LatestView { id: p.id.clone(), tag: None, published: None, prerelease: false, asset: None, size: 0, notes: String::new(), url: None, error: Some("No download for your setup in the recent releases".into()), behind: false },
                },
                Err(e) => LatestView { id: p.id.clone(), tag: None, published: None, prerelease: false, asset: None, size: 0, notes: String::new(), url: None, error: Some(e.0), behind: false },
            }
        }));
    }
    let mut out = vec![];
    for t in tasks {
        if let Ok(v) = t.await {
            out.push(v);
        }
    }
    Ok(out)
}

/// Every recent release of one project, for its changelog and version picker.
#[tauri::command]
pub async fn gta_releases(app: AppHandle, id: String) -> AppResult<Vec<Release>> {
    let p = project(&app, &id).await?;
    if p.custom {
        return Ok(vec![]);
    }
    let st = load_state(&app);
    let gpu = st.installed.get(&id).and_then(|i| i.gpu.clone()).unwrap_or_else(|| effective_gpu(&st.settings));
    let list = releases(&app, &p.source, false).await?;
    Ok(list.into_iter().filter(|r| pick_asset(&p, r, &gpu).is_some()).collect())
}

// ================================================================== hub overview

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub page: String,
    pub installed: Option<Installed>,
    /// The installed files are still there.
    pub present: bool,
    pub running: bool,
    pub busy: bool,
    pub supported: bool,
    /// A copy the player added themselves: Stellar never changes or deletes its folder.
    pub theirs: bool,
    pub install_dir: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Hub {
    pub settings: HubSettings,
    pub gpu: GpuInfo,
    pub effective_gpu: String,
    pub game: GameCheck,
    pub projects: Vec<ProjectView>,
    pub mods: Vec<CatalogMod>,
    pub favorites: Vec<String>,
    pub history: Vec<HistoryEntry>,
    pub catalog_updated: String,
    pub catalog_source: String,
    pub data_dir: String,
    pub projects_dir: String,
    /// The console profile that fits this PC's graphics card, when its memory is known.
    pub suggested_console: Option<String>,
    /// The PC's RAM in MB, for the recommended settings.
    pub ram_mb: u64,
}

fn present(p: &Project, i: &Installed) -> bool {
    if p.place == "game" {
        !i.files.is_empty() && i.files.iter().all(|f| Path::new(f).is_file())
    } else {
        Path::new(&i.dir).is_dir()
    }
}

#[tauri::command]
pub async fn gta_hub(app: AppHandle) -> AppResult<Hub> {
    let (cat, source) = catalog(&app).await;
    let mut st = load_state(&app);
    // No game folder yet: Stellar looks for the game itself, so a new player has nothing to choose.
    if st.settings.game_dir.is_none() && !GAME_SEARCHED.swap(true, Ordering::Relaxed) {
        let exe = st.settings.game_exe.clone();
        let found = tauri::async_runtime::spawn_blocking(move || search_game(&exe)).await.ok().flatten();
        if let Some(dir) = found {
            st = update_state(&app, |s| {
                s.settings.game_dir = Some(dir.clone());
                log_history(s, "", "setup", "Found your game folder".into());
                s.clone()
            })?;
        }
    }
    let gpu = effective_gpu(&st.settings);
    let running = RUNNING.lock().unwrap().keys().cloned().collect::<Vec<_>>();
    let busy = BUSY.lock().unwrap().keys().cloned().collect::<Vec<_>>();
    let projects = cat
        .projects
        .iter()
        .map(|p| {
            let installed = st.installed.get(&p.id).cloned();
            ProjectView {
                page: if p.custom { String::new() } else { p.source.page() },
                present: installed.as_ref().map(|i| present(p, i)).unwrap_or(false),
                running: running.contains(&p.id),
                busy: busy.contains(&p.id),
                theirs: p.place != "game" && installed.as_ref().is_some_and(|i| !is_ours(&app, &st, p, i)),
                supported: p.gpus.is_empty() || gpu == "unknown" || p.gpus.iter().any(|g| g == &gpu),
                install_dir: install_dir(&app, &st, p).map(|d| d.to_string_lossy().into_owned()),
                installed,
                project: p.clone(),
            }
        })
        .collect();
    let projects_dir = projects_root(&app, &st.settings).to_string_lossy().into_owned();
    Ok(Hub {
        game: check_game(&st.settings),
        suggested_console: extras::suggested_console(detect_gpu().preferring(&gpu).vram_mb).map(String::from),
        ram_mb: {
            let mut sys = System::new();
            sys.refresh_memory();
            sys.total_memory() / 1_048_576
        },
        gpu: detect_gpu().preferring(&gpu),
        effective_gpu: gpu,
        settings: st.settings,
        projects,
        mods: cat.mods,
        favorites: st.favorites,
        history: st.history,
        catalog_updated: cat.updated,
        catalog_source: source.into(),
        data_dir: hub_dir(&app).to_string_lossy().into_owned(),
        projects_dir,
    })
}

#[tauri::command(async)]
pub fn gta_set_settings(app: AppHandle, settings: HubSettings) -> AppResult<GameCheck> {
    let mut s = settings;
    // If the user picked a parent folder, store the folder that holds the executable.
    let check = check_game(&s);
    if check.found {
        s.game_dir = check.dir.clone();
    }
    if !["series-x", "series-s"].contains(&s.console.as_str()) {
        s.console = d_console();
    }
    let before = load_state(&app).settings;
    s.console_chosen = before.console_chosen || s.console != before.console;
    if !["auto", "nvidia", "amd", "intel"].contains(&s.gpu.as_str()) {
        s.gpu = "auto".into();
    }
    if !s.resolution.is_empty() && !Regex::new(r"^\d{3,5}x\d{3,5}$").unwrap().is_match(&s.resolution) {
        return Err(AppError::msg("Resolution must look like 1920x1080"));
    }
    let keep = |v: &mut String, allowed: &[&str]| {
        if !allowed.contains(&v.as_str()) {
            v.clear();
        }
    };
    keep(&mut s.window_mode, &["fullscreen", "windowed"]);
    keep(&mut s.frame_rate, &["30", "40", "60"]);
    keep(&mut s.frame_gen, &["off", "2x"]);
    keep(&mut s.upscale, &["native", "quality", "balanced", "performance", "ultra performance"]);
    update_state(&app, |st| st.settings = s)?;
    Ok(check)
}

#[tauri::command]
pub fn gta_set_favorite(app: AppHandle, id: String, on: bool) -> AppResult<()> {
    update_state(&app, |st| {
        st.favorites.retain(|f| f != &id);
        if on {
            st.favorites.push(id);
        }
    })
}

#[tauri::command]
pub fn gta_set_project_options(app: AppHandle, id: String, extra_args: String, env: BTreeMap<String, String>) -> AppResult<()> {
    let name_ok = Regex::new(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$").unwrap();
    if let Some(bad) = env.keys().find(|k| !name_ok.is_match(k)) {
        return Err(AppError::msg(format!("\"{bad}\" isn't a valid variable name")));
    }
    update_state(&app, |st| {
        if let Some(i) = st.installed.get_mut(&id) {
            i.extra_args = extra_args.chars().take(2000).collect();
            i.env = env;
            Ok(())
        } else {
            Err(AppError::msg("Install the project first"))
        }
    })?
}

// ================================================================== install, update, uninstall

pub const EV_PROGRESS: &str = "gta://progress";
pub const EV_CHANGED: &str = "gta://changed";

/// Projects with an install running, with their cancel flag.
static BUSY: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> = Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    id: &'a str,
    /// "download", "verify", "extract", "done", "error" or "cancelled".
    stage: &'a str,
    received: u64,
    total: u64,
    message: Option<String>,
}

pub(crate) fn progress(app: &AppHandle, id: &str, stage: &str, received: u64, total: u64, message: Option<String>) {
    let _ = app.emit(EV_PROGRESS, Progress { id, stage, received, total, message });
}

/// Builds between pressing Play and their program being up.
static STARTING: Lazy<Mutex<std::collections::HashSet<String>>> = Lazy::new(|| Mutex::new(Default::default()));

/// Holds a build's start, until its program runs or didn't start.
struct StartGuard(String);
impl Drop for StartGuard {
    fn drop(&mut self) {
        STARTING.lock().unwrap().remove(&self.0);
    }
}

/// Takes a start: one build at a time, and never one that's being changed.
fn claim_start(id: &str) -> AppResult<StartGuard> {
    {
        let mut s = STARTING.lock().unwrap();
        if !s.is_empty() {
            return Err(AppError::msg("It's already starting"));
        }
        s.insert(id.to_string());
    }
    let guard = StartGuard(id.to_string());
    if BUSY.lock().unwrap().contains_key(id) {
        return Err(AppError::msg("Wait for it to finish first"));
    }
    Ok(guard)
}

/// Takes a build for a change such as an install or a move: never while it's starting, played or changed already.
fn claim(id: &str) -> AppResult<(BusyGuard, Arc<AtomicBool>)> {
    let cancel = Arc::new(AtomicBool::new(false));
    let guard = {
        let mut b = BUSY.lock().unwrap();
        if b.contains_key(id) {
            return Err(AppError::msg("Wait for it to finish first"));
        }
        b.insert(id.to_string(), cancel.clone());
        BusyGuard(id.to_string())
    };
    if STARTING.lock().unwrap().contains(id) || RUNNING.lock().unwrap().contains_key(id) {
        return Err(AppError::msg("Close the game first"));
    }
    Ok((guard, cancel))
}

/// Whether any build is being installed, changed or started right now.
pub fn hub_busy() -> bool {
    !BUSY.lock().unwrap().is_empty() || !STARTING.lock().unwrap().is_empty()
}

struct BusyGuard(String);
impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.lock().unwrap().remove(&self.0);
    }
}

/// SHA-256 state and length of what a file holds so far.
fn hash_file(path: &Path) -> std::io::Result<(Sha256, u64)> {
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        let got = f.read(&mut buf)?;
        if got == 0 {
            return Ok((hasher, n));
        }
        hasher.update(&buf[..got]);
        n += got as u64;
    }
}

fn hex(h: Sha256) -> String {
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Opens a `.part` file to continue after `kept` bytes; opened for writing, as Windows refuses to empty an appended file.
fn open_part(part: &Path, kept: u64) -> std::io::Result<std::fs::File> {
    use std::io::{Seek, SeekFrom};
    let mut f = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(part)?;
    f.set_len(kept)?;
    f.seek(SeekFrom::Start(kept))?;
    Ok(f)
}

/// Empties a `.part` file to fetch it from the start again.
fn restart_part(f: &mut std::fs::File) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom};
    f.set_len(0)?;
    f.seek(SeekFrom::Start(0))?;
    Ok(())
}

/// How many times in a row a download may drop before Stellar gives up.
const DOWNLOAD_TRIES: u32 = 5;

/// Downloads to `dest` through a resumable `.part` file and returns the SHA-256; a whole existing file isn't fetched again.
async fn download(app: &AppHandle, id: &str, url: &str, dest: &Path, total_hint: u64, cancel: &AtomicBool) -> AppResult<String> {
    let http = app.state::<AppState>().http.clone();
    if total_hint > 0 && std::fs::metadata(dest).map(|m| m.len() == total_hint).unwrap_or(false) {
        progress(app, id, "verify", 0, 0, None);
        let d = dest.to_path_buf();
        if let Ok(Ok((h, _))) = tauri::async_runtime::spawn_blocking(move || hash_file(&d)).await {
            return Ok(hex(h));
        }
    }
    let part = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    // What an earlier try already fetched counts: hash it, then ask the server for the rest.
    let (mut hasher, mut got) = {
        let p = part.clone();
        tauri::async_runtime::spawn_blocking(move || {
            // Cut off by a power cut: its size is right but the end never reached the disk.
            if crate::safe::ends_blank(&p) {
                let _ = std::fs::remove_file(&p);
            }
            hash_file(&p)
        }).await.ok().and_then(|r| r.ok()).unwrap_or((Sha256::new(), 0))
    };
    if total_hint > 0 && got > total_hint {
        (hasher, got) = (Sha256::new(), 0);
    }
    let mut f = open_part(&part, got)?;
    let mut total = total_hint;
    let mut fails = 0u32;
    let mut failed_at = 0u64;
    let mut last = 0i64;
    // Says so in the progress line, waits a little longer each time, then tries again.
    macro_rules! again {
        ($l:lifetime, $err:expr) => {{
            // Real progress since the last drop means the connection works: count from zero again.
            if got > failed_at + (1 << 20) {
                fails = 0;
            }
            fails += 1;
            failed_at = got;
            if fails >= DOWNLOAD_TRIES {
                return Err($err);
            }
            progress(app, id, "download", got, total, Some("Connection dropped so trying again".into()));
            for _ in 0..(fails * 8) {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            continue $l
        }};
    }
    'connect: loop {
        if cancel.load(Ordering::Relaxed) {
            drop(f);
            let _ = std::fs::remove_file(&part);
            return Err(AppError::msg("cancelled"));
        }
        let mut req = http.get(url).timeout(Duration::from_secs(60 * 60));
        if got > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={got}-"));
        }
        let mut resp = match req.send().await {
            Ok(r) => r,
            Err(_) => again!('connect, AppError::msg("Couldn't reach the download server so check your connection and try again")),
        };
        let status = resp.status();
        if got > 0 && status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            if total > 0 && got == total {
                break;
            }
            // The kept part doesn't fit this file any more: start over.
            (hasher, got) = (Sha256::new(), 0);
            restart_part(&mut f)?;
            continue;
        }
        if status.is_server_error() {
            again!('connect, AppError::msg(format!("The download server answered {status} so try again in a little while")));
        }
        if !status.is_success() {
            return Err(AppError::msg(format!("The download server answered {status}")));
        }
        if got > 0 && status != reqwest::StatusCode::PARTIAL_CONTENT {
            // The server sent the whole file again instead of the rest.
            (hasher, got) = (Sha256::new(), 0);
            restart_part(&mut f)?;
        }
        total = match resp.content_length() {
            Some(n) if n > 0 => got + n,
            _ => total_hint,
        };
        loop {
            if cancel.load(Ordering::Relaxed) {
                drop(f);
                let _ = std::fs::remove_file(&part);
                return Err(AppError::msg("cancelled"));
            }
            match tokio::time::timeout(Duration::from_secs(45), resp.chunk()).await {
                Ok(Ok(Some(chunk))) => {
                    f.write_all(&chunk)?;
                    hasher.update(&chunk);
                    got += chunk.len() as u64;
                    if now_ms() - last > 150 {
                        last = now_ms();
                        progress(app, id, "download", got, total, None);
                    }
                }
                Ok(Ok(None)) if total > 0 && got < total => again!('connect, AppError::msg("The download keeps ending early so try again and it picks up where it stopped")),
                Ok(Ok(None)) => break 'connect,
                Ok(Err(_)) | Err(_) => again!('connect, AppError::msg("The download keeps stopping so check your connection and try again")),
            }
        }
    }
    f.sync_all()?;
    drop(f);
    // Another size than the release says (a little off when that's a rounded figure) is another file, such as an error page.
    if total_hint > 0 && got.abs_diff(total_hint) > total_hint / 40 {
        let _ = std::fs::remove_file(&part);
        return Err(AppError::msg("The download isn't the file it should be so try again in a little while"));
    }
    let _ = std::fs::remove_file(dest);
    std::fs::rename(&part, dest)?;
    progress(app, id, "download", got, got.max(total), None);
    Ok(hex(hasher))
}

/// The expected SHA-256 for an asset (release digest, SHA256SUMS or `<asset>.sha256`); None when none is published.
async fn expected_hash(app: &AppHandle, p: &Project, r: &Release, a: &ReleaseAsset) -> AppResult<Option<String>> {
    if let Some(d) = &a.digest {
        return Ok(Some(d.clone()));
    }
    let Some(sums) = r.assets.iter().find(|x| Some(x.name.as_str()) == p.checksums.as_deref() || x.name.eq_ignore_ascii_case("SHA256SUMS.txt") || x.name == format!("{}.sha256", a.name)) else {
        return Ok(None);
    };
    // A published checksum that can't be read stops the install rather than letting it through unchecked.
    let unread = || AppError::msg("Couldn't read the release's checksum so nothing was installed and you can try again in a moment");
    let http = app.state::<AppState>().http.clone();
    let res = http.get(&sums.url).timeout(Duration::from_secs(20)).send().await.map_err(|_| unread())?;
    if !res.status().is_success() {
        return Err(unread());
    }
    let text = res.text().await.map_err(|_| unread())?;
    let re = Regex::new(r"(?i)\b([0-9a-f]{64})\b").unwrap();
    let found = if sums.name.ends_with(".sha256") {
        re.captures(&text).map(|c| c[1].to_lowercase())
    } else {
        text.lines().find(|l| l.split_whitespace().any(|w| w.trim_start_matches('*').trim_start_matches("./") == a.name)).and_then(|l| re.captures(l)).map(|c| c[1].to_lowercase())
    };
    // A sums file that doesn't list this download (another file of the release) just isn't one for it.
    Ok(found)
}

/// Extracts a zip safely (no paths outside `to`).
fn extract_zip(zip_path: &Path, to: &Path, only: Option<&str>) -> AppResult<Vec<PathBuf>> {
    extract_zip_with(zip_path, to, only, &mut |_, _| true)
}

/// Extracts a zip safely, reporting bytes written to `step`; when it answers false the extraction stops with "cancelled".
fn extract_zip_with(zip_path: &Path, to: &Path, only: Option<&str>, step: &mut dyn FnMut(u64, u64) -> bool) -> AppResult<Vec<PathBuf>> {
    let f = std::fs::File::open(zip_path)?;
    let mut z = zip::ZipArchive::new(f).map_err(|e| AppError::msg(format!("The download isn't a valid zip: {e}")))?;
    std::fs::create_dir_all(to)?;
    let total = z.decompressed_size().map(|n| n as u64).unwrap_or(0);
    let mut done = 0u64;
    let mut buf = vec![0u8; 1 << 18];
    let mut written = vec![];
    for i in 0..z.len() {
        let mut e = z.by_index(i).map_err(|e| AppError::msg(format!("Couldn't read the zip: {e}")))?;
        let Some(rel) = e.enclosed_name() else { continue };
        let out = match only {
            Some(name) => {
                if e.is_dir() || !rel.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case(name)).unwrap_or(false) {
                    continue;
                }
                to.join(name)
            }
            None => to.join(&rel),
        };
        if e.is_dir() {
            std::fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut w = std::fs::File::create(&out)?;
        loop {
            let n = e.read(&mut buf).map_err(|e| AppError::msg(format!("The download is damaged: {e}")))?;
            if n == 0 {
                break;
            }
            w.write_all(&buf[..n])?;
            done += n as u64;
            if !step(done, total) {
                return Err(AppError::msg("cancelled"));
            }
        }
        // On the disk for real, so a power cut right after an install can't leave a build or a mod blank.
        w.sync_all()?;
        written.push(out);
        if only.is_some() {
            break;
        }
    }
    Ok(written)
}

/// If a folder holds exactly one folder and nothing else, returns that inner folder.
fn single_root(dir: &Path) -> PathBuf {
    let items: Vec<_> = std::fs::read_dir(dir).map(|r| r.flatten().collect()).unwrap_or_default();
    if items.len() == 1 && items[0].path().is_dir() {
        items[0].path()
    } else {
        dir.to_path_buf()
    }
}

fn move_path(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        if to.is_dir() {
            std::fs::remove_dir_all(to)?;
        } else {
            std::fs::remove_file(to)?;
        }
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    copy_tree(from, to)?;
    if from.is_dir() {
        std::fs::remove_dir_all(from)
    } else {
        std::fs::remove_file(from)
    }
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<u64> {
    if from.is_file() {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        return std::fs::copy(from, to);
    }
    std::fs::create_dir_all(to)?;
    let mut n = 0;
    for e in std::fs::read_dir(from)?.flatten() {
        n += copy_tree(&e.path(), &to.join(e.file_name()))?;
    }
    Ok(n)
}

fn dir_size(p: &Path) -> u64 {
    if p.is_file() {
        return std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    std::fs::read_dir(p).map(|r| r.flatten().map(|e| dir_size(&e.path())).sum()).unwrap_or(0)
}

/// Free space on the drive a path is on.
#[cfg(windows)]
fn free_bytes(path: &Path) -> Option<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut p = path.to_path_buf();
    while !p.exists() {
        p = p.parent()?.to_path_buf();
    }
    let wide: Vec<u16> = p.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
    let mut free: u64 = 0;
    // SAFETY: a valid, NUL-terminated path and a u64 out pointer.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}
#[cfg(not(windows))]
fn free_bytes(_path: &Path) -> Option<u64> {
    None
}

fn drive_of(p: &Path) -> String {
    p.to_string_lossy().chars().take(2).collect::<String>().to_uppercase()
}

/// Refuses before a download starts when it can't fit: the download plus the unpacked build (about 3x the zip).
fn check_space(name: &str, size: u64, is_zip: bool, downloads: &Path, target: &Path) -> AppResult<()> {
    if size == 0 {
        return Ok(());
    }
    let unpacked = if is_zip { size.saturating_mul(3) } else { size };
    let mut needs = vec![(downloads, size), (target, unpacked)];
    if drive_of(downloads) == drive_of(target) {
        needs = vec![(target, size + unpacked)];
    }
    for (path, need) in needs {
        if let Some(free) = free_bytes(path) {
            if free < need {
                let gb = |b: u64| format!("{:.1} GB", b as f64 / 1_073_741_824.0);
                return Err(AppError::msg(format!("Not enough space on drive {} as {name} needs about {} free to install and {} is free", drive_of(path), gb(need), gb(free))));
            }
        }
    }
    Ok(())
}

/// Why a build can't be changed while running; one Stellar started has a stop button, anything else must be closed.
fn still_running(id: &str, name: &str, exe: &str) -> AppError {
    if RUNNING.lock().unwrap().contains_key(id) {
        AppError::msg(format!("{name} is still running from Stellar so stop it with the stop button and try again"))
    } else {
        AppError::msg(format!("{exe} is still running so close {name} and try again"))
    }
}

/// A program still running out of a folder (or one of the given files), by its file name.
fn running_from(dir: &Path, files: &[String]) -> Option<String> {
    programs_from(dir, files).into_iter().next().map(|(_, name)| name)
}

/// The same, giving a build on its way out a few seconds to go, as its program can outlive its window.
async fn still_running_from(dir: &Path, files: &[String]) -> Option<String> {
    for _ in 0..12 {
        running_from(dir, files)?;
        tokio::time::sleep(Duration::from_millis(350)).await;
    }
    running_from(dir, files)
}

/// Every program running out of a folder (or of the given files), never Stellar itself.
fn programs_from(dir: &Path, files: &[String]) -> Vec<(sysinfo::Pid, String)> {
    let mut d = norm(dir);
    if d.len() < 6 && files.is_empty() {
        return vec![];
    }
    d.push('\\');
    let files: Vec<String> = files.iter().map(|f| norm(Path::new(f))).collect();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    sys.processes()
        .iter()
        .filter(|(pid, _)| pid.as_u32() != std::process::id())
        .filter_map(|(pid, p)| {
            let exe = p.exe()?.to_string_lossy().to_lowercase().replace('/', "\\");
            let hit = if files.is_empty() { exe.starts_with(&d) } else { files.contains(&exe) };
            hit.then(|| (*pid, p.name().to_string_lossy().into_owned()))
        })
        .collect()
}

/// Where an installed build's own programs run from (its folder or files); nothing while Stellar plays it.
async fn own_programs(app: &AppHandle, id: &str) -> AppResult<Option<(PathBuf, Vec<String>)>> {
    if RUNNING.lock().unwrap().contains_key(id) {
        return Ok(None);
    }
    let p = project(app, id).await?;
    let Some(i) = load_state(app).installed.get(id).cloned() else { return Ok(None) };
    let beside_game = p.place == "game";
    if beside_game && i.files.is_empty() {
        return Ok(None);
    }
    Ok(Some((PathBuf::from(&i.dir), if beside_game { i.files } else { vec![] })))
}

/// A build's program running in the background that Stellar isn't playing, by file name.
#[tauri::command]
pub async fn gta_leftover(app: AppHandle, id: String) -> AppResult<Option<String>> {
    Ok(own_programs(&app, &id).await?.and_then(|(dir, files)| running_from(&dir, &files)))
}

/// Closes a build's leftover programs; one with a window is asked to and false says it's open, only `force` ends it.
#[tauri::command]
pub async fn gta_close_leftover(app: AppHandle, id: String, force: bool) -> AppResult<bool> {
    let Some((dir, files)) = own_programs(&app, &id).await? else { return Ok(true) };
    tauri::async_runtime::spawn_blocking(move || close_programs(&dir, &files, force, Duration::from_secs(8)))
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
}

fn close_programs(dir: &Path, files: &[String], force: bool, wait: Duration) -> AppResult<bool> {
    let pids: Vec<sysinfo::Pid> = programs_from(dir, files).into_iter().map(|(pid, _)| pid).collect();
    if pids.is_empty() {
        return Ok(true);
    }
    let asked = !force && crate::launcher::ask_to_close(&pids) > 0;
    if !asked {
        crate::launcher::end_processes(&pids);
    }
    let until = std::time::Instant::now() + wait;
    while let Some(exe) = running_from(dir, files) {
        if std::time::Instant::now() > until {
            if asked {
                return Ok(false);
            }
            log::warn!("{exe} wouldn't end");
            return Err(AppError::msg(format!("Windows can't close {exe} so restart your PC and try again")));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(true)
}

/// Clears leftovers of cut-off installs: half-unpacked folders, folders awaiting deletion and downloads over a week old.
pub fn tidy(app: &AppHandle) {
    let app = app.clone();
    // Take back builds the records lost (damaged state, new Windows profile) before the window asks for the hub.
    let found = extras::rediscover(&app);
    std::thread::spawn(move || {
        if !found.is_empty() {
            crate::notifications::notify(&app, "launch", "Stellar found your builds again", &format!("{} {} back in the GTA VI hub", found.join(" and "), if found.len() == 1 { "is" } else { "are" }), Some("/gta6/builds"));
            let _ = app.emit(EV_CHANGED, "");
        }
        let st = load_state(&app);
        for i in st.installed.values() {
            recover_swap(Path::new(&i.dir));
        }
        let root = projects_root(&app, &st.settings);
        for e in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let path = e.path();
            if path.is_dir() && is_leftover(&path) && BUSY.lock().unwrap().is_empty() {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
        let week = Duration::from_secs(7 * 24 * 3600);
        for e in std::fs::read_dir(local_dir(&app).join("downloads")).into_iter().flatten().flatten() {
            let stale = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|a| a > week).unwrap_or(false);
            let part = e.file_name().to_string_lossy().ends_with(".part");
            if stale && (part || !st.settings.keep_downloads) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    });
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub version: String,
    pub verified: bool,
    pub needs_setup: bool,
}

#[tauri::command]
pub async fn gta_install(app: AppHandle, id: String, tag: Option<String>) -> AppResult<InstallResult> {
    let (_guard, cancel) = claim(&id)?;
    let _ = app.emit(EV_CHANGED, &id);
    let res = install_inner(&app, &id, tag, &cancel).await;
    match &res {
        Ok(r) => progress(&app, &id, "done", 0, 0, Some(r.version.clone())),
        Err(e) if e.0 == "cancelled" => progress(&app, &id, "cancelled", 0, 0, None),
        Err(e) => progress(&app, &id, "error", 0, 0, Some(e.0.clone())),
    }
    drop(_guard);
    let _ = app.emit(EV_CHANGED, &id);
    res.map_err(|e| if e.0 == "cancelled" { AppError::msg("Install cancelled") } else { e })
}

#[tauri::command]
pub fn gta_cancel(id: String) {
    if let Some(c) = BUSY.lock().unwrap().get(&id) {
        c.store(true, Ordering::Relaxed);
    }
}

fn starts_with(file: &Path, what: &[u8]) -> bool {
    let mut head = vec![0u8; what.len()];
    std::fs::File::open(file).and_then(|mut f| f.read_exact(&mut head)).is_ok() && head == what
}

/// What unpacking leaves: the files placed (for single-file builds) and the kept earlier version with its size.
type Unpacked = (Vec<String>, Option<(PathBuf, u64)>);

async fn install_inner(app: &AppHandle, id: &str, tag: Option<String>, cancel: &Arc<AtomicBool>) -> AppResult<InstallResult> {
    let p = project(app, id).await?;
    if p.custom {
        return Err(AppError::msg("You added this build yourself so there's nothing for Stellar to download"));
    }
    let st = load_state(app);
    if RUNNING.lock().unwrap().contains_key(id) {
        return Err(AppError::msg("Close the game before updating this project"));
    }
    let gpu = effective_gpu(&st.settings);
    let game = check_game(&st.settings);
    if p.place == "game" && !game.found {
        return Err(AppError::msg("This project goes beside the game so choose your game folder in the hub's Settings first"));
    }
    progress(app, id, "download", 0, 0, Some("Looking up the release…".into()));
    let list = releases(app, &p.source, tag.is_none()).await?;
    let (r, a) = match &tag {
        Some(t) => list.iter().find(|r| &r.tag == t).and_then(|r| pick_asset(&p, r, &gpu).map(|a| (r, a))),
        None => latest(&p, &list, &gpu, st.settings.prereleases),
    }
    .ok_or_else(|| AppError::msg(format!("{} has no download for your {} graphics card in its recent releases", p.name, gpu_label(&gpu))))?;
    let (r, a) = (r.clone(), a.clone());

    let previous = st.installed.get(id).cloned();
    let no_folder = || AppError::msg("Choose your game folder first");
    let mut target = install_dir(app, &st, &p).ok_or_else(no_folder)?;
    // A copy the player added stays as it is: the new version goes in Stellar's own folder, with their files copied over.
    let theirs = previous.as_ref().filter(|i| p.place != "game" && !is_ours(app, &st, &p, i)).map(|i| PathBuf::from(&i.dir));
    if theirs.is_some() {
        target = fresh_dir(app, &st, &p).ok_or_else(no_folder)?;
    }
    if p.place != "game" && !is_free(&target) && (previous.is_none() || theirs.is_some()) {
        return Err(AppError::msg(format!("There are files in {} already so move them away first or add that folder under Add a build", target.display())));
    }
    if p.place != "game" && !safe_to_delete(&target, &st) {
        return Err(AppError::msg(format!("{} holds more than this build so Stellar won't replace it, choose another folder for builds in Settings", target.display())));
    }
    let is_zip = p.kind == "zip" || a.name.to_lowercase().ends_with(".zip");
    let place_game = p.place == "game";
    // Checked before the download: the build's programs must be closed and there has to be room.
    let own_files = previous.as_ref().filter(|_| place_game).map(|i| i.files.clone()).unwrap_or_default();
    if previous.is_some() && (!place_game || !own_files.is_empty()) {
        if let Some(exe) = still_running_from(theirs.as_deref().unwrap_or(&target), &own_files).await {
            return Err(still_running(&p.id, &p.name, &exe));
        }
    }
    let downloads = local_dir(app).join("downloads");
    std::fs::create_dir_all(&downloads)?;
    check_space(&p.name, a.size, is_zip, &downloads, &target)?;
    let file = downloads.join(format!("{}-{}-{}", sanitize(id), sanitize(&r.tag), sanitize(&a.name)));
    let got = download(app, id, &a.url, &file, a.size, cancel).await?;
    progress(app, id, "verify", 0, 0, None);
    let expected = expected_hash(app, &p, &r, &a).await?;
    if let Some(e) = &expected {
        if e != &got {
            let _ = std::fs::remove_file(&file);
            return Err(AppError::msg("The download doesn't match its authors' checksum so it wasn't installed and if it keeps happening the release may have been tampered with"));
        }
    }
    let verified = expected.is_some();
    if !is_zip && a.name.to_lowercase().ends_with(".exe") && !starts_with(&file, b"MZ") {
        let _ = std::fs::remove_file(&file);
        return Err(AppError::msg("The download isn't a program so it wasn't installed and you can try again in a little while"));
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::msg("cancelled"));
    }
    progress(app, id, "extract", 0, 0, None);

    let was_in = theirs.clone().unwrap_or_else(|| target.clone());
    let mut preserve = keep_list(&p, &st.settings, &was_in, previous.as_ref());
    // As they are now: a mod can have been added while this downloaded.
    preserve.extend(portwatch::kept_beside(&load_state(app), &was_in));
    // An update to another version keeps the one it replaces, for going back in one click.
    let keep_prev = theirs.is_none() && previous.as_ref().filter(|i| !i.version.is_empty() && i.version != r.tag).is_some();
    let prev_folder = keep_prev.then(|| rollback::prev_dir(&target)).flatten();
    let prev_store = keep_prev.then(|| rollback::prev_store(app, id));
    let asset_name = a.name.clone();
    let pick = p.pick.clone();
    let file2 = file.clone();
    let target2 = target.clone();
    let (app2, id2, cancel2) = (app.clone(), id.to_string(), cancel.clone());
    let (prev_folder2, prev_store2) = (prev_folder.clone(), prev_store.clone());
    let unpacked = tauri::async_runtime::spawn_blocking(move || -> AppResult<Unpacked> {
        // Unpacking says how far it is, and stops when the install is cancelled.
        let mut last = 0i64;
        let mut step = |done: u64, total: u64| {
            if now_ms() - last > 150 {
                last = now_ms();
                progress(&app2, &id2, "extract", done, total, None);
            }
            !cancel2.load(Ordering::Relaxed)
        };
        if place_game || !is_zip {
            // A single file (or one file taken out of a zip) into the target folder.
            std::fs::create_dir_all(&target2)?;
            let out = if is_zip {
                let tmp = target2.join(".stellar-extract");
                let _ = std::fs::remove_dir_all(&tmp);
                let w = extract_zip_with(&file2, &tmp, pick.as_deref(), &mut step);
                let f = w.and_then(|w| w.first().cloned().ok_or_else(|| AppError::msg("The expected file wasn't in the download")));
                let f = match f {
                    Ok(f) => f,
                    Err(e) => {
                        let _ = std::fs::remove_dir_all(&tmp);
                        return Err(e);
                    }
                };
                let dest = target2.join(f.file_name().unwrap());
                let kept = prev_store2.as_ref().and_then(|st| rollback::keep_file(&dest, st).map(|b| (st.clone(), b)));
                let moved = move_path(&f, &dest);
                let _ = std::fs::remove_dir_all(&tmp);
                moved.map_err(|e| AppError::msg(format!("Couldn't replace {} so check it isn't still running ({e})", dest.display())))?;
                (dest, kept.filter(|(st, _)| rollback::settle(st)))
            } else {
                let dest = target2.join(&asset_name);
                let kept = prev_store2.as_ref().and_then(|st| rollback::keep_file(&dest, st).map(|b| (st.clone(), b)));
                let tmp = target2.join(format!("{asset_name}.stellar-new"));
                std::fs::copy(&file2, &tmp)?;
                crate::safe::sync(&tmp)?;
                if let Err(e) = move_path(&tmp, &dest) {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(AppError::msg(format!("Couldn't replace {} so check it isn't still running ({e})", dest.display())));
                }
                (dest, kept.filter(|(st, _)| rollback::settle(st)))
            };
            return Ok((vec![out.0.to_string_lossy().into_owned()], out.1));
        }
        let kept = swap_in(&file2, &target2, &Swap { preserve: &preserve, keep: prev_folder2.as_deref(), copy_from: theirs.as_deref() }, &mut step)?;
        Ok((vec![], kept.then(|| prev_folder2.clone()).flatten().map(|d| { let b = dir_size(&d); (d, b) })))
    })
    .await
    .map_err(|e| AppError::msg(format!("Install failed: {e}")))?;
    let (files, kept) = match unpacked {
        Ok(f) => f,
        Err(e) => {
            // A damaged download is thrown away, so trying again fetches a fresh one.
            if e.0.contains("valid zip") || e.0.contains("damaged") || e.0.contains("wasn't in the download") {
                let _ = std::fs::remove_file(&file);
            }
            return Err(e);
        }
    };

    if !st.settings.keep_downloads {
        let _ = std::fs::remove_file(&file);
    }
    let needs_setup = p
        .setup
        .as_ref()
        .map(|s| s.needs.as_ref().map(|n| target.join(n).exists()).unwrap_or(true))
        .unwrap_or(false)
        && previous.as_ref().map(|i| !i.setup_done).unwrap_or(true);
    let version = r.tag.clone();
    update_state(app, |s| {
        // Read from the record as it is now, so options changed during the download stay changed.
        let mut i = s.installed.get(id).cloned().or_else(|| previous.clone()).unwrap_or_default();
        let was = i.version.clone();
        i.version = version.clone();
        // New files replace what the build's one-time setup wrote, so the setup runs again before the next Play.
        if !place_game && is_zip {
            i.setup_done = false;
            i.setup_game = None;
        }
        i.dir = target.to_string_lossy().into_owned();
        if !files.is_empty() {
            i.files = files.clone();
        }
        if let Some((path, bytes)) = &kept {
            // One earlier version per build: the one replaced now takes the place of any older.
            let single = place_game || !is_zip;
            if let Some(old) = i.previous.take() {
                if norm(Path::new(&old.path)) != norm(path) {
                    rollback::discard(&old);
                }
            }
            i.previous = Some(rollback::Previous {
                version: was.clone(),
                asset: i.asset.clone(),
                verified: i.verified,
                path: path.to_string_lossy().into_owned(),
                files: if single { files.clone() } else { vec![] },
                kept_at: now_ms(),
                bytes: *bytes,
            });
        } else if i.previous.as_ref().is_some_and(|x| !Path::new(&x.path).exists()) {
            // No "Go back" when the earlier version couldn't be kept.
            i.previous = None;
        }
        i.asset = a.name.clone();
        i.installed_at = now_ms();
        i.verified = verified;
        i.gpu = Some(gpu.clone());
        s.installed.insert(id.to_string(), i);
        let text = if was.is_empty() { format!("Installed {}", version) } else if was == version { format!("Reinstalled {}", version) } else { format!("Updated {} → {}", was, version) };
        log_history(s, id, "install", text);
    })?;
    Ok(InstallResult { version: r.tag, verified, needs_setup })
}

fn gpu_label(g: &str) -> &'static str {
    match g {
        "nvidia" => "NVIDIA",
        "amd" => "AMD",
        "intel" => "Intel",
        _ => "",
    }
}

#[tauri::command]
pub async fn gta_uninstall(app: AppHandle, id: String) -> AppResult<()> {
    let p = project(&app, &id).await?;
    let st = load_state(&app);
    if RUNNING.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg("Close the game first"));
    }
    if p.custom {
        // The player's own folder: Stellar forgets it and touches nothing in it.
        return extras::forget(&app, &id);
    }
    let Some(i) = st.installed.get(&id).cloned() else { return Ok(()) };
    if p.place != "game" && !is_ours(&app, &st, &p, &i) {
        // A copy the player added: its progress is kept as a save and the folder stays exactly as it is.
        let (app2, p2, dir) = (app.clone(), p.clone(), PathBuf::from(&i.dir));
        tauri::async_runtime::spawn_blocking(move || saves::before_uninstall(&app2, &st, &p2, &dir)).await.map_err(|e| AppError::msg(e.to_string()))??;
        return extras::forget(&app, &id);
    }
    let (_guard, _) = claim(&id)?;
    progress(&app, &id, "remove", 0, 0, None);
    let _ = app.emit(EV_CHANGED, &id);
    let res = uninstall_inner(&app, &p, &i, &st).await;
    progress(&app, &id, if res.is_ok() { "done" } else { "error" }, 0, 0, None);
    drop(_guard);
    let _ = app.emit(EV_CHANGED, &id);
    res
}

async fn uninstall_inner(app: &AppHandle, p: &Project, i: &Installed, st: &HubState) -> AppResult<()> {
    let id = p.id.clone();
    let game_place = p.place == "game";
    let dir = PathBuf::from(&i.dir);
    if !game_place || !i.files.is_empty() {
        if let Some(exe) = still_running_from(&dir, if game_place { &i.files } else { &[] }).await {
            return Err(still_running(&id, &p.name, &exe));
        }
    }
    // Progress kept inside the build's own folder goes into its save before the folder goes.
    saves::before_uninstall(app, st, p, &dir)?;
    let (st2, files) = (st.clone(), i.files.clone());
    tauri::async_runtime::spawn_blocking(move || -> AppResult<()> {
        if game_place {
            for f in &files {
                let f = Path::new(f);
                if f.is_file() {
                    std::fs::remove_file(f).map_err(|e| AppError::msg(format!("Couldn't remove {} so check it isn't still running ({e})", f.display())))?;
                }
            }
            return Ok(());
        }
        if !dir.is_dir() {
            return Ok(());
        }
        if !safe_to_delete(&dir, &st2) {
            return Err(AppError::msg("Stellar won't delete that folder to be safe so remove it yourself in File Explorer"));
        }
        // Renamed first so an open file fails the rename and leaves the build whole, not half deleted.
        let trash = beside(&dir, "trash").ok_or_else(|| AppError::msg("Invalid install folder"))?;
        let _ = std::fs::remove_dir_all(&trash);
        std::fs::rename(&dir, &trash).map_err(|e| AppError::msg(format!("Something in it is still open so close the game and its windows and try again ({e})")))?;
        if let Err(e) = std::fs::remove_dir_all(&trash) {
            // It's uninstalled either way; what couldn't be deleted now is cleared at the next start.
            log::warn!("couldn't delete all of {}: {e}", trash.display());
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))??;
    // The version kept for going back goes with it.
    if let Some(prev) = &i.previous {
        rollback::discard(prev);
    }
    update_state(app, |s| {
        s.installed.remove(&id);
        if s.settings.default_project.as_deref() == Some(id.as_str()) {
            s.settings.default_project = None;
        }
        log_history(s, &id, "uninstall", "Uninstalled".into());
    })?;
    Ok(())
}

/// Which builds a folder could be, best guess first: its start file is there and its BUILD.txt names it.
#[tauri::command]
pub async fn gta_identify_folder(app: AppHandle, dir: String) -> AppResult<Vec<String>> {
    let (cat, _) = catalog(&app).await;
    let st = load_state(&app);
    let d = PathBuf::from(&dir);
    if !d.is_dir() {
        return Err(AppError::msg("That folder doesn't exist"));
    }
    let ctx = Ctx::new(&st.settings, Some(&dir));
    let label = std::fs::read_to_string(d.join("BUILD.txt")).ok().and_then(|t| t.lines().next().map(|l| l.to_lowercase())).unwrap_or_default();
    let mut hits: Vec<(usize, String)> = cat
        .projects
        .iter()
        .filter(|p| p.place != "game" && !st.installed.contains_key(&p.id))
        .filter(|p| {
            let start = std::iter::once(&p.launch.program).chain(p.launch.args.iter()).find(|a| a.contains("{install}"));
            start.map(|a| Path::new(&ctx.expand(a)).is_file()).unwrap_or(false)
        })
        .map(|p| {
            // A longer name found in BUILD.txt wins: "LarpCity AMD" over "LarpCity".
            let name = p.name.to_lowercase();
            let named = !label.is_empty() && name.split_whitespace().all(|w| label.contains(w));
            (if named { name.len() } else { 0 }, p.id.clone())
        })
        .collect();
    hits.sort_by_key(|h| std::cmp::Reverse(h.0));
    // Builds that share a start file (the LarpCity family): when BUILD.txt names one, only that one.
    if hits.first().map(|h| h.0 > 0).unwrap_or(false) {
        hits.retain(|h| h.0 > 0);
    }
    Ok(hits.into_iter().map(|h| h.1).collect())
}

/// Adopts a copy the user already has (installed by hand or by another launcher).
#[tauri::command]
pub async fn gta_adopt(app: AppHandle, id: String, dir: String) -> AppResult<()> {
    let p = project(&app, &id).await?;
    let d = PathBuf::from(&dir);
    if !d.is_dir() {
        return Err(AppError::msg("That folder doesn't exist"));
    }
    let st = load_state(&app);
    if p.place != "game" && is_general_folder(&d, &st) {
        return Err(AppError::msg("That folder holds more than the build so put the build in a folder of its own first"));
    }
    let ctx = Ctx::new(&st.settings, Some(&dir));
    let launch_file = ctx.expand(&p.launch.program);
    // What starts it has to be there: its program, or the script a command window runs.
    let start = std::iter::once(&p.launch.program).chain(p.launch.args.iter()).find(|a| a.contains("{install}")).map(|a| ctx.expand(a)).unwrap_or_else(|| launch_file.clone());
    if !Path::new(&start).is_file() {
        return Err(AppError::msg(format!("This doesn't look like a {} folder", p.name)));
    }
    let build = std::fs::read_to_string(d.join("BUILD.txt")).ok().and_then(|t| t.lines().next().map(String::from));
    let version = build.as_deref().and_then(|b| Regex::new(r"v\d+(\.\d+)+\S*").unwrap().find(b).map(|m| m.as_str().to_string())).unwrap_or_else(|| "unknown".into());
    update_state(&app, |s| {
        let files = if p.place == "game" { vec![launch_file.clone()] } else { vec![] };
        s.installed.insert(id.clone(), Installed { version: version.clone(), dir: dir.clone(), files, installed_at: now_ms(), setup_done: true, ..Default::default() });
        log_history(s, &id, "install", format!("Added existing folder ({version})"));
    })?;
    let _ = app.emit(EV_CHANGED, &id);
    Ok(())
}

// ================================================================== launch, stop, logs

struct Running {
    pid: u32,
    started: i64,
    /// What the build is doing, read from its log while it runs ("Compiling shaders 40%").
    status: Option<String>,
    /// A long start is over: the game is up and nothing is being built any more.
    ready: bool,
    /// The game's window is up and the build isn't working on anything: it's being played.
    playing: bool,
    played_ms: i64,
}

pub const EV_LAUNCH: &str = "gta://launch";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LaunchEvent {
    pub id: String,
    /// "exited" after a normal run, "failed" when it stopped early with an error.
    pub stage: String,
    pub code: Option<i32>,
    pub secs: i64,
    pub reason: Option<String>,
    /// Likely fixes, most likely first: "pc-setup", "repair", "game-folder", "driver", "antivirus", ...
    pub fixes: Vec<String>,
    /// For a session that failed or crashed: what happened, its likely cause and the fixes.
    pub diagnosis: Option<doctor::Diagnosis>,
}

fn strip_ansi(s: &str) -> String {
    static ANSI: Lazy<Regex> = Lazy::new(|| Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").unwrap());
    ANSI.replace_all(s, "").into_owned()
}

/// Whether a log is written in UTF-16 (PowerShell redirection): a byte order mark or letters with zero bytes.
pub(crate) fn looks_wide(b: &[u8]) -> bool {
    if b.starts_with(&[0xFF, 0xFE]) {
        return true;
    }
    let n = b.len().min(1024) / 2 * 2;
    n >= 16 && b[..n].as_chunks::<2>().0.iter().filter(|c| c[1] == 0 && c[0] != 0).count() * 10 >= (n / 2) * 8
}

/// A piece of a log as text, UTF-16 or UTF-8.
pub(crate) fn log_text(b: &[u8], wide: bool) -> String {
    if wide {
        let w: Vec<u16> = b.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&w).trim_start_matches('\u{FEFF}').to_string()
    } else {
        String::from_utf8_lossy(b).trim_start_matches('\u{FEFF}').to_string()
    }
}

/// The end of a log, up to `max` bytes, and whether it's written in UTF-16. Never reads the rest of a long one.
fn log_end(path: &Path, max: u64) -> Option<(Vec<u8>, bool)> {
    use std::io::{Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let mut head = vec![];
    Read::by_ref(&mut f).take(1024).read_to_end(&mut head).ok()?;
    let len = f.metadata().ok()?.len();
    let mut end = vec![];
    f.seek(SeekFrom::Start(len.saturating_sub(max) / 2 * 2)).ok()?;
    f.take(max + 2).read_to_end(&mut end).ok()?;
    Some((end, looks_wide(&head)))
}

fn log_tail(path: &Path, n: usize) -> Vec<String> {
    let Some((buf, wide)) = log_end(path, 64 * 1024) else { return vec![] };
    let text = strip_ansi(&log_text(&buf, wide));
    let lines: Vec<String> = text.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty() && !l.starts_with("Stellar:") && !l.starts_with("Stellar ·") && !l.eq_ignore_ascii_case("press any key to continue . . .")).collect();
    lines[lines.len().saturating_sub(n)..].to_vec()
}

/// Folders a build's game log may be in: its own, its logs folder and catalog ones (`\\*` means every subfolder).
fn game_log_dirs(logs: &[String], install: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![install.join("logs"), install.to_path_buf(), install.join("bin").join("logs")];
    for d in logs {
        match d.strip_suffix("\\*").or_else(|| d.strip_suffix("/*")) {
            Some(parent) => {
                if let Ok(rd) = std::fs::read_dir(parent) {
                    dirs.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
                }
            }
            None => dirs.push(PathBuf::from(d)),
        }
    }
    dirs
}

/// The folders the catalog names for a build's game log, filled in for this PC.
fn watch_logs(p: &Project, ctx: &Ctx) -> Vec<String> {
    p.watch.logs.iter().map(|d| ctx.expand(d)).collect()
}

/// The log written last in these folders since a moment (ms since the epoch), if any.
fn newest_log(dirs: &[PathBuf], since_ms: i64) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            let name = p.file_name().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
            // Gimzzy writes game lines to play.log.err, ReVIctory its launcher output to launcher-output.txt.
            if (!name.ends_with(".log") && !name.ends_with(".log.err") && name != "launcher-output.txt") || name.starts_with("rtxmfg") {
                continue;
            }
            let Ok(m) = e.metadata() else { continue };
            let Ok(at) = m.modified() else { continue };
            let ms = at.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
            if m.is_file() && ms >= since_ms && best.as_ref().map(|(b, _)| at > *b).unwrap_or(true) {
                best = Some((at, p));
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Reads a log as it grows, returning the whole lines written since the last call; a restarted log is read from its start.
pub(crate) struct LogFollow {
    path: PathBuf,
    pos: u64,
    rest: String,
    /// UTF-16, found from the log's first bytes.
    wide: Option<bool>,
}

impl LogFollow {
    pub fn new(path: PathBuf) -> Self {
        LogFollow { path, pos: 0, rest: String::new(), wide: None }
    }

    /// Follows another file from its start (a build that names its log by the time it started).
    pub fn switch_to(&mut self, path: PathBuf) {
        if path != self.path {
            *self = LogFollow::new(path);
        }
    }


    pub fn read(&mut self) -> Vec<String> {
        use std::io::{Seek, SeekFrom};
        let Ok(mut f) = std::fs::File::open(&self.path) else { return vec![] };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        if len < self.pos {
            self.pos = 0;
            self.rest.clear();
            self.wide = None;
        }
        // At most a few MB at a time, so a huge log is caught up with over a few seconds.
        let mut buf = vec![];
        if f.seek(SeekFrom::Start(self.pos)).is_err() || f.take(4 << 20).read_to_end(&mut buf).is_err() {
            return vec![];
        }
        if self.wide.is_none() && !buf.is_empty() {
            // Windows PowerShell starts its UTF-16 files with a byte order mark.
            self.wide = Some(looks_wide(&buf));
        }
        let wide = self.wide == Some(true);
        if wide {
            // Whole characters only; an odd last byte waits for the next call.
            buf.truncate(buf.len() / 2 * 2);
        }
        self.pos += buf.len() as u64;
        self.rest.push_str(&log_text(&buf, wide));
        // The last piece may be a line still being written; it waits for the next call.
        let Some(end) = self.rest.rfind(['\n', '\r']) else { return vec![] };
        let done: String = self.rest.drain(..=end).collect();
        strip_ansi(&done).split(['\n', '\r']).map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
    }
}

/// Shader work a build reports in its log, followed for the whole session; stale or post-startup counts aren't shown.
#[derive(Default, Debug)]
pub(crate) struct ShaderWork {
    queued: Option<u64>,
    left: Option<u64>,
    /// The most still being made at once: the total, for builds that don't log one up front.
    peak: u64,
    done: bool,
    /// When the count last went down or the queue was read (seconds into the session).
    moved: u64,
    /// The furthest along the count has been, so the figure never goes backwards.
    best: Option<u64>,
    /// The last plain "compiling" line, when it was read (seconds into the session) and its %.
    said: Option<(u64, Option<String>)>,
    /// The line this start was read from, so the same line from a second log isn't another start.
    start_line: String,
    /// Starts read so far: more than one means the game was started again in the same session.
    starts: u32,
    /// A counted step of getting ready before the game ("making pipelines: 120 of 5000, 30 s").
    step: Option<Step>,
    /// A launcher's tools are making shaders ("=== Translating shaders ==="), until the game starts.
    prep: bool,
    /// The game said it's closing ("window closed: suspending the title").
    closing: bool,
}

#[derive(Debug)]
struct Step {
    name: String,
    /// The furthest along, as a percentage.
    best: u64,
    at: u64,
}

/// How long a shader count can stand still before it no longer says anything.
const SHADER_STALL_SECS: u64 = 120;
/// How long a counted step of getting ready holds without another line.
const STEP_STALE_SECS: u64 = 30;
/// How long a plain "compiling shaders" line holds.
const SAID_SECS: u64 = 15;

/// Lines saying the start's shaders are done and the player has the game.
const SHADERS_DONE: &[&str] = &[
    "every queued one is made",
    "startup queue drained",
    "are made, the title gets its input",
    "the world starts without waiting for them",
    "world starts while its pipelines are still being made",
    "render phases are built",
    "the title is held for them no more",
    "releasing title input after timeout",
    "releasing wait after timeout",
    "the world: the first frame of",
    "boot preparation finished",
    "boot wait skipped by user",
    "boot wait let go",
    "waited for its pipeline in play",
];

/// Lines that say the game is closing: its window was closed or it was quit from its menu.
const CLOSING_LINES: &[&str] = &["suspending the title", "title: suspending (", "title: constraining then suspending", "ending the title", "title: ending ("];

/// Lines that end a build's getting ready before the game.
const STEPS_OVER: &[&str] = &["preload done", "shaders preloaded", "the preload stopped", "the preload was stopped", "the preload did not start", "exited with code"];

impl ShaderWork {
    pub fn feed(&mut self, line: &str, at: u64) {
        static QUEUED: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r"(?:creations in earlier runs are queued|boot-time used-set precompile queued)\b.*?\bqueued=(\d+)|title pipelines to start early\b.*?\bpipelines=(\d+)").unwrap()
        });
        static STEP: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r"(?i)(?:\b(translating shaders|making pipelines): )?\b(\d+) of (\d+)(?: in the (?:pipeline )?library)?, \d+(?:\.\d+)? s$|shaders in the cache, file (\d+) of (\d+) \(|^PROGRESS (shaders|warm) (\d+) (\d+)\b").unwrap()
        });
        // A word for the work beside a word for the thing; a mere mention of shaders or that they were saved isn't it.
        static SHADERS: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r"(?i)\b(compiling|compile|building|warming|generating|precaching|preloading|translating)\b.{0,40}\b(shader|pipeline|pso)s?\b|\b(shader|pipeline|pso)s?\b.{0,40}\b(compiling|being (compiled|built)|warming|generating|precaching)\b|\bshaders in the cache, \d+ s$").unwrap()
        });
        static LEFT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\((\d+) being made\)|\| pipe=(\d+) making").unwrap());
        // The game starting itself again ends the same way, but it isn't closing.
        let relaunch = line.contains("XLaunchNewGame") || line.contains("menu: restarting") || line.contains("relaunch: started") || line.contains("restarting the game");
        if CLOSING_LINES.iter().any(|c| line.contains(c)) && !relaunch {
            self.closing = true;
            return;
        }
        if relaunch {
            self.closing = false;
            return;
        }
        if SHADERS_DONE.iter().any(|d| line.contains(d)) && !line.contains("not yet in play") {
            self.done = true;
            self.left = Some(0);
            self.step = None;
            self.prep = false;
            return;
        }
        if let Some(c) = QUEUED.captures(line) {
            // The same line from a second log of the same run.
            if line == self.start_line {
                return;
            }
            // A new start is counted afresh; a run with everything made already queues nothing.
            let n: u64 = c.get(1).or(c.get(2)).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            *self = ShaderWork { queued: Some(n), moved: at, start_line: line.to_string(), starts: self.starts + 1, ..Default::default() };
            return;
        }
        // The frame line every few seconds: how many are still being made, or none at all.
        if line.contains(" fps") {
            if let Some(c) = LEFT.captures(line) {
                let left = c.get(1).or(c.get(2)).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
                self.count(left, at);
                return;
            }
            // ReVIctory's frame line names the count only while there is one.
            if line.contains("| focused=") {
                self.count(0, at);
                return;
            }
        }
        let low = line.to_lowercase();
        if STEPS_OVER.iter().any(|s| low.contains(s)) {
            self.step = None;
            self.said = None;
            return;
        }
        if let Some(c) = STEP.captures(line.trim()) {
            let num = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<u64>().ok());
            let (name, done, total) = if let (Some(d), Some(t)) = (num(2), num(3)) {
                (c.get(1).map(|m| m.as_str().to_lowercase()).unwrap_or_else(|| format!("of {t}")), d, t)
            } else if let (Some(d), Some(t)) = (num(4), num(5)) {
                ("translating shaders".to_string(), d, t)
            } else {
                (c.get(6).map(|m| m.as_str().to_string()).unwrap_or_default(), num(7).unwrap_or(0), num(8).unwrap_or(0))
            };
            if total > 0 && done <= total {
                let pct = (done * 100 / total).min(99);
                // Each step counts from its start: translating, then making pipelines.
                let best = match &self.step {
                    Some(s) if s.name == name => s.best.max(pct),
                    _ => pct,
                };
                self.step = Some(Step { name, best, at });
            }
            return;
        }
        if line.starts_with("=== ") && line.ends_with(" ===") && SHADERS.is_match(line) {
            self.prep = true;
            return;
        }
        if SHADERS.is_match(line) {
            self.said = Some((at, percent(line)));
        }
    }

    /// How many shaders are still being made, from a frame line or window title; the game is up so getting ready is over.
    pub fn count(&mut self, left: u64, at: u64) {
        self.step = None;
        self.prep = false;
        if self.done {
            return;
        }
        if self.left.map(|was| left < was).unwrap_or(true) {
            self.moved = at;
        }
        self.left = Some(left);
        self.peak = self.peak.max(left);
        if left == 0 && (self.peak > 0 || self.queued.unwrap_or(0) > 0) {
            self.done = true;
            return;
        }
        let pct = match self.queued {
            Some(q) if q > 0 && left <= q => Some((q - left) * 100 / q),
            _ if self.peak > 0 => Some((self.peak - left) * 100 / self.peak),
            _ => None,
        };
        if let Some(p) = pct {
            self.best = Some(self.best.unwrap_or(0).max(p.min(99)));
        }
    }

    /// "Compiling shaders", with how far along when the build says, while shaders are being made.
    pub fn status(&self, now: u64) -> Option<String> {
        if self.done {
            return None;
        }
        let counting = self.queued.unwrap_or(0) > 0 || self.left.unwrap_or(0) > 0;
        if counting && now.saturating_sub(self.moved) < SHADER_STALL_SECS {
            return Some(match self.best {
                Some(p) => format!("Compiling shaders {p}%"),
                None => "Compiling shaders".to_string(),
            });
        }
        if let Some(s) = self.step.as_ref().filter(|s| now.saturating_sub(s.at) < STEP_STALE_SECS) {
            return Some(format!("Compiling shaders {}%", s.best));
        }
        if self.prep {
            return Some("Compiling shaders".to_string());
        }
        match &self.said {
            Some((at, pct)) if now.saturating_sub(*at) < SAID_SECS => Some(format!("Compiling shaders{}", pct.clone().unwrap_or_default())),
            _ => None,
        }
    }

    pub fn finished(&self) -> bool {
        self.done
    }

    /// Whether the game said it's closing, since it last started.
    pub fn closing(&self) -> bool {
        self.closing
    }

    /// Starts read so far.
    pub fn starts(&self) -> u32 {
        self.starts
    }

    /// Back in the build's launcher with the game closed: the next start is a fresh one.
    pub fn back_in_launcher(&mut self) {
        *self = ShaderWork { start_line: std::mem::take(&mut self.start_line), starts: self.starts, ..Default::default() };
    }
}

/// What a window's title says of shaders: how many are being made, none once it shows a frame rate, or nothing readable.
pub(crate) fn title_count(title: &str) -> Option<u64> {
    static LEFT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\bmaking (\d+) pipelines\b|\bbuilding shaders \((\d+) left\)").unwrap());
    if let Some(c) = LEFT.captures(title) {
        return c.get(1).or(c.get(2)).and_then(|m| m.as_str().parse().ok());
    }
    shows_fps(title).then_some(0)
}

/// Whether a window's title shows a frame rate ("... | larp 60 fps 16.6 ms/frame"), meaning the game is drawing.
pub(crate) fn shows_fps(title: &str) -> bool {
    static FPS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b\d+(?:\.\d+)? fps\b").unwrap());
    FPS.is_match(title)
}

/// Which of a running build's windows are the game, and whether its own launcher is open.
#[derive(Default, Debug, PartialEq)]
pub(crate) struct GameWindows {
    /// The game's windows on screen, for its icon and for filling the screen.
    pub shown: Vec<isize>,
    /// The game's window is up, on screen or minimised.
    pub up: bool,
    /// The build's own launcher window is open and the game's isn't.
    pub launcher: bool,
}

pub(crate) fn game_windows(wins: &[extras::Win], w: &Watch) -> GameWindows {
    let launcher_title = |t: &str| w.launcher_titles.iter().any(|l| l.eq_ignore_ascii_case(t.trim()));
    let game: Vec<&extras::Win> = wins.iter().filter(|x| !x.owned && (x.big || x.minimised) && !launcher_title(&x.title) && (!w.fps_title || shows_fps(&x.title))).collect();
    let up = !game.is_empty();
    GameWindows {
        shown: game.iter().filter(|x| x.big && !x.minimised).map(|x| x.hwnd).collect(),
        up,
        launcher: !up && wins.iter().any(|x| !x.owned && x.big && launcher_title(&x.title)),
    }
}

fn percent(line: &str) -> Option<String> {
    static PCT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{1,3}(?:\.\d+)?)\s?%").unwrap());
    PCT.captures(line).and_then(|c| c[1].parse::<f64>().ok()).filter(|p| *p <= 100.0).map(|p| format!(" {}%", p.round() as i64))
}

/// Darner asks Windows for an administrator's yes to raise the card's shader heap.
pub(crate) const ALLOW_IN_WINDOWS: &str = "Allow it in Windows";

/// What the build says it's doing while starting; a figure counts only beside a word for what it measures.
fn status_from_log(lines: &[String], fresh: bool) -> Option<String> {
    if lines.last().map(|l| l.contains("asks for an administrator's yes")).unwrap_or(false) {
        return Some(ALLOW_IN_WINDOWS.to_string());
    }
    if !fresh {
        return None;
    }
    static WORDS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(loading|download\w*|extract\w*|initiali[sz]\w*|starting)\b").unwrap());
    let last = lines.len().saturating_sub(6);
    for line in lines[last..].iter().rev() {
        let Some(c) = WORDS.captures(line) else { continue };
        let label = match c[1].to_lowercase().as_str() {
            "loading" => "Loading",
            w if w.starts_with("download") => "Downloading",
            w if w.starts_with("extract") => "Unpacking",
            _ => "Starting",
        };
        return Some(format!("{label}{}", percent(line).unwrap_or_default()));
    }
    None
}

/// What Stellar can see of a running build at one moment.
#[derive(Default, Clone, Copy)]
pub(crate) struct Seen {
    /// Its script stopped on a question.
    pub asking: bool,
    /// The game's window is on screen now, and for how many seconds it has been in all.
    pub window: bool,
    pub window_secs: u32,
    /// A program that is part of playing is running now, and one was at some point.
    pub alive: bool,
    pub was_alive: bool,
    /// The log was written to in the last few seconds.
    pub fresh: bool,
    /// Seconds since the build was started.
    pub secs: u64,
    /// Seconds counted as being played, and whether that lasted long enough to count as in the game until it closes.
    pub played_secs: u32,
    pub in_game: bool,
    /// The game said it's closing.
    pub closing: bool,
    /// The build's own launcher window is open, in the same program as the game.
    pub in_launcher: bool,
    /// Only the game's window says it's being played; a program without one is the launcher or its tools.
    pub needs_window: bool,
}

impl Seen {
    /// Counts one more second of what the button showed.
    pub fn tick_played(&mut self, playing: bool) {
        self.played_secs = if playing { self.played_secs.saturating_add(1) } else { 0 };
        if self.played_secs >= IN_GAME_SECS {
            self.in_game = true;
        }
    }

    /// The game started again in the same session; it isn't in the game until it's up again.
    pub fn started_again(&mut self) {
        self.in_game = false;
        self.played_secs = 0;
        self.window_secs = 0;
        self.closing = false;
    }
}

pub(crate) const CLOSING: &str = "Closing";
pub(crate) const IN_LAUNCHER: &str = "Open in its launcher";

/// How long the game's window must be up with no shaders being made to count as being played.
pub(crate) const SETTLE_SECS: u32 = 12;

/// How long it has to count as being played in a row before it's in the game for good.
pub(crate) const IN_GAME_SECS: u32 = 60;

/// What the Play button says while a build runs, and whether that is "being played"; the first matching state wins.
pub(crate) fn run_state(lines: &[String], shaders: Option<&str>, s: &Seen) -> (Option<String>, bool) {
    if s.asking {
        return (Some(WAITING_FOR_ANSWER.to_string()), false);
    }
    // A window that was up for a while and is gone was the game, not a splash before it.
    if (s.window_secs >= 20 && !s.window) || (s.was_alive && !s.alive) || s.closing {
        return (Some(CLOSING.to_string()), false);
    }
    if s.in_game {
        return (None, true);
    }
    if let Some(w) = shaders {
        return (Some(w.to_string()), false);
    }
    if s.in_launcher {
        return (Some(IN_LAUNCHER.to_string()), false);
    }
    // Without a window, a build that ran a minute with nothing being made counts as played, unless only its window says so.
    let settled = (s.window && s.window_secs >= SETTLE_SECS) || (!s.needs_window && !s.window && s.alive && s.secs >= 60);
    if settled {
        return (None, true);
    }
    (status_from_log(lines, s.fresh), false)
}

/// Everything the watch over a running build has read and seen, and what that makes the Play button say.
#[derive(Default)]
pub(crate) struct RunWatch {
    work: ShaderWork,
    /// What the game's window says in its title, followed the same way as the log.
    titles: ShaderWork,
    pub seen: Seen,
    starts: u32,
}

/// What the watch found in one second of a running build.
#[derive(Default)]
pub(crate) struct Moment<'a> {
    /// Seconds since the build was started.
    pub secs: u64,
    /// Lines the build and the game wrote since the last moment, oldest first.
    pub new: &'a [String],
    /// The last lines of its logs, for what it says it's doing as it starts.
    pub tail: &'a [String],
    /// Whether a program that is part of playing runs, when the programs were looked at.
    pub alive: Option<bool>,
    /// The visible windows of those programs.
    pub wins: &'a [extras::Win],
    /// Its script stopped on a question.
    pub asking: bool,
    /// One of its logs was written to in the last few seconds.
    pub fresh: bool,
    /// Its shader cache grows while it says nothing about it.
    pub quiet_build: bool,
}

impl RunWatch {
    /// What the Play button says now, whether that's being played, and the game's windows; the build's launcher is ignored.
    pub fn step(&mut self, m: &Moment, w: &Watch, launcher: bool) -> (Option<String>, bool, GameWindows) {
        m.new.iter().for_each(|l| self.work.feed(l, m.secs));
        // Started again (from its own menu or launcher): a fresh start, not still in the game.
        if self.work.starts() != self.starts {
            if self.starts > 0 {
                self.seen.started_again();
                self.titles = ShaderWork::default();
            }
            self.starts = self.work.starts();
        }
        let s = &mut self.seen;
        if let Some(alive) = m.alive {
            s.alive = alive;
            s.was_alive |= alive;
        }
        // The game's window, not its launcher's; a minimised full screen game is still up.
        let gw = game_windows(m.wins, w);
        s.window = gw.up;
        if s.window {
            s.window_secs += 1;
        }
        s.in_launcher = gw.launcher;
        s.needs_window = w.fps_title || launcher;
        s.closing = self.work.closing();
        s.asking = m.asking;
        s.fresh = m.fresh;
        s.secs = m.secs;
        // A window that says what it's doing in its title is the most direct word there is.
        for x in m.wins {
            match title_count(&x.title) {
                Some(n) => self.titles.count(n, m.secs),
                None => self.titles.feed(&x.title, m.secs),
            }
        }
        if launcher && !s.alive && !s.asking {
            // Its launcher is open and the game isn't: the next start is a fresh one.
            self.seen = Seen::default();
            self.work.back_in_launcher();
            self.titles = ShaderWork::default();
            return (Some(IN_LAUNCHER.to_string()), false, gw);
        }
        let quiet = (m.quiet_build && !self.work.finished()).then(|| "Compiling shaders".to_string());
        // A figure the build counted beats a plain word, wherever it was read.
        let (log, title) = (self.work.status(m.secs), self.titles.status(m.secs));
        let counted = |x: &Option<String>| x.as_ref().is_some_and(|x| x.ends_with('%'));
        let shaders = if !counted(&log) && counted(&title) { title } else { log.or(title) }.or(quiet);
        let (status, playing) = run_state(m.tail, shaders.as_deref(), &self.seen);
        self.seen.tick_played(playing);
        (status, playing, gw)
    }

    /// The start's shaders are done.
    pub fn finished(&self) -> bool {
        self.work.finished()
    }
}

/// Why a build stopped, in words a player understands, from its exit code and log.
fn failure_reason(lines: &[String], code: Option<i32>) -> String {
    doctor::diagnose(lines, code).cause
}

static RUNNING: Lazy<Mutex<HashMap<String, Running>>> = Lazy::new(|| Mutex::new(HashMap::new()));
/// Builds the player stopped from Stellar: their ending isn't a crash.
static STOPPED: Lazy<Mutex<std::collections::HashSet<String>>> = Lazy::new(|| Mutex::new(Default::default()));

/// How long a build was really played: only while it's playable, never while it starts or makes shaders.
#[derive(Default)]
pub(crate) struct PlayTime {
    ms: i64,
    /// Seconds already added to the build's total, so a crash of the PC only loses the last minute.
    kept: i64,
}

impl PlayTime {
    /// Counts the time since the last look while the game is playable; a PC that slept in between counts as a moment.
    pub fn add(&mut self, playing: bool, since: Duration) -> i64 {
        let ms = if playing { since.as_millis().min(5000) as i64 } else { 0 };
        self.ms += ms;
        ms
    }

    pub fn secs(&self) -> i64 {
        self.ms / 1000
    }

    /// Seconds to add to the build's total now: a minute's worth at a time, or whatever is left at the end.
    pub fn due(&mut self, end: bool) -> i64 {
        let due = self.secs() - self.kept;
        if due <= 0 || (!end && due < 60) {
            return 0;
        }
        self.kept += due;
        due
    }
}

/// Played time the Library hasn't counted yet, in ms.
static PLAYED: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// The whole seconds played since the last call, for the Library's GTA VI.
pub fn take_played() -> i64 {
    let secs = PLAYED.load(Ordering::SeqCst) / 1000;
    PLAYED.fetch_sub(secs * 1000, Ordering::SeqCst);
    secs
}

/// Whether a game Stellar didn't start (or lost sight of) is playable, as far as its windows tell.
pub fn looks_playable(pids: &[u32]) -> bool {
    static LAUNCHERS: Lazy<(Vec<String>, Vec<String>)> = Lazy::new(|| {
        let all = bundled_catalog().projects;
        let file = |p: &str| p.rsplit('\\').next().unwrap_or(p).to_lowercase();
        // Programs that open a launcher first, and companions beside a build.
        let own = all.iter().filter(|p| p.launch.launcher).map(|p| file(&p.launch.program));
        let programs = own.chain(all.iter().filter_map(|p| p.companion.as_ref()).map(|c| file(&c.program))).collect();
        (programs, all.iter().flat_map(|p| p.watch.launcher_titles.clone()).collect())
    });
    let mut sys = System::new();
    let all: Vec<sysinfo::Pid> = pids.iter().map(|p| sysinfo::Pid::from_u32(*p)).collect();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&all), true, ProcessRefreshKind::nothing());
    let opens_launcher = |pid: &sysinfo::Pid| sys.process(*pid).is_some_and(|p| LAUNCHERS.0.contains(&p.name().to_string_lossy().to_lowercase()));
    let (maybe, game): (Vec<sysinfo::Pid>, Vec<sysinfo::Pid>) = all.into_iter().partition(opens_launcher);
    let wins = |p: &[sysinfo::Pid]| extras::windows_info(&p.iter().map(|x| x.as_u32()).collect::<Vec<_>>());
    // Such a program is only being played once its window shows a frame rate.
    windows_playable(&wins(&game), &LAUNCHERS.1) || wins(&maybe).iter().any(|w| shows_fps(&w.title))
}

fn windows_playable(wins: &[extras::Win], launchers: &[String]) -> bool {
    let making = |t: &str| {
        let mut w = ShaderWork::default();
        match title_count(t) {
            Some(n) => w.count(n, 1),
            None => w.feed(t, 1),
        }
        w.status(1).is_some()
    };
    let game: Vec<&extras::Win> = wins.iter().filter(|x| !x.owned && (x.big || x.minimised) && !launchers.iter().any(|l| l.eq_ignore_ascii_case(x.title.trim()))).collect();
    !game.is_empty() && !game.iter().any(|x| making(&x.title))
}

/// What the watch gathers for the session's end: frame rate while played, and lines saying something went badly wrong.
#[derive(Default)]
struct SessionWatch {
    time: PlayTime,
    fps: doctor::FpsSampler,
    signals: Vec<String>,
}
/// What a running build reads from its console, for answering it from the log window.
static INPUTS: Lazy<Mutex<HashMap<String, std::process::ChildStdin>>> = Lazy::new(|| Mutex::new(HashMap::new()));

pub const WAITING_FOR_ANSWER: &str = "Waiting for your answer";

/// Whether a console line is a question waiting for the player.
fn asks_user(line: &str) -> bool {
    let l = line.trim().to_lowercase();
    l.ends_with('?') || l.ends_with(':') || l.contains("[y/n]") || l.contains("(y/n)") || l.contains("press any key") || l.contains("press enter") || l.contains("choose") && l.ends_with('>')
}

/// Types a line to a running build, as if typed in its console window.
#[tauri::command]
pub fn gta_send_input(app: AppHandle, id: String, text: String) -> AppResult<()> {
    let mut inputs = INPUTS.lock().unwrap();
    let input = inputs.get_mut(&id).ok_or_else(|| AppError::msg("It isn't reading input right now"))?;
    // The log shows what was typed, as a console would.
    let _ = std::fs::OpenOptions::new().append(true).open(log_path(&app, &id)).and_then(|mut f| writeln!(f, "> {text}\r"));
    input.write_all(format!("{text}\r\n").as_bytes()).and_then(|_| input.flush()).map_err(|_| AppError::msg("It stopped reading input"))
}

/// Whether a running build still reads input, so the log window shows its input box.
#[tauri::command]
pub fn gta_accepts_input(id: String) -> bool {
    INPUTS.lock().unwrap().contains_key(&id)
}

#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) fn log_path(app: &AppHandle, id: &str) -> PathBuf {
    hub_dir(app).join("logs").join(format!("{}.log", sanitize(id)))
}

/// The end of a `cmd` line that runs a script: with `/s` only the outer quotes go, so spaces, `&` and `(` are safe.
fn shell_line(parts: &[String]) -> String {
    let quoted = |p: &String| if p.is_empty() || p.contains([' ', '\t', '&', '(', ')', '^', '|', '<', '>', ';', ',', '=', '@', '!', '\'']) { format!("\"{}\"", p.replace('"', "")) } else { p.replace('"', "") };
    format!("/s /c \"{}\"", parts.iter().map(quoted).collect::<Vec<_>>().join(" "))
}

/// Builds' own scripts run under Windows' usual rule for developers: local ones run, unsigned downloads don't.
pub(crate) const SCRIPT_POLICY: &str = "RemoteSigned";

/// Uses SCRIPT_POLICY whatever policy a catalog or a build added earlier asks for.
fn usual_policy(program: &str, args: &mut [String]) {
    let name = program.to_lowercase();
    if !name.ends_with("powershell.exe") && !name.ends_with("pwsh.exe") {
        return;
    }
    if let Some(at) = args.iter().position(|a| a.eq_ignore_ascii_case("-ExecutionPolicy")) {
        if let Some(v) = args.get_mut(at + 1) {
            *v = SCRIPT_POLICY.into();
        }
    }
}

/// Says how to go on when Windows would refuse a script because it was downloaded by hand.
pub(crate) fn script_allowed(cmd: &std::process::Command) -> AppResult<()> {
    #[cfg(windows)]
    {
        let mut args = cmd.get_args();
        let script = args.find(|a| a.eq_ignore_ascii_case("-File")).and_then(|_| args.next()).map(Path::new);
        if let Some(s) = script.filter(|s| crate::win::from_internet(s)) {
            let name = s.file_name().unwrap_or_default().to_string_lossy();
            return Err(AppError::msg(format!("Windows blocks {name} because it was downloaded. Right click it, choose Properties, tick Unblock and try again")));
        }
    }
    let _ = cmd;
    Ok(())
}

/// Builds the process for a command template; env variables pointing at missing project paths are dropped.
fn build_cmd(c: &Cmd, ctx: &Ctx, cwd: &Path, extra_args: &str, extra_env: &BTreeMap<String, String>) -> std::process::Command {
    let program = ctx.expand(&c.program);
    let mut cmd = std::process::Command::new(&program);
    cmd.current_dir(cwd);
    // Some tools set this to stop cmd.exe running scripts from the current folder; builds rely on their own scripts.
    cmd.env_remove("NoDefaultCurrentDirectoryInExePath");
    let args = c.args.iter().map(|a| (a, ctx.expand(a))).filter(|(a, v)| !v.is_empty() || a.is_empty()).map(|(_, v)| v);
    let mut args: Vec<String> = args.chain(crate::launcher::split_args(extra_args)).collect();
    usual_policy(&program, &mut args);
    match args.iter().position(|a| a.eq_ignore_ascii_case("/c")).filter(|_| program.to_lowercase().ends_with("cmd.exe")) {
        #[cfg(windows)]
        Some(at) => {
            use std::os::windows::process::CommandExt;
            cmd.args(&args[..at]).raw_arg(shell_line(&args[at + 1..]));
        }
        _ => {
            cmd.args(&args);
        }
    }
    let install = ctx.get("install").to_lowercase();
    for (k, v) in &c.env {
        let val = ctx.expand(v);
        if val.is_empty() {
            continue;
        }
        if !install.is_empty() && val.to_lowercase().starts_with(&install) && !Path::new(&val).exists() {
            continue;
        }
        cmd.env(k, val);
    }
    for (k, v) in extra_env {
        cmd.env(k, ctx.expand(v));
    }
    cmd
}

#[tauri::command]
pub async fn gta_launch(app: AppHandle, id: String) -> AppResult<()> {
    launch(app, id, None).await
}

/// Starts a build, on a multiplayer server when one was picked (multiplayer.rs).
async fn launch(app: AppHandle, id: String, server: Option<multiplayer::Online>) -> AppResult<()> {
    let p = project(&app, &id).await?;
    let st = load_state(&app);
    let i = st.installed.get(&id).cloned().ok_or_else(|| AppError::msg("Install the project first"))?;
    if !present(&p, &i) {
        return Err(AppError::msg("The project's files are missing so reinstall it"));
    }
    let _starting = claim_start(&id)?;
    if RUNNING.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg("It's already running"));
    }
    // One game at a time: two builds would fight over the same game files and the graphics card.
    let other = RUNNING.lock().unwrap().keys().next().cloned();
    if let Some(other) = other {
        let name = catalog(&app).await.0.projects.into_iter().find(|x| x.id == other).map(|x| x.name).unwrap_or(other);
        return Err(AppError::msg(format!("{name} is still running so stop it first")));
    }
    // One Stellar lost sight of, such as after a restart, still writes to the same saves.
    let dirs = play_dirs(&app);
    if let Some(exe) = tauri::async_runtime::spawn_blocking(move || play_programs(&dirs).into_iter().next().map(|(_, n)| n)).await.ok().flatten() {
        return Err(still_running(&id, &p.name, &exe));
    }
    let game = check_game(&st.settings);
    if !game.found {
        return Err(AppError::msg("Choose the folder of your own copy of the game in the hub's Settings first"));
    }
    let log = log_path(&app, &id);
    std::fs::create_dir_all(log.parent().unwrap())?;
    // A build's one-time setup runs by itself before its first start and when the game folder changes.
    let set_up = auto_setup(&app, &p, &i, &st, &log).await?;
    let st = load_state(&app);
    let i = st.installed.get(&id).cloned().unwrap_or(i);
    quiet_recommend_prompt(&id, &i.dir);
    let ctx = Ctx::new(&st.settings, Some(&i.dir));
    let cwd = PathBuf::from(&i.dir);
    let mut i = i;
    // 1.0.1 could note a 1 here, where VODKA wants the file Stellar starts it with.
    if id == "vodka" && i.env.get("LARP_MFG_UNLOCKER").is_some_and(|v| v == "1") {
        i.env.remove("LARP_MFG_UNLOCKER");
    }
    let mut cmd = build_cmd(&p.launch, &ctx, &cwd, &i.extra_args, &i.env);
    script_allowed(&cmd)?;
    // The hub's settings that a build's script only takes as launch variables; the player's own win.
    for (k, v) in gamecfg::launch_env(&id, &st.settings, &i) {
        if !i.env.contains_key(&k) {
            cmd.env(k, v);
        }
    }
    // Where the build keeps its data, so it plays the save Stellar put there; the player's own variable wins.
    if let Some((k, dir)) = data_dir_env(&st, &p) {
        if !i.env.contains_key(&k) {
            let _ = std::fs::create_dir_all(&dir);
            cmd.env(k, dir);
        }
    }
    let window = p.launch.window || st.settings.show_console;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(if window { CREATE_NEW_CONSOLE } else { CREATE_NO_WINDOW });
    }
    if !window {
        // After a setup this launch, its output stays at the top of the log.
        let mut f = if set_up { std::fs::OpenOptions::new().append(true).create(true).open(&log)? } else { std::fs::File::create(&log)? };
        let _ = writeln!(f, "Stellar: {} {}, {}, {}\r\n", p.name, i.version, ctx.get("console"), chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
        // Kept open so the log window can answer a question the build asks (a first-run prompt).
        cmd.stdout(f.try_clone()?).stderr(f).stdin(std::process::Stdio::piped());
    } else {
        let _ = std::fs::write(&log, format!("Stellar: {} {} started in its own console window so its output shows there\r\n", p.name, i.version));
    }
    // The save in use goes into the build's save folder, after taking in anything new there.
    let (app_s, p_s) = (app.clone(), p.clone());
    tauri::async_runtime::spawn_blocking(move || saves::before_play(&app_s, &p_s))
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
        .map_err(|e| AppError::msg(format!("Couldn't put your save in place so {} didn't start ({e})", p.name)))?;
    // The hub's game settings, in the files this build reads, and the data folder it's told to use.
    let data = save_roots(&st, &p).into_iter().next();
    gamecfg::apply(&id, Path::new(&i.dir), data.as_deref(), &st.settings, &i.own);
    cmd.envs(multiplayer::before_start(&app, &id, server.as_ref()).await?);
    let mut child = cmd.spawn().map_err(|e| AppError::msg(format!("Couldn't start {}: {e}", p.name)))?;
    if let Some(input) = child.stdin.take() {
        INPUTS.lock().unwrap().insert(id.clone(), input);
    }
    let started = now_ms();
    RUNNING.lock().unwrap().insert(id.clone(), Running { pid: child.id(), started, status: None, ready: false, playing: false, played_ms: 0 });
    // The game is up: whatever can't be written down now mustn't stop it from being followed.
    let noted = update_state(&app, |s| {
        if let Some(x) = s.installed.get_mut(&id) {
            x.launches += 1;
            x.last_played = Some(started);
        }
        log_history(s, &id, "launch", format!("Played on {}", if ctx.get("console") == "series-s" { "Series S" } else { "Series X" }));
    });
    if let Err(e) = noted {
        log::warn!("couldn't note the start of {id}: {e}");
    }
    let _ = app.emit(EV_CHANGED, &id);
    mark_library_played(&app);
    if st.settings.minimize_on_launch {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.minimize();
        }
    }
    saves::while_playing(&app, &p, started);
    // Watch it while it runs so the Play button says what is really happening.
    STOPPED.lock().unwrap().remove(&id);
    let watch = Arc::new(Mutex::new(SessionWatch::default()));
    {
        let watch3 = watch.clone();
        // The game's own log too when the build keeps one, found again every few seconds as some name it by start time.
        let (log_specs, install3) = (watch_logs(&p, &ctx), PathBuf::from(&i.dir));
        let watch_hints = p.watch.clone();
        let (id3, log3, mut game_log) = (id.clone(), log.clone(), PathBuf::from(&i.dir).join("logs").join("play.log"));
        let caches: Vec<PathBuf> = p.caches.iter().map(|c| PathBuf::from(ctx.expand(c))).collect();
        let dirs = play_dirs(&app);
        let (app3, name3, notify_ready) = (app.clone(), p.name.clone(), st.settings.notify_ready);
        let (game_icon, icon_dir) = (st.settings.game_icon, hub_dir(&app));
        let mut window_mode = options::window_mode(&st.settings, &i);
        // A build that opens its own launcher: that window isn't the game.
        let launcher_pid = p.launch.launcher.then(|| child.id());
        let root_pid = child.id();
        std::thread::spawn(move || {
            let mut tick = 0u64;
            // For the "ready" notice: the game is up, something was being built, and it went quiet.
            let (mut waited, mut calm, mut told) = (false, 0u32, false);
            // When the shader cache last changed (from folder times, never by summing a big cache's files).
            let cache_start = caches.iter().filter_map(|c| cache_stamp(c)).max();
            let mut quiet_build = false;
            let mut pids: Vec<u32> = vec![];
            // Every program the build started, followed from the one Stellar started, whatever path Windows reports.
            let mut ours: std::collections::HashSet<u32> = [root_pid].into_iter().collect();
            let mut rw = RunWatch::default();
            // Every line the build and the game write, for the whole session.
            let (mut follow, mut follow_game) = (LogFollow::new(log3.clone()), LogFollow::new(game_log.clone()));
            // LarpCity's script sends game lines to play.log.err while running and adds them to play.log only after exit.
            let err_of = |p: &Path| PathBuf::from(format!("{}.err", p.display()));
            let mut err_log = err_of(&game_log);
            let mut follow_err = LogFollow::new(err_log.clone());
            // Windows Stellar made fill the screen and those already looked at, so a player's Alt+Enter isn't overruled.
            let mut filled: HashMap<isize, extras::WindowWas> = HashMap::new();
            let mut looked: std::collections::HashSet<isize> = Default::default();
            // Frame rates count only while the game is being played, not while shaders are made.
            let mut was_playing = false;
            let mut looked_at = std::time::Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(1000));
                tick += 1;
                // Kept while it's being written to; another one only once it has gone quiet.
                let quiet = game_log.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|e| e.as_secs() > 10).unwrap_or(true);
                if tick % 5 == 1 && quiet {
                    if let Some(newest) = newest_log(&game_log_dirs(&log_specs, &install3), started - 5000) {
                        if newest != game_log && newest != err_log {
                            game_log = newest.clone();
                            err_log = err_of(&newest);
                            follow_err.switch_to(err_log.clone());
                            follow_game.switch_to(newest);
                        }
                    }
                }
                // With its own console window the build's output goes there, not to a log.
                let mut lines = if window { vec![] } else { log_tail(&log3, 12) };
                let this_run = |p: &Path| p.metadata().and_then(|m| m.modified()).map(|t| t.elapsed().map(|e| e.as_millis() as i64).unwrap_or(0) < now_ms() - started + 5000).unwrap_or(false);
                let (game_log_now, err_now) = (this_run(&game_log), this_run(&err_log));
                if game_log_now {
                    lines.extend(log_tail(&game_log, 40));
                }
                if err_now {
                    lines.extend(log_tail(&err_log, 40));
                }
                let new = if window { vec![] } else { follow.read() };
                let new_game = if game_log_now { follow_game.read() } else { vec![] };
                let new_err = if err_now { follow_err.read() } else { vec![] };
                {
                    let mut w = watch3.lock().unwrap();
                    for l in new.iter().chain(new_game.iter()).chain(new_err.iter()) {
                        if was_playing {
                            w.fps.feed(l);
                            if let Some(f) = doctor::parse_fps(l) {
                                crate::perf::fps(&format!("gta:{id3}"), f);
                            }
                        }
                        if w.signals.len() < 6 && doctor::crash_signal(l).is_some() {
                            w.signals.push(l.chars().take(300).collect());
                        }
                    }
                }
                if tick.is_multiple_of(5) && !caches.is_empty() {
                    let newest = caches.iter().filter_map(|c| cache_stamp(c)).max();
                    let recent = newest.and_then(|t| t.elapsed().ok()).map(|e| e.as_secs() < 12).unwrap_or(false);
                    quiet_build = recent && newest > cache_start;
                }
                let alive;
                {
                    pids = session_pids(&dirs, &mut ours).into_iter().filter(|pid| Some(*pid) != launcher_pid).collect();
                    alive = Some(!pids.is_empty());
                    // The live graphs on the hub follow these processes.
                    crate::perf::watch(&format!("gta:{id3}"), &pids);
                    if pids.is_empty() && rw.seen.was_alive {
                        // Close the input once the game has gone so a script's "press any key" ends by itself.
                        INPUTS.lock().unwrap().remove(&id3);
                    }
                }
                let wins = extras::windows_info(&pids);
                // A script stopped on a question is flagged so it doesn't look stuck; the log window has the answer box.
                let asking = INPUTS.lock().unwrap().contains_key(&id3)
                    && log3.metadata().and_then(|m| m.modified()).map(|t| t.elapsed().map(|e| e.as_secs() >= 3).unwrap_or(false)).unwrap_or(false)
                    && log_tail(&log3, 1).last().map(|l| asks_user(l)).unwrap_or(false);
                let age = |p: &Path| p.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|e| e.as_secs());
                let fresh = [&log3, &game_log, &err_log].iter().filter_map(|p| age(p)).min().map(|s| s < 8).unwrap_or(false);
                let all_new: Vec<String> = new.into_iter().chain(new_game).chain(new_err).collect();
                let moment = Moment { secs: tick, new: &all_new, tail: &lines, alive, wins: &wins, asking, fresh, quiet_build };
                let (status, playing, game_wins) = rw.step(&moment, &watch_hints, launcher_pid.is_some());
                let seen = rw.seen;
                // What the watch sees, logged every few seconds early on, to debug a wrong Play button.
                if tick.is_multiple_of(3) && tick <= 600 {
                    let ws: Vec<String> = wins.iter().map(|w| format!("{:?} big={} min={} owned={}", w.title.chars().take(60).collect::<String>(), w.big, w.minimised, w.owned)).collect();
                    log::info!(
                        "gta watch {id3} t={tick}s: pids={} alive={} window={} ({}s) status={:?} playing={playing} done={} in_game={} new_lines={} wins=[{}]",
                        pids.len(), seen.alive, seen.window, seen.window_secs, status, rw.finished(), seen.in_game, all_new.len(), ws.join("; ")
                    );
                }
                if seen.window && game_icon {
                    game_wins.shown.iter().for_each(|w| extras::set_game_icon(&icon_dir, *w));
                }
                // "Full screen", also when it's changed while the game runs.
                if tick.is_multiple_of(4) {
                    let now = load_state(&app3);
                    let now = now.installed.get(&id3).map(|i| options::window_mode(&now.settings, i)).unwrap_or(now.settings.window_mode);
                    if now != window_mode {
                        if now != "fullscreen" {
                            filled.drain().for_each(|(w, was)| extras::unfill_screen(w, was));
                        }
                        looked.clear();
                        window_mode = now;
                    }
                }
                // A few seconds after the window comes up: the build sizes it as it starts.
                if window_mode == "fullscreen" && seen.window_secs >= 4 {
                    for w in &game_wins.shown {
                        if looked.insert(*w) {
                            if let Some(was) = extras::fill_screen(*w) {
                                filled.insert(*w, was);
                            }
                        }
                    }
                }
                if !told {
                    let said_done = rw.finished();
                    let working = status.is_some() && !seen.asking && status.as_deref() != Some(CLOSING) && status.as_deref() != Some(IN_LAUNCHER);
                    if working {
                        calm = 0;
                        waited = true;
                    } else if seen.alive {
                        calm += 1;
                    }
                    // Only after a start long enough to walk away from.
                    if seen.alive && waited && tick >= 90 && (said_done || calm >= 25) {
                        told = true;
                        if notify_ready {
                            crate::notifications::notify(&app3, "launch", &format!("{name3} is ready"), "Shaders are done and you can play now", Some(&format!("/gta6/builds/{id3}")));
                        }
                    }
                }
                was_playing = playing;
                let since = std::mem::replace(&mut looked_at, std::time::Instant::now()).elapsed();
                let (played_ms, due) = {
                    let mut w = watch3.lock().unwrap();
                    let ms = w.time.add(playing, since);
                    PLAYED.fetch_add(ms, Ordering::SeqCst);
                    (w.time.ms, w.time.due(false))
                };
                if due > 0 {
                    let _ = update_state(&app3, |s| s.installed.get_mut(&id3).map(|x| x.play_sec += due));
                }
                let mut r = RUNNING.lock().unwrap();
                match r.get_mut(&id3) {
                    Some(x) if x.started == started => {
                        x.status = status;
                        x.ready = told;
                        x.playing = playing;
                        x.played_ms = played_ms;
                    }
                    _ => break,
                }
            }
        });
    }
    let app2 = app.clone();
    let name = p.name.clone();
    let (p2, awake) = (p.clone(), st.settings.keep_awake);
    let (version_e, dir_e, set_e, specs_e) = (i.version.clone(), i.dir.clone(), st.settings.clone(), watch_logs(&p, &ctx));
    std::thread::spawn(move || {
        // Held by this thread, so it ends with the session whatever happens.
        extras::keep_awake(awake);
        let code = child.wait().ok().and_then(|s| s.code());
        let child_secs = (now_ms() - started) / 1000;
        let failed = child_secs < 20 && code.unwrap_or(0) != 0;
        // Some builds start the game and their script ends at once; playing lasts until the game itself closes.
        if !failed {
            let dirs = play_dirs(&app2);
            while RUNNING.lock().unwrap().get(&id).map(|r| r.started == started).unwrap_or(false) && play_process_alive(&dirs) {
                std::thread::sleep(Duration::from_secs(3));
            }
        }
        {
            let mut r = RUNNING.lock().unwrap();
            if r.get(&id).is_some_and(|x| x.started == started) {
                r.remove(&id);
            }
        }
        INPUTS.lock().unwrap().remove(&id);
        crate::perf::end(&format!("gta:{id}"));
        let secs = (now_ms() - started) / 1000;
        extras::keep_awake(false);
        let stopped = STOPPED.lock().unwrap().remove(&id);
        // The end of the build's log and of the game's own, with what the watch saw on the way.
        let mut tail = log_tail(&log, 30);
        if let Some(g) = newest_log(&game_log_dirs(&specs_e, Path::new(&dir_e)), started - 5000) {
            tail.extend(log_tail(&g, 60));
            let err = PathBuf::from(format!("{}.err", g.display()));
            if err.is_file() && g.extension().map(|e| e != "err").unwrap_or(true) {
                tail.extend(log_tail(&err, 60));
            }
        }
        let ((avg_fps, low_fps, samples), signals, played, due) = {
            let mut w = watch.lock().unwrap();
            (w.fps.summary(), w.signals.clone(), w.time.secs(), w.time.due(true))
        };
        tail.extend(signals);
        let crashed = !failed && !stopped && tail.iter().any(|l| doctor::crash_signal(l).is_some());
        let diagnosis = (failed || crashed).then(|| doctor::diagnose(&tail, code));
        let reason = diagnosis.as_ref().map(|d| if failed { failure_reason(&tail, code) } else { d.cause.clone() });
        let fixes = diagnosis.as_ref().map(|d| d.fixes.clone()).unwrap_or_default();
        let session = doctor::SessionStat {
            at: started,
            secs,
            played: Some(played),
            version: version_e.clone(),
            avg_fps,
            low_fps,
            samples,
            console: set_e.console.clone(),
            frame_gen: set_e.frame_gen.clone(),
            upscale: set_e.upscale.clone(),
            resolution: set_e.resolution.clone(),
            outcome: (if stopped { "stopped" } else if failed { "failed" } else if crashed { "crashed" } else { "played" }).into(),
            code,
            diagnosis: diagnosis.clone(),
        };
        // The progress goes back into the save it played.
        saves::after_play(&app2, &p2);
        let _ = update_state(&app2, |s| {
            if let Some(x) = s.installed.get_mut(&id) {
                x.play_sec += due;
                x.sessions.insert(0, session.clone());
                x.sessions.truncate(doctor::SESSIONS_KEPT);
            }
            match (&reason, crashed) {
                (Some(_), true) => log_history(s, &id, "error", format!("Crashed after {} min{}", (secs + 30) / 60, diagnosis.as_ref().map(|d| format!(": {}", d.title)).unwrap_or_default())),
                (Some(r), false) => log_history(s, &id, "error", format!("Stopped after {secs} s: {r}")),
                _ => {}
            }
        });
        if let Some(r) = &reason {
            crate::notifications::notify(&app2, "launch", &format!("{name} {}", if crashed { "crashed" } else { "stopped" }), r, Some("/gta6"));
        }
        let stage = if failed { "failed" } else if crashed { "crashed" } else { "exited" };
        let _ = app2.emit(EV_LAUNCH, LaunchEvent { id: id.clone(), stage: stage.into(), code, secs, reason, fixes, diagnosis });
        let _ = app2.emit(EV_CHANGED, &id);
    });
    Ok(())
}

/// LarpCity 1.3.1+ asks at every start about recommended settings until "Never ask"; Stellar answers it once.
fn quiet_recommend_prompt(id: &str, dir: &str) {
    let Some((path, spaced)) = config_file(id, "menu", Some(dir), None) else { return };
    if read_kv(&path).get("recommend_prompt").map(|v| v == "done").unwrap_or(false) {
        return;
    }
    if let Err(e) = write_kv(&path, "recommend_prompt", Some("done"), spaced) {
        log::warn!("couldn't turn off the recommended settings prompt: {e}");
    }
}

/// Whether a build's one-time setup still has to run for the current game folder.
pub(crate) fn setup_pending(p: &Project, i: &Installed, st: &HubState) -> bool {
    let Some(setup) = &p.setup else { return false };
    if let Some(n) = &setup.needs {
        if !Path::new(&i.dir).join(n).exists() {
            return false;
        }
    }
    let uses_game = setup.args.iter().any(|a| a.contains("{game}") || a.contains("{gameExe}"));
    let game = check_game(&st.settings).dir.unwrap_or_default();
    !(i.setup_done && (!uses_game || i.setup_game.as_deref().map(|g| g.eq_ignore_ascii_case(&game)).unwrap_or(false)))
}

pub(crate) async fn auto_setup(app: &AppHandle, p: &Project, i: &Installed, st: &HubState, log: &Path) -> AppResult<bool> {
    if !setup_pending(p, i, st) {
        return Ok(false);
    }
    let Some(setup) = p.setup.clone() else { return Ok(false) };
    let game = check_game(&st.settings).dir.unwrap_or_default();
    progress(app, &p.id, "setup", 0, 0, Some(format!("Setting up {}", p.name)));
    let ctx = Ctx::new(&st.settings, Some(&i.dir));
    let mut cmd = build_cmd(&setup, &ctx, Path::new(&i.dir), "", &BTreeMap::new());
    if let Err(e) = script_allowed(&cmd) {
        progress(app, &p.id, "error", 0, 0, None);
        return Err(e);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut f = std::fs::File::create(log)?;
    let _ = writeln!(f, "Stellar: setting up {} {} for the game in {game}\r\n", p.name, i.version);
    cmd.stdout(f.try_clone()?).stderr(f).stdin(std::process::Stdio::null());
    let mut child = cmd.spawn().map_err(|e| AppError::msg(format!("Couldn't run {}'s setup: {e}", p.name)))?;
    // Setups fetch runtimes at most; ten minutes is plenty. A setup still waiting after that is stuck.
    let ok = tauri::async_runtime::spawn_blocking(move || {
        let start = std::time::Instant::now();
        loop {
            if let Ok(Some(s)) = child.try_wait() {
                return s.success();
            }
            if start.elapsed() > Duration::from_secs(600) {
                let _ = child.kill();
                return false;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    })
    .await
    .unwrap_or(false);
    progress(app, &p.id, if ok { "done" } else { "error" }, 0, 0, None);
    let (id, name) = (p.id.clone(), p.name.clone());
    if !ok {
        let why = log_tail(log, 12).into_iter().rev().find(|l| !l.starts_with('+') && !l.starts_with("At ")).unwrap_or_default();
        let why = if why.is_empty() { why } else { format!(": {why}") };
        update_state(app, |s| log_history(s, &id, "error", format!("Setup didn't finish{why}")))?;
        return Err(AppError::msg(format!("{name}'s setup didn't finish{why}")));
    }
    update_state(app, |s| {
        if let Some(x) = s.installed.get_mut(&id) {
            x.setup_done = true;
            x.setup_game = Some(game.clone());
        }
        log_history(s, &id, "setup", "Set up for your game folder".into());
    })?;
    Ok(true)
}

/// A program and everything it started, the ones furthest down first.
fn tree_of(pid: u32, all: &[(u32, Option<u32>, u64)]) -> Vec<u32> {
    let started = |p: u32| all.iter().find(|x| x.0 == p).map(|x| x.2);
    let mut tree = vec![pid];
    let mut at = 0;
    while at < tree.len() {
        let (parent, since) = (tree[at], started(tree[at]));
        // Windows reuses numbers: a program older than its parent was started by another one.
        let children = all.iter().filter(|x| x.1 == Some(parent) && since.is_none_or(|s| x.2 >= s) && !tree.contains(&x.0)).map(|x| x.0).collect::<Vec<_>>();
        tree.extend(children);
        at += 1;
    }
    tree.reverse();
    tree
}

/// Ends a program and everything it started.
fn end_tree(pid: u32) {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let all: Vec<_> = sys.processes().iter().map(|(id, p)| (id.as_u32(), p.parent().map(|x| x.as_u32()), p.start_time())).collect();
    let pids: Vec<_> = tree_of(pid, &all).into_iter().map(sysinfo::Pid::from_u32).collect();
    crate::launcher::end_processes(&pids);
}

#[tauri::command(async)]
pub fn gta_stop(app: AppHandle, id: String) -> AppResult<()> {
    let pid = RUNNING.lock().unwrap().get(&id).map(|r| r.pid).ok_or_else(|| AppError::msg("It isn't running"))?;
    STOPPED.lock().unwrap().insert(id.clone());
    end_tree(pid);
    // The script may have ended already while the game it started keeps running: close that too.
    let st = load_state(&app);
    let own = st.installed.get(&id).map(|i| i.dir.clone()).into_iter().chain(check_game(&st.settings).dir);
    let dirs = as_play_dirs(own);
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    for p in sys.processes().values() {
        if p.exe().map(|e| is_play_exe(&e.to_string_lossy().to_lowercase(), &dirs)).unwrap_or(false) {
            crate::launcher::end_processes(&[p.pid()]);
        }
    }
    Ok(())
}

/// Ends every build started from the hub, for closing GTA VI from the Library.
pub fn stop_hub(app: &AppHandle) {
    let ids: Vec<String> = RUNNING.lock().unwrap().keys().cloned().collect();
    for id in ids {
        let _ = gta_stop(app.clone(), id);
    }
}

/// Folders whose programs mean GTA VI is being played: the game's folder and every installed build's, lower-case.
pub fn play_dirs(app: &AppHandle) -> Vec<String> {
    let st = load_state(app);
    let mut dirs: Vec<String> = st.installed.values().map(|i| i.dir.clone()).collect();
    dirs.extend(check_game(&st.settings).dir);
    as_play_dirs(dirs.into_iter())
}

fn as_play_dirs(dirs: impl Iterator<Item = String>) -> Vec<String> {
    dirs.filter_map(|d| {
        let mut p = d.to_lowercase().replace('/', "\\");
        if p.trim_end_matches('\\').len() < 6 {
            return None;
        }
        if !p.ends_with('\\') {
            p.push('\\');
        }
        Some(p)
    })
    .collect()
}

/// Whether a program (lower-case path) is part of playing: in a play folder and not a launcher, setup or updater.
pub fn is_play_exe(exe: &str, dirs: &[String]) -> bool {
    let name = exe.rsplit('\\').next().unwrap_or("");
    // A program run from an app container reports AppData's private copy of the same folder Stellar knows.
    static PACKAGED: Lazy<Regex> = Lazy::new(|| Regex::new(r"\\appdata\\local\\packages\\[^\\]+\\localcache\\(local|roaming)\\").unwrap());
    let exe = PACKAGED.replace(exe, "\\appdata\\$1\\");
    !is_helper_exe(name) && dirs.iter().any(|d| exe.starts_with(d.as_str()))
}

/// The programs running right now that are part of playing.
fn play_programs(dirs: &[String]) -> Vec<(u32, String)> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    let is_play = |p: &sysinfo::Process| p.exe().is_some_and(|e| is_play_exe(&e.to_string_lossy().to_lowercase(), dirs));
    sys.processes().iter().filter(|(_, p)| is_play(p)).map(|(pid, p)| (pid.as_u32(), p.name().to_string_lossy().into_owned())).collect()
}

/// Programs that only host a build's script or console: running, but not part of playing.
const SCRIPT_HOSTS: [&str; 8] = ["cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "openconsole.exe", "windowsterminal.exe", "wscript.exe", "cscript.exe"];

/// Browsers a build may open for a page: never the game.
const BROWSERS: [&str; 7] = ["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "msedgewebview2.exe"];

/// The programs of one session that are part of playing: those in play folders and their descendants in `ours`.
fn session_pids(dirs: &[String], ours: &mut std::collections::HashSet<u32>) -> Vec<u32> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    // Windows gives a number of a program that ended to the next one, so those that ended are forgotten.
    ours.retain(|pid| sys.process(sysinfo::Pid::from_u32(*pid)).is_some());
    let windows = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()).to_lowercase();
    let theirs = |p: &sysinfo::Process| {
        let exe = p.exe().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let name = p.name().to_string_lossy().to_lowercase();
        BROWSERS.contains(&name.as_str()) || (exe.starts_with(&windows) && !SCRIPT_HOSTS.contains(&name.as_str()))
    };
    // Children of the session, then their children, until nothing new turns up. A child is never older than its parent.
    loop {
        let before = ours.len();
        for (pid, p) in sys.processes() {
            let born_of = p.parent().filter(|pp| ours.contains(&pp.as_u32())).and_then(|pp| sys.process(pp));
            if born_of.is_some_and(|pp| p.start_time() >= pp.start_time()) && !theirs(p) {
                ours.insert(pid.as_u32());
            }
        }
        if ours.len() == before {
            break;
        }
    }
    sys.processes()
        .iter()
        .filter(|(pid, p)| {
            let exe = p.exe().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            let name = p.name().to_string_lossy().to_lowercase();
            let host = SCRIPT_HOSTS.contains(&name.as_str());
            !host && (ours.contains(&pid.as_u32()) && !is_helper_exe(&name) || is_play_exe(&exe, dirs))
        })
        .map(|(pid, _)| pid.as_u32())
        .collect()
}

/// A build's helper rather than the game: its own launcher window, a setup or an updater.
fn is_helper_exe(name: &str) -> bool {
    ["launcher", "setup", "unins", "updater", "crashpad", "crashreport"].iter().any(|h| name.contains(h))
}

/// The newest change in a shader cache from its folders (two levels deep) and top files, in a few hundred lookups.
fn cache_stamp(cache: &Path) -> Option<std::time::SystemTime> {
    let parts: Vec<PathBuf> = ["pipelines", "shaders"].iter().map(|s| cache.join(s)).filter(|p| p.is_dir()).collect();
    let roots = if parts.is_empty() { vec![cache.to_path_buf()] } else { parts };
    let mut newest: Option<std::time::SystemTime> = None;
    let mut seen = 0usize;
    let mut note = |m: Option<std::time::SystemTime>| {
        if let Some(t) = m {
            newest = Some(newest.map_or(t, |n| n.max(t)));
        }
    };
    for root in roots {
        note(root.metadata().and_then(|m| m.modified()).ok());
        let Ok(top) = std::fs::read_dir(&root) else { continue };
        for e in top.flatten() {
            seen += 1;
            if seen > 4000 {
                return newest;
            }
            // Read from the item itself: a folder listing keeps older times for what's in it.
            let Ok(md) = std::fs::metadata(e.path()) else { continue };
            note(md.modified().ok());
            if md.is_dir() {
                for sub in std::fs::read_dir(e.path()).into_iter().flatten().flatten() {
                    if sub.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        seen += 1;
                        note(std::fs::metadata(sub.path()).and_then(|m| m.modified()).ok());
                    }
                }
            }
        }
    }
    newest
}

fn play_process_alive(dirs: &[String]) -> bool {
    !play_programs(dirs).is_empty()
}

/// Whether a build started from the hub is running.
pub fn hub_running() -> bool {
    !RUNNING.lock().unwrap().is_empty()
}

/// The name of the build being played, for Discord ("with LarpCity").
pub fn running_build_name() -> Option<String> {
    let id = RUNNING.lock().unwrap().keys().next().cloned()?;
    Some(bundled_catalog().projects.into_iter().find(|p| p.id == id).map(|p| p.name).unwrap_or(id))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RunningView {
    pub id: String,
    pub started: i64,
    pub status: Option<String>,
    pub ready: bool,
    pub playing: bool,
    /// Seconds played so far, without the time it took to start and make shaders.
    pub played: i64,
}

#[tauri::command]
pub fn gta_running() -> Vec<RunningView> {
    RUNNING.lock().unwrap().iter().map(|(k, v)| RunningView { id: k.clone(), started: v.started, status: v.status.clone(), ready: v.ready, playing: v.playing, played: v.played_ms / 1000 }).collect()
}

/// The last lines of a project's log, followed by the game's own log when the build keeps one.
#[tauri::command(async)]
pub fn gta_log(app: AppHandle, id: String, lines: usize) -> String {
    let part = |p: &Path, max: u64| log_end(p, max).map(|(b, wide)| log_text(&b, wide)).unwrap_or_default();
    let mut buf = part(&log_path(&app, &id), 1 << 20);
    if let Some(i) = load_state(&app).installed.get(&id) {
        let game = part(&Path::new(&i.dir).join("logs").join("play.log"), 256 * 1024);
        if !game.is_empty() {
            buf.push_str("\r\n---- The game's own log (logs\\play.log) ----\r\n");
            buf.push_str(&game);
        }
    }
    if buf.is_empty() {
        return String::new();
    }
    let text = strip_ansi(&buf);
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines.clamp(1, 5000))..].join("\n")
}

/// Runs a project's one-time setup or its companion tool in a console window the user can answer.
async fn run_tool(app: &AppHandle, id: &str, which: &str) -> AppResult<()> {
    let p = project(app, id).await?;
    let st = load_state(app);
    let i = st.installed.get(id).cloned().ok_or_else(|| AppError::msg("Install the project first"))?;
    let c = if which == "setup" { p.setup.clone() } else { p.companion.clone() }.ok_or_else(|| AppError::msg("This project has no such step"))?;
    if let Some(n) = &c.needs {
        if !Path::new(&i.dir).join(n).exists() {
            return Err(AppError::msg(format!("{n} isn't in this version so there's nothing to set up")));
        }
    }
    if c.args.iter().any(|a| a.contains("{game}") || a.contains("{gameExe}")) && !check_game(&st.settings).found {
        return Err(AppError::msg("Choose your game folder in the hub's Settings first"));
    }
    let ctx = Ctx::new(&st.settings, Some(&i.dir));
    let mut cmd = build_cmd(&c, &ctx, Path::new(&i.dir), "", &BTreeMap::new());
    script_allowed(&cmd)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(if which == "setup" || c.window { CREATE_NEW_CONSOLE } else { CREATE_NO_WINDOW });
    }
    let mut child = cmd.spawn().map_err(|e| AppError::msg(format!("Couldn't start it: {e}")))?;
    if which == "setup" {
        let app2 = app.clone();
        let id2 = id.to_string();
        std::thread::spawn(move || {
            let ok = child.wait().map(|s| s.success()).unwrap_or(false);
            let _ = update_state(&app2, |s| {
                if let Some(x) = s.installed.get_mut(&id2) {
                    x.setup_done = x.setup_done || ok;
                }
                log_history(s, &id2, if ok { "setup" } else { "error" }, if ok { "Setup finished".into() } else { "Setup didn't finish".into() });
            });
            let _ = app2.emit(EV_CHANGED, &id2);
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn gta_setup(app: AppHandle, id: String) -> AppResult<()> {
    run_tool(&app, &id, "setup").await
}

#[tauri::command]
pub async fn gta_companion(app: AppHandle, id: String) -> AppResult<()> {
    run_tool(&app, &id, "companion").await
}

// ================================================================== saves

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SaveSlot {
    pub project: String,
    /// The title folder the saves belong to (the console title id), or "" when flat.
    pub title: String,
    pub path: String,
    pub files: u64,
    pub bytes: u64,
    pub modified: Option<i64>,
}

fn newest_mtime(p: &Path) -> Option<i64> {
    let own = std::fs::metadata(p).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
    let kids = std::fs::read_dir(p).ok().and_then(|r| r.flatten().filter_map(|e| newest_mtime(&e.path())).max());
    Some(kids.map(|k| k.max(own)).unwrap_or(own))
}

fn count_files(p: &Path) -> u64 {
    if p.is_file() {
        return 1;
    }
    std::fs::read_dir(p).map(|r| r.flatten().map(|e| count_files(&e.path())).sum()).unwrap_or(0)
}

fn save_roots(st: &HubState, p: &Project) -> Vec<PathBuf> {
    let install = st.installed.get(&p.id).map(|i| i.dir.clone());
    if install.is_none() && p.saves.iter().any(|s| s.contains("{install}")) {
        return vec![];
    }
    let ctx = Ctx::new(&st.settings, install.as_deref());
    let mut roots: Vec<PathBuf> = p.saves.iter().map(|s| PathBuf::from(ctx.expand(s))).collect();
    let mut first = |own: PathBuf| {
        roots.retain(|r| norm(r) != norm(&own));
        roots.insert(0, own);
    };
    // A portable install keeps its data beside its own files: that folder comes first.
    if let (Some(rel), Some(dir)) = (p.portable_data.as_deref(), install.as_deref()) {
        let own = Path::new(dir).join(rel);
        if own.is_dir() {
            first(own);
        }
    }
    // Where the build was seen saving wins over everything Stellar assumed.
    if let Some(learned) = st.installed.get(&p.id).and_then(|i| i.saves_dir.clone()).map(PathBuf::from) {
        if learned.is_dir() {
            first(learned);
        }
    }
    roots
}

/// Every data folder a build might really use, watched during a session to notice unexpected saves.
pub(crate) fn data_candidates(st: &HubState, p: &Project) -> Vec<PathBuf> {
    let mut out = save_roots(st, p);
    let install = st.installed.get(&p.id).map(|i| i.dir.clone());
    if let Some(dir) = install.as_deref() {
        out.push(Path::new(dir).join("data"));
        out.push(Path::new(dir).join("game").join("data"));
    }
    let ctx = Ctx::new(&st.settings, None);
    for other in bundled_catalog().projects {
        for s in other.saves.iter().filter(|s| !s.contains("{install}") && !s.contains("{game}")) {
            out.push(PathBuf::from(ctx.expand(s)));
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|r| seen.insert(norm(r)));
    out
}

/// The data folder a build is started with, for builds taking it as a launch variable.
pub(crate) fn data_dir_env(st: &HubState, p: &Project) -> Option<(String, PathBuf)> {
    let key = p.data_env.clone()?;
    Some((key, save_roots(st, p).into_iter().next()?))
}

/// Save folders under a project's data roots: `<root>\<TITLE_ID>\saves`, or `<root>\saves`.
fn save_slots(_app: &AppHandle, st: &HubState, p: &Project) -> Vec<SaveSlot> {
    let mut out = vec![];
    for root in save_roots(st, p) {
        let mut cands: Vec<(String, PathBuf)> = vec![];
        if root.join("saves").is_dir() {
            cands.push((String::new(), root.join("saves")));
        }
        if let Ok(rd) = std::fs::read_dir(&root) {
            for e in rd.flatten() {
                let s = e.path().join("saves");
                if s.is_dir() {
                    cands.push((e.file_name().to_string_lossy().into_owned(), s));
                }
            }
        }
        for (title, path) in cands {
            out.push(SaveSlot { project: p.id.clone(), title, files: count_files(&path), bytes: dir_size(&path), modified: newest_mtime(&path), path: path.to_string_lossy().into_owned() });
        }
    }
    out
}

fn zip_folder(src: &Path, dest: &Path) -> AppResult<()> {
    let f = std::fs::File::create(dest)?;
    let mut z = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    fn walk(z: &mut zip::ZipWriter<std::fs::File>, base: &Path, dir: &Path, opts: zip::write::SimpleFileOptions) -> AppResult<()> {
        for e in std::fs::read_dir(dir)?.flatten() {
            let p = e.path();
            let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            if p.is_dir() {
                z.add_directory(format!("{rel}/"), opts).map_err(|e| AppError::msg(e.to_string()))?;
                walk(z, base, &p, opts)?;
            } else {
                z.start_file(rel, opts).map_err(|e| AppError::msg(e.to_string()))?;
                let mut r = std::fs::File::open(&p)?;
                std::io::copy(&mut r, z)?;
            }
        }
        Ok(())
    }
    walk(&mut z, src, src, opts)?;
    // On disk for real before the files it was made from are replaced.
    z.finish().map_err(|e| AppError::msg(e.to_string()))?.sync_all()?;
    Ok(())
}

// ------------------------------------------------------------------ saves shared by American's Launcher

/// American's Launcher (github.com/isaac-btw/AmericasLauncher) publishes ready-made saves; Stellar lists them with credit.
pub(crate) const GAME_TITLE: &str = "7952987A";
pub(crate) const AMERICAS_SAVES: &str = "https://raw.githubusercontent.com/isaac-btw/AmericasLauncher/main/saves/";
static COMMUNITY_SAVES: Lazy<Mutex<Option<(i64, Vec<String>)>>> = Lazy::new(|| Mutex::new(None));

/// "%100 Story" reads as "100% Story".
pub(crate) fn save_label(file: &str) -> String {
    static PCT: Lazy<Regex> = Lazy::new(|| Regex::new(r"^%(\d+)\s*").unwrap());
    let stem = file.strip_suffix(".zip").unwrap_or(file);
    PCT.replace(stem, "${1}% ").trim().to_string()
}

pub(crate) async fn community_index(app: &AppHandle) -> AppResult<Vec<String>> {
    if let Some((t, v)) = COMMUNITY_SAVES.lock().unwrap().clone() {
        if now_ms() - t < 30 * 60 * 1000 {
            return Ok(v);
        }
    }
    crate::store::ensure_enabled(app)?;
    let http = app.state::<AppState>().http.clone();
    let v: Vec<String> = http.get(format!("{AMERICAS_SAVES}index.json")).timeout(Duration::from_secs(15)).send().await?.json().await.map_err(|_| AppError::msg("Couldn't read American's Launcher's list of saves"))?;
    // Only bare zip names: nothing with a path in it can come from the list.
    let v: Vec<String> = v.into_iter().filter(|n| n.to_lowercase().ends_with(".zip") && !n.contains(['/', '\\', ':']) && !n.contains("..")).collect();
    *COMMUNITY_SAVES.lock().unwrap() = Some((now_ms(), v.clone()));
    Ok(v)
}

// ================================================================== American's Launcher

/// American's Launcher's own settings (%LOCALAPPDATA%\AmericasLauncher\config.json), when it's installed.
fn americas_config() -> Option<Value> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    serde_json::from_str(&std::fs::read_to_string(Path::new(&local).join("AmericasLauncher").join("config.json")).ok()?).ok()
}

/// Folders where American's Launcher keeps a build, by Stellar's project id, with the tag it installed.
fn americas_builds() -> Vec<(String, PathBuf, Option<String>)> {
    let local = std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default();
    let cfg = americas_config().unwrap_or(Value::Null);
    let pick = |key: &str, default: PathBuf| cfg.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or(default);
    let tag = |key: &str| cfg.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
    vec![
        ("larpcity".to_string(), pick("CnfCommunityFolder", local.join("CNF-Larp-Community")), tag("CnfCommunityTag")),
        ("cnf".to_string(), pick("CnfFolder", local.join("CNF-Larp")), tag("CnfTag")),
        ("larp-amd".to_string(), pick("CnfAmdFolder", local.join("CNF-Larp-AMD")), tag("CnfAmdTag")),
        ("gimzzy".to_string(), local.join("gimzzylarp"), tag("CnfGimzzyTag")),
    ]
    .into_iter()
    .filter(|(_, d, _)| d.join("bin").is_dir() || d.join("series-x.cmd").is_file() || d.join("play.cmd").is_file())
    .collect()
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ForeignBuild {
    pub project: String,
    /// The launcher that has it, by id and name.
    pub launcher: String,
    pub launcher_name: String,
    pub dir: String,
    pub version: Option<String>,
    /// Size of its shader cache: what importing saves building again.
    pub cache_bytes: u64,
    /// Size of the same cache in Stellar's copy, when that build is installed here.
    pub ours_bytes: Option<u64>,
}

/// Builds set up in other launchers, each once; those of American's Launcher with the shaders they can share.
#[tauri::command]
pub async fn gta_foreign_builds(app: AppHandle) -> AppResult<Vec<ForeignBuild>> {
    let st = load_state(&app);
    let (cat, _) = catalog(&app).await;
    tauri::async_runtime::spawn_blocking(move || {
        let mut out: Vec<ForeignBuild> = americas_builds()
            .into_iter()
            .map(|(project, dir, version)| {
                let ours_bytes = st.installed.get(&project).map(|i| dir_size(&Path::new(&i.dir).join("cache")));
                ForeignBuild { launcher: "americas".into(), launcher_name: "American's Launcher".into(), cache_bytes: dir_size(&dir.join("cache")), dir: dir.to_string_lossy().into_owned(), project, version, ours_bytes }
            })
            .collect();
        for l in launchers::all(&launchers::Home::here(), &cat.projects) {
            for project in l.builds {
                if !st.installed.contains_key(&project) && !out.iter().any(|b| b.project == project) {
                    out.push(ForeignBuild { project, launcher: l.id.into(), launcher_name: l.name.into(), dir: String::new(), version: None, cache_bytes: 0, ours_bytes: None });
                }
            }
        }
        out
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))
}

/// Copies built shaders into Stellar's copy of a build, keeping existing files and skipping ones another program has open.
fn copy_cache(app: &AppHandle, id: &str, from: &Path, to: &Path, cancel: &AtomicBool) -> AppResult<(u64, u64)> {
    // Count first (shown as working, without a percentage), then copy with a percentage.
    fn list(dir: &Path, out: &mut Vec<(PathBuf, u64)>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() {
                list(&p, out);
            } else {
                out.push((p, e.metadata().map(|m| m.len()).unwrap_or(0)));
            }
        }
    }
    let mut files = vec![];
    list(from, &mut files);
    let total: u64 = files.iter().map(|f| f.1).sum();
    let (mut done, mut copied, mut skipped, mut last) = (0u64, 0u64, 0u64, 0i64);
    for (src, len) in files {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::msg("cancelled"));
        }
        let rel = src.strip_prefix(from).unwrap_or(&src);
        let dst = to.join(rel);
        if !dst.metadata().map(|m| m.len() == len).unwrap_or(false) {
            if let Some(d) = dst.parent() {
                std::fs::create_dir_all(d)?;
            }
            // Through a temporary name, so a half-copied file is never left under the real one.
            let tmp = dst.with_extension("stellar-part");
            match std::fs::copy(&src, &tmp).and_then(|_| std::fs::rename(&tmp, &dst)) {
                Ok(()) => copied += len,
                Err(_) => {
                    let _ = std::fs::remove_file(&tmp);
                    skipped += 1;
                }
            }
        }
        done += len;
        if now_ms() - last > 150 {
            last = now_ms();
            progress(app, id, "copy", done, total, None);
        }
    }
    Ok((copied, skipped))
}

/// Copies American's Launcher's built shaders into Stellar's copy of the build so its first start doesn't recompile.
#[tauri::command]
pub async fn gta_import_cache(app: AppHandle, id: String) -> AppResult<u64> {
    if RUNNING.lock().unwrap().contains_key(&id) {
        return Err(AppError::msg("Close the game first and then bring the shaders over"));
    }
    let (guard, cancel) = claim(&id)?;
    // Shown at once on the Play button, before the files are even counted.
    progress(&app, &id, "copy", 0, 0, None);
    let _ = app.emit(EV_CHANGED, &id);
    let res = async {
        let (_, dir, _) = americas_builds().into_iter().find(|(p, _, _)| *p == id).ok_or_else(|| AppError::msg("American's Launcher doesn't have this build"))?;
        let i = load_state(&app).installed.get(&id).cloned().ok_or_else(|| AppError::msg("Install the build first"))?;
        let (from, to) = (dir.join("cache"), Path::new(&i.dir).join("cache"));
        if !from.is_dir() {
            return Err(AppError::msg("There are no shaders to bring over yet"));
        }
        let (app2, id2, c2) = (app.clone(), id.clone(), cancel.clone());
        tauri::async_runtime::spawn_blocking(move || copy_cache(&app2, &id2, &from, &to, &c2)).await.map_err(|e| AppError::msg(e.to_string()))?
    }
    .await;
    drop(guard);
    let out = match res {
        Ok((n, skipped)) => {
            progress(&app, &id, "done", 0, 0, None);
            let note = if skipped > 0 { format!(", {skipped} files in use passed over") } else { String::new() };
            update_state(&app, |s| log_history(s, &id, "setup", format!("Shaders brought over ({} MB{note})", n / 1_048_576)))?;
            Ok(n)
        }
        Err(e) if e.0 == "cancelled" => {
            progress(&app, &id, "cancelled", 0, 0, None);
            Err(AppError::msg("Stopped and what was copied stays"))
        }
        Err(e) => {
            progress(&app, &id, "error", 0, 0, None);
            Err(e)
        }
    };
    let _ = app.emit(EV_CHANGED, &id);
    out
}

// ================================================================== GTA VI in the Library

pub const LIBRARY_ID: &str = "stellar:gta6";
pub const LIBRARY_URI: &str = "stellar://gta6/play";

/// Puts GTA VI in the Library as a game; playing it starts the hub's chosen build like the hub's Play button.
#[tauri::command]
pub async fn gta_add_to_library(app: AppHandle) -> AppResult<i64> {
    let info = gta_info(app.clone()).await.unwrap_or_default();
    let st = load_state(&app);
    let d = crate::models::DetectedGame {
        source: "standalone",
        source_id: LIBRARY_ID.into(),
        title: "Grand Theft Auto VI".into(),
        installed: true,
        install_path: None,
        launch_uri: Some(LIBRARY_URI.into()),
        cover_url: info.poster.clone(),
        hero_url: info.hero.clone(),
        logo_url: info.logo.clone(),
        developer: Some("Rockstar Games".into()),
        publisher: Some("Rockstar Games".into()),
        working_dir: st.settings.game_dir.clone(),
        ..Default::default()
    };
    let state = app.state::<AppState>();
    let last = st.installed.values().filter_map(|i| i.last_played).max();
    let id = {
        let conn = state.db.lock().unwrap();
        let (id, _, _) = crate::db::upsert_detected(&conn, &d, now_ms())?;
        // Played in the hub before: it goes straight into Home's Continue playing.
        if let Some(t) = last {
            let _ = conn.execute("UPDATE games SET imported_last_played = MAX(COALESCE(imported_last_played, 0), ?1) WHERE id = ?2", rusqlite::params![t, id]);
        }
        id
    };
    let _ = app.emit(crate::scanner::EV_LIBRARY, ());
    refresh_library_size(&app);
    Ok(id)
}

/// Measures the game folder in the background and shows it as GTA VI's size on disk in the Library.
pub fn refresh_library_size(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let st = load_state(&app);
        let Some(dir) = check_game(&st.settings).dir.or(st.settings.game_dir.clone()) else { return };
        let size = dir_size(Path::new(&dir));
        if size == 0 {
            return;
        }
        let state = app.state::<AppState>();
        let changed = {
            let conn = state.db.lock().unwrap();
            conn.execute(
                "UPDATE games SET install_size = ?1 WHERE source = 'standalone' AND source_id = ?2 AND COALESCE(install_size, -1) <> ?1",
                rusqlite::params![size as i64, LIBRARY_ID],
            )
            .unwrap_or(0)
        };
        if changed > 0 {
            let _ = app.emit(crate::scanner::EV_LIBRARY, ());
        }
    });
}

/// Keeps GTA VI's Library entry up to date when a build starts from the hub.
fn mark_library_played(app: &AppHandle) {
    let state = app.state::<AppState>();
    let changed = {
        let conn = state.db.lock().unwrap();
        conn.execute("UPDATE games SET imported_last_played = ?1 WHERE source = 'standalone' AND source_id = ?2", rusqlite::params![now_ms(), LIBRARY_ID]).unwrap_or(0)
    };
    if changed > 0 {
        let _ = app.emit(crate::scanner::EV_LIBRARY, ());
        refresh_library_size(app);
    }
}

/// The Library's id for GTA VI, when it's been added there.
#[tauri::command]
pub fn gta_library_id(app: AppHandle) -> Option<i64> {
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    conn.query_row("SELECT id FROM games WHERE source = 'standalone' AND source_id = ?1", [LIBRARY_ID], |r| r.get(0)).ok()
}

/// Plays GTA VI from the Library: the hub's chosen build, or the only one installed.
pub fn play_from_library(app: &AppHandle) -> AppResult<()> {
    let st = load_state(app);
    let id = st
        .settings
        .default_project
        .clone()
        .filter(|d| st.installed.contains_key(d))
        // As the hub picks: the one played last.
        .or_else(|| st.installed.iter().max_by_key(|(_, i)| i.last_played.unwrap_or(0)).map(|(id, _)| id.clone()))
        .ok_or_else(|| AppError::msg("Install a build in the GTA VI hub first"))?;
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = gta_launch(app2.clone(), id.clone()).await {
            crate::notifications::notify(&app2, "launch", "GTA VI didn't start", &e.0, Some("/gta6"));
            if let Some(game) = gta_library_id(app2.clone()) {
                crate::launcher::start_failed(&app2, game, &e.0);
            }
        }
    });
    Ok(())
}

// ================================================================== a build's own settings files

/// The settings files Stellar may edit for a build, by short name, touching only `key = value` lines.
fn config_file(id: &str, which: &str, install: Option<&str>, data: Option<&Path>) -> Option<(PathBuf, bool)> {
    let cnf = matches!(id, "larpcity" | "larp-amd" | "cnf");
    let inst = install.map(PathBuf::from);
    // The bool says whether the file uses spaced "key = value" (ini) or "KEY=value" (env) lines.
    match (which, cnf) {
        ("options", true) => Some((inst?.join("options.ini"), true)),
        ("settings", _) if gamecfg::larp_family(id) => Some((gamecfg::larp_data(id, &inst?, data).join("settings.ini"), true)),
        ("menu", _) if gamecfg::larp_family(id) => Some((gamecfg::larp_data(id, &inst?, data).join("menu_style.ini"), true)),
        ("launcher" | "overlay", _) if id == "revictory" => Some((gamecfg::local().join("revictory").join(format!("{which}.txt")), false)),
        ("lmb", _) if id == "larp-more-better" => Some((inst?.join("lmb.toml"), true)),
        ("foxhound", _) if id == "foxhound" => Some((gamecfg::local().join("foxhound").join("launcher.ini"), false)),
        ("userenv", true) => Some((inst?.join("user.env"), false)),
        ("darner", _) if id == "darner" => {
            let local = std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default();
            let home = std::env::var("DARNER_HOME").or_else(|_| std::env::var("VICTORY_HOME")).map(PathBuf::from).unwrap_or_else(|_| local.join("darner"));
            Some((std::env::var("DARNER_MENU_FILE").map(PathBuf::from).unwrap_or_else(|_| home.join("darner-settings.txt")), false))
        }
        ("justcity", _) if id == "justcity" => {
            let local = std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default();
            let home = std::env::var("DARNER_HOME").map(PathBuf::from).unwrap_or_else(|_| local.join("JustCity"));
            Some((home.join("justcity-settings.txt"), false))
        }
        _ => None,
    }
}

static KV_LINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*([A-Za-z0-9_.]+)\s*=\s*(.*?)\s*$").unwrap());

fn read_kv(path: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for line in gamecfg::read_text(path).unwrap_or_default().lines() {
        let t = line.trim_start();
        if t.starts_with(';') || t.starts_with('#') || t.starts_with('[') {
            continue;
        }
        if let Some(c) = KV_LINE.captures(line) {
            // The last line for a key wins, as the builds read them.
            out.insert(c[1].to_string(), c[2].to_string());
        }
    }
    out
}

fn write_kv(path: &Path, key: &str, value: Option<&str>, spaced: bool) -> AppResult<()> {
    gamecfg::set_line(path, None, key, value, spaced, false)?;
    Ok(())
}

/// Every editable settings file of an installed build, with the values set in it.
#[tauri::command]
pub fn gta_build_config(app: AppHandle, id: String) -> AppResult<BTreeMap<String, BTreeMap<String, String>>> {
    let st = load_state(&app);
    let install = st.installed.get(&id).map(|i| i.dir.clone());
    let data = data_of(&st, &id);
    let mut out = BTreeMap::new();
    for which in ["options", "settings", "menu", "userenv", "darner", "justcity"] {
        if let Some((path, _)) = config_file(&id, which, install.as_deref(), data.as_deref()) {
            out.insert(which.to_string(), read_kv(&path));
        }
    }
    options::show_winners(&id, &mut out);
    if let Some(i) = st.installed.get(&id) {
        out.insert("env".into(), i.env.clone());
    }
    Ok(out)
}

/// The data folder a build is started with.
fn data_of(st: &HubState, id: &str) -> Option<PathBuf> {
    let p = bundled_catalog().projects.into_iter().chain(st.custom.iter().cloned()).find(|p| p.id == id)?;
    save_roots(st, &p).into_iter().next()
}

/// A build's files are left alone while it plays or changes.
fn may_write(id: &str) -> AppResult<()> {
    if RUNNING.lock().unwrap().contains_key(id) {
        return Err(AppError::msg("Close the game first as it reads these when it starts"));
    }
    if BUSY.lock().unwrap().contains_key(id) {
        return Err(AppError::msg("The build is being changed so wait for it to finish first"));
    }
    Ok(())
}

/// Sets one value in a build's settings (none removes it, so the build uses its own default).
#[tauri::command]
pub fn gta_build_config_set(app: AppHandle, id: String, file: String, key: String, value: Option<String>) -> AppResult<()> {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
        return Err(AppError::msg("Invalid setting name"));
    }
    if let Some(v) = &value {
        if v.contains(['\r', '\n']) {
            return Err(AppError::msg("Invalid value"));
        }
    }
    if file != "env" {
        may_write(&id)?;
    }
    if file == "env" {
        return update_state(&app, |s| {
            let i = s.installed.get_mut(&id).ok_or_else(|| AppError::msg("Install the build first"))?;
            match value {
                Some(v) => i.env.insert(key, v),
                None => i.env.remove(&key),
            };
            Ok(())
        })?;
    }
    let st = load_state(&app);
    let install = st.installed.get(&id).map(|i| i.dir.clone());
    let data = data_of(&st, &id);
    let (path, spaced) = config_file(&id, &file, install.as_deref(), data.as_deref()).ok_or_else(|| AppError::msg("This build doesn't have that settings file"))?;
    // The game's settings file keeps its options under [picture].
    let section = (file == "settings").then_some("picture");
    // Its lines are explained above them, so one that goes back to the build's own stays and says default.
    let value = value.or_else(|| (file == "settings" && read_kv(&path).contains_key(&key)).then(|| "default".to_string()));
    gamecfg::set_line(&path, section, &key, value.as_deref(), spaced, false)?;
    options::clear_winner(&id, install.as_deref().unwrap_or_default(), data.as_deref(), &file, &key)
}

// ================================================================== mods

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModItem {
    pub name: String,
    pub enabled: bool,
    pub is_dir: bool,
    pub bytes: u64,
    pub modified: Option<i64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModFolder {
    pub dir: String,
    pub projects: Vec<String>,
    pub exists: bool,
    pub items: Vec<ModItem>,
}

fn disabled_dir(mods: &Path) -> PathBuf {
    let name = mods.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "mods".into());
    mods.with_file_name(format!("{name}-disabled"))
}

async fn mod_dirs(app: &AppHandle) -> Vec<(PathBuf, Vec<String>)> {
    let (cat, _) = catalog(app).await;
    let st = load_state(app);
    let mut out: Vec<(PathBuf, Vec<String>)> = vec![];
    for p in &cat.projects {
        let (Some(i), Some(m)) = (st.installed.get(&p.id), &p.mods) else { continue };
        let d = PathBuf::from(Ctx::new(&st.settings, Some(&i.dir)).expand(m));
        match out.iter_mut().find(|(x, _)| norm(x) == norm(&d)) {
            Some((_, ps)) => ps.push(p.id.clone()),
            None => out.push((d, vec![p.id.clone()])),
        }
    }
    out
}

fn list_mod_items(dir: &Path, enabled: bool) -> Vec<ModItem> {
    std::fs::read_dir(dir)
        .map(|r| {
            r.flatten()
                .map(|e| {
                    let p = e.path();
                    ModItem { name: e.file_name().to_string_lossy().into_owned(), enabled, is_dir: p.is_dir(), bytes: dir_size(&p), modified: newest_mtime(&p) }
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Leaves out what isn't a mod of its own: logs, what a plugin writes beside itself, and libraries mods share.
fn drop_written(items: &mut Vec<ModItem>) {
    let stems: Vec<String> = items.iter().filter(|i| !i.is_dir && mod_archive::is_plugin(&i.name)).filter_map(|i| i.name.to_lowercase().rsplit_once('.').map(|(s, _)| s.to_string())).collect();
    items.retain(|i| {
        let l = i.name.to_lowercase();
        let e = l.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
        let written = matches!(e, "json" | "txt" | "ini" | "toml" | "cfg" | "dat" | "bak") && stems.iter().any(|s| l.starts_with(s.as_str()));
        i.is_dir || !(e == "log" || written || mod_archive::SHARED.contains(&l.as_str()))
    });
}

#[tauri::command]
pub async fn gta_mods(app: AppHandle) -> AppResult<Vec<ModFolder>> {
    Ok(mod_dirs(&app)
        .await
        .into_iter()
        .map(|(d, projects)| {
            let mut items = list_mod_items(&d, true);
            items.extend(list_mod_items(&disabled_dir(&d), false));
            drop_written(&mut items);
            items.sort_by_key(|a| a.name.to_lowercase());
            ModFolder { exists: d.is_dir(), dir: d.to_string_lossy().into_owned(), projects, items }
        })
        .collect())
}

/// A mods folder Stellar knows, to change; never while a build reading it runs.
async fn known_mod_dir(app: &AppHandle, dir: &str) -> AppResult<PathBuf> {
    let (d, ids) = mod_dirs(app).await.into_iter().find(|(d, _)| norm(d) == norm(Path::new(dir))).ok_or_else(|| AppError::msg("That mods folder isn't one Stellar knows about"))?;
    if ids.iter().any(|id| RUNNING.lock().unwrap().contains_key(id)) {
        return Err(AppError::msg("Stop the game first since a build using these mods is running"));
    }
    if ids.iter().any(|id| BUSY.lock().unwrap().contains_key(id)) {
        return Err(AppError::msg("A build using these mods is being changed so wait for it to finish first"));
    }
    Ok(d)
}

fn valid_item_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name.contains(['\\', '/', ':']) || name == "." || name == ".." {
        return Err(AppError::msg("Invalid name"));
    }
    Ok(())
}

#[tauri::command]
pub async fn gta_mod_toggle(app: AppHandle, dir: String, name: String, enable: bool) -> AppResult<()> {
    valid_item_name(&name)?;
    let d = known_mod_dir(&app, &dir).await?;
    let off = disabled_dir(&d);
    let (from, to) = if enable { (off.join(&name), d.join(&name)) } else { (d.join(&name), off.join(&name)) };
    if !from.exists() {
        return Err(AppError::msg("That mod isn't there any more"));
    }
    if to.exists() {
        return Err(AppError::msg("A mod with that name is already in the other folder"));
    }
    move_path(&from, &to)?;
    Ok(())
}

#[tauri::command]
pub async fn gta_mod_remove(app: AppHandle, dir: String, name: String) -> AppResult<()> {
    valid_item_name(&name)?;
    let d = known_mod_dir(&app, &dir).await?;
    for p in [d.join(&name), disabled_dir(&d).join(&name)] {
        if p.is_dir() {
            std::fs::remove_dir_all(&p)?;
        } else if p.is_file() {
            std::fs::remove_file(&p)?;
        }
    }
    Ok(())
}

/// Adds a file or folder the user picked. A .zip is unpacked into a folder of its own name.
#[tauri::command]
pub async fn gta_mod_add(app: AppHandle, dir: String, src: String) -> AppResult<String> {
    let d = known_mod_dir(&app, &dir).await?;
    std::fs::create_dir_all(&d)?;
    let s = PathBuf::from(&src);
    let name = s.file_name().ok_or_else(|| AppError::msg("Invalid file"))?.to_string_lossy().into_owned();
    if s.is_file() && name.to_lowercase().ends_with(".zip") {
        // Laid out as builds read mods: plugins at the folder's top, not inside a folder named after the zip.
        let builds = portwatch::folder_builds(&app, &d).await;
        let mut z = zip::ZipArchive::new(std::fs::File::open(&s)?).map_err(|_| AppError::msg("That zip can't be read"))?;
        let names: Vec<String> = (0..z.len()).filter_map(|i| z.by_index(i).ok().and_then(|e| e.name().ok().map(|n| n.to_string()))).collect();
        match mod_archive::read(&names, &builds) {
            Ok(mod_archive::Download::Files { steps, vise }) => {
                let runner = portwatch::runner_dir(&app, &builds);
                if vise && !portwatch::has_vise(runner.as_deref()) {
                    return Err(AppError::msg("This mod needs VISE so add VISE from the market first"));
                }
                let shared = |to: &str| mod_archive::SHARED.contains(&to.to_lowercase().as_str());
                let place = |st: &mod_archive::Step| if st.beside_game { runner.as_ref().map(|r| r.join(&st.to)) } else { Some(d.join(&st.to)) };
                let off = disabled_dir(&d);
                let there = |st: &&mod_archive::Step| !shared(&st.to) && (place(st).is_some_and(|p| p.exists()) || (!st.beside_game && off.join(&st.to).exists()));
                if let Some(t) = steps.iter().find(there) {
                    return Err(AppError::msg(format!("There's already a {} there", t.to)));
                }
                for st in &steps {
                    let Some(out) = place(st).filter(|p| !p.exists()) else { continue };
                    let i = names.iter().position(|n| n.replace('\\', "/") == st.from).ok_or_else(|| AppError::msg("That zip is damaged"))?;
                    let mut e = z.by_index(i).map_err(|_| AppError::msg("That zip is damaged"))?;
                    if let Some(parent) = out.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::io::copy(&mut e, &mut std::fs::File::create(&out)?)?;
                }
                return Ok(steps.iter().find(|s| !shared(&s.to)).map(|s| mod_archive::unit(&s.to)).unwrap_or_default());
            }
            Err(mod_archive::PlanError::NotForThisBuild) => return Err(AppError::msg("That zip has no version for the builds using this folder")),
            // Nothing a build loads by itself in it: unpacked as it is, in a folder of its name.
            _ => {}
        }
        let stem = s.file_stem().unwrap().to_string_lossy().into_owned();
        let to = d.join(&stem);
        extract_zip(&s, &to, None)?;
        return Ok(stem);
    }
    if within(&d, &s) || within(&s, &d) {
        return Err(AppError::msg("That folder is where mods go so choose the mod's own folder"));
    }
    copy_tree(&s, &d.join(&name))?;
    Ok(name)
}

#[tauri::command]
pub async fn gta_mod_install_catalog(app: AppHandle, mod_id: String, dir: String) -> AppResult<String> {
    let (cat, _) = catalog(&app).await;
    let m = cat.mods.into_iter().find(|m| m.id == mod_id).ok_or_else(|| AppError::msg("Unknown mod"))?;
    let d = known_mod_dir(&app, &dir).await?;
    std::fs::create_dir_all(&d)?;
    let list = releases(&app, &m.source, true).await?;
    let re = Regex::new(&m.pattern).map_err(|_| AppError::msg("Bad catalog entry"))?;
    // The same releases the update check looks at: test builds only when they're turned on.
    let pre = load_state(&app).settings.prereleases;
    let (r, a) = list.iter().filter(|r| pre || !r.prerelease).find_map(|r| r.assets.iter().find(|a| re.is_match(&a.name)).map(|a| (r, a))).ok_or_else(|| AppError::msg("No download found in its recent releases"))?;
    let cancel = AtomicBool::new(false);
    let tmp = d.join(format!("{}.stellar-download", m.file));
    let got = download(&app, &format!("mod:{}", m.id), &a.url, &tmp, a.size, &cancel).await?;
    if let Some(d) = &a.digest {
        if d != &got {
            let _ = std::fs::remove_file(&tmp);
            return Err(AppError::msg("The download doesn't match its published checksum so it wasn't installed"));
        }
    }
    // An update keeps the mod where it was: on stays on, off stays off.
    let off = disabled_dir(&d);
    let dest = if !d.join(&m.file).exists() && off.join(&m.file).exists() { off.join(&m.file) } else { d.join(&m.file) };
    if dest.exists() {
        let _ = std::fs::remove_file(&dest);
    }
    move_path(&tmp, &dest)?;
    let (key, tag) = (mod_key(&m.id, &d), r.tag.clone());
    update_state(&app, |s| {
        s.mod_versions.insert(key, ModVersion { version: tag.clone(), installed_at: now_ms(), ..Default::default() });
    })?;
    Ok(r.tag.clone())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModStatus {
    pub mod_id: String,
    pub dir: String,
    /// Present in this mods folder, on or off.
    pub installed: bool,
    /// The version Stellar installed; unknown for copies added by hand.
    pub version: Option<String>,
    pub latest: Option<String>,
    pub published: Option<String>,
    pub size: u64,
    pub error: Option<String>,
}

/// For every catalog mod and mods folder: whether it's there, which version, and the newest release.
#[tauri::command]
pub async fn gta_mod_status(app: AppHandle, force: bool) -> AppResult<Vec<ModStatus>> {
    let (cat, _) = catalog(&app).await;
    let st = load_state(&app);
    let dirs = mod_dirs(&app).await;
    let mut out = vec![];
    for m in &cat.mods {
        let re = Regex::new(&m.pattern).ok();
        let latest = match releases(&app, &m.source, force).await {
            Ok(list) => list
                .iter()
                .filter(|r| st.settings.prereleases || !r.prerelease)
                .find_map(|r| r.assets.iter().find(|a| re.as_ref().map(|re| re.is_match(&a.name)).unwrap_or(false)).map(|a| (r.tag.clone(), r.published.clone(), a.size)))
                .ok_or_else(|| "No download in its recent releases".to_string()),
            Err(e) => Err(e.to_string()),
        };
        for (d, _) in &dirs {
            let installed = d.join(&m.file).exists() || disabled_dir(d).join(&m.file).exists();
            let version = st.mod_versions.get(&mod_key(&m.id, d)).map(|v| v.version.clone());
            let (l, p, size, error) = match &latest {
                Ok((t, p, sz)) => (Some(t.clone()), p.clone(), *sz, None),
                Err(e) => (None, None, 0, Some(e.clone())),
            };
            out.push(ModStatus { mod_id: m.id.clone(), dir: d.to_string_lossy().into_owned(), installed, version, latest: l, published: p, size, error });
        }
    }
    Ok(out)
}

// ================================================================== folders

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub group: String,
    pub project: Option<String>,
    pub kind: String,
    pub label: String,
    pub path: String,
    pub exists: bool,
}

async fn folders(app: &AppHandle) -> Vec<FolderInfo> {
    let (cat, _) = catalog(app).await;
    let st = load_state(app);
    let mut out = vec![];
    let hub = hub_dir(app);
    let mut push = |group: &str, project: Option<&str>, kind: &str, label: &str, p: PathBuf| {
        if out.iter().any(|f: &FolderInfo| norm(Path::new(&f.path)) == norm(&p) && f.group == group) {
            return;
        }
        out.push(FolderInfo { group: group.into(), project: project.map(String::from), kind: kind.into(), label: label.into(), exists: p.exists(), path: p.to_string_lossy().into_owned() });
    };
    if let Some(g) = check_game(&st.settings).dir {
        push("Game", None, "game", "Game folder", PathBuf::from(g));
    }
    push("Stellar", None, "projects", "Projects", projects_root(app, &st.settings));
    push("Stellar", None, "backups", "Save backups", hub.join("save-backups"));
    push("Stellar", None, "logs", "Logs", hub.join("logs"));
    push("Stellar", None, "downloads", "Downloads", local_dir(app).join("downloads"));
    for p in &cat.projects {
        let Some(i) = st.installed.get(&p.id) else { continue };
        let ctx = Ctx::new(&st.settings, Some(&i.dir));
        if p.place != "game" {
            push(&p.name, Some(&p.id), "install", "Install folder", PathBuf::from(&i.dir));
        }
        for s in &p.saves {
            push(&p.name, Some(&p.id), "saves", "Data and saves", PathBuf::from(ctx.expand(s)));
        }
        if let Some(m) = &p.mods {
            push(&p.name, Some(&p.id), "mods", "Mods", PathBuf::from(ctx.expand(m)));
        }
        // A cache beside the game ("{game}.larp-cache") is no folder at all with no game folder set.
        for c in p.caches.iter().map(|c| PathBuf::from(ctx.expand(c))).filter(|c| c.is_absolute()) {
            push(&p.name, Some(&p.id), "cache", "Shader cache", c);
        }
    }
    out
}

#[tauri::command]
pub async fn gta_folders(app: AppHandle) -> Vec<FolderInfo> {
    folders(&app).await
}

#[tauri::command]
pub async fn gta_folder_size(app: AppHandle, path: String) -> AppResult<u64> {
    let ok = folders(&app).await.iter().any(|f| f.kind != "game" && norm(Path::new(&f.path)) == norm(Path::new(&path)));
    if !ok {
        return Err(AppError::msg("Unknown folder"));
    }
    tauri::async_runtime::spawn_blocking(move || dir_size(Path::new(&path))).await.map_err(|e| AppError::msg(e.to_string()))
}

/// Opens a folder in File Explorer. Only folders the hub shows (or that lie inside them) open.
#[tauri::command]
pub async fn gta_open(app: AppHandle, path: String) -> AppResult<()> {
    let p = PathBuf::from(&path);
    let mut roots: Vec<PathBuf> = folders(&app).await.into_iter().map(|f| PathBuf::from(f.path)).collect();
    roots.push(hub_dir(&app));
    roots.push(local_dir(&app));
    for (d, _) in mod_dirs(&app).await {
        roots.push(disabled_dir(&d));
        roots.push(d);
    }
    if !roots.iter().any(|r| within(&p, r)) {
        return Err(AppError::msg("That folder can't be opened from here"));
    }
    if !p.exists() {
        std::fs::create_dir_all(&p)?;
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}

/// Deletes a project's shader cache. It's rebuilt on the next start (which takes a while).
#[tauri::command]
pub async fn gta_clear_cache(app: AppHandle, path: String) -> AppResult<()> {
    if !RUNNING.lock().unwrap().is_empty() {
        return Err(AppError::msg("Close the game first"));
    }
    let ok = folders(&app).await.iter().any(|f| f.kind == "cache" && norm(Path::new(&f.path)) == norm(Path::new(&path)));
    if !ok {
        return Err(AppError::msg("That isn't a cache folder"));
    }
    let p = PathBuf::from(&path);
    if !p.is_absolute() {
        return Err(AppError::msg("That isn't a cache folder"));
    }
    if p.is_dir() {
        for e in std::fs::read_dir(&p)?.flatten() {
            let x = e.path();
            if x.is_dir() {
                std::fs::remove_dir_all(&x)?;
            } else {
                std::fs::remove_file(&x)?;
            }
        }
    }
    Ok(())
}

// ================================================================== port status

const PORTWATCH: &[&str] = &["https://portwatch-vi.xyz/data/community.json", "https://raw.githubusercontent.com/4lwayz/portwatch-vi/main/data/community.json"];
static PORT_STATUS: Lazy<Mutex<Option<(i64, Value)>>> = Lazy::new(|| Mutex::new(None));

/// Community compatibility results from PortWatch VI (portwatch-vi.xyz), where players report how builds run.
#[tauri::command]
pub async fn gta_port_status(app: AppHandle, force: bool) -> AppResult<Value> {
    crate::store::ensure_enabled(&app)?;
    if !force {
        if let Some((t, v)) = PORT_STATUS.lock().unwrap().as_ref() {
            if now_ms() - t < 10 * 60 * 1000 {
                return Ok(v.clone());
            }
        }
    }
    let http = app.state::<AppState>().http.clone();
    let mut last_err = String::new();
    for url in PORTWATCH {
        match http.get(*url).timeout(Duration::from_secs(20)).send().await {
            Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                Ok(v) if v.get("builds").is_some() => {
                    *PORT_STATUS.lock().unwrap() = Some((now_ms(), v.clone()));
                    return Ok(v);
                }
                _ => last_err = "unexpected data".into(),
            },
            Ok(r) => last_err = format!("answered {}", r.status()),
            Err(e) => last_err = e.to_string(),
        }
    }
    log::warn!("port status: {last_err}");
    Err(AppError::msg("Couldn't load Port Status from PortWatch VI so try again in a moment"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real program left running in a build's folder: a copy of Windows' own ping, with no window.
    #[cfg(windows)]
    #[test]
    fn a_leftover_program_is_waited_for_then_closed() {
        use std::os::windows::process::CommandExt;
        let dir = std::env::temp_dir().join(format!("stellar-leftover-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("leftover.exe");
        std::fs::copy(Path::new(&std::env::var("WINDIR").unwrap()).join("System32").join("ping.exe"), &exe).unwrap();
        let start = |count: &str| {
            let quiet = std::process::Stdio::null;
            let child = std::process::Command::new(&exe).args(["-n", count, "127.0.0.1"]).creation_flags(CREATE_NO_WINDOW).stdin(quiet()).stdout(quiet()).stderr(quiet()).spawn().unwrap();
            let until = std::time::Instant::now() + Duration::from_secs(5);
            while running_from(&dir, &[]).is_none() && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(50));
            }
            child
        };
        // One that ends by itself within a moment doesn't get in the way.
        let mut brief = start("2");
        assert_eq!(tauri::async_runtime::block_on(still_running_from(&dir, &[])), None);
        brief.wait().unwrap();
        // One that stays is named, then closed, and the folder is free again.
        let mut stays = start("60");
        let seen = tauri::async_runtime::block_on(still_running_from(&dir, &[]));
        let closed = close_programs(&dir, &[], false, Duration::from_secs(5));
        let _ = stays.kill();
        stays.wait().unwrap();
        assert_eq!(seen.as_deref(), Some("leftover.exe"));
        assert!(closed.unwrap());
        assert!(close_programs(&dir, &[], false, Duration::from_secs(1)).unwrap());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn updates_keep_the_players_folders_inside_the_build() {
        let install = Path::new("C:\\Stellar\\vodka");
        let p = bundled_catalog().projects.into_iter().find(|p| p.id == "vodka").unwrap();
        let keep = keep_list(&p, &HubSettings::default(), install, None);
        // Mods beside vodka.exe, the mods turned off next to them, and Build settings' variables.
        for k in ["mods", "mods-disabled", "user.env", "cache"] {
            assert!(keep.iter().any(|x| x.eq_ignore_ascii_case(k)), "{k} missing from {keep:?}");
        }
        // Nothing outside the build's folder, and never the folder itself.
        assert!(keep.iter().all(|k| !k.contains(':') && !k.starts_with('\\') && !k.is_empty()), "{keep:?}");
        // Every build in the catalogue keeps its mods through an update.
        for p in bundled_catalog().projects {
            let Some(m) = &p.mods else { continue };
            if m.starts_with("{install}") {
                let keep = keep_list(&p, &HubSettings::default(), install, None);
                assert!(keep.iter().any(|x| x.eq_ignore_ascii_case("mods")), "{} loses its mods: {keep:?}", p.id);
            }
        }
    }

    #[test]
    fn saves_go_where_the_build_really_keeps_them() {
        let d = std::env::temp_dir().join(format!("stellar-roots-{}", std::process::id()));
        let install = d.join("vodka");
        std::fs::create_dir_all(&install).unwrap();
        let mut p = bundled_catalog().projects.into_iter().find(|p| p.id == "vodka").unwrap();
        p.portable_data = Some("data".into());
        let mut st = HubState::default();
        st.installed.insert("vodka".into(), Installed { dir: install.to_string_lossy().into_owned(), ..Default::default() });
        // Nothing beside it: the catalog's folder.
        let roots = save_roots(&st, &p);
        assert!(roots[0].to_string_lossy().to_lowercase().ends_with("larp\\data"), "{roots:?}");
        // A portable install: its own data folder first.
        std::fs::create_dir_all(install.join("data")).unwrap();
        assert_eq!(norm(&save_roots(&st, &p)[0]), norm(&install.join("data")));
        // Seen saving somewhere else: that wins.
        let seen = d.join("elsewhere").join("data");
        std::fs::create_dir_all(&seen).unwrap();
        st.installed.get_mut("vodka").unwrap().saves_dir = Some(seen.to_string_lossy().into_owned());
        assert_eq!(norm(&save_roots(&st, &p)[0]), norm(&seen));
        // All of them are watched during a session, each once.
        let c = data_candidates(&st, &p);
        assert!(c.iter().any(|r| norm(r) == norm(&install.join("data"))));
        assert_eq!(c.len(), c.iter().map(|r| norm(r)).collect::<std::collections::HashSet<_>>().len());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_retired_build_stays_only_with_those_who_have_it() {
        let listed = |c: &Catalog| c.projects.iter().any(|p| p.id == "minixs");
        let mut theirs = bundled_catalog();
        theirs.drop_retired(|id| id == "minixs");
        assert!(listed(&theirs));
        let mut new = bundled_catalog();
        new.drop_retired(|_| false);
        assert!(!listed(&new) && new.projects.iter().any(|p| p.id == "larpcity"));
    }

    #[test]
    fn bundled_catalog_is_valid() {
        let c = bundled_catalog();
        assert!(c.projects.len() >= 5);
        for p in &c.projects {
            for a in &p.assets {
                Regex::new(&a.pattern).expect("asset pattern compiles");
            }
            assert!(p.place == "own" || p.place == "game", "{}", p.id);
            assert!(p.kind == "zip" || p.kind == "exe", "{}", p.id);
        }
    }

    #[test]
    fn newer_builds_pick_the_file_their_release_really_has() {
        let c = bundled_catalog();
        let get = |id: &str| c.projects.iter().find(|p| p.id == id).unwrap_or_else(|| panic!("{id} is in the catalog"));
        // Asset names as published on 2026-12-13.
        let r = rel("v1.4.0", false, &["SHA256SUMS.txt", "vodka-rdna-win64.zip"]);
        assert_eq!(pick_asset(get("vodka-rdna"), &r, "amd").unwrap().name, "vodka-rdna-win64.zip");
        let r = rel("dev-2026.12.13-83-a838b30", true, &["ReVIve-AMD-dev-2026.12.13-83-a838b30.msi", "ReVIve-AMD-dev-2026.12.13-83-a838b30.zip", "ReVIve-AMD-dev-2026.12.13-83-a838b30.zip.sha256", "ReVIve-AMD-diagnostic-dev-2026.12.13-83-a838b30.zip", "SHA256SUMS.txt"]);
        assert_eq!(pick_asset(get("revive"), &r, "nvidia").unwrap().name, "ReVIve-AMD-dev-2026.12.13-83-a838b30.zip");
        assert!(get("revive").prerelease);
        let r = rel("landing11", false, &["kilo-nvidia-landing11-win64.zip", "SHA256SUMS.txt"]);
        assert_eq!(pick_asset(get("kilo-nvidia"), &r, "nvidia").unwrap().name, "kilo-nvidia-landing11-win64.zip");
        let r = rel("v0.3.5", true, &["OldWolf-rx580-simo.zip"]);
        assert_eq!(pick_asset(get("victory-rx580"), &r, "amd").unwrap().name, "OldWolf-rx580-simo.zip");
        let r = rel("v0.8.1", false, &["LarpMoreBetter-0.8.1-dropin-from-0.8.0.zip", "LarpMoreBetter-0.8.1.SHA256SUMS.txt", "LarpMoreBetter-0.8.1.zip"]);
        assert_eq!(pick_asset(get("larp-more-better"), &r, "nvidia").unwrap().name, "LarpMoreBetter-0.8.1.zip");
        assert_eq!(pick_asset(get("larp-more-better"), &r, "amd").unwrap().name, "LarpMoreBetter-0.8.1.zip");
        // Its launcher starts the game by itself, without its window.
        assert!(!get("larp-more-better").launch.launcher);
        assert_eq!(get("larp-more-better").launch.args, ["--play"]);
        // Builds that open their own launcher say so.
        assert!(get("victory-rx580").launch.launcher && get("foxhound").launch.launcher && !get("larpcity").launch.launcher);
    }

    fn rel(tag: &str, pre: bool, assets: &[&str]) -> Release {
        Release { tag: tag.into(), name: tag.into(), published: None, prerelease: pre, notes: String::new(), url: String::new(), assets: assets.iter().map(|n| ReleaseAsset { name: n.to_string(), url: String::new(), size: 1, digest: None }).collect() }
    }

    #[test]
    fn picks_the_asset_for_the_gpu() {
        let c = bundled_catalog();
        let larp = c.projects.iter().find(|p| p.id == "larpcity").unwrap();
        let r = rel("v1", false, &["larp-v1-amd-windows-amd-FULL.zip", "larp-v1-amd-windows-amd-UPDATE.zip", "larp-v1-arc-windows-arc-FULL.zip", "larp-v1-windows-FULL.zip", "SHA256SUMS.txt"]);
        assert_eq!(pick_asset(larp, &r, "nvidia").unwrap().name, "larp-v1-windows-FULL.zip");
        assert_eq!(pick_asset(larp, &r, "amd").unwrap().name, "larp-v1-amd-windows-amd-FULL.zip");
        assert_eq!(pick_asset(larp, &r, "intel").unwrap().name, "larp-v1-arc-windows-arc-FULL.zip");
        let amd = c.projects.iter().find(|p| p.id == "larp-amd").unwrap();
        let r = rel("a", false, &["larp-amd-update-4.6.zip", "larp-amd-4.6.zip"]);
        assert_eq!(pick_asset(amd, &r, "amd").unwrap().name, "larp-amd-4.6.zip");
    }

    #[test]
    fn skips_prereleases_unless_allowed() {
        let c = bundled_catalog();
        let larp = c.projects.iter().find(|p| p.id == "larpcity").unwrap();
        let list = vec![rel("v2-rc", true, &["larp-v2-windows-FULL.zip"]), rel("v1", false, &["larp-v1-windows-FULL.zip"])];
        assert_eq!(latest(larp, &list, "nvidia", false).unwrap().0.tag, "v1");
        assert_eq!(latest(larp, &list, "nvidia", true).unwrap().0.tag, "v2-rc");
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "uses Windows paths")]
    fn paths_stay_inside_their_root() {
        assert!(within(Path::new("C:\\A\\b\\c"), Path::new("c:\\a\\B")));
        assert!(!within(Path::new("C:\\A\\bc"), Path::new("C:\\A\\b")));
        assert!(!within(Path::new("C:\\A\\b\\..\\x"), Path::new("C:\\A\\b")));
    }

    #[test]
    fn vendors() {
        assert_eq!(vendor_of("NVIDIA GeForce RTX 4070"), Some("nvidia"));
        assert_eq!(vendor_of("AMD Radeon RX 7800 XT"), Some("amd"));
        assert_eq!(vendor_of("Intel(R) Arc(TM) B580 Graphics"), Some("intel"));
    }

    /// A scratch folder for one test, and a build zip with the given files in it.
    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn build_zip(dir: &Path, name: &str, files: &[(&str, &str)]) -> PathBuf {
        let src = dir.join(format!("{name}-src"));
        for (f, text) in files {
            let p = src.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        let zip = dir.join(format!("{name}.zip"));
        zip_folder(&src, &zip).unwrap();
        zip
    }

    #[test]
    fn an_update_keeps_the_players_files_and_replaces_the_rest() {
        let d = scratch("swap");
        let target = d.join("build");
        let keep = vec!["cache".to_string(), "options.ini".to_string()];
        swap_in(&build_zip(&d, "v1", &[("bin/game.txt", "v1"), ("options.ini", "default"), ("old-only.txt", "x")]), &target, &Swap { preserve: &keep, ..Default::default() }, &mut |_, _| true).unwrap();
        std::fs::write(target.join("options.ini"), "mine").unwrap();
        std::fs::create_dir_all(target.join("cache")).unwrap();
        std::fs::write(target.join("cache").join("shaders.bin"), "built").unwrap();
        swap_in(&build_zip(&d, "v2", &[("bin/game.txt", "v2"), ("options.ini", "default")]), &target, &Swap { preserve: &keep, ..Default::default() }, &mut |_, _| true).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("bin").join("game.txt")).unwrap(), "v2");
        assert_eq!(std::fs::read_to_string(target.join("options.ini")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(target.join("cache").join("shaders.bin")).unwrap(), "built");
        assert!(!target.join("old-only.txt").exists());
        assert!(!beside(&target, "old").unwrap().exists() && !beside(&target, "new").unwrap().exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_update_keeps_the_version_it_replaced_without_the_players_files() {
        let d = scratch("keep");
        let target = d.join("build");
        let prev = rollback::prev_dir(&target).unwrap();
        let keep = vec!["data".to_string()];
        // A first install has nothing to keep.
        assert!(!swap_in(&build_zip(&d, "v1", &[("game.txt", "v1")]), &target, &Swap { preserve: &keep, keep: Some(&prev), ..Default::default() }, &mut |_, _| true).unwrap());
        std::fs::create_dir_all(target.join("data")).unwrap();
        std::fs::write(target.join("data").join("save.dat"), "mine").unwrap();
        assert!(swap_in(&build_zip(&d, "v2", &[("game.txt", "v2")]), &target, &Swap { preserve: &keep, keep: Some(&prev), ..Default::default() }, &mut |_, _| true).unwrap());
        assert_eq!(std::fs::read_to_string(target.join("game.txt")).unwrap(), "v2");
        assert_eq!(std::fs::read_to_string(prev.join("game.txt")).unwrap(), "v1");
        // The save went on with the update and isn't kept twice.
        assert!(target.join("data").join("save.dat").is_file() && !prev.join("data").exists());
        // The next update keeps only the one before it.
        assert!(swap_in(&build_zip(&d, "v3", &[("game.txt", "v3")]), &target, &Swap { preserve: &keep, keep: Some(&prev), ..Default::default() }, &mut |_, _| true).unwrap());
        assert_eq!(std::fs::read_to_string(prev.join("game.txt")).unwrap(), "v2");
        assert!(!beside(&target, "old").unwrap().exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_cancelled_or_broken_update_leaves_the_installed_version_alone() {
        let d = scratch("cancel");
        let target = d.join("build");
        let keep = vec!["cache".to_string()];
        swap_in(&build_zip(&d, "v1", &[("game.txt", "v1")]), &target, &Swap { preserve: &keep, ..Default::default() }, &mut |_, _| true).unwrap();
        std::fs::create_dir_all(target.join("cache")).unwrap();
        std::fs::write(target.join("cache").join("s.bin"), "built").unwrap();
        // Cancelled while unpacking.
        let e = swap_in(&build_zip(&d, "v2", &[("game.txt", "v2")]), &target, &Swap { preserve: &keep, ..Default::default() }, &mut |_, _| false).unwrap_err();
        assert_eq!(e.0, "cancelled");
        // Not a zip at all.
        let bad = d.join("bad.zip");
        std::fs::write(&bad, "not a zip").unwrap();
        assert!(swap_in(&bad, &target, &Swap { preserve: &keep, ..Default::default() }, &mut |_, _| true).unwrap_err().0.contains("valid zip"));
        assert_eq!(std::fs::read_to_string(target.join("game.txt")).unwrap(), "v1");
        assert_eq!(std::fs::read_to_string(target.join("cache").join("s.bin")).unwrap(), "built");
        assert!(!beside(&target, "new").unwrap().exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_swap_cut_off_halfway_is_put_back() {
        let d = scratch("recover");
        let target = d.join("build");
        let old = beside(&target, "old").unwrap();
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("game.txt"), "v1").unwrap();
        recover_swap(&target);
        assert_eq!(std::fs::read_to_string(target.join("game.txt")).unwrap(), "v1");
        assert!(!old.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_kept_part_is_hashed_like_the_whole_file() {
        let d = scratch("hash");
        let f = d.join("a.bin");
        std::fs::write(&f, b"hello world").unwrap();
        let (h, n) = hash_file(&f).unwrap();
        assert_eq!(n, 11);
        assert_eq!(hex(h), "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn space_is_checked_before_downloading() {
        let d = scratch("space");
        // Nothing needs more than a few exabytes; anything real fits or fails with a clear message.
        assert!(check_space("X", 0, true, &d, &d).is_ok());
        assert!(check_space("X", 1024, true, &d, &d).is_ok());
        let e = check_space("X", u64::MAX / 8, true, &d, &d);
        #[cfg(windows)]
        assert!(e.unwrap_err().0.starts_with("Not enough space on drive"));
        #[cfg(not(windows))]
        assert!(e.is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn series_s_is_the_default_until_the_player_picks() {
        let d = scratch("console");
        let path = d.join("state.json");
        assert_eq!(read_state(&path).settings.console, "series-s");
        // An older version stored Series X as its default: that wasn't the player's choice.
        std::fs::write(&path, r#"{"settings":{"console":"series-x"}}"#).unwrap();
        assert_eq!(read_state(&path).settings.console, "series-s");
        std::fs::write(&path, r#"{"settings":{"console":"series-x","consoleChosen":true}}"#).unwrap();
        assert_eq!(read_state(&path).settings.console, "series-x");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_fresh_download_can_start_and_a_kept_part_carries_on() {
        let d = scratch("part");
        let part = d.join("a.zip.part");
        // Nothing kept: the file starts empty, even when something stale was there.
        std::fs::write(&part, b"stale bytes").unwrap();
        let mut f = open_part(&part, 0).unwrap();
        f.write_all(b"hello ").unwrap();
        drop(f);
        // Six bytes kept: the rest lands after them.
        let mut f = open_part(&part, 6).unwrap();
        f.write_all(b"world").unwrap();
        drop(f);
        assert_eq!(std::fs::read(&part).unwrap(), b"hello world");
        // The server sent the whole file again: back to the start.
        let mut f = open_part(&part, 11).unwrap();
        restart_part(&mut f).unwrap();
        f.write_all(b"new").unwrap();
        drop(f);
        assert_eq!(std::fs::read(&part).unwrap(), b"new");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_damaged_state_file_doesnt_lose_the_installed_builds() {
        let d = scratch("state");
        let path = d.join("state.json");
        let mut st = HubState::default();
        st.installed.insert("larpcity".into(), Installed { version: "v1".into(), dir: "C:\\x".into(), ..Default::default() });
        write_state(&path, &st).unwrap();
        st.favorites.push("larpcity".into());
        write_state(&path, &st).unwrap();
        // A power cut left the newest file full of zeros.
        std::fs::write(&path, vec![0u8; 600]).unwrap();
        let back = read_state(&path);
        assert!(back.installed.contains_key("larpcity"));
        // The next change keeps what was read, and sets the damaged file aside.
        let mut next = back.clone();
        next.favorites.clear();
        write_state(&path, &next).unwrap();
        assert!(parse_state(&path).unwrap().installed.contains_key("larpcity"));
        assert!(std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("state.damaged-")));
        let _ = std::fs::remove_dir_all(&d);
    }

    fn lines(t: &[&str]) -> Vec<String> {
        t.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn shader_work_is_followed_through_the_whole_log() {
        // VODKA's first start, as it logs it.
        let mut w = ShaderWork::default();
        w.feed("2026-12-13T13:32:39.833338Z  INFO larp_gpu::nvprofile: NVIDIA driver profile: the shader heap setting is set setting=0x001abc0f", 1);
        assert_eq!(w.status(1), None);
        w.feed("2026-12-13T13:32:46.713858Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=60619 queued=60619 quad_mask_variants=0", 8);
        assert_eq!(w.status(8).as_deref(), Some("Compiling shaders"));
        w.feed("2026-12-13T13:44:45.814081Z  INFO larp_gpu::host: 30.0 fps, 33.3 ms/frame (0.2 ms preparing), 18 draws/frame; dropped per frame: 0 without a host pipeline (58058 being made), 0 indirect executions", 700);
        // Hundreds of other lines later it still holds, with how far along it is.
        for n in 0..500 {
            w.feed(&format!("2026-12-13T13:45:{n:02}Z  INFO larp_gpu::host::sendprep: send as prepared last 5 s: frames=150"), 701);
        }
        assert_eq!(w.status(800).as_deref(), Some("Compiling shaders 4%"));
        w.feed("INFO larp_gpu::host: 60.0 fps, 16.6 ms/frame, 4200 draws/frame; dropped per frame: 0 without a host pipeline (0 being made), 0 indirect executions", 2000);
        assert_eq!(w.status(2000), None);
        assert!(w.finished());

        // LarpCity: queued, then its own "every queued one is made".
        let mut w = ShaderWork::default();
        w.feed("pipelines      412 creations in earlier runs are queued listed=412 queued=412", 5);
        assert_eq!(w.status(60).as_deref(), Some("Compiling shaders"));
        w.feed("shaders        every queued one is made", 61);
        assert_eq!(w.status(61), None);
        assert!(w.finished());

        // A run with nothing left to make queues nothing.
        let mut w = ShaderWork::default();
        w.feed("pipelines: those of the title's creations in earlier runs are queued listed=60619 queued=0", 5);
        assert_eq!(w.status(5), None);

        // Other builds: plain words count for a few seconds; settings and saving don't count.
        let mut w = ShaderWork::default();
        w.feed("nvidia         shader heap: 512 MiB, the driver's default", 1);
        w.feed("shader cache saved (41 MB)", 1);
        assert_eq!(w.status(1), None);
        w.feed("Compiling shaders 40%", 10);
        assert_eq!(w.status(12).as_deref(), Some("Compiling shaders 40%"));
        assert_eq!(w.status(30), None);
    }

    #[test]
    fn a_log_is_read_as_it_grows() {
        let d = scratch("follow");
        let path = d.join("build.log");
        std::fs::write(&path, "one\r\ntwo\nthr").unwrap();
        let mut f = LogFollow::new(path.clone());
        assert_eq!(f.read(), vec!["one", "two"]);
        // The half-written line comes once it's finished, colour codes removed.
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b"ee\n\x1b[32mfour\x1b[0m\n").unwrap();
        drop(file);
        assert_eq!(f.read(), vec!["three", "four"]);
        assert!(f.read().is_empty());
        // Started again from empty: read from the start.
        std::fs::write(&path, "new\n").unwrap();
        assert_eq!(f.read(), vec!["new"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_older_release_is_no_update() {
        let rel = |tag: &str| Release { tag: tag.into(), name: String::new(), published: None, prerelease: false, notes: String::new(), url: String::new(), assets: vec![] };
        let list = vec![rel("dev-97"), rel("dev-96"), rel("dev-95")];
        // Installed 97 while an earlier check still names 95: no update.
        assert!(!is_behind(&list, "dev-95", Some("dev-97")));
        assert!(is_behind(&list, "dev-97", Some("dev-95")));
        assert!(!is_behind(&list, "dev-97", Some("dev-97")));
        // A version the list doesn't have any more is old.
        assert!(is_behind(&list, "dev-97", Some("dev-12")));
        assert!(!is_behind(&list, "dev-97", None));
    }

    #[test]
    fn a_utf16_log_is_read_as_it_grows() {
        let d = scratch("follow16");
        let path = d.join("play.log");
        let wide = |s: &str| s.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>();
        let mut bytes = vec![0xFF, 0xFE];
        bytes.extend(wide("pipelines: those of the title's creations in earlier runs are queued listed=9 queued=9\r\nhal"));
        std::fs::write(&path, &bytes).unwrap();
        let mut f = LogFollow::new(path.clone());
        let got = f.read();
        assert_eq!(got.len(), 1);
        let mut w = ShaderWork::default();
        got.iter().for_each(|l| w.feed(l, 1));
        assert_eq!(w.status(1).as_deref(), Some("Compiling shaders"));
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&wide("f\r\n")).unwrap();
        drop(file);
        assert_eq!(f.read(), vec!["half"]);
        assert_eq!(log_tail(&path, 1), vec!["half"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn starting_words_only_count_while_the_log_moves() {
        assert_eq!(status_from_log(&lines(&["Downloading runtime 12%"]), true).as_deref(), Some("Downloading 12%"));
        assert_eq!(status_from_log(&lines(&["Loading game data 30%"]), false), None);
        assert_eq!(status_from_log(&lines(&["console        Xbox Series S"]), true), None);
    }

    #[test]
    fn the_button_follows_what_is_really_there() {
        let none: Vec<String> = vec![];
        let state = |l: &[String], shaders: Option<&str>, s: Seen| run_state(l, shaders, &s);
        // Just started, nothing logged: no status yet ("Starting" on the button).
        assert_eq!(state(&none, None, Seen { secs: 3, ..Default::default() }), (None, false));
        let loading = lines(&["Loading game data 30%"]);
        assert_eq!(state(&loading, None, Seen { alive: true, was_alive: true, fresh: true, secs: 6, ..Default::default() }).0.as_deref(), Some("Loading 30%"));
        // The game's window has just opened: still starting, not playing yet.
        let opened = Seen { window: true, window_secs: 3, alive: true, was_alive: true, secs: 9, ..Default::default() };
        assert_eq!(state(&none, None, opened), (None, false));
        // Shaders being made, window or not: compiling, never playing.
        let up = Seen { window: true, window_secs: 300, alive: true, was_alive: true, secs: 310, ..Default::default() };
        assert_eq!(state(&none, Some("Compiling shaders 4%"), up), (Some("Compiling shaders 4%".into()), false));
        // Nothing being made and the window settled: playing, whatever ordinary lines say.
        assert_eq!(state(&loading, None, Seen { fresh: true, ..up }), (None, true));
        // The game's window closed: closing, whatever the build prints on its way out.
        let gone = Seen { window: false, fresh: true, ..up };
        assert_eq!(state(&none, Some("Compiling shaders"), gone), (Some(CLOSING.into()), false));
        assert_eq!(state(&none, None, Seen { alive: false, ..gone }), (Some(CLOSING.into()), false));
        // A splash that came and went isn't the game closing.
        let splash = Seen { window: false, window_secs: 3, alive: true, was_alive: true, fresh: true, secs: 8, ..Default::default() };
        assert_eq!(state(&loading, None, splash).0.as_deref(), Some("Loading 30%"));
        // No window to go by: a minute of running quietly counts as playing, not before.
        assert_eq!(state(&none, None, Seen { alive: true, was_alive: true, secs: 50, ..Default::default() }), (None, false));
        assert_eq!(state(&none, None, Seen { alive: true, was_alive: true, secs: 60, ..Default::default() }), (None, true));
        // A question always wins.
        assert_eq!(state(&none, None, Seen { asking: true, ..up }).0.as_deref(), Some(WAITING_FOR_ANSWER));
    }

    /// LarpCity v1.3.1's frame line, as play.log.err has it every five seconds.
    fn larp_frame(fps: &str, made: u64, busy: u64) -> String {
        format!("2026-12-14T17:05:35.565647Z  INFO larp_gpu::host: {fps} fps, 47.9 ms/frame (8.4 ms preparing: copies 0.0 ms 0.1 MB; 0.0 ms on the GPU; 0.1 ms copying back 0.0 MB), 2078 draws/frame; dropped per frame: 0 without a host pipeline ({made} being made), 0 indirect executions; the card about {busy}% busy")
    }

    #[test]
    fn larpcity_in_game_says_playing_not_a_percentage() {
        // A real LarpCity session, line for line from its play.log.err (ticks are seconds in).
        let mut w = ShaderWork::default();
        w.feed("2026-12-14T17:03:34.602295Z  INFO larp_gpu::pipeline::make: pipelines: draws and dispatches wait for every pipeline being made, however long (where the title's watchdog is fed) on=true", 16);
        assert_eq!(w.status(16), None);
        w.feed("2026-12-14T17:03:35.057533Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=88665 queued=88665 quad_mask_variants=326 without_a_stored_shader=0 ms=1620", 17);
        assert_eq!(w.status(18).as_deref(), Some("Compiling shaders"));
        w.feed(&larp_frame("44.7", 87066, 11), 21);
        assert_eq!(w.status(21).as_deref(), Some("Compiling shaders 1%"));
        w.feed(&larp_frame("53.2", 35191, 6), 31);
        assert_eq!(w.status(31).as_deref(), Some("Compiling shaders 60%"));
        w.feed(&larp_frame("60.6", 13129, 14), 46);
        assert_eq!(w.status(46).as_deref(), Some("Compiling shaders 85%"));
        w.feed(&larp_frame("60.0", 0, 27), 51);
        assert_eq!(w.status(51), None);
        w.feed("2026-12-14T17:04:12.295854Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=88991 resident_graphics=2809", 54);
        assert!(w.finished());
        // In the world it makes the odd one as the player goes: that's playing, not compiling.
        w.feed(&larp_frame("20.1", 1, 82), 260);
        w.feed(&larp_frame("20.9", 2, 80), 265);
        assert_eq!(w.status(265), None);
        assert!(w.finished());

        // The game's lines while it's played carry figures that aren't progress.
        let in_game = lines(&[
            "2026-12-14T17:05:35.565647Z  INFO larp_gpu::host: 20.9 fps, 47.9 ms/frame (8.4 ms preparing: copies 0.0 ms 0.1 MB; 0.0 ms on the GPU; 0.1 ms copying back 0.0 MB), 2078 draws/frame; dropped per frame: 0 without a host pipeline (0 being made), 0 indirect executions; the card about 36% busy",
            "2026-12-14T17:03:39.313206Z  INFO larp_gpu::descriptor: views' table: placed views' shapes 151 of 4194304 (0.0%); entries without a resource 0 (cap 1048576)",
        ]);
        assert_eq!(status_from_log(&in_game, true), None);
        // Even before the window has settled: starting, never "Working 36%".
        let opened = Seen { window: true, window_secs: 5, alive: true, was_alive: true, fresh: true, secs: 20, ..Default::default() };
        assert_eq!(run_state(&in_game, None, &opened), (None, false));
        // Window up and settled, nothing being made: playing.
        let up = Seen { window_secs: 200, secs: 260, ..opened };
        assert_eq!(run_state(&in_game, w.status(260).as_deref(), &up), (None, true));
    }

    #[test]
    fn vodka_and_revive_counts_go_one_way_and_end() {
        // VODKA v0.7: the queue, then counts that wobble on their way down.
        let mut w = ShaderWork::default();
        w.feed("2026-12-13T15:09:12.440537Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=83528 queued=83528 quad_mask_variants=7053 drawn_preloads=1997 their_target_sets=3 without_a_stored_shader=0 ms=3920", 19);
        w.feed("2026-12-13T15:09:14.638308Z  INFO larp_gpu::host: 60.0 fps, 16.7 ms/frame (0.2 ms preparing: copies 0.0 ms 0.0 MB; 0.0 ms on the GPU; 0.0 ms copying back 0.0 MB), 1 draws/frame; dropped per frame: 0 without a host pipeline (39038 being made), 0 indirect executions", 21);
        assert_eq!(w.status(21).as_deref(), Some("Compiling shaders 53%"));
        w.feed("2026-12-13T15:11:31.223961Z  INFO larp_gpu::host: 60.0 fps, 16.7 ms/frame, 9 draws/frame; dropped per frame: 0 without a host pipeline (9397 being made), 0 indirect executions", 158);
        w.feed("2026-12-13T15:11:36.240760Z  INFO larp_gpu::host: 60.0 fps, 16.7 ms/frame, 8 draws/frame; dropped per frame: 0 without a host pipeline (9521 being made), 0 indirect executions", 163);
        // A few more than last time: the figure holds rather than going back.
        assert_eq!(w.status(163).as_deref(), Some("Compiling shaders 88%"));
        w.feed("2026-12-13T15:12:05.448604Z  INFO larp_gpu::pipeline::make: pipelines: startup queue drained, switching to steady workers made=95582 skipped_with_blob=73041", 192);
        assert_eq!(w.status(192), None);
        assert!(w.finished());

        // ReVIve's first start queues nothing and counts what it makes as it goes.
        let mut w = ShaderWork::default();
        w.feed("2026-12-13T13:22:44.321481Z  INFO vx_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=0 queued=0 fast_skipped=0 hold_tier=0 background_tier=0 quad_mask_variants=0 without_a_stored_shader=0 ms=1", 6);
        assert_eq!(w.status(6), None);
        w.feed("2026-12-13T13:22:50.289727Z  INFO vx_gpu::host: 20.8 fps, 48.0 ms/frame (0.7 ms preparing: copies 0.0 ms 0.0 MB; 0.0 ms on the GPU; 0.0 ms copying back 0.0 MB), 1 draws/frame; dropped per frame: 0 without a host pipeline (51742 being made), 0 indirect executio", 12);
        assert_eq!(w.status(12).as_deref(), Some("Compiling shaders 0%"));
        w.feed("vx_gpu::host: 59.8 fps, 16.7 ms/frame, 1 draws/frame; dropped per frame: 0 without a host pipeline (25871 being made), 0 indirect executions", 200);
        assert_eq!(w.status(200).as_deref(), Some("Compiling shaders 50%"));
        // A count that stops moving for minutes is stale, not shown as if it were still true.
        w.feed("vx_gpu::host: 59.8 fps, 16.7 ms/frame, 1 draws/frame; dropped per frame: 0 without a host pipeline (25871 being made), 0 indirect executions", 330);
        assert_eq!(w.status(330), None);
        // It ends when the count falls to none, and later ones in play don't start it again.
        w.feed("vx_gpu::host: 60.0 fps, dropped per frame: 0 without a host pipeline (0 being made), 0 indirect executions", 400);
        w.feed("vx_gpu::host: 60.0 fps, dropped per frame: 0 without a host pipeline (3 being made), 0 indirect executions", 405);
        assert_eq!(w.status(405), None);
        // The game started again from its launcher: a new queue, counted afresh.
        w.feed("vx_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=500 queued=500", 900);
        assert_eq!(w.status(900).as_deref(), Some("Compiling shaders"));
        assert!(!w.finished());
    }

    #[test]
    fn once_in_the_game_it_stays_played_until_it_closes() {
        let up = Seen { window: true, window_secs: 30, alive: true, was_alive: true, fresh: true, secs: 40, ..Default::default() };
        let mut s = up;
        for _ in 0..IN_GAME_SECS {
            assert!(!s.in_game);
            s.tick_played(true);
        }
        assert!(s.in_game);
        // Shader cache growth or a stray line in the middle of play doesn't take it back.
        assert_eq!(run_state(&lines(&["Loading cutscene 40%"]), Some("Compiling shaders"), &s), (None, true));
        // Closing and questions still show.
        assert_eq!(run_state(&[], None, &Seen { alive: false, window: false, ..s }).0.as_deref(), Some(CLOSING));
        assert_eq!(run_state(&[], None, &Seen { asking: true, ..s }).0.as_deref(), Some(WAITING_FOR_ANSWER));
        // A break in playing before the minute is up starts the count again.
        let mut s = up;
        s.tick_played(true);
        s.tick_played(false);
        assert_eq!(s.played_secs, 0);
        // A splash that came and went, then nothing: a minute in it counts as played, not stuck.
        let splash = Seen { window: false, window_secs: 5, alive: true, was_alive: true, fresh: true, secs: 70, ..Default::default() };
        assert_eq!(run_state(&[], None, &splash), (None, true));
    }

    #[test]
    fn only_the_shader_folders_of_a_cache_say_it_changed() {
        let d = scratch("cachestamp");
        std::fs::create_dir_all(d.join("dstorage")).unwrap();
        std::fs::create_dir_all(d.join("shaders").join("ab")).unwrap();
        let before = cache_stamp(&d).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        // The game's own files growing isn't shaders being made.
        std::fs::write(d.join("dstorage").join("store.bin"), vec![0u8; 4096]).unwrap();
        assert_eq!(cache_stamp(&d), Some(before));
        // A shader added two folders down is.
        std::fs::write(d.join("shaders").join("ab").join("x.bin"), vec![0u8; 100]).unwrap();
        assert!(cache_stamp(&d).unwrap() > before);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_cards_memory_is_read_whatever_way_the_driver_wrote_it() {
        let gb = |n: u64| (n * 1024 * 1_048_576).to_le_bytes();
        // Eight bytes, the whole figure: NVIDIA writes a number, AMD often raw bytes.
        assert_eq!(card_memory_mb(Some(&gb(16)), None), Some(16 * 1024));
        assert_eq!(card_memory_mb(Some(&gb(24)), Some(&0xFFF0_0000u32.to_le_bytes())), Some(24 * 1024));
        // Only the old four-byte one: it can't say more than 4 GB, so a full one means "unknown".
        assert_eq!(card_memory_mb(None, Some(&0xFFF0_0000u32.to_le_bytes())), None);
        assert_eq!(card_memory_mb(None, Some(&(2048u32 * 1_048_576).to_le_bytes())), Some(2048));
        assert_eq!(card_memory_mb(Some(&[0; 8]), None), None);
        assert_eq!(card_memory_mb(None, None), None);
    }

    #[test]
    fn the_card_the_player_chose_comes_first() {
        let card = |name: &str, vendor: &str, gb: u64| GpuCard { name: name.into(), vendor: vendor.into(), vram_mb: Some(gb * 1024), driver: None };
        let pc = GpuInfo::of(vec![card("NVIDIA GeForce RTX 4070", "nvidia", 12), card("AMD Radeon RX 7900 XT", "amd", 20)]);
        assert_eq!((pc.vendor.as_str(), pc.vram_mb), ("nvidia", Some(12 * 1024)));
        let amd = pc.clone().preferring("amd");
        assert_eq!((amd.vendor.as_str(), amd.vram_mb, amd.names[0].as_str()), ("amd", Some(20 * 1024), "AMD Radeon RX 7900 XT"));
        // A maker this PC has no card of changes nothing.
        assert_eq!(pc.clone().preferring("intel").names, pc.names);
        assert_eq!(GpuInfo::of(vec![]).vendor, "unknown");
    }
}

#[cfg(test)]
mod play_exe_tests {
    #[test]
    fn files_a_mod_writes_arent_mods() {
        let item = |name: &str, is_dir: bool| super::ModItem { name: name.into(), enabled: true, is_dir, bytes: 1, modified: None };
        let mut items = vec![item("vi_radio.asi", false), item("vi_radio.log", false), item("vi_radio_state.json", false), item("ViceHook.dll", false), item("ViceHook.log", false), item("Kerosene", true), item("my-cars.json", false)];
        super::drop_written(&mut items);
        assert_eq!(items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["vi_radio.asi", "Kerosene", "my-cars.json"]);
    }

    #[test]
    fn a_packaged_copy_of_appdata_is_the_same_folder() {
        let dirs = vec![r"c:\users\a\appdata\local\app.stellar.launcher\gta6\projects\larpcity\".to_string()];
        assert!(super::is_play_exe(r"c:\users\a\appdata\local\app.stellar.launcher\gta6\projects\larpcity\bin\larp.exe", &dirs));
        assert!(super::is_play_exe(r"c:\users\a\appdata\local\packages\some.app_8wekyb3d8bbwe\localcache\local\app.stellar.launcher\gta6\projects\larpcity\bin\larp.exe", &dirs));
        assert!(!super::is_play_exe(r"c:\users\a\appdata\local\app.stellar.launcher\gta6\projects\vodka\vodka.exe", &dirs));
        assert!(!super::is_play_exe(r"c:\users\a\appdata\local\app.stellar.launcher\gta6\projects\larpcity\bin\updater.exe", &dirs));
    }
}
