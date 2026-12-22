//! How far a save is in the story. The game writes it into every progress file: the percentage it shows itself,
//! the mission finished last and when it was saved.

use super::saves::files_of;
use serde::Serialize;
use std::io::Read;
use std::path::Path;

/// The header every progress file starts with; savefix.rs knows the rest of it.
const HEADER: usize = 0x170;
const SAVED: usize = 0x20;
const TITLE: std::ops::Range<usize> = 0x28..0x128;
const FLAGS: usize = 0x150;
const PERCENT: usize = 0x158;
/// The game saved it itself, and says so in front of the mission's name.
const AUTOSAVE: u32 = 0x10000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Story {
    pub percent: f32,
    /// The mission finished last, in the language the game was played in; none before the first one.
    pub mission: Option<String>,
    pub autosave: bool,
    /// When this was saved.
    pub at: i64,
}

fn word(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// What a progress file's header says; none for anything that isn't one.
fn read(b: &[u8]) -> Option<Story> {
    if b.len() < HEADER || &b[..4] != b"ASAV" || word(b, 0x14) as usize != HEADER {
        return None;
    }
    let percent = f32::from_bits(word(b, PERCENT));
    if !(0.0..=100.0).contains(&percent) {
        return None;
    }
    let units: Vec<u16> = b[TITLE].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|u| *u != 0).collect();
    let title = String::from_utf16_lossy(&units);
    let autosave = word(b, FLAGS) & AUTOSAVE != 0;
    // "(Autosave) Mami Knows Best", in whatever language.
    let name = if autosave && title.starts_with(['(', '（']) { title.split_once([')', '）']).map_or(title.as_str(), |(_, n)| n) } else { &title }.trim();
    let mission = (!name.is_empty() && !name.contains('\u{FFFD}') && !name.contains(char::is_control)).then(|| name.to_string());
    Some(Story { percent, mission, autosave, at: word(b, SAVED) as i64 * 1000 })
}

/// The newest progress in a save: its slots are SARC0000 to SARC0014, and SARC0015 is the game's own.
pub(crate) fn of(save: &Path) -> Option<Story> {
    files_of(save)
        .into_iter()
        .filter(|f| f.file_name().is_some_and(|n| n == "0") && f.parent().and_then(Path::parent).and_then(Path::file_name).is_some_and(|s| s.to_string_lossy().starts_with("SARC")))
        .filter_map(|f| {
            let mut head = [0u8; HEADER];
            std::fs::File::open(f).ok()?.read_exact(&mut head).ok()?;
            read(&head)
        })
        .max_by_key(|s| s.at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(title: &str, percent: f32, flags: u32, at: u32) -> Vec<u8> {
        let mut b = vec![0u8; HEADER + 40];
        b[..4].copy_from_slice(b"ASAV");
        b[0x14..0x18].copy_from_slice(&(HEADER as u32).to_le_bytes());
        b[SAVED..SAVED + 4].copy_from_slice(&at.to_le_bytes());
        for (i, u) in title.encode_utf16().enumerate() {
            b[TITLE.start + i * 2..TITLE.start + i * 2 + 2].copy_from_slice(&u.to_le_bytes());
        }
        b[FLAGS..FLAGS + 4].copy_from_slice(&flags.to_le_bytes());
        b[PERCENT..PERCENT + 4].copy_from_slice(&percent.to_le_bytes());
        b
    }

    #[test]
    fn a_header_says_how_far_the_story_is() {
        let s = read(&header("Dubious Provenance", 49.5, 0, 1_796_036_654)).unwrap();
        assert_eq!((s.percent, s.mission.as_deref(), s.autosave, s.at), (49.5, Some("Dubious Provenance"), false, 1_796_036_654_000));
        let s = read(&header("(Autosave) Mami Knows Best", 45.54, AUTOSAVE, 5)).unwrap();
        assert_eq!((s.mission.as_deref(), s.autosave), (Some("Mami Knows Best"), true));
        assert_eq!(read(&header("(Auto) Bye bye Don", 20.79, AUTOSAVE, 5)).unwrap().mission.as_deref(), Some("Bye bye Don"));
        // Nothing finished yet, and files that are something else.
        assert_eq!(read(&header("", 0.0, 0, 5)).unwrap().mission, None);
        assert!(read(&header("x", f32::NAN, 0, 5)).is_none() && read(&header("x", 180.0, 0, 5)).is_none());
        assert!(read(b"ASAV").is_none() && read(&vec![0u8; 2000]).is_none());
    }

    #[test]
    fn the_newest_slot_counts_and_only_the_games_own_slots() {
        let d = std::env::temp_dir().join(format!("stellar-story-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for (slot, h) in [
            ("SARC0000~a/v5", header("Buck Me", 13.86, 0, 100)),
            ("SARC0015~b/v90", header("(Autosave) Moses", 30.69, AUTOSAVE, 300)),
            ("SARC0001~c/v2", header("Pipework", 7.92, 0, 200)),
            ("SIXM0000~d/v1", header("The End of the Road", 100.0, 0, 900)),
            ("Player~e/v7", header("Player", 0.0, 0, 950)),
        ] {
            let at = d.join("0009").join(slot);
            std::fs::create_dir_all(&at).unwrap();
            std::fs::write(at.join("0"), h).unwrap();
            std::fs::write(at.join("1"), b"rest").unwrap();
        }
        let s = of(&d).unwrap();
        assert_eq!((s.mission.as_deref(), s.percent), (Some("Moses"), 30.69));
        assert!(of(&d.join("nothing")).is_none());
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// The saves on this PC: cargo test story_of_the_saves -- --ignored --nocapture
    #[test]
    #[ignore]
    fn story_of_the_saves_here() {
        let root = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.stellar.launcher").join("gta6").join("saves");
        for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
            let t = std::time::Instant::now();
            println!("{:?} {:?} in {:?}", e.file_name(), of(&e.path().join("files")), t.elapsed());
        }
    }
}
