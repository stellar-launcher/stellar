//! Riot Client: RiotClientInstalls.json and per-product product_settings.yaml; launched via RiotClientServices.exe.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use std::path::PathBuf;

fn product_title(product: &str) -> String {
    match product {
        "valorant" => "VALORANT".into(),
        "league_of_legends" => "League of Legends".into(),
        "teamfighttactics" => "Teamfight Tactics".into(),
        "bacon" => "Legends of Runeterra".into(),
        "lion" => "2XKO".into(),
        other => other.replace('_', " "),
    }
}

pub fn client_path() -> Option<PathBuf> {
    let json = std::fs::read_to_string(program_data().join("Riot Games").join("RiotClientInstalls.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&json).ok()?;
    let p = v.get("rc_default").or_else(|| v.get("rc_live"))?.as_str()?;
    let pb = PathBuf::from(clean_path(p));
    pb.exists().then_some(pb)
}

/// Install folders and titles of Riot products, so other scanners (e.g. Epic stub folders) skip them.
pub fn installed_products() -> (Vec<String>, Vec<String>) {
    let games = detect().map(|d| d.games).unwrap_or_default();
    (games.iter().filter_map(|g| g.install_path.clone()).collect(), games.into_iter().map(|g| g.title).collect())
}

pub fn detect() -> Result<Detection, String> {
    let client = client_path();
    let meta = program_data().join("Riot Games").join("Metadata");
    let mut games = vec![];
    if let Ok(rd) = std::fs::read_dir(&meta) {
        for e in rd.flatten() {
            let dir_name = e.file_name().to_string_lossy().to_string();
            let Some((product, patchline)) = dir_name.split_once('.') else { continue };
            if product == "riot_client" {
                continue;
            }
            let yaml = e.path().join(format!("{dir_name}.product_settings.yaml"));
            let Ok(txt) = std::fs::read_to_string(&yaml) else { continue };
            let install = txt.lines().find_map(|l| {
                let l = l.trim();
                l.strip_prefix("product_install_full_path:").map(|v| clean_path(v.trim().trim_matches('"')))
            });
            let Some(install) = install.filter(|s| !s.is_empty()) else { continue };
            let installed = PathBuf::from(&install).exists();
            // Test servers (PBE etc.) are separate installs: list them only when installed, labelled.
            if patchline != "live" && !installed {
                continue;
            }
            let title = if patchline == "live" { product_title(product) } else { format!("{} ({})", product_title(product), patchline.to_uppercase()) };
            let (exe_path, launch_args) = match &client {
                Some(c) => (Some(c.to_string_lossy().into_owned()), Some(format!("--launch-product={product} --launch-patchline={patchline}"))),
                None => (None, None),
            };
            games.push(DetectedGame {
                source: "riot",
                source_id: dir_name.clone(),
                title,
                installed,
                install_size: dir_size(std::path::Path::new(&install), 50_000),
                install_path: Some(install),
                exe_path,
                launch_args,
                publisher: Some("Riot Games".into()),
                developer: Some("Riot Games".into()),
                ..Default::default()
            });
        }
    }
    if client.is_none() && games.is_empty() {
        return Ok(Detection::not_installed());
    }
    Ok(Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games, note: None })
}
