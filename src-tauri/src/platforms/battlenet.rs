//! Battle.net: games from the Windows uninstall registry, launched with Battle.net.exe --exec and a launch code.

use super::util::*;
use super::Detection;
use crate::models::DetectedGame;
use std::path::PathBuf;

/// Launch codes by the id in a game's uninstall entry, which is the same in every language.
const BY_UID: &[(&str, &str)] = &[
    ("wow", "WoW"),
    ("wow_classic", "WoWC"),
    ("wow_classic_era", "WoWC"),
    ("fenris", "Fen"),
    ("diablo3", "D3"),
    ("osi", "OSI"),
    ("anbs", "ANBS"),
    ("prometheus", "Pro"),
    ("hs_beta", "WTCG"),
    ("heroes", "Hero"),
    ("s2", "S2"),
    ("s1", "S1"),
    ("w3", "W3"),
    ("auks", "AUKS"),
    ("odin", "ODIN"),
    ("lazarus", "LAZR"),
    ("zeus", "ZEUS"),
    ("viper", "VIPR"),
    ("fore", "FORE"),
    ("wlby", "WLBY"),
    ("rtro", "RTRO"),
];

/// And by name, for entries without a known id.
const PRODUCT_CODES: &[(&str, &str)] = &[
    ("world of warcraft", "WoW"),
    ("diablo iv", "Fen"),
    ("diablo iii", "D3"),
    ("diablo ii: resurrected", "OSI"),
    ("diablo immortal", "ANBS"),
    ("overwatch", "Pro"),
    ("hearthstone", "WTCG"),
    ("heroes of the storm", "Hero"),
    ("starcraft ii", "S2"),
    ("starcraft", "S1"),
    ("warcraft iii", "W3"),
];

pub fn client_path() -> Option<PathBuf> {
    let entry = uninstall_entries().into_iter().find(|e| e.display_name == "Battle.net")?;
    let exe = PathBuf::from(clean_path(&entry.install_location)).join("Battle.net.exe");
    if exe.exists() {
        return Some(exe);
    }
    let fallback = PathBuf::from(r"C:\Program Files (x86)\Battle.net\Battle.net.exe");
    fallback.exists().then_some(fallback)
}

/// The launch code from an uninstall entry: its id first, then its name.
fn code_of(uninstall: &str, title: &str) -> Option<&'static str> {
    let uid = uninstall.to_lowercase().split("--uid=").nth(1).map(|r| r.split([' ', '"']).next().unwrap_or("").to_string()).unwrap_or_default();
    BY_UID.iter().find(|(u, _)| *u == uid).map(|(_, c)| *c).or_else(|| product_code(title))
}

pub fn product_code(title: &str) -> Option<&'static str> {
    let t = title.to_lowercase();
    // "World of Warcraft Classic" isn't World of Warcraft.
    if t.contains("classic") {
        return None;
    }
    // Longest match first so "StarCraft II" is not matched as "StarCraft".
    let mut best: Option<(&str, &str)> = None;
    for (name, code) in PRODUCT_CODES {
        if t.starts_with(name) && best.map(|(n, _)| name.len() > n.len()).unwrap_or(true) {
            best = Some((name, code));
        }
    }
    best.map(|(_, c)| c)
}

pub fn detect() -> Result<Detection, String> {
    let client = client_path();
    let mut games = vec![];
    for e in uninstall_entries() {
        let us = e.uninstall_string.to_lowercase();
        if !(us.contains("battle.net") && us.contains("--uid")) || e.display_name == "Battle.net" {
            continue;
        }
        let install = clean_path(&e.install_location);
        if install.is_empty() {
            continue;
        }
        let code = code_of(&e.uninstall_string, &e.display_name);
        let (exe_path, launch_args) = match (&client, code) {
            (Some(c), Some(code)) => (Some(c.to_string_lossy().into_owned()), Some(format!("--exec=\"launch {code}\""))),
            _ => (None, None),
        };
        games.push(DetectedGame {
            source: "battlenet",
            source_id: e.key.clone(),
            title: e.display_name.clone(),
            installed: PathBuf::from(&install).exists(),
            install_path: Some(install),
            install_size: e.estimated_size_kb.map(|kb| kb * 1024),
            exe_path,
            launch_args,
            // Without a code, Battle.net itself opens and the game is one click away there.
            launch_uri: Some(format!("battlenet://{}", code.unwrap_or_default())),
            publisher: Some("Blizzard Entertainment".into()),
            ..Default::default()
        });
    }
    if client.is_none() && games.is_empty() {
        return Ok(Detection::not_installed());
    }
    Ok(Detection { client_path: client.map(|p| p.to_string_lossy().into_owned()), games, note: None })
}

#[cfg(test)]
mod tests {
    #[test]
    fn picks_most_specific_product_code() {
        assert_eq!(super::product_code("StarCraft II"), Some("S2"));
        assert_eq!(super::product_code("StarCraft"), Some("S1"));
        assert_eq!(super::product_code("Overwatch 2"), Some("Pro"));
        assert_eq!(super::product_code("Unknown Game"), None);
        let un = |uid: &str| format!("\"C:\\ProgramData\\Battle.net\\Agent\\Blizzard Uninstaller.exe\" --lang=deDE --uid={uid} --displayname=\"x\"");
        assert_eq!(super::code_of(&un("wow_classic"), "World of Warcraft Classic"), Some("WoWC"));
        assert_eq!(super::code_of(&un("osi"), "Diablo II: Wiederauferstanden"), Some("OSI"));
        assert_eq!(super::code_of(&un("new_game"), "World of Warcraft Classic"), None);
    }
}
