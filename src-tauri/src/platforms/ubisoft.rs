//! Ubisoft Connect: games from HKLM\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs\<id>, launched via uplay://.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use std::path::PathBuf;

pub fn client_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let dir = reg_str(&hklm(), r"SOFTWARE\WOW6432Node\Ubisoft\Launcher", "InstallDir")?;
        let exe = PathBuf::from(clean_path(&dir)).join("UbisoftConnect.exe");
        if exe.exists() {
            return Some(exe);
        }
        let legacy = PathBuf::from(clean_path(&dir)).join("upc.exe");
        return legacy.exists().then_some(legacy);
    }
    #[allow(unreachable_code)]
    None
}

pub fn detect() -> Result<Detection, String> {
    #[cfg(windows)]
    {
        let client = client_path();
        let Ok(root) = hklm().open_subkey(r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs") else {
            return Ok(if client.is_some() {
                Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games: vec![], note: None }
            } else {
                Detection::not_installed()
            });
        };
        let names: std::collections::HashMap<String, String> = uninstall_entries()
            .into_iter()
            .filter_map(|e| e.key.strip_prefix("Uplay Install ").map(|id| (id.to_string(), e.display_name)))
            .collect();
        let mut games = vec![];
        for id in root.enum_keys().flatten() {
            let Ok(k) = root.open_subkey(&id) else { continue };
            let dir = clean_path(&k.get_value::<String, _>("InstallDir").unwrap_or_default());
            // One bought on Steam is there already, as Steam's.
            if dir.is_empty() || dir.to_lowercase().contains("\\steamapps\\common\\") {
                continue;
            }
            let title = names.get(&id).cloned().unwrap_or_else(|| {
                PathBuf::from(&dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| format!("Ubisoft game {id}"))
            });
            games.push(DetectedGame {
                source: "ubisoft",
                source_id: id.clone(),
                title,
                installed: PathBuf::from(&dir).exists(),
                install_size: dir_size(std::path::Path::new(&dir), 50_000),
                install_path: Some(dir),
                launch_uri: Some(format!("uplay://launch/{id}/0")),
                store_url: Some(format!("uplay://open/game/{id}")),
                publisher: Some("Ubisoft".into()),
                ..Default::default()
            });
        }
        return Ok(Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games, note: None });
    }
    #[allow(unreachable_code)]
    Ok(Detection::not_installed())
}
