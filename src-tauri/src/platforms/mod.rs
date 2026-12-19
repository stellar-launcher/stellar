//! Platform detection adapters; each reads only local, user-accessible data (registry, manifests, config files).

pub mod battlenet;
pub mod demo;
pub mod ea;
pub mod epic;
pub mod gog;
pub mod riot;
pub mod standalone;
pub mod steam;
pub mod ubisoft;
pub mod util;
pub mod vdf;
pub mod xbox;

use crate::models::DetectedGame;
use std::path::PathBuf;

pub const ALL: &[&str] = &["steam", "epic", "xbox", "gog", "ea", "ubisoft", "battlenet", "riot", "standalone"];

pub struct Detection {
    pub client_path: Option<String>,
    pub games: Vec<DetectedGame>,
    pub note: Option<String>,
}

impl Detection {
    pub fn not_installed() -> Self {
        Detection { client_path: None, games: vec![], note: None }
    }
    pub fn found_anything(&self) -> bool {
        self.client_path.is_some() || !self.games.is_empty()
    }
}

pub fn detect(platform: &str) -> Result<Detection, String> {
    if let Some(d) = demo::detect(platform) {
        return Ok(d);
    }
    match platform {
        "steam" => steam::detect(),
        "epic" => epic::detect(),
        "xbox" => xbox::detect(),
        "gog" => gog::detect(),
        "ea" => ea::detect(),
        "ubisoft" => ubisoft::detect(),
        "battlenet" => battlenet::detect(),
        "riot" => riot::detect(),
        "standalone" => standalone::detect(),
        other => Err(format!("Unknown platform {other}")),
    }
}

/// How to open a platform's own client (for "Open launcher" actions).
pub fn client_open_target(platform: &str) -> Option<String> {
    match platform {
        "steam" => Some("steam://open/games".into()),
        "epic" => Some("com.epicgames.launcher://apps".into()),
        "xbox" => xbox::client_path().map(|p| p.to_string_lossy().into_owned()),
        "gog" => gog::client_path().map(path_str),
        "ea" => ea::client_path().map(path_str),
        "ubisoft" => Some("uplay://".into()),
        "battlenet" => battlenet::client_path().map(path_str),
        "riot" => riot::client_path().map(path_str),
        _ => None,
    }
}

fn path_str(p: PathBuf) -> String {
    p.to_string_lossy().into_owned()
}
