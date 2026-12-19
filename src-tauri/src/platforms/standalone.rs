//! Standalone games: executables the user adds by hand. We only verify they still exist.

use super::Detection;
use crate::models::DetectedGame;
use std::path::Path;

pub fn exists(exe: &str) -> bool {
    Path::new(exe).is_file()
}

pub fn detected_from_exe(exe: &str, title: Option<String>) -> Result<DetectedGame, String> {
    let p = Path::new(exe);
    if !p.is_file() {
        return Err("That file doesn't exist".into());
    }
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !["exe", "bat", "cmd", "lnk", "url"].contains(&ext.as_str()) {
        return Err("Choose a program, shortcut or batch file".into());
    }
    let dir = p.parent().map(|d| d.to_string_lossy().into_owned());
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| {
        // Prefer the containing folder name ("Hollow Knight\hollow_knight.exe" → "Hollow Knight")
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        p.parent()
            .and_then(|d| d.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !["bin", "binaries", "win64", "x64", "game"].contains(&n.to_lowercase().as_str()))
            .filter(|_| !p.parent().is_some_and(|d| crate::launcher::is_shared_folder(&d.to_string_lossy())))
            .unwrap_or(stem)
    });
    Ok(DetectedGame {
        source: "standalone",
        source_id: exe.to_lowercase(),
        title,
        install_path: dir.clone(),
        installed: true,
        exe_path: Some(exe.to_string()),
        working_dir: dir,
        ..Default::default()
    })
}

pub fn detect() -> Result<Detection, String> {
    // Standalone entries are refreshed directly from the database (see scanner).
    Ok(Detection { client_path: None, games: vec![], note: None })
}
