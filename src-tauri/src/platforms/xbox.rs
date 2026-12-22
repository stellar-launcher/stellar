//! Xbox app / Game Pass: XboxGames folders and MicrosoftGame.config, launched via the shell AppsFolder.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use regex::Regex;
use std::path::{Path, PathBuf};

fn gaming_roots() -> Vec<PathBuf> {
    let mut roots = vec![];
    for drive in drive_roots() {
        // .GamingRoot: "RGBX" + u32 count + UTF-16LE null-terminated relative paths.
        if let Ok(bytes) = std::fs::read(drive.join(".GamingRoot")) {
            if bytes.len() > 8 && &bytes[0..4] == b"RGBX" {
                let words: Vec<u16> = bytes[8..].as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                for part in words.split(|w| *w == 0) {
                    if part.is_empty() {
                        continue;
                    }
                    let rel = String::from_utf16_lossy(part);
                    let p = drive.join(rel.trim_start_matches('\\'));
                    if p.is_dir() && !roots.contains(&p) {
                        roots.push(p);
                    }
                }
            }
        }
        let default = drive.join("XboxGames");
        if default.is_dir() && !roots.contains(&default) {
            roots.push(default);
        }
    }
    roots
}

struct GameConfig {
    identity: String,
    display_name: Option<String>,
    app_id: String,
    exe: Option<String>,
    logo: Option<String>,
}

fn attr(re_src: &str, txt: &str) -> Option<String> {
    Regex::new(re_src).ok()?.captures(txt).map(|c| c[1].to_string())
}

/// Text from an XML attribute with its codes turned back into letters.
fn xml_text(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn parse_config(path: &Path) -> Option<GameConfig> {
    let txt = std::fs::read_to_string(path).ok()?;
    let identity = attr(r#"<Identity[^>]*\sName="([^"]+)""#, &txt)?;
    let display = attr(r#"DefaultDisplayName="([^"]+)""#, &txt).filter(|s| !s.starts_with("ms-resource:")).map(|s| xml_text(&s));
    let exe_tag = attr(r#"(<Executable\s[^>]*>)"#, &txt).unwrap_or_default();
    let app_id = attr(r#"\sId="([^"]+)""#, &exe_tag).unwrap_or_else(|| "Game".into());
    let exe = attr(r#"\sName="([^"]+)""#, &exe_tag);
    let logo = attr(r#"Square150x150Logo="([^"]+)""#, &txt).or_else(|| attr(r#"StoreLogo="([^"]+)""#, &txt));
    Some(GameConfig { identity, display_name: display, app_id, exe, logo })
}

/// Map package identity name → package family name (Name_PublisherId) for the current user.
#[cfg(windows)]
fn package_families() -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let path = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    if let Ok(k) = hkcu().open_subkey(path) {
        for full in k.enum_keys().flatten() {
            // PackageFullName = Name_Version_Arch_ResourceId_PublisherId
            let parts: Vec<&str> = full.split('_').collect();
            if parts.len() >= 5 {
                map.insert(parts[0].to_string(), format!("{}_{}", parts[0], parts[parts.len() - 1]));
            }
        }
    }
    map
}

pub fn client_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let fams = package_families();
        if fams.contains_key("Microsoft.GamingApp") {
            return Some(PathBuf::from("shell:AppsFolder\\Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App"));
        }
    }
    None
}

pub fn detect() -> Result<Detection, String> {
    #[cfg(windows)]
    {
        let fams = package_families();
        let client = client_path();
        let mut games = vec![];
        for root in gaming_roots() {
            let Ok(rd) = std::fs::read_dir(&root) else { continue };
            for e in rd.flatten() {
                let content = e.path().join("Content");
                let cfg_path = content.join("MicrosoftGame.config");
                let Some(cfg) = parse_config(&cfg_path) else { continue };
                let folder_name = e.file_name().to_string_lossy().to_string();
                let title = cfg.display_name.clone().unwrap_or(folder_name);
                let pfn = fams.get(&cfg.identity).cloned();
                let launch_uri = pfn.as_ref().map(|p| format!("shell:AppsFolder\\{}!{}", p, cfg.app_id));
                let logo = cfg.logo.as_ref().map(|l| content.join(l)).filter(|p| p.exists()).map(|p| p.to_string_lossy().into_owned());
                games.push(DetectedGame {
                    source: "xbox",
                    source_id: cfg.identity.clone(),
                    title,
                    installed: true,
                    install_size: dir_size(&content, 50_000),
                    install_path: Some(content.to_string_lossy().into_owned()),
                    exe_path: if launch_uri.is_none() { cfg.exe.as_ref().map(|x| content.join(x).to_string_lossy().into_owned()) } else { None },
                    launch_uri,
                    store_url: pfn.map(|p| format!("ms-windows-store://pdp/?PFN={p}")),
                    logo_url: logo,
                    ..Default::default()
                });
            }
        }
        if client.is_none() && games.is_empty() {
            return Ok(Detection::not_installed());
        }
        return Ok(Detection {
            client_path: client.map(|p| p.to_string_lossy().into_owned()),
            games,
            note: Some("Only games the Xbox app installed in an XboxGames folder show up".into()),
        });
    }
    #[allow(unreachable_code)]
    Ok(Detection::not_installed())
}
