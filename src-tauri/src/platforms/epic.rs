//! Epic Games: install manifests (*.item) or `.egstore` manifests; launched via com.epicgames.launcher://.

use super::util::*;
use super::Detection;
use crate::models::{DetectedGame, DownloadItem};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct Item {
    display_name: String,
    install_location: String,
    launch_executable: String,
    app_name: String,
    main_game_app_name: String,
    catalog_namespace: String,
    catalog_item_id: String,
    install_size: i64,
    app_categories: Vec<String>,
    #[serde(rename = "bIsIncompleteInstall")]
    is_incomplete_install: bool,
    #[serde(rename = "bIsApplication")]
    is_application: bool,
}

fn manifests_dir() -> PathBuf {
    program_data().join("Epic").join("EpicGamesLauncher").join("Data").join("Manifests")
}

pub fn client_path() -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let p = PathBuf::from(local).join("Epic Games").join("Launcher").join("EpicGamesLauncher.exe");
        if p.exists() {
            return Some(p);
        }
    }
    for p in [
        r"C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe",
        r"C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe",
    ] {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    manifests_dir().exists().then(manifests_dir)
}

fn read_items() -> Vec<Item> {
    all_items()
        .into_iter()
        .filter(|i| {
            !i.app_name.is_empty()
                && (i.main_game_app_name.is_empty() || i.main_game_app_name == i.app_name)
                && (i.app_categories.is_empty() || i.app_categories.iter().any(|c| c == "games"))
        })
        .collect()
}

/// Everything the Epic Games Launcher installed, Unreal Engine and add-ons included.
fn all_items() -> Vec<Item> {
    let Ok(rd) = std::fs::read_dir(manifests_dir()) else { return vec![] };
    rd.flatten()
        .filter(|e| e.path().extension().map(|x| x.eq_ignore_ascii_case("item")).unwrap_or(false))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|txt| serde_json::from_str::<Item>(&txt).ok())
        .collect()
}

pub fn detect() -> Result<Detection, String> {
    let mut games: Vec<DetectedGame> = read_items()
        .into_iter()
        .map(|i| {
            let install = clean_path(&i.install_location);
            let exe = (!i.launch_executable.is_empty()).then(|| PathBuf::from(&install).join(&i.launch_executable).to_string_lossy().into_owned());
            let uri = format!(
                "com.epicgames.launcher://apps/{}%3A{}%3A{}?action=launch&silent=true",
                uri_encode(&i.catalog_namespace),
                uri_encode(&i.catalog_item_id),
                uri_encode(&i.app_name)
            );
            DetectedGame {
                source: "epic",
                source_id: i.app_name.clone(),
                title: i.display_name.clone(),
                installed: PathBuf::from(&install).exists(),
                install_path: non_empty(install),
                install_size: (i.install_size > 0).then_some(i.install_size),
                launch_uri: Some(uri),
                exe_path: exe,
                store_url: Some(format!(
                    "com.epicgames.launcher://store/product/{}",
                    uri_encode(&i.catalog_namespace)
                )),
                update_state: i.is_incomplete_install.then(|| "incomplete".to_string()),
                ..Default::default()
            }
        })
        .collect();

    // Games the manifests don't cover, found from their own .egstore folders.
    let mut known: Vec<String> = all_items().iter().map(|i| path_key(&clean_path(&i.install_location))).collect();
    let (riot_paths, riot_titles) = super::riot::installed_products();
    known.extend(riot_paths.iter().map(|p| path_key(p)));
    let riot_titles: Vec<String> = riot_titles.iter().map(|t| crate::models::normalize_title(t)).collect();
    let mut fallback: Vec<DetectedGame> =
        egstore_games(&known).into_iter().filter(|g| !riot_titles.contains(&crate::models::normalize_title(&g.title))).collect();
    let found_fallback = !fallback.is_empty();
    games.append(&mut fallback);

    let client = client_path();
    if client.is_none() && games.is_empty() {
        return Ok(Detection::not_installed());
    }
    let note = found_fallback.then(|| {
        "Some games were found in their install folders because the Epic Games Launcher didn't list them".to_string()
    });
    Ok(Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games, note })
}

pub fn downloads() -> Vec<DownloadItem> {
    read_items()
        .into_iter()
        .filter(|i| i.is_incomplete_install)
        .map(|i| {
            // Epic doesn't publish download progress, so measure what's on disk so far.
            let written = allocated_size(Path::new(&clean_path(&i.install_location)), 200_000);
            DownloadItem {
                game_id: None,
                title: i.display_name,
                source: "epic".into(),
                state: "incomplete".into(),
                bytes_done: None,
                bytes_total: None,
                bytes_written: written.filter(|_| i.install_size > 0),
                bytes_to_write: (i.install_size > 0).then_some(i.install_size),
                net_rate: None,
                detail: Some(i.app_name),
            }
        })
        .collect()
}

// ------------------------------------------------------------------ .egstore fallback

/// Fields read from an Epic build manifest (`<game>\.egstore\<hash>.manifest`).
#[derive(Debug, Default, PartialEq)]
pub struct BuildManifest {
    pub app_name: String,
    pub build_version: String,
    pub launch_exe: String,
    pub launch_command: String,
}

/// Parses the header and metadata block of Epic's binary build manifest (zlib body when flag bit 0 is set).
pub fn parse_build_manifest(bytes: &[u8]) -> Option<BuildManifest> {
    use std::io::Read;
    let u32_at = |b: &[u8], o: usize| b.get(o..o + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]));
    if u32_at(bytes, 0)? != 0x44BE_C00C {
        return None;
    }
    let header = u32_at(bytes, 4)? as usize;
    let compressed = u32_at(bytes, 12)? as usize;
    let stored_as = *bytes.get(36)?;
    let raw = bytes.get(header..header.checked_add(compressed)?)?;
    let data = if stored_as & 1 != 0 {
        let mut out = Vec::new();
        flate2::read::ZlibDecoder::new(raw).take(64 * 1024 * 1024).read_to_end(&mut out).ok()?;
        out
    } else {
        raw.to_vec()
    };
    let mut o = 14usize;
    let mut fstring = || -> Option<String> {
        let n = i32::from_le_bytes(data.get(o..o + 4)?.try_into().ok()?);
        o += 4;
        let s = if n < 0 {
            let len = (n.unsigned_abs() as usize).checked_mul(2)?;
            let b = data.get(o..o + len)?;
            o += len;
            String::from_utf16_lossy(&b.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())
        } else {
            let len = n as usize;
            let b = data.get(o..o + len)?;
            o += len;
            String::from_utf8_lossy(b).into_owned()
        };
        Some(s.trim_end_matches('\0').to_string())
    };
    Some(BuildManifest { app_name: fstring()?, build_version: fstring()?, launch_exe: fstring()?, launch_command: fstring()? })
}

/// A readable game name from the launch exe, or a sibling exe when it is a generic launcher or anti-cheat.
pub fn launcher_app_name(build_app: &str) -> String {
    for suffix in ["ReleaseBuilds", "Staging", "Release", "Live"] {
        if let Some(base) = build_app.strip_suffix(suffix) {
            if !base.is_empty() {
                return base.to_string();
            }
        }
    }
    build_app.to_string()
}

/// "com.epicgames.launcher://apps/<id>?action=uninstall" → "<id>" (may be "ns:item:app").
pub fn app_id_from_uninstall(cmd: &str) -> Option<String> {
    let start = cmd.find("com.epicgames.launcher://apps/")? + "com.epicgames.launcher://apps/".len();
    let rest = &cmd[start..];
    let id: String = rest.chars().take_while(|c| *c != '?' && *c != '"' && *c != ' ').collect();
    (!id.is_empty()).then_some(id)
}

fn is_hex_id(s: &str) -> bool {
    s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn library_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = vec![];
    let mut push = |p: PathBuf| {
        if p.is_dir() && !roots.iter().any(|r| path_key(&r.to_string_lossy()) == path_key(&p.to_string_lossy())) {
            roots.push(p);
        }
    };
    for base in [std::env::var_os("ProgramFiles"), std::env::var_os("ProgramFiles(x86)")].into_iter().flatten() {
        push(PathBuf::from(base).join("Epic Games"));
    }
    for d in drive_roots() {
        push(d.join("Epic Games"));
    }
    for e in uninstall_entries() {
        if e.uninstall_string.contains("com.epicgames.launcher://") && !e.install_location.is_empty() {
            if let Some(parent) = PathBuf::from(clean_path(&e.install_location)).parent() {
                push(parent.to_path_buf());
            }
        }
    }
    roots
}

fn egstore_games(known: &[String]) -> Vec<DetectedGame> {
    let uninstall: Vec<_> = uninstall_entries().into_iter().filter(|e| e.uninstall_string.contains("com.epicgames.launcher://")).collect();
    let mut out = vec![];
    for root in library_roots() {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        for dir in rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
            let dir_s = dir.to_string_lossy().into_owned();
            let key = path_key(&dir_s);
            if known.contains(&key) || out.iter().any(|g: &DetectedGame| g.install_path.as_deref().map(path_key).as_deref() == Some(key.as_str())) {
                continue;
            }
            let Ok(files) = std::fs::read_dir(dir.join(".egstore")) else { continue };
            // A folder can hold several manifests (game plus add-ons); the game's names a launch exe.
            let main = files
                .flatten()
                .map(|f| f.path())
                .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("manifest")).unwrap_or(false))
                .filter_map(|p| std::fs::read(&p).ok())
                .filter_map(|b| parse_build_manifest(&b))
                .filter(|m| !m.launch_exe.is_empty())
                .max_by_key(|m| !is_hex_id(&m.app_name));
            let Some(m) = main else { continue };
            let entry = uninstall.iter().find(|e| path_key(&clean_path(&e.install_location)) == key);
            let id = entry.and_then(|e| app_id_from_uninstall(&e.uninstall_string));
            if id.is_none() && is_hex_id(&m.app_name) {
                // No reliable launcher ID: don't add an entry that can't be launched correctly.
                continue;
            }
            let launch_id = id.unwrap_or_else(|| launcher_app_name(&m.app_name));
            let exe = dir.join(m.launch_exe.replace('/', "\\"));
            let title = entry
                .map(|e| e.display_name.clone())
                .or_else(|| product_name_near(&exe))
                .unwrap_or_else(|| dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
                .replace(['\u{00AE}', '\u{2122}', '\u{00A9}'], "")
                .trim()
                .to_string();
            out.push(DetectedGame {
                source: "epic",
                source_id: launch_id.rsplit(':').next().unwrap_or(&launch_id).to_string(),
                title,
                installed: true,
                install_size: dir_size(&dir, 50_000),
                install_path: Some(dir_s),
                launch_uri: Some(format!("com.epicgames.launcher://apps/{}?action=launch&silent=true", uri_encode(&launch_id).replace("%3A", ":"))),
                exe_path: exe.exists().then(|| exe.to_string_lossy().into_owned()),
                ..Default::default()
            });
        }
    }
    out
}

/// A readable game name from the launch exe, or a sibling exe when it is a generic launcher or anti-cheat.
fn product_name_near(exe: &std::path::Path) -> Option<String> {
    let generic = |n: &str| {
        let l = n.to_lowercase();
        l.is_empty() || ["launcher", "bootstrap", "anticheat", "anti-cheat", "crash", "unreal", "setup", "redist"].iter().any(|g| l.contains(g))
    };
    if let Some(n) = exe_product_name(exe).filter(|n| !generic(n)) {
        return Some(n);
    }
    let dir = exe.parent()?;
    let mut names: Vec<(u64, String)> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("exe")).unwrap_or(false))
        .filter_map(|p| Some((std::fs::metadata(&p).ok()?.len(), exe_product_name(&p)?)))
        .filter(|(_, n)| !generic(n))
        .collect();
    names.sort_by(|a, b| b.0.cmp(&a.0));
    names.into_iter().next().map(|(_, n)| n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fstr(s: &str) -> Vec<u8> {
        let mut v = ((s.len() + 1) as i32).to_le_bytes().to_vec();
        v.extend(s.as_bytes());
        v.push(0);
        v
    }

    fn manifest(compress: bool) -> Vec<u8> {
        use std::io::Write;
        let mut body = vec![0u8; 14];
        for s in ["SugarStaging", "++Prime+Update60", "Binaries/Win64/Launcher.exe", ""] {
            body.extend(fstr(s));
        }
        let stored = if compress {
            let mut e = flate2::write::ZlibEncoder::new(vec![], flate2::Compression::default());
            e.write_all(&body).unwrap();
            e.finish().unwrap()
        } else {
            body.clone()
        };
        let mut h = vec![];
        h.extend(0x44BE_C00Cu32.to_le_bytes());
        h.extend(41u32.to_le_bytes());
        h.extend((body.len() as u32).to_le_bytes());
        h.extend((stored.len() as u32).to_le_bytes());
        h.extend([0u8; 20]);
        h.push(compress as u8);
        h.extend(0u32.to_le_bytes());
        h.extend(stored);
        h
    }

    #[test]
    fn parses_compressed_and_plain_build_manifests() {
        for c in [true, false] {
            let m = parse_build_manifest(&manifest(c)).unwrap();
            assert_eq!(m.app_name, "SugarStaging");
            assert_eq!(m.launch_exe, "Binaries/Win64/Launcher.exe");
        }
        assert!(parse_build_manifest(b"not a manifest at all").is_none());
    }

    #[test]
    fn derives_launcher_ids() {
        assert_eq!(launcher_app_name("FortniteReleaseBuilds"), "Fortnite");
        assert_eq!(launcher_app_name("SugarStaging"), "Sugar");
        assert_eq!(launcher_app_name("Fortnite"), "Fortnite");
        assert_eq!(
            app_id_from_uninstall(r#""C:\x\EpicGamesLauncher.exe" "com.epicgames.launcher://apps/fn:4fe75bbc5a674f4f9b356b5c90567da5:Fortnite?action=uninstall""#).as_deref(),
            Some("fn:4fe75bbc5a674f4f9b356b5c90567da5:Fortnite")
        );
    }
}

