//! EA app: games from the Windows uninstall registry and installerdata.xml, launched through origin2://.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use regex::Regex;
use std::path::PathBuf;

pub fn client_path() -> Option<PathBuf> {
    for p in [
        r"C:\Program Files\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe",
        r"C:\Program Files (x86)\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe",
    ] {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    None
}

fn content_ids(install: &str) -> Vec<String> {
    let xml = PathBuf::from(install).join("__Installer").join("installerdata.xml");
    let Ok(txt) = std::fs::read_to_string(xml) else { return vec![] };
    let re = Regex::new(r"<contentID>\s*([^<\s]+)\s*</contentID>").unwrap();
    let mut ids: Vec<String> = re.captures_iter(&txt).map(|c| c[1].to_string()).collect();
    ids.dedup();
    ids
}

pub fn detect() -> Result<Detection, String> {
    let client = client_path();
    let mut games = vec![];
    for e in uninstall_entries() {
        let us = e.uninstall_string.to_lowercase();
        let is_ea = us.contains("eainstaller") || (e.publisher.to_lowercase().contains("electronic arts") && us.contains("ea desktop"));
        if !is_ea || e.display_name.to_lowercase().starts_with("ea app") {
            continue;
        }
        let install = clean_path(&e.install_location);
        if install.is_empty() {
            continue;
        }
        let ids = content_ids(&install);
        let launch_uri = if ids.is_empty() {
            None
        } else {
            Some(format!("origin2://game/launch?offerIds={}&autoDownload=0", ids.join(",")))
        };
        games.push(DetectedGame {
            source: "ea",
            source_id: e.key.clone(),
            title: e.display_name.trim_end_matches("™").to_string(),
            installed: PathBuf::from(&install).exists(),
            install_path: Some(install),
            install_size: e.estimated_size_kb.map(|kb| kb * 1024),
            launch_uri,
            publisher: Some("Electronic Arts".into()),
            ..Default::default()
        });
    }
    if client.is_none() && games.is_empty() {
        return Ok(Detection::not_installed());
    }
    Ok(Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games, note: None })
}
