//! What a crash does to a GTA VI save folder, and writing back the small files it blanks from the progress itself.

use super::saves::files_of;
use crate::safe::{is_blank, write_synced};
use std::path::{Path, PathBuf};

/// The files of one version of a save slot, as VODKA, LarpCity and the other Victory builds keep them.
const PARTS: [&str; 4] = ["0", "1", "blobs", "manifest"];

/// The header of the progress file, with the game's own checksum over it.
const HEADER: usize = 0x170;
const ABOUT: usize = 0x128;

/// Whether a file belongs to a save slot's version, where no part is ever blank.
fn is_part(file: &Path) -> bool {
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    PARTS.contains(&name.as_str()) && file.parent().is_some_and(|d| PARTS.iter().filter(|p| d.join(p).is_file()).count() >= 3)
}

/// The files of a save that a crash damaged; another build's own blank file among good ones isn't damage.
pub(super) fn damage(dir: &Path) -> Vec<PathBuf> {
    let files = files_of(dir);
    let blank: Vec<PathBuf> = files.iter().filter(|f| is_blank(f)).cloned().collect();
    if blank.len() * 2 > files.len() {
        return blank;
    }
    blank.into_iter().filter(|f| is_part(f)).collect()
}

/// Swaps slots a crash damaged for the ones in a good save, so newer progress in the other slots isn't lost with them.
pub(super) fn patch(dir: &Path, good: &Path) -> bool {
    for f in damage(dir) {
        let Some(slot) = f.parent().and_then(Path::parent).filter(|s| is_part(&f) && *s != dir) else { return false };
        let Ok(rel) = slot.strip_prefix(dir) else { return false };
        // Several parts of one slot can be damaged: it's only swapped once.
        if slot.exists() && std::fs::remove_dir_all(slot).is_err() {
            return false;
        }
        let kept = good.join(rel);
        if kept.is_dir() && super::copy_tree(&kept, slot).is_err() {
            return false;
        }
    }
    whole(dir)
}

/// A folder with files, none of them damaged.
pub(super) fn whole(dir: &Path) -> bool {
    !files_of(dir).is_empty() && damage(dir).is_empty()
}

/// The game's checksum. The save layout comes from Noamb15's gta6-ps5-to-victory (MIT), checked against real saves.
fn joaat(bytes: &[u8], seed: u32) -> u32 {
    let mut h = seed;
    for b in bytes {
        h = h.wrapping_add(*b as i8 as i32 as u32);
        h = h.wrapping_add(h << 10);
        h ^= h >> 6;
    }
    h = h.wrapping_add(h << 3);
    h ^= h >> 11;
    h.wrapping_add(h << 15)
}

fn word(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

/// Whether a progress file is exactly as the game wrote it, as far as its own header tells, with no part left blank.
fn intact(d: &[u8]) -> bool {
    if d.len() < HEADER || &d[..4] != b"ASAV" || word(d, 0x14) as usize != HEADER || word(d, 0x168) as usize != d.len() {
        return false;
    }
    let mut head = d[..HEADER].to_vec();
    head[0x160..0x164].fill(0);
    joaat(&head, 0x4BF6_72ED) == word(d, 0x160) && !d.as_chunks::<4096>().0.iter().any(|c| c.iter().all(|b| *b == 0))
}

/// The file that describes the progress to the game's menu, made from the progress itself.
fn about(d: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; ABOUT];
    f[..4].copy_from_slice(&6u32.to_le_bytes());
    f[4..8].copy_from_slice(&(d.len() as u32).to_le_bytes());
    f[8..12].copy_from_slice(&joaat(d, 0).to_le_bytes());
    for (to, from) in [(0x10..0x18, 0x20..0x28), (0x18..0x1c, 0x154..0x158), (0x1c..0x20, 0x18..0x1c), (0x20..0x24, 0x1c..0x20), (0x24..0x124, 0x28..0x128)] {
        f[to].copy_from_slice(&d[from]);
    }
    let sum = [0x10..0x18, 0x24..0x124, 0x18..0x1c, 0x1c..0x20, 0x20..0x24, 0x08..0x0c].into_iter().fold(0, |h, r| joaat(&f[r], h));
    f[0x0c..0x10].copy_from_slice(&sum.to_le_bytes());
    f
}

fn manifest(slot: &str) -> Vec<u8> {
    [slot, slot, "Save Game Data", "Save Game Header"].iter().flat_map(|s| [&(s.len() as u32).to_le_bytes()[..], s.as_bytes()].concat()).collect()
}

/// Writes back the small files a crash blanked when their progress file is intact; true if all is whole again.
pub(super) fn mend(dir: &Path) -> bool {
    for f in damage(dir) {
        let Some(v) = f.parent() else { return false };
        let slot = v.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().split('~').next().unwrap_or("").to_string()).unwrap_or_default();
        let Some(d) = std::fs::read(v.join("0")).ok().filter(|d| intact(d)) else { return false };
        let made = match f.file_name().and_then(|n| n.to_str()) {
            Some("1") => about(&d),
            Some("blobs") => 2u32.to_le_bytes().to_vec(),
            Some("manifest") if !slot.is_empty() => manifest(&slot),
            _ => return false,
        };
        // A different size means this build writes them another way, so it's left alone.
        if std::fs::metadata(&f).map(|m| m.len() as usize != made.len()).unwrap_or(true) || write_synced(&f, &made).is_err() {
            return false;
        }
    }
    whole(dir)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// A progress file with a right header, as the game would write it.
    pub fn progress(text: &str) -> Vec<u8> {
        let mut d = vec![0u8; HEADER];
        d[..4].copy_from_slice(b"ASAV");
        d[0x14..0x18].copy_from_slice(&(HEADER as u32).to_le_bytes());
        d[0x20..0x28].copy_from_slice(&0x1234_5678_9abcu64.to_le_bytes());
        d[0x28..0x2a].copy_from_slice(b"A\0");
        d.extend(text.as_bytes());
        let len = (d.len() as u32).to_le_bytes();
        d[0x168..0x16c].copy_from_slice(&len);
        let sum = joaat(&d[..HEADER], 0x4BF6_72ED).to_le_bytes();
        d[0x160..0x164].copy_from_slice(&sum);
        d
    }

    /// Writes one whole version of a slot.
    pub fn slot(dir: &Path, name: &str, version: u32, text: &str) -> PathBuf {
        let v = dir.join("u/0").join(format!("{name}~0123456789abcdef")).join(format!("v{version}"));
        std::fs::create_dir_all(&v).unwrap();
        let d = progress(text);
        for (part, bytes) in [("1", about(&d)), ("blobs", 2u32.to_le_bytes().to_vec()), ("manifest", manifest(name)), ("0", d)] {
            std::fs::write(v.join(part), bytes).unwrap();
        }
        v
    }

    /// Leaves a file as a power cut does: its size is there, what was in it isn't.
    pub fn blank(f: &Path) {
        std::fs::write(f, vec![0u8; std::fs::metadata(f).unwrap().len() as usize]).unwrap();
    }

    #[test]
    fn blanked_files_are_written_back_from_intact_progress_only() {
        let d = std::env::temp_dir().join(format!("stellar-savefix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let v = slot(&d, "SARC0000", 4, "midnight");
        let before: Vec<Vec<u8>> = PARTS.iter().map(|p| std::fs::read(v.join(p)).unwrap()).collect();
        assert!(whole(&d) && mend(&d));
        ["1", "blobs", "manifest"].iter().for_each(|p| blank(&v.join(p)));
        assert_eq!(damage(&d).len(), 3);
        assert!(mend(&d));
        assert_eq!(PARTS.iter().map(|p| std::fs::read(v.join(p)).unwrap()).collect::<Vec<_>>(), before);
        // One blank part alone counts as damage too.
        blank(&v.join("blobs"));
        assert_eq!(damage(&d), vec![v.join("blobs")]);
        // The progress itself changed or blank: nothing is made up.
        let mut bad = before[0].clone();
        bad[0x30] = 9;
        std::fs::write(v.join("0"), &bad).unwrap();
        assert!(!mend(&d));
        blank(&v.join("0"));
        assert!(!mend(&d) && !whole(&d));
        // Another build's own blank file among good ones is how it is.
        let other = d.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("a"), "x").unwrap();
        std::fs::write(other.join("b"), "y").unwrap();
        std::fs::write(other.join("c"), [0u8; 8]).unwrap();
        assert!(whole(&other));
        let _ = std::fs::remove_dir_all(&d);
    }
}
