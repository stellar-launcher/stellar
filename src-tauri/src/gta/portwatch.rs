//! Community mods from Portwatch VI, installed from the creator's GitHub release and checked against its checksum.

use super::mod_archive::{self, Download, PlanError};
use super::{disabled_dir, download, known_mod_dir, load_state, mod_dirs, mod_key, move_path, releases, update_state, ModVersion, Source};
use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The live list first, then the daily snapshot if the live one doesn't answer.
const FEEDS: [&str; 2] = ["https://portwatch-vi.xyz/api/lab/mods", "https://portwatch-vi.xyz/data/mods.json"];
const TTL_MS: i64 = 60 * 60 * 1000;
/// Bigger than any mod should be; the largest multiplayer clients are around 300 MB.
const MAX_BYTES: u64 = 700 * 1024 * 1024;
static CACHE: Lazy<Mutex<Option<(i64, Vec<PwMod>)>>> = Lazy::new(|| Mutex::new(None));

#[derive(Deserialize)]
struct Feed {
    mods: Vec<RawMod>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawMod {
    id: String,
    name: String,
    repo: Option<String>,
    repo_url: Option<String>,
    forge: Option<String>,
    category: Option<String>,
    licence: Option<String>,
    status: Option<String>,
    summary: Option<String>,
    icon_url: Option<String>,
    banner_url: Option<String>,
    body: Option<String>,
    gallery: Vec<String>,
    likes: i64,
    works: Vec<RawWorks>,
    devs: Vec<RawDev>,
    verified: bool,
    hidden: bool,
    releases: Vec<RawRelease>,
    gh: Option<RawGh>,
    listed_at: Option<Value>,
    updated_at: Option<Value>,
}
impl Default for RawMod {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            repo: None,
            repo_url: None,
            forge: None,
            category: None,
            licence: None,
            status: None,
            summary: None,
            icon_url: None,
            banner_url: None,
            body: None,
            gallery: vec![],
            likes: 0,
            works: vec![],
            devs: vec![],
            verified: false,
            hidden: false,
            releases: vec![],
            gh: None,
            listed_at: None,
            updated_at: None,
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawWorks {
    build: String,
    name: String,
    yes: i64,
    n: i64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawDev {
    name: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct RawRelease {
    version: String,
    channel: Option<String>,
    changelog: Option<String>,
    published_at: Option<Value>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawGh {
    archived: bool,
}

/// How many people tried a mod on one build, and how many said it works.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PwWorks {
    pub build: String,
    pub name: String,
    pub yes: i64,
    pub n: i64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct PwMod {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub category: String,
    pub licence: Option<String>,
    pub icon: Option<String>,
    pub banner: Option<String>,
    pub likes: i64,
    pub verified: bool,
    pub authors: Vec<String>,
    pub works: Vec<PwWorks>,
    /// The newest stable version Portwatch knows of.
    pub version: Option<String>,
    /// The creator's own page (their repository).
    pub page: Option<String>,
    /// "owner/name" on GitHub, when that's where it lives: only those can be installed here.
    pub github: Option<String>,
    pub updated: Option<i64>,
    /// When it was first listed.
    pub listed: Option<i64>,
    /// The creator's description (markdown), for its page in the market.
    pub body: String,
    /// Screenshots.
    pub gallery: Vec<String>,
    /// Its releases, newest first: version, when, and what changed.
    pub releases: Vec<PwRelease>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PwRelease {
    pub version: String,
    pub stable: bool,
    pub published: Option<i64>,
    pub notes: String,
}

/// Plenty for any description; the feed is read in full anyway.
const BODY_MAX: usize = 24_000;

/// A version named like a test release: 1.2-rc1, v2.0.0-beta.3, 0.9 preview.
fn looks_pre(v: &str) -> bool {
    static PRE: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"(?i)(^|[^a-z])(rc|alpha|beta|pre|preview|dev|nightly)([^a-z]|$)").unwrap());
    PRE.is_match(v)
}

/// Ids name folders here, so only plain ones are taken.
fn plain_id(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

fn tidy(m: RawMod) -> Option<PwMod> {
    let listed = m.status.as_deref().map_or(true, |s| s == "listed");
    let archived = m.gh.as_ref().is_some_and(|g| g.archived);
    // Other launchers are listed there too; they're not mods for a build.
    let category = m.category.unwrap_or_else(|| "other".into());
    if !listed || m.hidden || archived || category == "launchers" || !plain_id(&m.id) {
        return None;
    }
    let github = match (m.forge.as_deref(), &m.repo) {
        (Some("github") | None, Some(r)) if r.split('/').count() == 2 && !r.contains("..") => Some(r.clone()),
        _ => None,
    };
    let page = m.repo_url.clone().or_else(|| github.as_ref().map(|r| format!("https://github.com/{r}")));
    // Pre-releases filed under "release" (rc, beta, preview) aren't stable and would prompt endless updates.
    let stable = |r: &RawRelease| r.channel.as_deref().map_or(true, |c| c == "release") && !looks_pre(&r.version);
    let version = m.releases.iter().find(|r| stable(r)).map(|r| r.version.clone()).filter(|v| !v.is_empty());
    let mut body = m.body.unwrap_or_default();
    if body.len() > BODY_MAX {
        let mut cut = BODY_MAX;
        while !body.is_char_boundary(cut) {
            cut -= 1;
        }
        body.truncate(cut);
    }
    let releases = m
        .releases
        .iter()
        .filter(|r| !r.version.is_empty())
        .take(8)
        .map(|r| PwRelease {
            version: r.version.clone(),
            stable: stable(r),
            published: r.published_at.as_ref().and_then(|v| v.as_i64()),
            notes: r.changelog.clone().unwrap_or_default(),
        })
        .collect();
    Some(PwMod {
        id: m.id,
        name: m.name,
        summary: m.summary.unwrap_or_default(),
        category,
        licence: m.licence.filter(|l| !l.is_empty()),
        icon: m.icon_url.filter(|u| u.starts_with("https://")),
        banner: m.banner_url.filter(|u| u.starts_with("https://")),
        likes: m.likes,
        verified: m.verified,
        authors: m.devs.into_iter().map(|d| d.name).filter(|n| !n.is_empty()).collect(),
        works: m.works.into_iter().map(|w| PwWorks { name: if w.name.is_empty() { w.build.clone() } else { w.name }, build: w.build, yes: w.yes, n: w.n }).collect(),
        version,
        page,
        github,
        updated: m.updated_at.and_then(|v| v.as_i64()),
        listed: m.listed_at.and_then(|v| v.as_i64()),
        body,
        gallery: m.gallery.into_iter().filter(|u| u.starts_with("https://")).take(12).collect(),
        releases,
    })
}

async fn fetch(app: &AppHandle, force: bool) -> AppResult<Vec<PwMod>> {
    if !force {
        if let Some((t, list)) = CACHE.lock().unwrap().as_ref() {
            if now_ms() - t < TTL_MS {
                return Ok(list.clone());
            }
        }
    }
    crate::store::ensure_enabled(app)?;
    let http = app.state::<AppState>().http.clone();
    let mut last = AppError::msg("Portwatch didn't answer so try again in a few minutes");
    for url in FEEDS {
        let res = http.get(url).header("Accept", "application/json").timeout(Duration::from_secs(15)).send().await;
        let body = match res {
            Ok(r) if r.status().is_success() => r.text().await,
            Ok(r) => {
                last = AppError::msg(format!("Portwatch answered {}", r.status().as_u16()));
                continue;
            }
            Err(e) => {
                last = e.into();
                continue;
            }
        };
        let Ok(body) = body else { continue };
        let Ok(feed) = serde_json::from_str::<Feed>(&body) else {
            last = AppError::msg("Portwatch sent a list Stellar couldn't read");
            continue;
        };
        let mut list: Vec<PwMod> = feed.mods.into_iter().filter_map(tidy).collect();
        fill_art(&http, &mut list).await;
        list.sort_by(|a, b| b.likes.cmp(&a.likes).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        *CACHE.lock().unwrap() = Some((now_ms(), list.clone()));
        remember_art(app, &list);
        return Ok(list);
    }
    // Offline for a moment: the last list is better than none.
    if let Some((_, list)) = CACHE.lock().unwrap().as_ref() {
        return Ok(list.clone());
    }
    Err(last)
}

/// The small picture for a mod in lists: its icon, else its banner or first screenshot.
fn thumb(m: &PwMod) -> Option<String> {
    m.icon.clone().or_else(|| m.banner.clone()).or_else(|| m.gallery.first().cloned())
}

/// Keeps each installed Portwatch mod's name and icon with its record, so the installed list has them at once.
fn remember_art(app: &AppHandle, list: &[PwMod]) {
    let st = load_state(app);
    let stale = st.mod_versions.iter().any(|(k, v)| {
        k.strip_prefix("pw:").and_then(|r| r.split_once('|')).and_then(|(id, _)| list.iter().find(|m| m.id == id)).is_some_and(|m| (thumb(m).is_some() && v.icon != thumb(m)) || v.name.as_deref() != Some(m.name.as_str()))
    });
    if !stale {
        return;
    }
    let _ = update_state(app, |s| {
        for (k, v) in s.mod_versions.iter_mut() {
            let Some((id, _)) = k.strip_prefix("pw:").and_then(|r| r.split_once('|')) else { continue };
            if let Some(m) = list.iter().find(|m| m.id == id) {
                v.name = Some(m.name.clone());
                if let Some(t) = thumb(m) {
                    v.icon = Some(t);
                }
            }
        }
    });
}

// ------------------------------------------------------------------ art for mods without any

/// READMEs already read, by repository: the pictures found in each, kept for a few hours.
static README_ART: Lazy<Mutex<std::collections::HashMap<String, (i64, Vec<String>)>>> = Lazy::new(|| Mutex::new(std::collections::HashMap::new()));
const README_TTL_MS: i64 = 6 * 60 * 60 * 1000;
static IMG: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r#"(?i)!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img[^>]*\ssrc\s*=\s*["']([^"']+)["']"#).unwrap());
static NOT_ART: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"(?i)shields\.io|badge|komarev|visitor|ko-fi|buymeacoffee|discord(app)?\.com/api|github-readme-stats|star-history|contrib\.rocks|\.svg(\?|$)").unwrap());

/// Turns a README picture address into one Stellar can load (relative paths, GitHub file pages).
fn resolve(repo: &str, src: &str) -> Option<String> {
    let src = src.trim().trim_matches(['<', '>', '"', '\'']);
    if src.is_empty() || src.starts_with("data:") || src.starts_with("http://") || src.starts_with('#') || NOT_ART.is_match(src) {
        return None;
    }
    if let Some(rest) = src.strip_prefix("https://github.com/") {
        // owner/name/blob/ref/path or owner/name/raw/ref/path: the file itself.
        let parts: Vec<&str> = rest.splitn(4, '/').collect();
        if parts.len() == 4 && (parts[2] == "blob" || parts[2] == "raw") {
            let path = parts[3].split(['?', '#']).next().unwrap_or("");
            return Some(format!("https://raw.githubusercontent.com/{}/{}/{}", parts[0], parts[1], path));
        }
        // Uploaded straight into the README (user-attachments): served as they are.
        return Some(src.to_string());
    }
    if src.starts_with("https://") {
        return Some(src.to_string());
    }
    let path = src.trim_start_matches("./").trim_start_matches('/');
    if path.contains("..") {
        return None;
    }
    Some(format!("https://raw.githubusercontent.com/{repo}/HEAD/{path}"))
}

/// The pictures in a repository's README, in order.
async fn readme_art(http: &reqwest::Client, repo: &str) -> Vec<String> {
    if let Some((t, art)) = README_ART.lock().unwrap().get(repo) {
        if now_ms() - t < README_TTL_MS {
            return art.clone();
        }
    }
    let mut art = Vec::new();
    for name in ["README.md", "readme.md", "Readme.md"] {
        let url = format!("https://raw.githubusercontent.com/{repo}/HEAD/{name}");
        let Ok(r) = http.get(&url).timeout(Duration::from_secs(8)).send().await else { break };
        if !r.status().is_success() {
            continue;
        }
        let Ok(text) = r.text().await else { break };
        for c in IMG.captures_iter(&text[..text.len().min(400_000)]) {
            let src = c.get(1).or_else(|| c.get(2)).map(|m| m.as_str()).unwrap_or("");
            if let Some(u) = resolve(repo, src) {
                if !art.contains(&u) {
                    art.push(u);
                }
            }
            if art.len() >= 6 {
                break;
            }
        }
        break;
    }
    README_ART.lock().unwrap().insert(repo.to_string(), (now_ms(), art.clone()));
    art
}

/// Mods with no Portwatch banner get their own screenshots or README images as stand-ins.
async fn fill_art(http: &reqwest::Client, list: &mut [PwMod]) {
    for m in list.iter_mut().filter(|m| m.banner.is_none()) {
        m.banner = m.gallery.first().cloned();
    }
    let want: Vec<(usize, String)> = list.iter().enumerate().filter(|(_, m)| m.banner.is_none()).filter_map(|(i, m)| m.github.clone().map(|r| (i, r))).collect();
    let gate = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    let jobs: Vec<_> = want
        .into_iter()
        .map(|(i, repo)| {
            let http = http.clone();
            let gate = gate.clone();
            tauri::async_runtime::spawn(async move {
                let _turn = gate.acquire().await;
                (i, readme_art(&http, &repo).await)
            })
        })
        .collect();
    for job in jobs {
        if let Ok((i, art)) = job.await {
            if let Some(first) = art.first() {
                list[i].banner = Some(first.clone());
                if list[i].gallery.is_empty() {
                    list[i].gallery = art;
                }
            }
        }
    }
}

#[tauri::command]
pub async fn gta_portwatch_mods(app: AppHandle, force: bool) -> AppResult<Vec<PwMod>> {
    fetch(&app, force).await
}

/// What installing a mod came to.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PwInstall {
    pub version: String,
    /// "mod" (in place), "app" (open it), "files" (put in place by hand), "vise" (needs VISE first) or "none" (no download).
    pub kind: &'static str,
    /// The build it went to, for what the app says about it.
    pub build: Option<String>,
}

/// The kinds of mod that aren't plain files in the mods folder, as kept in the state.
const APP: &str = "app";
const FILES: &str = "files";
const VISE: &str = "vise";
/// The VISE loader's own listing: installing that mod sets the loader up.
const VISE_ID: &str = "vise";
const VISE_REPO: &str = "letilav0/VISE";

/// Where programs that come with a mod live: each in its own folder, away from the builds.
fn apps_dir(app: &AppHandle) -> PathBuf {
    super::local_dir(app).join("mod-apps")
}

fn app_dir(app: &AppHandle, id: &str) -> PathBuf {
    apps_dir(app).join(super::sanitize(id))
}

/// Installs a mod from its newest GitHub release, checked by checksum; `vise` allows adding that loader when it's needed.
#[tauri::command]
pub async fn gta_portwatch_install(app: AppHandle, id: String, dir: String, vise: Option<bool>) -> AppResult<PwInstall> {
    let list = fetch(&app, false).await?;
    let m = list.into_iter().find(|m| m.id == id).ok_or_else(|| AppError::msg("That mod isn't listed any more"))?;
    let d = known_mod_dir(&app, &dir).await?;
    let builds = folder_builds(&app, &d).await;
    let none = |version: String| PwInstall { version, kind: "none", build: builds.first().map(|b| b.1.clone()) };
    let Some(repo) = m.github.clone() else { return Ok(none(String::new())) };

    // One install of a mod at a time: a second click would download onto the same file.
    let key = format!("mod:pw:{}", m.id);
    if !INSTALLING.lock().unwrap().insert(key.clone()) {
        return Err(AppError::msg("It's already installing"));
    }
    struct Done(String);
    impl Drop for Done {
        fn drop(&mut self) {
            INSTALLING.lock().unwrap().remove(&self.0);
        }
    }
    let _done = Done(key.clone());

    if m.id == VISE_ID {
        let version = add_vise(&app, &d, &builds, &key).await?;
        return Ok(PwInstall { version, kind: "mod", build: builds.first().map(|b| b.1.clone()) });
    }

    let all = match releases(&app, &Source { host: "github".into(), base: None, repo }, true).await {
        Ok(all) => all,
        // Taken down, renamed or private: there's nothing to get, and its page says as much.
        Err(e) if e.0.contains("release page is gone") || e.0.contains("copyright claim") => return Ok(none(String::new())),
        Err(e) => return Err(e),
    };
    let Some(r) = newest(&all) else { return Ok(none(String::new())) };
    let mut names: Vec<&str> = r.assets.iter().map(|a| a.name.as_str()).collect();
    // FasterMP comes as a launcher of its own and as just the mod, which is all Stellar needs.
    if m.id == super::multiplayer::FASTER && names.iter().any(|n| n.starts_with("sixm-mod-")) {
        names.retain(|n| n.starts_with("sixm-mod-"));
    }
    let ranked = mod_archive::rank(&names, &m.name, &builds);
    if ranked.is_empty() {
        return match builds.first() {
            Some((_, name)) if !mod_archive::rank(&names, &m.name, &[("any".into(), names.join(" "))]).is_empty() => Err(AppError::msg(format!("It has no version for {name} yet"))),
            _ => Ok(none(r.tag.clone())),
        };
    }

    // Reads the best few until one is files Stellar can place itself, or a program with something to open.
    let mut got: Vec<Got> = vec![];
    let mut read = vec![];
    let mut failed = None;
    for name in ranked.into_iter().take(3) {
        let a = r.assets.iter().find(|a| a.name == name).unwrap();
        match fetch_asset(&app, &key, &m, r, a).await {
            Ok(g) => {
                let plan = look_inside(&g, &builds);
                let enough = match &plan {
                    Ok(Download::Files { .. }) => true,
                    Ok(Download::Program { open, .. }) => open.as_deref().is_some_and(|o| o.to_lowercase().ends_with(".exe") || o.to_lowercase().ends_with(".msi")),
                    Err(_) => false,
                };
                got.push(g);
                read.push(plan);
                if enough {
                    break;
                }
            }
            Err(e) => {
                failed.get_or_insert(e);
                // The connection or the disk: another file wouldn't do better.
                if got.is_empty() {
                    break;
                }
            }
        }
    }
    let pick = mod_archive::best(&read.iter().collect::<Vec<_>>());
    let result = match pick.map(|i| (&got[i], &read[i])) {
        None => Err(failed.unwrap_or_else(|| AppError::msg("Its download couldn't be read"))),
        Some((_, Err(PlanError::NotForThisBuild))) => Err(AppError::msg(format!("It has no version for {} yet", builds.first().map(|b| b.1.as_str()).unwrap_or("this build")))),
        Some((_, Err(PlanError::Nothing))) => Ok(none(r.tag.clone())),
        Some((g, Ok(Download::Program { base, open }))) => {
            super::progress(&app, &key, "extract", 0, 0, None);
            keep_program(&app, &m, g, base, open.as_deref(), &r.tag)
        }
        Some((g, Ok(Download::Files { steps, vise: needs }))) => {
            let beside = steps.iter().any(|s| s.beside_game);
            let runner = if beside { runner_dir(&app, &builds) } else { None };
            if beside && runner.is_none() && steps.iter().all(|s| s.beside_game) {
                Err(AppError::msg("Stellar can't find this build's game program so start the build once and try again"))
            } else if *needs && !has_vise(runner.as_deref()) && vise != Some(true) {
                // Asks first. The download stays, so saying yes doesn't fetch it again.
                super::progress(&app, &key, "done", 0, 0, None);
                return Ok(PwInstall { version: r.tag.clone(), kind: "vise", build: builds.first().map(|b| b.1.clone()) });
            } else {
                let ready = if *needs && !has_vise(runner.as_deref()) { add_vise(&app, &d, &builds, &key).await.map(|_| ()) } else { Ok(()) };
                super::progress(&app, &key, "extract", 0, 0, None);
                let put = ready.and_then(|_| place(&load_state(&app), &m, &d, runner.as_deref(), g, steps, *needs, &r.tag));
                let key = mod_key(&format!("pw:{}", m.id), &d);
                let old_app = app_dir(&app, &m.id);
                update_state(&app, |s| match put {
                    Ok(rec) => {
                        s.mod_versions.insert(key, rec);
                        // Its own launcher from before isn't needed beside it.
                        if s.mod_versions.remove(&format!("pw:{}|{APP}", m.id)).is_some() {
                            let _ = std::fs::remove_dir_all(&old_app);
                        }
                        Ok(PwInstall { version: r.tag.clone(), kind: "mod", build: builds.first().map(|b| b.1.clone()) })
                    }
                    Err(e) => {
                        s.mod_versions.retain(|k, v| *k != key || present(v, &d));
                        Err(e)
                    }
                })?
            }
        }
    };
    let result = result.map_err(in_words);
    for g in &got {
        let _ = std::fs::remove_file(&g.file);
    }
    match &result {
        Ok(_) => super::progress(&app, &key, "done", 0, 0, None),
        Err(e) => super::progress(&app, &key, "error", 0, 0, Some(e.0.clone())),
    }
    result
}

/// The release Install takes: the newest stable one with files, or the newest test version if there's nothing else.
fn newest(all: &[super::Release]) -> Option<&super::Release> {
    let has = |r: &&super::Release| !r.assets.is_empty();
    all.iter().filter(has).find(|r| !r.prerelease && !looks_pre(&r.tag)).or_else(|| all.iter().find(has))
}

fn newest_vise(all: &[super::Release]) -> Option<(&super::Release, &super::ReleaseAsset)> {
    let wanted = |a: &&super::ReleaseAsset| {
        let l = a.name.to_lowercase();
        l.starts_with("vise-runner-bundle") && l.ends_with("windows-x64.zip")
    };
    all.iter().filter(|r| !r.prerelease).find_map(|r| r.assets.iter().find(wanted).map(|a| (r, a)))
}

/// The newest version of each installed mod, from its creator's releases: Portwatch's own list can be days behind.
#[tauri::command]
pub async fn gta_portwatch_latest(app: AppHandle, force: bool) -> AppResult<std::collections::BTreeMap<String, String>> {
    let ids: std::collections::BTreeSet<String> = load_state(&app).mod_versions.keys().filter_map(|k| Some(k.strip_prefix("pw:")?.split_once('|')?.0.to_string())).collect();
    if ids.is_empty() {
        return Ok(Default::default());
    }
    let list = fetch(&app, false).await?;
    let jobs: Vec<_> = ids
        .into_iter()
        .filter_map(|id| {
            let repo = if id == VISE_ID { VISE_REPO.to_string() } else { list.iter().find(|m| m.id == id)?.github.clone()? };
            let app = app.clone();
            Some(tauri::async_runtime::spawn(async move {
                // One that can't be reached just has no news; the others still do.
                let all = releases(&app, &Source { host: "github".into(), base: None, repo }, force).await.ok()?;
                let tag = if id == VISE_ID { newest_vise(&all)?.0.tag.clone() } else { newest(&all)?.tag.clone() };
                Some((id, tag))
            }))
        })
        .collect();
    let mut out = std::collections::BTreeMap::new();
    for job in jobs {
        if let Ok(Some((id, tag))) = job.await {
            out.insert(id, tag);
        }
    }
    Ok(out)
}

static INSTALLING: once_cell::sync::Lazy<std::sync::Mutex<std::collections::HashSet<String>>> = once_cell::sync::Lazy::new(Default::default);

/// A downloaded release file, already checked against its checksum.
struct Got {
    file: PathBuf,
    name: String,
    url: String,
}

/// Downloads one file of a release and checks it; nothing without a published checksum is used.
async fn fetch_asset(app: &AppHandle, key: &str, m: &PwMod, r: &super::Release, a: &super::ReleaseAsset) -> AppResult<Got> {
    if a.size > MAX_BYTES {
        return Err(AppError::msg("Its download is far bigger than a mod should be"));
    }
    let digest = match &a.digest {
        Some(d) => d.clone(),
        None => sidecar_digest(app, r, &a.name).await.ok_or_else(|| AppError::msg("Its download has no published checksum so Stellar won't install it"))?,
    };
    let tmp_dir = app.path().app_cache_dir().map_err(|e| AppError::msg(e.to_string()))?.join("mod-downloads");
    std::fs::create_dir_all(&tmp_dir)?;
    super::check_space(&m.name, a.size, a.name.to_lowercase().ends_with(".zip"), &tmp_dir, &apps_dir(app))?;
    let file = tmp_dir.join(format!("{}-{}", m.id.replace(['/', '\\', ':'], "_"), a.name.replace(['/', '\\', ':'], "_")));
    let cancel = AtomicBool::new(false);
    let sum = match download(app, key, &a.url, &file, a.size, &cancel).await {
        Ok(s) => s,
        Err(e) => {
            // The bar goes away with the error, not stuck part way.
            super::progress(app, key, "error", 0, 0, Some(e.0.clone()));
            return Err(e);
        }
    };
    if !sum.eq_ignore_ascii_case(digest.trim_start_matches("sha256:")) {
        let _ = std::fs::remove_file(&file);
        return Err(AppError::msg("The download doesn't match its published checksum so it wasn't installed"));
    }
    // Virus protection takes a bad file away, or refuses to open it, the moment it's whole.
    std::fs::File::open(&file).and_then(|mut f| std::io::Read::read(&mut f, &mut [0u8; 1])).map_err(|_| AppError::msg(BLOCKED))?;
    Ok(Got { file, name: a.name.clone(), url: a.url.clone() })
}

const BLOCKED: &str = "Windows' virus protection blocked its download so Stellar didn't install it";

/// Windows' own "contains a virus" errors, in words.
fn in_words(e: AppError) -> AppError {
    if e.0.contains("os error 225") || e.0.contains("os error 226") { AppError::msg(BLOCKED) } else { e }
}

fn is_zip(name: &str) -> bool {
    name.to_lowercase().ends_with(".zip")
}

fn open_zip(file: &Path) -> AppResult<zip::ZipArchive<std::fs::File>> {
    zip::ZipArchive::new(std::fs::File::open(file)?).map_err(|_| AppError::msg("The download isn't a zip Stellar can read"))
}

/// What a download turns out to be, from its file list.
fn look_inside(g: &Got, builds: &[(String, String)]) -> Result<Download, PlanError> {
    if !is_zip(&g.name) {
        return mod_archive::loose(&g.name);
    }
    let mut z = open_zip(&g.file).map_err(|_| PlanError::Nothing)?;
    let names: Vec<String> = (0..z.len()).filter_map(|i| z.by_index(i).ok().and_then(|e| e.name().ok().map(|n| n.to_string()))).collect();
    mod_archive::read(&names, builds)
}

/// Keeps a mod that's a program of its own in its own folder; a new version goes over the old, so its settings stay.
fn keep_program(app: &AppHandle, m: &PwMod, g: &Got, base: &str, open: Option<&str>, tag: &str) -> AppResult<PwInstall> {
    let home = app_dir(app, &m.id);
    if let Some(exe) = super::running_from(&home, &[]) {
        return Err(AppError::msg(format!("{exe} is still open so close it and try again")));
    }
    std::fs::create_dir_all(&home)?;
    if is_zip(&g.name) {
        super::extract_zip(&g.file, &home, None)?;
    } else {
        std::fs::copy(&g.file, home.join(&g.name))?;
        crate::safe::sync(&home.join(&g.name))?;
    }
    let target = open.map(|o| home.join(base).join(o)).filter(|p| p.is_file());
    if let Some(t) = &target {
        mark_downloaded(t, &g.url);
    }
    let kind = if target.is_some() { APP } else { FILES };
    let opens = target.unwrap_or_else(|| home.join(base));
    update_state(app, |st| {
        st.mod_versions.insert(
            format!("pw:{}|{APP}", m.id),
            ModVersion { version: tag.to_string(), installed_at: now_ms(), name: Some(m.name.clone()), icon: thumb(m), kind: Some(kind.into()), root: Some(home.to_string_lossy().into_owned()), open: Some(opens.to_string_lossy().into_owned()), ..Default::default() },
        );
    })?;
    Ok(PwInstall { version: tag.to_string(), kind, build: None })
}

/// Marks a program as downloaded, so Windows checks it on first start as it would from a browser.
fn mark_downloaded(file: &Path, url: &str) {
    let mut stream = file.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, format!("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={url}\r\n"));
}

/// Opens a mod's own launcher or setup, from its own folder, the way a double-click would.
#[tauri::command]
pub async fn gta_portwatch_open(app: AppHandle, id: String) -> AppResult<()> {
    let v = load_state(&app).mod_versions.get(&format!("pw:{id}|{APP}")).cloned().ok_or_else(|| AppError::msg("It isn't installed any more"))?;
    let target = PathBuf::from(v.open.unwrap_or_default());
    if !super::within(&target, &apps_dir(&app)) || !target.exists() {
        return Err(AppError::msg("Its files are gone and virus protection may have removed them so install it again"));
    }
    open_like_windows(&target)
}

#[cfg(windows)]
fn open_like_windows(target: &Path) -> AppResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let file = wide(target.as_os_str());
    let dir = wide(target.parent().unwrap_or(target).as_os_str());
    // SAFETY: both strings are NUL-terminated and live across the call.
    let code = unsafe { ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), file.as_ptr(), std::ptr::null(), dir.as_ptr(), SW_SHOWNORMAL) } as isize;
    // Above 32 it started; 5 is also what saying no to Windows' own question gives.
    match code {
        33.. => Ok(()),
        5 => Err(AppError::msg("Windows didn't let it start")),
        _ => Err(AppError::msg("Windows couldn't open it")),
    }
}

#[cfg(not(windows))]
fn open_like_windows(_target: &Path) -> AppResult<()> {
    Err(AppError::msg("Mods only run on Windows"))
}

// ------------------------------------------------------------------ beside the game: VISE and libraries

/// The folder a build's game program runs from, where loaders and VISE's folders go.
pub(super) fn runner_dir(app: &AppHandle, builds: &[(String, String)]) -> Option<PathBuf> {
    let st = load_state(app);
    let first = st.settings.default_project.clone();
    let mut ids: Vec<&String> = builds.iter().map(|b| &b.0).collect();
    ids.sort_by_key(|id| Some(*id) != first.as_ref());
    ids.into_iter().find_map(|id| {
        let i = st.installed.get(id)?;
        // A build placed beside the game: its own program says where, not the rest of the game's folder.
        if let Some(exe) = i.files.iter().map(PathBuf::from).find(|f| f.file_name().is_some_and(|n| is_runner(&n.to_string_lossy()))) {
            return exe.parent().map(Path::to_path_buf);
        }
        find_runner(Path::new(&i.dir))
    })
}

/// Looks in a build's folder for its game program: in `bin` first, then the folder itself, then one level down.
fn find_runner(install: &Path) -> Option<PathBuf> {
    let holds = |d: &Path| std::fs::read_dir(d).ok()?.flatten().any(|e| e.path().is_file() && is_runner(&e.file_name().to_string_lossy())).then(|| d.to_path_buf());
    holds(&install.join("bin")).or_else(|| holds(install)).or_else(|| {
        let mut inner: Vec<PathBuf> = std::fs::read_dir(install).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        inner.sort();
        inner.iter().find_map(|d| holds(d))
    })
}

/// Program names that run the game, as VISE's own installer knows them.
fn is_runner(name: &str) -> bool {
    const RUNNERS: [&str; 16] = ["larp", "cnf-larp", "vodka", "kestrel-next", "minixs", "justcity", "darner", "victory", "revictory", "nvictory", "foxhound", "revive", "gimzzy", "oldwolf", "aura", "bandaid"];
    const NOT: [&str; 8] = ["setup", "install", "unins", "crash", "updat", "launcher", "helper", "fixer"];
    let l = name.to_lowercase();
    l.ends_with(".exe") && RUNNERS.iter().any(|r| l.starts_with(r)) && !NOT.iter().any(|w| l.contains(w))
}

pub(super) fn has_vise(runner: Option<&Path>) -> bool {
    runner.is_some_and(|r| r.join("vise_core.dll").is_file() && r.join("xinput1_4.dll").is_file())
}

/// Adds VISE beside a build's game program, the way its own guide says to: by copying its files there.
async fn add_vise(app: &AppHandle, d: &Path, builds: &[(String, String)], key: &str) -> AppResult<String> {
    let runner = runner_dir(app, builds).ok_or_else(|| AppError::msg("Stellar can't find this build's game program so start the build once and try again"))?;
    let all = releases(app, &Source { host: "github".into(), base: None, repo: VISE_REPO.into() }, false).await?;
    let (r, a) = newest_vise(&all).ok_or_else(|| AppError::msg("VISE has no download right now"))?;
    let stand_in = PwMod { id: VISE_ID.into(), name: "VISE".into(), ..Default::default() };
    let g = fetch_asset(app, key, &stand_in, r, a).await?;
    super::progress(app, key, "extract", 0, 0, None);
    let key = mod_key(&format!("pw:{VISE_ID}"), d);
    let prev = load_state(app).mod_versions.get(&key).cloned().unwrap_or_default();
    let put = put_vise(&g, &runner, &prev, &r.tag);
    let _ = std::fs::remove_file(&g.file);
    let rec = put?;
    update_state(app, |st| {
        st.mod_versions.insert(key, rec);
    })?;
    Ok(r.tag.clone())
}

/// The loader another mod had there before VISE; VISE loads it too under this name.
const CHAINED: &str = "xinput1_4_orig.dll";

/// Whether a library is VISE's own loader, which names the core it loads.
fn is_vise_loader(file: &Path) -> bool {
    std::fs::read(file).is_ok_and(|b| b.windows(9).any(|w| w == b"vise_core") || b.windows(18).any(|w| w == b"v\0i\0s\0e\0_\0c\0o\0r\0e\0"))
}

/// Copies VISE beside the game program. Settings stay, and a loader that was there before keeps working through VISE.
fn put_vise(g: &Got, runner: &Path, prev: &ModVersion, tag: &str) -> AppResult<ModVersion> {
    const TOP: [&str; 5] = ["xinput1_4.dll", "vise_core.dll", "vicehook.dll", "vise-bundle.json", "vise.ini"];
    const THEIRS: [&str; 3] = ["vise.ini", "plugins/vise-menu-settings.json", "plugins/vise-mnk.ini"];
    let mut src = Contents::open(g)?;
    let base = src.at.keys().find_map(|n| n.strip_suffix("vise_core.dll").filter(|b| b.matches('/').count() <= 1)).ok_or_else(|| AppError::msg("VISE's download has changed so Stellar can't add it yet"))?.to_string();
    let mut files: Vec<String> = src
        .at
        .keys()
        .filter(|n| !n.ends_with('/'))
        .filter_map(|n| n.strip_prefix(&base))
        .filter(|n| TOP.contains(&n.to_lowercase().as_str()) || ["profiles/", "plugins/", "scripts/lib/"].iter().any(|d| n.starts_with(d)))
        .filter(|n| !n.split('/').any(|c| c.is_empty() || c == ".." || c.starts_with('.') || c.contains(':')))
        .map(str::to_string)
        .collect();
    files.sort();
    let mut rec = ModVersion { version: tag.to_string(), installed_at: now_ms(), name: Some("VISE".into()), kind: Some(VISE.into()), root: Some(runner.to_string_lossy().into_owned()), entries: vec!["vise_core.dll".into()], extra: prev.extra.clone(), ..Default::default() };
    let loader = runner.join("xinput1_4.dll");
    let chained = runner.join(CHAINED);
    if loader.is_file() && !is_vise_loader(&loader) && !chained.exists() {
        std::fs::copy(&loader, &chained)?;
        crate::safe::sync(&chained)?;
        rec.extra = vec![chained.to_string_lossy().into_owned()];
    }
    for f in &files {
        let to = runner.join(f);
        if THEIRS.contains(&f.as_str()) && to.exists() {
            continue;
        }
        src.copy(&format!("{base}{f}"), &to, is_shared(f)).map_err(|e| AppError::msg(format!("Couldn't add VISE so close the game and try again ({})", e.0)))?;
        rec.files.push(f.clone());
    }
    Ok(rec)
}

/// Takes VISE away again and puts back the loader it stood in for.
fn take_vise(st: &super::HubState, key: &str, v: &ModVersion, d: &Path) -> std::io::Result<()> {
    let mut gone = v.clone();
    gone.extra.clear();
    take_away(st, key, &gone, d)?;
    if let Some(before) = v.extra.first().map(PathBuf::from).filter(|p| p.is_file()) {
        std::fs::rename(&before, before.with_file_name("xinput1_4.dll"))?;
    }
    Ok(())
}

/// What an update of a build must carry over for mods beside its game program, relative to its folder.
pub(crate) fn kept_beside(st: &super::HubState, install: &Path) -> Vec<String> {
    let root = super::norm(install);
    let mut out: Vec<String> = vec![];
    for v in st.mod_versions.values() {
        let Some(r) = v.root.as_ref().map(PathBuf::from).filter(|r| v.kind.as_deref() != Some(APP) && super::within(r, install)) else { continue };
        let front = super::norm(&r)[root.len()..].trim_start_matches('\\').replace('\\', "/");
        let at = |f: &str| if front.is_empty() { f.to_string() } else { format!("{front}/{f}") };
        out.extend(v.files.iter().map(|f| at(f)));
        out.push(at(OFF));
        if v.kind.as_deref() == Some(VISE) {
            // What VISE and its mods write themselves: their settings and saved data.
            out.extend(["vise.ini", "ViceHook.ini", "scripts/.data", CHAINED].map(at));
        }
    }
    out.sort();
    out.dedup();
    out
}

// ------------------------------------------------------------------ the folders a mod's files are in

/// Where mods beside the game are set aside while they're off.
const OFF: &str = "stellar-off";

/// The folder a mod's files are in, and where they go while it's off.
fn homes(v: &ModVersion, d: &Path) -> (PathBuf, PathBuf) {
    match &v.root {
        Some(r) => (PathBuf::from(r), PathBuf::from(r).join(OFF)),
        None => (d.to_path_buf(), disabled_dir(d)),
    }
}

fn is_shared(path: &str) -> bool {
    mod_archive::SHARED.contains(&path.rsplit('/').next().unwrap_or(path).to_lowercase().as_str())
}

/// When a program or library was built, from its own header; 0 when it has none.
fn built_at(file: &Path) -> u32 {
    use std::io::{Read, Seek, SeekFrom};
    let read = || -> std::io::Result<u32> {
        let mut f = std::fs::File::open(file)?;
        let mut b = [0u8; 4];
        f.seek(SeekFrom::Start(0x3c))?;
        f.read_exact(&mut b)?;
        f.seek(SeekFrom::Start(u32::from_le_bytes(b) as u64 + 8))?;
        f.read_exact(&mut b)?;
        Ok(u32::from_le_bytes(b))
    };
    read().unwrap_or(0)
}

/// The builds whose mods folder this is, as id and name.
pub(crate) async fn folder_builds(app: &AppHandle, d: &std::path::Path) -> Vec<(String, String)> {
    let (cat, _) = super::catalog(app).await;
    let ids = mod_dirs(app).await.into_iter().find(|(x, _)| super::norm(x) == super::norm(d)).map(|(_, ids)| ids).unwrap_or_default();
    ids.into_iter().map(|id| {
        let name = cat.projects.iter().find(|p| p.id == id).map(|p| p.name.clone()).unwrap_or_else(|| id.clone());
        (id, name)
    }).collect()
}

/// The checksum in a `<file>.sha256` published beside the file, when there's one.
async fn sidecar_digest(app: &AppHandle, r: &super::Release, name: &str) -> Option<String> {
    let want = format!("{}.sha256", name.to_lowercase());
    let side = r.assets.iter().find(|a| a.name.to_lowercase() == want)?;
    let http = app.state::<AppState>().http.clone();
    let text = http.get(&side.url).timeout(Duration::from_secs(15)).send().await.ok()?.text().await.ok()?;
    static HEX: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"(?i)\b[0-9a-f]{64}\b").unwrap());
    HEX.find(&text).map(|m| m.as_str().to_lowercase())
}

/// Puts a mod's files in place: the mods folder, or beside the game program for loaders and VISE's folders.
#[allow(clippy::too_many_arguments)]
fn place(st: &super::HubState, m: &PwMod, d: &Path, runner: Option<&Path>, g: &Got, steps: &[mod_archive::Step], vise: bool, tag: &str) -> AppResult<ModVersion> {
    let key = mod_key(&format!("pw:{}", m.id), d);
    let prev = st.mod_versions.get(&key).cloned().unwrap_or_default();
    let beside = steps.iter().all(|s| s.beside_game);
    let mut rec = ModVersion { version: tag.to_string(), installed_at: now_ms(), name: Some(m.name.clone()), icon: thumb(m), ..Default::default() };
    rec.root = runner.filter(|_| beside).map(|r| r.to_string_lossy().into_owned());
    let (on, off) = homes(&rec, d);
    let mut src = Contents::open(g)?;
    let wanted: Vec<&mod_archive::Step> = steps.iter().filter(|s| s.beside_game == beside).collect();
    if src.size(&wanted) > 8 * MAX_BYTES {
        return Err(AppError::msg("It unpacks far bigger than a mod should be"));
    }

    // A file of the same name: this mod's own is replaced, VISE's is kept, another mod's is left alone.
    let mut aside = vec![];
    let mut mine = vec![];
    for s in wanted {
        let there = [&on, &off].into_iter().map(|b| b.join(&s.to)).find(|p| p.is_file());
        if let Some(there) = there.filter(|_| !is_shared(&s.to) && !lists(&prev, &s.to)) {
            match st.mod_versions.iter().find(|(k, v)| **k != key && same_home(v, k, &rec, &key) && lists(v, &s.to)) {
                Some((_, v)) if v.kind.as_deref() == Some(VISE) => continue,
                Some((_, v)) => return Err(AppError::msg(format!("{} from {} has the same file so remove that mod first", s.to.rsplit('/').next().unwrap_or(&s.to), v.name.as_deref().unwrap_or("another mod")))),
                None if vise && s.to.starts_with("scripts/lib/") => continue,
                None => aside.push((there, s.to.clone())),
            }
        }
        mine.push(s);
    }
    let was_off = !prev.entries.is_empty() && { let (pon, poff) = homes(&prev, d); prev.entries.iter().all(|e| poff.join(e).exists() && !pon.join(e).exists()) };
    // The last version goes first, so nothing it had and this one hasn't is left behind. It's back if this one fails.
    let before = Before::keep(&prev, d)?;
    take_away(st, &key, &prev, d).map_err(|e| AppError::msg(format!("Couldn't take the old version away so close anything using it and try again ({e})")))?;
    // One that was put there by hand is kept to the side, not lost.
    rec.aside = prev.aside.clone();
    for (from, rel) in aside {
        if from.is_file() {
            super::move_path(&from, &replaced_dir(&on).join(&rel))?;
            rec.aside.push(rel);
        }
    }

    // What's new at the top is this mod's own and turns on and off with it; files in another mod's folder stay.
    let mut units: Vec<String> = mine.iter().filter(|s| !is_shared(&s.to)).map(|s| mod_archive::unit(&s.to)).collect();
    units.sort();
    units.dedup();
    rec.entries = units.into_iter().filter(|u| !on.join(u).exists() && !off.join(u).exists()).collect();
    if rec.entries.is_empty() {
        rec.entries = mine.iter().filter(|s| !is_shared(&s.to)).map(|s| s.to.clone()).collect();
    }
    let covered = |to: &str, entries: &[String]| entries.iter().any(|e| to == e || to.starts_with(&format!("{e}/")));
    let put = (|| -> AppResult<()> {
        std::fs::create_dir_all(&on)?;
        for s in &mine {
            let base = if was_off && covered(&s.to, &rec.entries) { &off } else { &on };
            src.copy(&s.from, &base.join(&s.to), is_shared(&s.to))?;
            rec.files.push(s.to.clone());
        }
        // A library the mod needs beside the game program; one that's there already serves it too.
        for s in steps.iter().filter(|s| s.beside_game && !beside) {
            let Some(r) = runner else { continue };
            let out = r.join(&s.to);
            if !out.exists() {
                rec.extra.push(out.to_string_lossy().into_owned());
            }
            src.copy(&s.from, &out, true)?;
        }
        Ok(())
    })();
    if let Err(e) = put {
        // Half a mod is worse than none.
        let _ = take_away(st, &key, &rec, d);
        before.restore();
        if prev.files.is_empty() && prev.entries.is_empty() {
            put_back(&rec, d);
        }
        return Err(e);
    }
    before.give_settings();
    Ok(rec)
}

/// A mod as it was before an update: put back when the update fails, and its settings kept when it works out.
struct Before {
    copy: PathBuf,
    /// Where each folder's files came from.
    homes: [PathBuf; 2],
}

impl Before {
    fn keep(v: &ModVersion, d: &Path) -> AppResult<Before> {
        let (on, off) = homes(v, d);
        let copy = on.with_file_name(format!("{}-updating", on.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
        let _ = std::fs::remove_dir_all(&copy);
        let b = Before { copy, homes: [on, off] };
        let listed: std::collections::BTreeSet<&String> = v.entries.iter().chain(&v.files).chain(&v.file).collect();
        for (i, home) in b.homes.iter().enumerate() {
            for e in &listed {
                let from = home.join(e);
                if from.exists() {
                    super::copy_tree(&from, &b.copy.join(i.to_string()).join(e))?;
                }
            }
        }
        Ok(b)
    }

    fn restore(&self) {
        for (i, home) in self.homes.iter().enumerate() {
            let from = self.copy.join(i.to_string());
            if from.is_dir() {
                let _ = super::copy_tree(&from, home);
            }
        }
    }

    /// Puts the player's settings back over the new version's defaults, and anything the mod had saved itself.
    fn give_settings(&self) {
        for (i, home) in self.homes.iter().enumerate() {
            let from = self.copy.join(i.to_string());
            for f in super::saves::files_of(&from) {
                let Ok(rel) = f.strip_prefix(&from) else { continue };
                // The new version may be on while the old one was off, or the other way round.
                let there = [home, &self.homes[1 - i]].into_iter().map(|h| h.join(rel)).find(|p| p.is_file());
                let name = rel.to_string_lossy().to_lowercase();
                let settings = [".ini", ".cfg", ".toml"].iter().any(|e| name.ends_with(e)) || (name.ends_with(".json") && ["setting", "config", "option"].iter().any(|w| name.contains(w)));
                let wrote_itself = there.is_none() && !is_program(&name);
                if settings || wrote_itself {
                    let to = there.unwrap_or_else(|| home.join(rel));
                    let _ = to.parent().map(std::fs::create_dir_all);
                    let _ = std::fs::copy(&f, to);
                }
            }
        }
    }
}

impl Drop for Before {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.copy);
    }
}

/// Files a mod ships rather than saves: one a new version no longer has shouldn't come back.
fn is_program(name: &str) -> bool {
    [".asi", ".dll", ".exe", ".lua", ".luau", ".js", ".cmd", ".bat", ".ps1", ".md", ".txt", ".pdb", ".png", ".jpg", ".dds", ".ttf", ".otf"].iter().any(|e| name.ends_with(e))
}

/// A download being copied from: a zip, or the one file itself.
struct Contents {
    zip: Option<zip::ZipArchive<std::fs::File>>,
    file: PathBuf,
    /// Where each file is in the zip, by its name with `/` (zips made on Windows use `\`).
    at: std::collections::HashMap<String, usize>,
}

impl Contents {
    fn open(g: &Got) -> AppResult<Self> {
        let mut at = std::collections::HashMap::new();
        let mut zip = None;
        if is_zip(&g.name) {
            let mut z = open_zip(&g.file)?;
            for i in 0..z.len() {
                if let Some(n) = z.by_index(i).ok().and_then(|e| e.name().ok().map(|n| n.replace('\\', "/"))) {
                    at.insert(n, i);
                }
            }
            zip = Some(z);
        }
        Ok(Self { zip, file: g.file.clone(), at })
    }

    fn size(&mut self, steps: &[&mod_archive::Step]) -> u64 {
        let Some(z) = self.zip.as_mut() else { return 0 };
        steps.iter().filter_map(|s| self.at.get(&s.from)).filter_map(|&i| z.by_index(i).ok().map(|e| e.size())).sum()
    }

    /// Copies one file out; a shared library already there only gives way to a newer one, and stays if it's in use.
    fn copy(&mut self, from: &str, to: &Path, shared: bool) -> AppResult<()> {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let keep = shared && to.is_file();
        let out = if keep { to.with_extension("new") } else { to.to_path_buf() };
        match self.zip.as_mut() {
            Some(z) => {
                let i = *self.at.get(from).ok_or_else(|| AppError::msg("The download is damaged"))?;
                let mut e = z.by_index(i).map_err(|_| AppError::msg("The download is damaged"))?;
                let mut w = std::fs::File::create(&out)?;
                std::io::copy(&mut e, &mut w).map_err(|_| AppError::msg("The download is damaged"))?;
                w.sync_all()?;
            }
            None => {
                std::fs::copy(&self.file, &out)?;
                crate::safe::sync(&out)?;
            }
        }
        if keep && (built_at(&out) <= built_at(to) || std::fs::rename(&out, to).is_err()) {
            let _ = std::fs::remove_file(&out);
        }
        Ok(())
    }
}

/// Whether a mod's record has this file, listed itself or in one of its folders.
fn lists(v: &ModVersion, to: &str) -> bool {
    let l = to.to_lowercase();
    let old = v.file.iter().filter(|_| v.entries.is_empty());
    v.files.iter().chain(&v.entries).chain(old).any(|f| {
        let f = f.to_lowercase();
        l == f || l.starts_with(&format!("{f}/"))
    })
}

/// Whether two mods' files are in the same folder: the same mods folder, or beside the same game program.
fn same_home(a: &ModVersion, a_key: &str, b: &ModVersion, b_key: &str) -> bool {
    match (&a.root, &b.root) {
        (Some(x), Some(y)) => super::norm(Path::new(x)) == super::norm(Path::new(y)),
        (None, None) => a_key.split_once('|').map(|x| x.1) == b_key.split_once('|').map(|x| x.1),
        _ => false,
    }
}

/// Whether any of a mod's files are still there, on or off.
fn present(v: &ModVersion, d: &Path) -> bool {
    let (on, off) = homes(v, d);
    v.entries.iter().chain(v.file.iter()).any(|e| on.join(e).exists() || off.join(e).exists())
}

/// Whether another mod has files in this folder too, so it's never moved or deleted whole.
fn shared_folder(others: &[&ModVersion], folder: &str) -> bool {
    let inside = format!("{}/", folder.to_lowercase());
    others.iter().any(|o| o.files.iter().chain(&o.entries).any(|f| f.to_lowercase().starts_with(&inside)))
}

/// The other mods with files in the same folder as this one.
fn neighbours<'a>(st: &'a super::HubState, key: &str, v: &ModVersion) -> Vec<&'a ModVersion> {
    st.mod_versions.iter().filter(|(k, o)| *k != key && same_home(o, k, v, key)).map(|(_, o)| o).collect()
}

/// Where files a mod stands in for are kept, such as a build's own library of the same name.
fn replaced_dir(on: &Path) -> PathBuf {
    on.with_file_name(format!("{}-replaced", on.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
}

/// Puts back what a mod stood in for, once its own files are gone from there.
fn put_back(v: &ModVersion, d: &Path) {
    let (on, _) = homes(v, d);
    for rel in &v.aside {
        let (kept, there) = (replaced_dir(&on).join(rel), on.join(rel));
        if kept.is_file() && !there.exists() {
            let _ = move_path(&kept, &there);
        }
    }
}

/// Removes folders left empty on the way up to `top`.
fn drop_empty(mut dir: Option<&Path>, top: &Path) {
    while let Some(d) = dir.filter(|d| *d != top && d.starts_with(top)) {
        if std::fs::remove_dir(d).is_err() {
            return;
        }
        dir = d.parent();
    }
}

/// Moves all of a mod's own files in or out of where they load from.
fn switch(st: &super::HubState, key: &str, v: &ModVersion, d: &Path, enable: bool) -> std::io::Result<()> {
    let (on, off) = homes(v, d);
    let others = neighbours(st, key, v);
    if enable {
        for rel in &v.aside {
            let (there, kept) = (on.join(rel), replaced_dir(&on).join(rel));
            if there.is_file() && off.join(rel).exists() && !kept.exists() {
                move_path(&there, &kept)?;
            }
        }
    }
    let entries: Vec<String> = if v.entries.is_empty() { v.file.clone().into_iter().collect() } else { v.entries.clone() };
    std::fs::create_dir_all(if enable { &on } else { &off })?;
    for e in &entries {
        let (base, dest) = if enable { (&off, &on) } else { (&on, &off) };
        // A folder other mods use as well: only this one's files in it.
        let split = shared_folder(&others, e);
        let each: Vec<&String> = if split { v.files.iter().filter(|f| f.starts_with(&format!("{e}/"))).collect() } else { vec![e] };
        for x in each {
            let (from, to) = (base.join(x), dest.join(x));
            if from.exists() && !to.exists() {
                move_path(&from, &to)?;
                drop_empty(from.parent().filter(|_| split), base);
            }
        }
    }
    if !enable {
        put_back(v, d);
    }
    Ok(())
}

/// Takes a mod's files away: its own entries whole, its files elsewhere, but nothing another mod still uses.
fn take_away(st: &super::HubState, key: &str, v: &ModVersion, d: &Path) -> std::io::Result<()> {
    // Only plain names inside the folder, whatever a record says.
    let plain = |x: &str| !x.is_empty() && !x.replace('\\', "/").split('/').any(|c| c.is_empty() || c == "." || c == ".." || c.contains(':'));
    let (on, off) = homes(v, d);
    let others = neighbours(st, key, v);
    let entries: Vec<String> = if v.entries.is_empty() { v.file.clone().into_iter().collect() } else { v.entries.clone() };
    let mut first_err = None;
    let mut note = |r: std::io::Result<()>| {
        if let Err(e) = r {
            first_err.get_or_insert(e);
        }
    };
    for base in [on, off] {
        for e in entries.iter().filter(|e| plain(e)) {
            let p = base.join(e);
            if p.is_dir() && !shared_folder(&others, e) {
                note(std::fs::remove_dir_all(&p));
            } else if p.is_file() && !others.iter().any(|o| lists(o, e)) {
                note(std::fs::remove_file(&p));
            }
        }
        for f in v.files.iter().filter(|f| plain(f)) {
            let p = base.join(f);
            if p.is_file() && !others.iter().any(|o| o.files.iter().any(|x| x.eq_ignore_ascii_case(f))) {
                note(std::fs::remove_file(&p));
                drop_empty(p.parent(), &base);
            }
        }
    }
    for x in v.extra.iter().filter(|x| !st.mod_versions.iter().any(|(k, o)| k != key && o.extra.contains(x))) {
        if Path::new(x).is_file() {
            note(std::fs::remove_file(x));
        }
    }
    first_err.map_or(Ok(()), Err)
}

/// Which Portwatch mods Stellar installed in which mods folder, whether they're on, and still there.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PwInstalled {
    pub id: String,
    /// Its name and icon as installed (or as the catalogue has them now), for the installed list.
    pub name: Option<String>,
    pub icon: Option<String>,
    pub dir: String,
    /// "mod" (files that turn on and off), "app" (opened), "files" (its folder is opened) or "vise" (the loader).
    pub kind: String,
    pub entries: Vec<String>,
    pub bytes: u64,
    pub version: String,
    pub present: bool,
    pub enabled: bool,
}

#[tauri::command]
pub async fn gta_portwatch_installed(app: AppHandle) -> AppResult<Vec<PwInstalled>> {
    let st = load_state(&app);
    let dirs = mod_dirs(&app).await;
    let listed: Vec<PwMod> = CACHE.lock().unwrap().as_ref().map(|(_, l)| l.clone()).unwrap_or_default();
    let mut out = vec![];
    for (k, v) in &st.mod_versions {
        let Some((id, home)) = k.strip_prefix("pw:").and_then(|r| r.split_once('|')) else { continue };
        let kind = v.kind.as_deref().unwrap_or("mod");
        let program = home == APP;
        let entries: Vec<String> = if v.entries.is_empty() { v.file.clone().into_iter().collect() } else { v.entries.clone() };
        if entries.is_empty() && !program {
            continue;
        }
        // The catalogue's name and icon when it's at hand, else what was kept at install.
        let now = listed.iter().find(|m| m.id == id);
        // A program isn't in any one mods folder, so it's listed with each build's mods.
        for (d, _) in dirs.iter().filter(|(d, _)| program || &mod_key(&format!("pw:{id}"), d) == k) {
            let (on, off) = homes(v, d);
            let (present, enabled, bytes) = if program {
                (v.open.as_deref().is_some_and(|o| Path::new(o).exists()), true, super::dir_size(&on))
            } else {
                let size = |e: &String| [&on, &off].into_iter().map(|b| super::dir_size(&b.join(e))).sum::<u64>();
                (entries.iter().any(|e| on.join(e).exists() || off.join(e).exists()), entries.iter().all(|e| on.join(e).exists()), entries.iter().map(size).sum())
            };
            out.push(PwInstalled {
                id: id.to_string(),
                name: now.map(|m| m.name.clone()).or_else(|| v.name.clone()),
                icon: now.and_then(thumb).or_else(|| v.icon.clone()),
                dir: d.to_string_lossy().into_owned(),
                kind: kind.to_string(),
                entries: if v.root.is_some() { vec![] } else { entries.clone() },
                bytes,
                version: v.version.clone(),
                present,
                enabled,
            });
        }
    }
    Ok(out)
}

/// Turns a Portwatch mod on or off: all of what it put in its folder moves together.
#[tauri::command]
pub async fn gta_portwatch_toggle(app: AppHandle, id: String, dir: String, enable: bool) -> AppResult<()> {
    let d = known_mod_dir(&app, &dir).await?;
    let (st, key) = (load_state(&app), mod_key(&format!("pw:{id}"), &d));
    let v = st.mod_versions.get(&key).ok_or_else(|| AppError::msg("Stellar didn't install that mod here"))?;
    switch(&st, &key, v, &d, enable)?;
    // Switched by hand: from now on the player looks after it.
    if id == super::multiplayer::FASTER && st.online_only {
        update_state(&app, |s| s.online_only = false)?;
    }
    Ok(())
}

/// The newest version of a market mod and the version in this folder, when both are known.
pub(super) async fn behind(app: &AppHandle, market: &str, id: &str, d: &Path) -> Option<bool> {
    let have = load_state(app).mod_versions.get(&mod_key(&format!("pw:{id}"), d))?.version.clone();
    let repo = fetch(app, false).await.ok()?.into_iter().find(|m| m.id == market)?.github?;
    let all = releases(app, &Source { host: "github".into(), base: None, repo }, false).await.ok()?;
    Some(newest(&all)?.tag != have)
}

/// Puts just the files `wanted` picks from a mod's download into a mods folder, kept under an id of their own.
pub(super) async fn add_part(app: &AppHandle, market: &str, id: &str, d: &Path, wanted: fn(&str) -> bool) -> AppResult<()> {
    let gone = || AppError::msg("It has no download for Stellar right now");
    let m = fetch(app, false).await?.into_iter().find(|m| m.id == market).ok_or_else(gone)?;
    let key = format!("mod:pw:{market}");
    if !INSTALLING.lock().unwrap().insert(key.clone()) {
        return Err(AppError::msg("It's already installing"));
    }
    let result = part_of(app, &m, &key, id, d, wanted).await.map_err(in_words);
    INSTALLING.lock().unwrap().remove(&key);
    match &result {
        Ok(_) => super::progress(app, &key, "done", 0, 0, None),
        Err(e) => super::progress(app, &key, "error", 0, 0, Some(e.0.clone())),
    }
    result
}

async fn part_of(app: &AppHandle, m: &PwMod, key: &str, id: &str, d: &Path, wanted: fn(&str) -> bool) -> AppResult<()> {
    let gone = || AppError::msg("It has no download for Stellar right now");
    let repo = m.github.clone().ok_or_else(gone)?;
    let all = releases(app, &Source { host: "github".into(), base: None, repo }, true).await?;
    let r = newest(&all).ok_or_else(gone)?;
    let names: Vec<&str> = r.assets.iter().map(|a| a.name.as_str()).collect();
    let name = mod_archive::rank(&names, &m.name, &folder_builds(app, d).await).into_iter().find(|n| is_zip(n)).ok_or_else(gone)?;
    let g = fetch_asset(app, key, m, r, r.assets.iter().find(|a| a.name == name).ok_or_else(gone)?).await?;
    super::progress(app, key, "extract", 0, 0, None);
    let own = PwMod { id: id.into(), ..m.clone() };
    let put = part_steps(&g, wanted).and_then(|steps| if steps.is_empty() { Err(gone()) } else { place(&load_state(app), &own, d, None, &g, &steps, false, &r.tag) });
    let _ = std::fs::remove_file(&g.file);
    let rec = put?;
    update_state(app, |s| s.mod_versions.insert(mod_key(&format!("pw:{id}"), d), rec)).map(|_| ())
}

fn part_steps(g: &Got, wanted: fn(&str) -> bool) -> AppResult<Vec<mod_archive::Step>> {
    let src = Contents::open(g)?;
    Ok(src.at.keys().filter(|n| wanted(n)).map(|n| mod_archive::Step { from: n.clone(), to: n.rsplit('/').next().unwrap_or(n).to_string(), beside_game: false }).collect())
}

/// Whether a market mod is in this mods folder, on or off.
pub(super) fn here(st: &super::HubState, id: &str, d: &Path) -> bool {
    st.mod_versions.get(&mod_key(&format!("pw:{id}"), d)).is_some_and(|v| present(v, d))
}

/// Turns a market mod on or off for Stellar itself.
pub(super) fn turn(app: &AppHandle, id: &str, d: &Path, enable: bool) -> AppResult<()> {
    let (st, key) = (load_state(app), mod_key(&format!("pw:{id}"), d));
    match st.mod_versions.get(&key) {
        Some(v) => Ok(switch(&st, &key, v, d, enable)?),
        None if enable => Err(AppError::msg("It isn't installed for this build yet")),
        None => Ok(()),
    }
}

/// Removes a Portwatch mod Stellar installed: every file it brought, or its program's folder.
#[tauri::command]
pub async fn gta_portwatch_remove(app: AppHandle, id: String, dir: String) -> AppResult<()> {
    let d = known_mod_dir(&app, &dir).await?;
    let st = load_state(&app);
    let app_key = format!("pw:{id}|{APP}");
    if !plain_id(&id) {
        return Err(AppError::msg("Invalid mod"));
    }
    if st.mod_versions.contains_key(&app_key) {
        let home = app_dir(&app, &id);
        if let Some(exe) = super::running_from(&home, &[]) {
            return Err(AppError::msg(format!("{exe} is still open so close it and try again")));
        }
        if home.exists() {
            std::fs::remove_dir_all(&home).map_err(|e| AppError::msg(format!("Couldn't remove all of it so close anything using it and try again ({e})")))?;
        }
        return update_state(&app, |s| {
            s.mod_versions.remove(&app_key);
        });
    }
    let key = mod_key(&format!("pw:{id}"), &d);
    let Some(v) = st.mod_versions.get(&key).cloned() else { return Ok(()) };
    let gone = if v.kind.as_deref() == Some(VISE) { take_vise(&st, &key, &v, &d) } else { take_away(&st, &key, &v, &d) };
    // Part of it still there (a file held open): the record stays, so removing it again works.
    gone.map_err(|e| AppError::msg(format!("Couldn't remove all of it so close anything using it and try again ({e})")))?;
    put_back(&v, &d);
    update_state(&app, |s| {
        s.mod_versions.remove(&key);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_version_is_the_one_install_takes() {
        let r = |tag: &str, pre: bool, files: usize| super::super::Release {
            tag: tag.into(), name: tag.into(), published: None, prerelease: pre, notes: String::new(), url: String::new(),
            assets: (0..files).map(|i| super::super::ReleaseAsset { name: format!("{i}.zip"), url: String::new(), size: 1, digest: None }).collect(),
        };
        let tag = |all: &[super::super::Release]| newest(all).map(|r| r.tag.clone());
        assert_eq!(tag(&[r("v2.0-rc1", false, 1), r("v1.9", false, 0), r("v1.8", false, 2), r("v1.7", false, 1)]).as_deref(), Some("v1.8"));
        assert_eq!(tag(&[r("v0.3-beta", true, 1), r("v0.2-beta", true, 1)]).as_deref(), Some("v0.3-beta"));
        assert_eq!(tag(&[r("v1", false, 0)]), None);
    }

    #[test]
    fn test_releases_are_not_stable() {
        for v in ["v0.3.3-rc1", "v0.3.3-rc.1", "2.0.0-beta.3", "1.0 preview", "v1.1-pre"] {
            assert!(looks_pre(v), "{v}");
        }
        for v in ["v0.3.2", "1.0.0", "v4.1.0", "release-2", "v2-precise"] {
            assert!(!looks_pre(v), "{v}");
        }
    }

    #[test]
    fn launchers_and_hidden_ones_are_left_out() {
        let feed: Feed = serde_json::from_str(
            r#"{"mods":[
                {"id":"a","name":"A","repo":"x/a","forge":"github","category":"menus","status":"listed","likes":3,
                 "works":[{"build":"cnf","name":"LarpCity","yes":9,"n":10}],"releases":[{"version":"v1","channel":"release"}]},
                {"id":"b","name":"B","repo":"x/b","forge":"github","category":"launchers","status":"listed"},
                {"id":"c","name":"C","repo":"x/c","forge":"gitlab","category":"fun","status":"listed"},
                {"id":"d","name":"D","repo":"x/d","category":"fun","status":"pending"},
                {"id":"e","name":"E","repo":"x/e","category":"fun","hidden":true}
            ]}"#,
        )
        .unwrap();
        let list: Vec<PwMod> = feed.mods.into_iter().filter_map(tidy).collect();
        assert_eq!(list.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "c"]);
        assert_eq!(list[0].github.as_deref(), Some("x/a"));
        assert_eq!(list[0].version.as_deref(), Some("v1"));
        assert_eq!(list[0].works[0].name, "LarpCity");
        assert!(list[1].github.is_none());
    }
}

#[cfg(test)]
mod place_tests {
    use super::*;
    use crate::gta::HubState;
    use std::collections::BTreeMap;

    struct Home(PathBuf);
    impl Home {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("stellar-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(d.join("mods")).unwrap();
            std::fs::write(d.join("vodka.exe"), b"game").unwrap();
            Self(d)
        }
        fn mods(&self) -> PathBuf {
            self.0.join("mods")
        }
        fn zip(&self, name: &str, files: &[(&str, &[u8])]) -> Got {
            let file = self.0.join(format!("{name}.zip"));
            let mut z = zip::ZipWriter::new(std::fs::File::create(&file).unwrap());
            for (n, b) in files {
                z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
                std::io::Write::write_all(&mut z, b).unwrap();
            }
            z.finish().unwrap();
            Got { file, name: format!("{name}.zip"), url: String::new() }
        }
        /// Every file below the home but the zips, with its contents.
        fn files(&self) -> BTreeMap<String, Vec<u8>> {
            fn walk(d: &Path, root: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
                for e in std::fs::read_dir(d).unwrap().flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        walk(&p, root, out);
                    } else if p.extension().is_none_or(|x| x != "zip") {
                        out.insert(p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"), std::fs::read(&p).unwrap());
                    }
                }
            }
            let mut out = BTreeMap::new();
            walk(&self.0, &self.0, &mut out);
            out
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn builds() -> Vec<(String, String)> {
        vec![("vodka".into(), "VODKA".into())]
    }
    fn named(id: &str) -> PwMod {
        PwMod { id: id.into(), name: id.to_uppercase(), ..Default::default() }
    }
    /// A library with a build time in its header, so a newer one can be told from an older.
    fn library(time: u32) -> Vec<u8> {
        let mut b = vec![0u8; 0x60];
        b[0x3c] = 0x40;
        b[0x48..0x4c].copy_from_slice(&time.to_le_bytes());
        b
    }
    fn install(h: &Home, st: &mut HubState, id: &str, g: &Got) -> AppResult<()> {
        let Ok(Download::Files { steps, vise }) = look_inside(g, &builds()) else { panic!("not files") };
        let rec = place(st, &named(id), &h.mods(), Some(&h.0), g, &steps, vise, "v1")?;
        st.mod_versions.insert(mod_key(&format!("pw:{id}"), &h.mods()), rec);
        Ok(())
    }
    fn remove(h: &Home, st: &mut HubState, id: &str) {
        let key = mod_key(&format!("pw:{id}"), &h.mods());
        let v = st.mod_versions[&key].clone();
        take_away(st, &key, &v, &h.mods()).unwrap();
        st.mod_versions.remove(&key);
    }

    #[test]
    fn only_the_wanted_part_of_a_download_goes_in() {
        let h = Home::new("part");
        let mut st = HubState::default();
        let g = h.zip("ReVIved-0.1.173-Multiplayer-Windows", &[
            ("ReVIved-0.1.173/ReVIved-Launcher.exe", b"app"),
            ("ReVIved-0.1.173/WebView2Loader.dll", b"lib"),
            ("ReVIved-0.1.173/mods/revived-0.1.173-lan.dll", b"mod"),
        ]);
        let zip = "ReVIved-0.1.173-L4.1.22-Multiplayer-Windows.zip";
        assert_eq!(mod_archive::rank(&["SHA256SUMS.txt", "revived-server-linux-x86_64.tar.gz", zip], "ReVIvedMP", &builds()), [zip]);
        let steps = part_steps(&g, super::super::multiplayer::is_client).unwrap();
        let rec = place(&st, &named("revivedmp.here"), &h.mods(), None, &g, &steps, false, "v1").unwrap();
        let key = mod_key("pw:revivedmp.here", &h.mods());
        st.mod_versions.insert(key.clone(), rec.clone());
        assert_eq!(h.files().into_keys().collect::<Vec<_>>(), ["mods/revived-0.1.173-lan.dll", "vodka.exe"]);
        switch(&st, &key, &rec, &h.mods(), false).unwrap();
        assert!(here(&st, "revivedmp.here", &h.mods()) && !h.mods().join("revived-0.1.173-lan.dll").exists());
        // A newer version takes the old one's place and stays off until a server is joined.
        let g = h.zip("ReVIved-0.1.180-Multiplayer-Windows", &[("ReVIved-0.1.180/mods/revived-0.1.180-lan.dll", b"new")]);
        let rec = place(&st, &named("revivedmp.here"), &h.mods(), None, &g, &part_steps(&g, super::super::multiplayer::is_client).unwrap(), false, "v2").unwrap();
        assert_eq!(h.files().into_keys().collect::<Vec<_>>(), ["mods-disabled/revived-0.1.180-lan.dll", "vodka.exe"]);
        assert_eq!(rec.version, "v2");
    }

    #[test]
    fn mods_in_one_folder_never_take_each_others_files() {
        let h = Home::new("folder");
        let mut st = HubState::default();
        install(&h, &mut st, "a", &h.zip("a", &[("mods/A.asi", b"a"), ("mods/textures/a.png", b"a")])).unwrap();
        install(&h, &mut st, "b", &h.zip("b", &[("mods/B.asi", b"b"), ("mods/textures/b.png", b"b")])).unwrap();
        let key = mod_key("pw:a", &h.mods());
        let v = st.mod_versions[&key].clone();
        switch(&st, &key, &v, &h.mods(), false).unwrap();
        let f = h.files();
        assert!(f.contains_key("mods/textures/b.png") && !f.contains_key("mods/textures/a.png") && !f.contains_key("mods/A.asi"));
        switch(&st, &key, &v, &h.mods(), true).unwrap();
        assert!(h.files().contains_key("mods/textures/a.png"));
        remove(&h, &mut st, "a");
        let f = h.files();
        assert!(f.contains_key("mods/textures/b.png") && f.contains_key("mods/B.asi") && !f.contains_key("mods/textures/a.png"));
        remove(&h, &mut st, "b");
        assert!(!h.files().keys().any(|k| k.starts_with("mods/")), "{:?}", h.files().keys());
    }

    #[test]
    fn an_update_keeps_a_mods_settings_and_a_failed_one_keeps_the_mod() {
        let h = Home::new("update");
        let mut st = HubState::default();
        install(&h, &mut st, "a", &h.zip("a1", &[("mods/A/A.asi", b"v1"), ("mods/A/A.ini", b"default"), ("mods/A/old.lua", b"x"), ("mods/A/manifest.json", b"1")])).unwrap();
        std::fs::write(h.mods().join("A/A.ini"), b"mine").unwrap();
        std::fs::write(h.mods().join("A/progress.dat"), b"saved").unwrap();
        install(&h, &mut st, "a", &h.zip("a2", &[("mods/A/A.asi", b"v2"), ("mods/A/A.ini", b"default 2"), ("mods/A/manifest.json", b"2")])).unwrap();
        let f = h.files();
        let at = |k: &str| f.get(&format!("mods/A/{k}")).map(|b| b.as_slice());
        assert_eq!((at("A.asi"), at("A.ini"), at("progress.dat"), at("manifest.json"), at("old.lua")), (Some(&b"v2"[..]), Some(&b"mine"[..]), Some(&b"saved"[..]), Some(&b"2"[..]), None));
        assert!(!f.keys().any(|k| k.contains("-updating")));
        // The next one can't be put in place: a folder is where its file goes.
        std::fs::create_dir_all(h.mods().join("B.asi").join("x")).unwrap();
        assert!(install(&h, &mut st, "a", &h.zip("a3", &[("mods/A/A.asi", b"v3"), ("mods/B.asi", b"b")])).is_err());
        assert_eq!((h.files()["mods/A/A.asi"].as_slice(), h.files()["mods/A/A.ini"].as_slice()), (&b"v2"[..], &b"mine"[..]));
    }

    #[test]
    fn a_builds_own_file_comes_back_when_the_mod_goes() {
        let h = Home::new("aside");
        let mut st = HubState::default();
        std::fs::write(h.0.join("nvngx_dlss.dll"), b"the build's").unwrap();
        install(&h, &mut st, "a", &h.zip("a", &[("dxgi.dll", b"loader"), ("nvngx_dlss.dll", b"the mod's")])).unwrap();
        assert_eq!(h.files()["nvngx_dlss.dll"], b"the mod's");
        let key = mod_key("pw:a", &h.mods());
        let v = st.mod_versions[&key].clone();
        switch(&st, &key, &v, &h.mods(), false).unwrap();
        assert_eq!(h.files()["nvngx_dlss.dll"], b"the build's");
        switch(&st, &key, &v, &h.mods(), true).unwrap();
        assert_eq!(h.files()["nvngx_dlss.dll"], b"the mod's");
        remove(&h, &mut st, "a");
        put_back(&v, &h.mods());
        assert_eq!(h.files()["nvngx_dlss.dll"], b"the build's");
        let _ = std::fs::remove_dir_all(replaced_dir(&h.0));
    }

    #[test]
    fn two_mods_share_one_library() {
        let h = Home::new("shared");
        let mut st = HubState::default();
        let (old, new) = (library(10), library(20));
        install(&h, &mut st, "a", &h.zip("a", &[("mods/A.asi", b"a"), ("mods/ViceHook.dll", &old)])).unwrap();
        install(&h, &mut st, "b", &h.zip("b", &[("mods/B.asi", b"b"), ("mods/ViceHook.dll", &new)])).unwrap();
        assert_eq!(h.files()["mods/ViceHook.dll"], new, "the newer one serves both");
        install(&h, &mut st, "c", &h.zip("c", &[("mods/C.asi", b"c"), ("mods/ViceHook.dll", &old)])).unwrap();
        assert_eq!(h.files()["mods/ViceHook.dll"], new, "an older one doesn't replace it");
        // Off or gone, one mod never takes the library from the others.
        let key = mod_key("pw:a", &h.mods());
        let v = st.mod_versions[&key].clone();
        switch(&st, &key, &v, &h.mods(), false).unwrap();
        assert!(h.files().contains_key("mods/ViceHook.dll") && !h.files().contains_key("mods/A.asi"));
        remove(&h, &mut st, "a");
        remove(&h, &mut st, "b");
        assert!(h.files().contains_key("mods/ViceHook.dll"));
        remove(&h, &mut st, "c");
        assert_eq!(h.files().keys().collect::<Vec<_>>(), ["vodka.exe"]);
    }

    #[test]
    fn a_file_from_another_mod_or_by_hand() {
        let h = Home::new("clash");
        let mut st = HubState::default();
        install(&h, &mut st, "a", &h.zip("a", &[("radio.asi", b"a")])).unwrap();
        let g = h.zip("b", &[("radio.asi", b"b")]);
        let e = install(&h, &mut st, "b", &g).unwrap_err();
        assert!(e.0.contains("from A"), "{}", e.0);
        assert_eq!(h.files()["mods/radio.asi"], b"a");
        // One put there by hand is kept beside the folder.
        std::fs::write(h.mods().join("hand.asi"), b"mine").unwrap();
        install(&h, &mut st, "c", &h.zip("c", &[("hand.asi", b"new")])).unwrap();
        assert_eq!((h.files()["mods/hand.asi"].as_slice(), h.files()["mods-replaced/hand.asi"].as_slice()), (b"new".as_slice(), b"mine".as_slice()));
        // Again: its own files are simply replaced.
        install(&h, &mut st, "c", &h.zip("c2", &[("hand.asi", b"newer")])).unwrap();
        assert_eq!(h.files()["mods-replaced/hand.asi"], b"mine");
    }

    #[test]
    fn vise_keeps_settings_and_the_loader_before_it() {
        let h = Home::new("vise");
        let mut st = HubState::default();
        std::fs::write(h.0.join("xinput1_4.dll"), b"another loader").unwrap();
        std::fs::write(h.0.join("vise.ini"), b"my settings").unwrap();
        let g = h.zip("vise", &[
            ("V-0.9/xinput1_4.dll", b"loads vise_core.dll"), ("V-0.9/vise_core.dll", b"core"), ("V-0.9/vise.ini", b"default"), ("V-0.9/Install-VISE.cmd", b"x"),
            ("V-0.9/plugins/vise-luau.asi", b"luau"), ("V-0.9/plugins/.disabled/hello.asi", b"x"), ("V-0.9/scripts/lib/ui.luau", b"ui"), ("V-0.9/scripts/examples/x.luau", b"x"),
        ]);
        let key = mod_key("pw:vise", &h.mods());
        let rec = put_vise(&g, &h.0, &ModVersion::default(), "v0.9").unwrap();
        st.mod_versions.insert(key.clone(), rec);
        assert!(has_vise(Some(&h.0)));
        let f = h.files();
        assert_eq!((f["vise.ini"].as_slice(), f[CHAINED].as_slice()), (b"my settings".as_slice(), b"another loader".as_slice()));
        assert!(!f.contains_key("Install-VISE.cmd") && !f.keys().any(|k| k.contains("examples") || k.contains("disabled")));
        // A second time keeps the first loader, not VISE's own.
        let rec = put_vise(&g, &h.0, &st.mod_versions[&key], "v0.9").unwrap();
        st.mod_versions.insert(key.clone(), rec);
        assert_eq!(h.files()[CHAINED], b"another loader");

        // A script mod that also ships VISE's library leaves VISE's alone, and turns off without it.
        install(&h, &mut st, "s", &h.zip("s", &[("scripts/race.luau", b"r"), ("scripts/race/a.png", b"p"), ("scripts/lib/ui.luau", b"old"), ("plugins/Race.asi", b"a")])).unwrap();
        assert_eq!(h.files()["scripts/lib/ui.luau"], b"ui");
        let race = mod_key("pw:s", &h.mods());
        let v = st.mod_versions[&race].clone();
        switch(&st, &race, &v, &h.mods(), false).unwrap();
        assert_eq!(h.files().keys().filter(|k| k.starts_with(OFF)).count(), 3);
        switch(&st, &race, &v, &h.mods(), true).unwrap();
        assert!(h.files().contains_key("scripts/race/a.png"));
        // What a build's update carries over: the mod, VISE, and what they saved.
        let kept = kept_beside(&st, &h.0);
        for k in ["plugins/Race.asi", "vise_core.dll", "vise.ini", "scripts/.data", CHAINED] {
            assert!(kept.iter().any(|x| x == k), "{k} in {kept:?}");
        }
        remove(&h, &mut st, "s");
        let v = st.mod_versions[&key].clone();
        take_vise(&st, &key, &v, &h.mods()).unwrap();
        assert_eq!(h.files()["xinput1_4.dll"], b"another loader", "back as it was");
        assert!(!h.files().contains_key("vise_core.dll") && !h.files().contains_key("plugins/vise-luau.asi"));
    }

    #[test]
    fn finds_the_game_program() {
        let h = Home::new("runner");
        assert_eq!(find_runner(&h.0).unwrap(), h.0);
        std::fs::create_dir_all(h.0.join("bin")).unwrap();
        std::fs::write(h.0.join("bin/larp.exe"), b"").unwrap();
        assert_eq!(find_runner(&h.0).unwrap(), h.0.join("bin"));
        for (name, yes) in [("larp-launcher.exe", false), ("vodka.exe", true), ("VICTORY.EXE", true), ("setup-vodka.exe", false), ("larp.dll", false)] {
            assert_eq!(is_runner(name), yes, "{name}");
        }
    }
}

#[cfg(test)]
mod art_tests {
    use super::{resolve, IMG};

    #[test]
    fn readme_pictures_become_loadable_addresses() {
        let r = "owner/mod";
        assert_eq!(resolve(r, "assets/banner.png").as_deref(), Some("https://raw.githubusercontent.com/owner/mod/HEAD/assets/banner.png"));
        assert_eq!(resolve(r, "./docs/shot.jpg").as_deref(), Some("https://raw.githubusercontent.com/owner/mod/HEAD/docs/shot.jpg"));
        assert_eq!(resolve(r, "/img/a.png").as_deref(), Some("https://raw.githubusercontent.com/owner/mod/HEAD/img/a.png"));
        assert_eq!(
            resolve(r, "https://github.com/owner/mod/blob/main/a.png?raw=true").as_deref(),
            Some("https://raw.githubusercontent.com/owner/mod/main/a.png")
        );
        let up = "https://github.com/user-attachments/assets/eb4a60bf-39e7-4843-a749-6da4acd803c0";
        assert_eq!(resolve(r, up).as_deref(), Some(up));
        assert_eq!(resolve(r, "https://img.shields.io/badge/x-y-blue"), None);
        assert_eq!(resolve(r, "../secret.png"), None);
        assert_eq!(resolve(r, "http://insecure/a.png"), None);
        assert_eq!(resolve(r, "logo.svg"), None);
    }

    #[test]
    fn finds_markdown_and_html_pictures() {
        let text = "# Mod\n![Banner](assets/banner.png)\n<p><img width=\"600\" src=\"docs/shot.jpg\"></p>";
        let found: Vec<_> = IMG.captures_iter(text).map(|c| c.get(1).or_else(|| c.get(2)).unwrap().as_str().to_string()).collect();
        assert_eq!(found, ["assets/banner.png", "docs/shot.jpg"]);
    }
}
