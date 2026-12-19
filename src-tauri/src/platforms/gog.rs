//! GOG: games from HKLM\SOFTWARE\WOW6432Node\GOG.com\Games, launched through Galaxy when installed.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use std::path::PathBuf;

pub fn client_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let p = reg_str(&hklm(), r"SOFTWARE\WOW6432Node\GOG.com\GalaxyClient\paths", "client")?;
        let exe = PathBuf::from(clean_path(&p)).join("GalaxyClient.exe");
        return exe.exists().then_some(exe);
    }
    #[allow(unreachable_code)]
    None
}

pub fn detect() -> Result<Detection, String> {
    #[cfg(windows)]
    {
        let Ok(root) = hklm().open_subkey(r"SOFTWARE\WOW6432Node\GOG.com\Games") else {
            return Ok(if client_path().is_some() {
                Detection { client_path: client_path().map(|p| p.to_string_lossy().into_owned()), games: vec![], note: None }
            } else {
                Detection::not_installed()
            });
        };
        let galaxy = client_path();
        let mut games = vec![];
        for id in root.enum_keys().flatten() {
            let Ok(k) = root.open_subkey(&id) else { continue };
            let get = |n: &str| k.get_value::<String, _>(n).unwrap_or_default();
            // DLCs reference their parent game.
            if !get("dependsOn").trim().is_empty() {
                continue;
            }
            let title = get("gameName");
            let path = clean_path(&get("path"));
            if title.is_empty() || path.is_empty() {
                continue;
            }
            let exe = clean_path(&get("exe"));
            let _ = &exe;
            let workdir = clean_path(&get("workingDir"));
            let args = get("launchParam");
            let (launch_uri, exe_path, working_dir, launch_args) = match &galaxy {
                Some(g) => (
                    None,
                    Some(g.to_string_lossy().into_owned()),
                    g.parent().map(|p| p.to_string_lossy().into_owned()),
                    Some(format!("/command=runGame /gameId={id} /path=\"{path}\"")),
                ),
                None => (None, non_empty(exe), non_empty(workdir), non_empty(args)),
            };
            games.push(DetectedGame {
                source: "gog",
                source_id: id.clone(),
                title,
                installed: PathBuf::from(&path).exists(),
                install_size: dir_size(std::path::Path::new(&path), 50_000),
                install_path: Some(path),
                launch_uri,
                exe_path,
                working_dir,
                launch_args,
                store_url: Some(format!("goggalaxy://openGameView/{id}")),
                ..Default::default()
            });
        }
        return Ok(Detection { client_path: galaxy.map(|p| p.to_string_lossy().into_owned()), games, note: None });
    }
    #[allow(unreachable_code)]
    Ok(Detection::not_installed())
}
