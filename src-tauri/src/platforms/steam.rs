//! Steam: libraryfolders.vdf, appmanifest_*.acf and localconfig.vdf playtime; launched via steam://.

use super::util::*;
use super::vdf::{self, Vdf};
use super::Detection;
use crate::models::{DetectedGame, DownloadItem};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

// Tools and runtimes that Steam installs as "apps" but which are not games.
const NON_GAME_APPIDS: &[&str] = &["228980", "1070560", "1391110", "1628350", "1493710", "1826330", "2180100", "250820", "1007"];
const NON_GAME_NAME_PARTS: &[&str] = &["steamworks common", "proton", "steam linux runtime", "steamvr", "redistributable", "dedicated server", " sdk"];

pub fn client_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let p = reg_str(&hkcu(), r"Software\Valve\Steam", "SteamPath")
            .or_else(|| reg_str(&hklm(), r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"))
            .or_else(|| reg_str(&hklm(), r"SOFTWARE\Valve\Steam", "InstallPath"))?;
        let p = PathBuf::from(clean_path(&p));
        if p.join("steam.exe").exists() || p.join("steamapps").exists() {
            return Some(p);
        }
    }
    let fallback = PathBuf::from(r"C:\Program Files (x86)\Steam");
    fallback.join("steamapps").exists().then_some(fallback)
}

pub fn library_folders(steam: &Path) -> Vec<PathBuf> {
    let mut libs = vec![steam.to_path_buf()];
    if let Ok(txt) = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")) {
        let v = vdf::parse(&txt);
        if let Some(root) = v.get("libraryfolders").or_else(|| v.get("LibraryFolders")) {
            for (_, entry) in root.entries() {
                let path = match entry {
                    Vdf::Obj(_) => entry.str("path").map(|s| s.to_string()),
                    Vdf::Str(s) => Some(s.clone()), // legacy format: "1" "D:\\SteamLibrary"
                };
                if let Some(p) = path {
                    let pb = PathBuf::from(clean_path(&p));
                    if pb.join("steamapps").exists() && !libs.iter().any(|l| l.as_os_str().eq_ignore_ascii_case(pb.as_os_str())) {
                        libs.push(pb);
                    }
                }
            }
        }
    }
    libs
}

struct Manifest {
    appid: String,
    name: String,
    install_dir: PathBuf,
    size: Option<i64>,
    state_flags: i64,
    bytes_to_download: i64,
    bytes_downloaded: i64,
    bytes_to_stage: i64,
    bytes_staged: i64,
    last_played: Option<i64>,
}

fn read_manifests(steam: &Path) -> Vec<Manifest> {
    let mut out = vec![];
    for lib in library_folders(steam) {
        let apps = lib.join("steamapps");
        let Ok(rd) = std::fs::read_dir(&apps) else { continue };
        for e in rd.flatten() {
            let fname = e.file_name().to_string_lossy().to_string();
            if !(fname.starts_with("appmanifest_") && fname.ends_with(".acf")) {
                continue;
            }
            let Ok(txt) = std::fs::read_to_string(e.path()) else { continue };
            let v = vdf::parse(&txt);
            let Some(app) = v.get("AppState") else { continue };
            let (Some(appid), Some(name)) = (app.str("appid"), app.str("name")) else { continue };
            let installdir = app.str("installdir").unwrap_or(name);
            out.push(Manifest {
                appid: appid.to_string(),
                name: name.to_string(),
                install_dir: apps.join("common").join(installdir),
                size: app.i64("SizeOnDisk").filter(|s| *s > 0),
                state_flags: app.i64("StateFlags").unwrap_or(0),
                bytes_to_download: app.i64("BytesToDownload").unwrap_or(0),
                bytes_downloaded: app.i64("BytesDownloaded").unwrap_or(0),
                bytes_to_stage: app.i64("BytesToStage").unwrap_or(0),
                bytes_staged: app.i64("BytesStaged").unwrap_or(0),
                last_played: app.i64("LastPlayed").filter(|v| *v > 0).map(|s| s * 1000),
            });
        }
    }
    out
}

fn is_game(m: &Manifest) -> bool {
    let n = m.name.to_lowercase();
    !NON_GAME_APPIDS.contains(&m.appid.as_str()) && !NON_GAME_NAME_PARTS.iter().any(|p| n.contains(p))
}

/// Playtime (minutes) and last-played (ms) per appid, summed across every Steam account on this PC.
pub fn imported_playtime(steam: &Path) -> HashMap<String, (i64, Option<i64>)> {
    let mut out: HashMap<String, (i64, Option<i64>)> = HashMap::new();
    let Ok(rd) = std::fs::read_dir(steam.join("userdata")) else { return out };
    for user in rd.flatten() {
        let cfg = user.path().join("config").join("localconfig.vdf");
        let Ok(txt) = std::fs::read_to_string(&cfg) else { continue };
        let v = vdf::parse(&txt);
        let apps = v
            .path(&["UserLocalConfigStore", "Software", "Valve", "Steam", "apps"])
            .or_else(|| v.path(&["UserLocalConfigStore", "Software", "valve", "Steam", "apps"]));
        let Some(apps) = apps else { continue };
        for (appid, data) in apps.entries() {
            let minutes = data.i64("Playtime").unwrap_or(0);
            let last = data.i64("LastPlayed").filter(|v| *v > 0).map(|s| s * 1000);
            let e = out.entry(appid.clone()).or_insert((0, None));
            e.0 += minutes;
            e.1 = match (e.1, last) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            };
        }
    }
    out
}

/// Steam keeps the library artwork it has already downloaded under appcache/librarycache.
fn local_art(steam: &Path, appid: &str, kind: &str) -> Option<String> {
    let cache = steam.join("appcache").join("librarycache");
    let flat = cache.join(format!("{appid}_{kind}.jpg"));
    if flat.exists() {
        return Some(flat.to_string_lossy().into_owned());
    }
    // Newer Steam clients: librarycache/<appid>/<hash?>/<kind>.jpg
    let dir = cache.join(appid);
    let mut stack = vec![dir];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Some(name) = p.file_stem().and_then(|s| s.to_str()) {
                if name == kind || name == format!("{kind}_2x") {
                    return Some(p.to_string_lossy().into_owned());
                }
            }
        }
    }
    None
}

pub fn detect() -> Result<Detection, String> {
    let Some(steam) = client_path() else {
        return Ok(Detection::not_installed());
    };
    let playtime = imported_playtime(&steam);
    let mut games = vec![];
    for m in read_manifests(&steam).into_iter().filter(is_game) {
        let (pt, last) = playtime.get(&m.appid).cloned().unwrap_or((0, None));
        let update_state = if m.state_flags & 4 == 0 && m.bytes_to_download > 0 {
            Some("downloading".to_string())
        } else if m.state_flags & 2 != 0 {
            Some("updateRequired".to_string())
        } else {
            None
        };
        games.push(DetectedGame {
            source: "steam",
            source_id: m.appid.clone(),
            title: m.name.clone(),
            install_path: Some(m.install_dir.to_string_lossy().into_owned()),
            install_size: m.size,
            installed: m.install_dir.exists(),
            launch_uri: Some(format!("steam://rungameid/{}", m.appid)),
            store_url: Some(format!("https://store.steampowered.com/app/{}", m.appid)),
            // Only artwork Steam has downloaded is used; missing covers are filled in by metadata enrichment.
            cover_url: local_art(&steam, &m.appid, "library_600x900").or_else(|| local_art(&steam, &m.appid, "library_capsule")),
            hero_url: local_art(&steam, &m.appid, "library_hero"),
            logo_url: local_art(&steam, &m.appid, "logo"),
            imported_playtime_min: (pt > 0).then_some(pt),
            imported_last_played: last.or(m.last_played),
            update_state,
            ..Default::default()
        });
    }
    Ok(Detection { client_path: Some(steam.to_string_lossy().into_owned()), games, note: None })
}

/// What Steam's content log says about the current download.
#[derive(Debug, Default, PartialEq)]
pub struct LogInfo {
    /// Latest "Current download rate" in Mbps, with its local timestamp.
    pub rate: Option<(chrono::NaiveDateTime, f64)>,
    /// Per app: (preallocated MB, of which sparse MB) from the latest preallocation line.
    pub prealloc: HashMap<String, (f64, f64)>,
}

pub fn parse_content_log(text: &str) -> LogInfo {
    let mut info = LogInfo::default();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix('[') else { continue };
        let Some((ts, msg)) = rest.split_once("] ") else { continue };
        if let Some(v) = msg.strip_prefix("Current download rate: ").and_then(|r| r.strip_suffix(" Mbps")) {
            if let (Ok(t), Ok(v)) = (chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%d %H:%M:%S"), v.trim().parse::<f64>()) {
                info.rate = Some((t, v));
            }
        } else if let Some(r) = msg.strip_prefix("AppID ") {
            // "AppID 3354750 preallocated 84 files (13445 MB, 10818 MB as sparse files)"
            let Some((id, r)) = r.split_once(' ') else { continue };
            if let Some(r) = r.strip_prefix("preallocated ") {
                let nums: Vec<f64> = r
                    .split(|c: char| !c.is_ascii_digit())
                    .filter(|s| !s.is_empty())
                    .filter_map(|s| s.parse().ok())
                    .collect();
                if nums.len() >= 3 {
                    info.prealloc.insert(id.to_string(), (nums[1], nums[2]));
                }
            }
        }
    }
    info
}

fn read_content_log(steam: &Path) -> LogInfo {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(steam.join("logs").join("content_log.txt")) else { return LogInfo::default() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(256 * 1024)));
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    parse_content_log(&String::from_utf8_lossy(&buf))
}

pub fn downloads() -> Vec<DownloadItem> {
    let Some(steam) = client_path() else { return vec![] };
    let log = read_content_log(&steam);
    // Steam logs its rate about once a minute; only trust a recent figure.
    let net_rate = log.rate.and_then(|(t, mbps)| {
        let age = chrono::Local::now().naive_local() - t;
        (age.num_seconds() < 150).then_some(mbps * 1_000_000.0 / 8.0)
    });
    read_manifests(&steam)
        .into_iter()
        .filter(is_game)
        .filter_map(|m| {
            let fully_installed = m.state_flags & 4 != 0;
            let update_required = m.state_flags & 2 != 0;
            let running = m.state_flags & 256 != 0 || m.state_flags & 1024 != 0;
            let paused = m.state_flags & 512 != 0;
            let state = if paused {
                "paused"
            } else if running && m.bytes_to_download > 0 {
                "downloading"
            } else if !fully_installed && m.bytes_to_download > 0 {
                "queued"
            } else if update_required {
                "updateRequired"
            } else {
                return None;
            };
            // Steam writes BytesDownloaded only when a download stops, so measure the staging folder while it runs.
            let (mut written, mut to_write) = ((m.bytes_to_stage > 0).then_some(m.bytes_staged), (m.bytes_to_stage > 0).then_some(m.bytes_to_stage));
            if state == "downloading" {
                let staging = m.install_dir.parent().and_then(|p| p.parent()).map(|apps| apps.join("downloading").join(&m.appid));
                if let Some(used) = staging.as_deref().and_then(|d| allocated_size(d, 200_000)) {
                    const MB: f64 = 1024.0 * 1024.0;
                    match log.prealloc.get(&m.appid) {
                        // Space reserved up front isn't progress: count only what filled the sparse part.
                        Some(&(all_mb, sparse_mb)) if sparse_mb > 0.0 => {
                            let upfront = ((all_mb - sparse_mb) * MB) as i64;
                            written = Some((used - upfront).clamp(0, (sparse_mb * MB) as i64));
                            to_write = Some((sparse_mb * MB) as i64);
                        }
                        _ => {
                            if let Some(t) = to_write {
                                written = Some(used.min(t));
                            }
                        }
                    }
                }
            }
            Some(DownloadItem {
                game_id: None,
                title: m.name,
                source: "steam".into(),
                state: state.into(),
                bytes_done: (m.bytes_to_download > 0 && m.bytes_downloaded > 0).then_some(m.bytes_downloaded),
                bytes_total: (m.bytes_to_download > 0).then_some(m.bytes_to_download),
                bytes_written: written,
                bytes_to_write: to_write,
                net_rate: if state == "downloading" { net_rate } else { None },
                detail: Some(m.appid),
            })
        })
        .collect()
}

#[cfg(test)]
mod log_tests {
    use super::parse_content_log;

    #[test]
    fn reads_rate_and_preallocation() {
        let log = "[2026-12-09 21:24:50] AppID 3354750 preallocated 84 files (13445 MB, 10818 MB as sparse files) \n\
                   [2026-12-09 21:27:25] Current download rate: 136.727 Mbps\n";
        let info = parse_content_log(log);
        assert_eq!(info.prealloc.get("3354750"), Some(&(13445.0, 10818.0)));
        assert_eq!(info.rate.map(|r| r.1), Some(136.727));
    }
}
