use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: i64,
    pub source: String,
    pub source_id: String,
    pub title: String,
    pub sort_title: String,
    pub developer: Option<String>,
    pub publisher: Option<String>,
    pub release_date: Option<String>,
    pub genres: Vec<String>,
    pub description: Option<String>,
    pub install_path: Option<String>,
    pub install_size: Option<i64>,
    pub installed: bool,
    pub launch_uri: Option<String>,
    pub exe_path: Option<String>,
    pub working_dir: Option<String>,
    pub launch_args: Option<String>,
    /// The same three as the player set them, if they did.
    pub own_exe: Option<String>,
    pub own_dir: Option<String>,
    pub own_args: Option<String>,
    pub store_url: Option<String>,
    pub cover_url: Option<String>,
    pub hero_url: Option<String>,
    pub logo_url: Option<String>,
    pub favorite: bool,
    pub hidden: bool,
    pub exclude_tracking: bool,
    pub added_at: i64,
    pub last_played_at: Option<i64>,
    pub imported_playtime_min: Option<i64>,
    pub tracked_playtime_sec: i64,
    pub tracked_sessions: i64,
    pub update_state: Option<String>,
    pub merged_into: Option<i64>,
    /// HLS stream of the game's main trailer (Steam or Microsoft Store), if one exists.
    pub trailer_url: Option<String>,
    pub trailer_poster: Option<String>,
    /// PEGI age rating: "3", "7", "12", "16", "18", or "!" (parental guidance recommended).
    pub pegi_rating: Option<String>,
    pub pegi_descriptors: Vec<String>,
    pub collections: Vec<i64>,
}

/// User edits to a game. `Some(None)` clears a field back to the detected value.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePatch {
    pub title: Option<String>,
    #[serde(default, with = "double_option")]
    pub developer: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub publisher: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub release_date: Option<Option<String>>,
    pub genres: Option<Vec<String>>,
    #[serde(default, with = "double_option")]
    pub description: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub cover_url: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub hero_url: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub exe_path: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub working_dir: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub launch_args: Option<Option<String>>,
    pub favorite: Option<bool>,
    pub hidden: Option<bool>,
    pub exclude_tracking: Option<bool>,
}

mod double_option {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Ok(Some(Option::deserialize(d)?))
    }
}

/// A game found on disk by a platform detector.
#[derive(Debug, Clone, Default)]
pub struct DetectedGame {
    pub source: &'static str,
    pub source_id: String,
    pub title: String,
    pub install_path: Option<String>,
    pub install_size: Option<i64>,
    pub installed: bool,
    pub launch_uri: Option<String>,
    pub exe_path: Option<String>,
    pub working_dir: Option<String>,
    pub launch_args: Option<String>,
    pub store_url: Option<String>,
    pub cover_url: Option<String>,
    pub hero_url: Option<String>,
    pub logo_url: Option<String>,
    pub imported_playtime_min: Option<i64>,
    pub imported_last_played: Option<i64>,
    pub update_state: Option<String>,
    pub developer: Option<String>,
    pub publisher: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub is_smart: bool,
    pub rules: Option<serde_json::Value>,
    pub created_at: i64,
    pub game_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: i64,
    pub game_id: i64,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub duration_sec: i64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub id: i64,
    pub game_id: Option<i64>,
    pub kind: String,
    pub detail: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppNotification {
    pub id: i64,
    pub category: String,
    pub title: String,
    pub body: String,
    pub link: Option<String>,
    pub read: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanError {
    pub platform: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub running: bool,
    pub phase: String,
    pub platform: Option<String>,
    pub done: usize,
    pub total: usize,
    pub found: usize,
    pub added: usize,
    pub removed: usize,
    pub errors: Vec<ScanError>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformStatus {
    pub platform: String,
    pub detected: bool,
    pub client_path: Option<String>,
    pub game_count: i64,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub game_id: Option<i64>,
    pub title: String,
    pub source: String,
    pub state: String,
    pub bytes_done: Option<i64>,
    pub bytes_total: Option<i64>,
    /// Bytes written into the game's install folder so far, and the amount to write.
    pub bytes_written: Option<i64>,
    pub bytes_to_write: Option<i64>,
    /// The launcher's own measured download rate, in bytes per second, when it reports one.
    pub net_rate: Option<f64>,
    pub detail: Option<String>,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Lower-cased title without articles/punctuation for sorting.
pub fn sort_title(title: &str) -> String {
    let t = title.trim();
    let lower = t.to_lowercase();
    for p in ["the ", "a ", "an "] {
        if lower.starts_with(p) && lower.len() > p.len() + 1 {
            return lower[p.len()..].to_string();
        }
    }
    lower
}

/// Key used to spot the same game installed through different platforms.
pub fn normalize_title(title: &str) -> String {
    let mut s = title.to_lowercase();
    for sym in ["™", "®", "©"] {
        s = s.replace(sym, "");
    }
    s.chars().filter(|c| c.is_alphanumeric()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_titles_for_duplicate_detection() {
        assert_eq!(normalize_title("DOOM Eternal™"), "doometernal");
        assert_eq!(normalize_title("Doom: Eternal"), "doometernal");
        assert_ne!(normalize_title("Doom"), normalize_title("Doom Eternal"));
    }

    #[test]
    fn sort_title_ignores_leading_articles() {
        assert_eq!(sort_title("The Witcher 3"), "witcher 3");
        assert_eq!(sort_title("A Plague Tale"), "plague tale");
        assert_eq!(sort_title("Hades"), "hades");
    }
}
