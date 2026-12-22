//! Demo library for macOS development, compiled only into non-Windows debug builds; `STELLAR_DEMO=0` turns it off.

use super::Detection;
use crate::models::DetectedGame;
use rusqlite::{params, Connection};

/// Whether the demo library is on for this build.
pub fn enabled() -> bool {
    cfg!(all(not(windows), debug_assertions)) && std::env::var("STELLAR_DEMO").map(|v| v != "0").unwrap_or(true)
}

/// (title, source id, install size in GB, installed, imported Steam minutes, update state)
type Row = (&'static str, &'static str, f64, bool, i64, Option<&'static str>);

const STEAM: &[Row] = &[
    ("Cyberpunk 2077", "1091500", 71.4, true, 4_312, None),
    ("ELDEN RING", "1245620", 49.2, true, 6_780, None),
    ("Baldur's Gate 3", "1086940", 122.0, true, 9_145, Some("updateRequired")),
    ("Red Dead Redemption 2", "1174180", 119.6, true, 3_020, None),
    ("Grand Theft Auto V Legacy", "271590", 95.8, true, 11_420, None),
    ("Counter-Strike 2", "730", 33.1, true, 24_610, None),
    ("HELLDIVERS 2", "553850", 61.7, true, 2_105, Some("downloading")),
    ("Hades", "1145360", 15.3, true, 1_880, None),
    ("Stardew Valley", "413150", 0.6, true, 5_230, None),
    ("Hollow Knight", "367520", 9.1, true, 2_460, None),
    ("Balatro", "2379780", 0.2, true, 1_310, None),
    ("Deep Rock Galactic", "548430", 3.8, true, 3_870, None),
    ("Black Myth: Wukong", "2358720", 129.5, true, 1_240, None),
    ("Terraria", "105600", 0.5, false, 2_790, None),
    ("Portal 2", "620", 11.8, false, 960, None),
];

const EPIC: &[Row] = &[
    ("Fortnite", "Fortnite", 34.0, true, 0, None),
    ("Rocket League", "Sugar", 26.5, true, 0, None),
    ("Alan Wake 2", "Hydra", 90.2, true, 0, None),
    ("Hogwarts Legacy", "fa4240e57a3c46b39f169041b7811293", 79.1, true, 0, None),
];

const XBOX: &[Row] = &[
    ("Forza Horizon 5", "Microsoft.624F8B84B80_8wekyb3d8bbwe", 131.0, true, 0, None),
    ("Halo Infinite", "Microsoft.254428597CFE2_8wekyb3d8bbwe", 48.6, true, 0, None),
    ("Sea of Thieves", "Microsoft.SeaofThieves_8wekyb3d8bbwe", 76.3, true, 0, None),
];

const GOG: &[Row] = &[
    ("The Witcher 3: Wild Hunt", "1207664663", 51.0, true, 0, None),
    ("Disco Elysium", "1771589310", 19.4, true, 0, None),
];

const EA: &[Row] = &[
    ("Apex Legends", "Origin.OFR.50.0002694", 74.9, true, 0, None),
    ("EA SPORTS FC 25", "Origin.OFR.50.0005436", 52.7, true, 0, None),
];

const UBISOFT: &[Row] = &[
    ("Tom Clancy's Rainbow Six Siege", "635", 85.4, true, 0, None),
    ("Assassin's Creed Valhalla", "13504", 103.0, true, 0, None),
];

const BATTLENET: &[Row] = &[
    ("Overwatch 2", "Pro", 46.0, true, 0, None),
    ("Diablo IV", "Fen", 88.3, true, 0, None),
];

const RIOT: &[Row] = &[
    ("VALORANT", "valorant", 41.2, true, 0, None),
    ("League of Legends", "league_of_legends", 22.6, true, 0, None),
];

fn rows(platform: &str) -> Option<&'static [Row]> {
    Some(match platform {
        "steam" => STEAM,
        "epic" => EPIC,
        "xbox" => XBOX,
        "gog" => GOG,
        "ea" => EA,
        "ubisoft" => UBISOFT,
        "battlenet" => BATTLENET,
        "riot" => RIOT,
        _ => return None,
    })
}

fn folder(title: &str) -> String {
    title.chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect()
}

/// The demo games for one platform, or `None` when the demo is off or the platform has none.
pub fn detect(platform: &str) -> Option<Detection> {
    if !enabled() {
        return None;
    }
    let list = rows(platform)?;
    let days_ago = |d: i64| chrono::Utc::now().timestamp_millis() - d * 86_400_000;
    let games = list
        .iter()
        .enumerate()
        .map(|(i, &(title, id, gb, installed, imported, update))| {
            let dir = folder(title);
            let (install_path, launch_uri, store_url) = match platform {
                "steam" => (
                    format!(r"C:\Program Files (x86)\Steam\steamapps\common\{dir}"),
                    Some(format!("steam://rungameid/{id}")),
                    Some(format!("https://store.steampowered.com/app/{id}")),
                ),
                "epic" => (format!(r"C:\Program Files\Epic Games\{dir}"), Some(format!("com.epicgames.launcher://apps/{id}?action=launch&silent=true")), None),
                "xbox" => (format!(r"C:\XboxGames\{dir}\Content"), Some(format!(r"shell:AppsFolder\{id}!Game")), None),
                "gog" => (format!(r"C:\Program Files (x86)\GOG Galaxy\Games\{dir}"), None, None),
                "ea" => (format!(r"C:\Program Files\EA Games\{dir}"), Some(format!("origin2://game/launch?offerIds={id}")), None),
                "ubisoft" => (format!(r"C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\{dir}"), Some(format!("uplay://launch/{id}/0")), None),
                "battlenet" => (format!(r"C:\Program Files (x86)\{dir}"), Some(format!("battlenet://{id}")), None),
                _ => (format!(r"C:\Riot Games\{dir}"), None, None),
            };
            DetectedGame {
                source: super::ALL.iter().find(|p| **p == platform).copied().unwrap_or("standalone"),
                source_id: id.to_string(),
                title: title.to_string(),
                install_path: installed.then_some(install_path),
                install_size: installed.then_some((gb * 1_073_741_824.0) as i64),
                installed,
                launch_uri,
                store_url,
                imported_playtime_min: (imported > 0).then_some(imported),
                imported_last_played: (imported > 0).then(|| days_ago(3 + i as i64 * 9)),
                update_state: update.map(str::to_string),
                ..Default::default()
            }
        })
        .collect();
    Some(Detection { client_path: Some(format!("Demo {platform} client")), games, note: Some("Demo library (macOS development build)".into()) })
}

/// Small deterministic random numbers, so the demo history looks the same every run.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

/// Fills about four months of play sessions and recent activity, once per database.
pub fn seed_history(conn: &Connection) {
    if !enabled() || crate::db::setting_bool(conn, "demoHistorySeeded", false) {
        return;
    }
    let ids: Vec<i64> = conn
        .prepare("SELECT id FROM games WHERE installed = 1 AND merged_into IS NULL AND source <> 'standalone' ORDER BY id")
        .and_then(|mut s| s.query_map([], |r| r.get(0)).map(|it| it.filter_map(Result::ok).collect()))
        .unwrap_or_default();
    if ids.is_empty() {
        return;
    }
    // A handful of favourites get most of the play time, like a real library.
    let weight = |i: usize| -> u64 { if i.is_multiple_of(5) { 8 } else if i.is_multiple_of(3) { 3 } else { 1 } };
    let total: u64 = (0..ids.len()).map(weight).sum();
    let mut rng = Rng(0x5EED_57E1_1A2B_3C4D);
    let day = 86_400_000i64;
    let today = chrono::Local::now().date_naive().and_hms_opt(0, 0, 0).unwrap().and_local_timezone(chrono::Local).unwrap().timestamp_millis();
    let tx = conn.unchecked_transaction();
    for d in (1..=120i64).rev() {
        // Weekends are busier; some days nothing is played.
        let weekday = (today / day - d + 4).rem_euclid(7); // 0 = Thursday … only the pattern matters
        let sessions = if rng.below(10) < 3 { 0 } else if weekday >= 5 { 1 + rng.below(3) } else { rng.below(2) + (rng.below(3) == 0) as u64 };
        let mut at = today - d * day + (17 + rng.below(4) as i64) * 3_600_000 + rng.below(60) as i64 * 60_000;
        for _ in 0..sessions {
            let mut pick = rng.below(total);
            let mut idx = 0;
            while pick >= weight(idx) {
                pick -= weight(idx);
                idx += 1;
            }
            let id = ids[idx];
            let secs = (25 + rng.below(150)) as i64 * 60;
            let _ = conn.execute(
                "INSERT INTO sessions (game_id, started_at, ended_at, duration_sec, kind) VALUES (?1, ?2, ?3, ?4, 'tracked')",
                params![id, at, at + secs * 1000, secs],
            );
            if d <= 14 {
                let _ = conn.execute(
                    "INSERT INTO activity (game_id, kind, detail, created_at) VALUES (?1, 'played', ?2, ?3)",
                    params![id, (secs / 60).to_string(), at + secs * 1000],
                );
            }
            at += secs * 1000 + (10 + rng.below(50)) as i64 * 60_000;
        }
    }
    for &id in ids.iter().step_by(4).take(5) {
        let _ = conn.execute("UPDATE games SET favorite = 1 WHERE id = ?1", [id]);
    }
    let _ = crate::db::set_setting(conn, "demoHistorySeeded", &serde_json::Value::Bool(true));
    if let Ok(tx) = tx {
        let _ = tx.commit();
    }
    log::info!("demo: seeded play history for {} games", ids.len());
}
