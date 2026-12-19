//! Writing files so that a crash or a power cut can't leave them blank or half written.

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// Writes a file and waits until it's on the disk for real.
pub fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::File::create(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Replaces a file in one step: whatever happens, it holds either the old contents or the new ones.
pub fn replace(path: &Path, bytes: impl AsRef<[u8]>) -> std::io::Result<()> {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".stellar-tmp");
    let tmp: PathBuf = path.with_file_name(name);
    write_synced(&tmp, bytes.as_ref()).and_then(|_| std::fs::rename(&tmp, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Waits until a file that was written already is on the disk for real.
pub fn sync(path: &Path) -> std::io::Result<()> {
    let open = || std::fs::OpenOptions::new().write(true).open(path);
    match open() {
        // A copy of a write-protected file is one too, which Stellar's own copies never need to be.
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            let mut p = std::fs::metadata(path)?.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            p.set_readonly(false);
            std::fs::set_permissions(path, p)?;
            open()?.sync_all()
        }
        f => f?.sync_all(),
    }
}

/// Whether a file has a size but nothing in it: what a power cut leaves of one that wasn't on the disk yet.
pub fn is_blank(file: &Path) -> bool {
    let Ok(mut f) = std::fs::File::open(file) else { return false };
    let mut buf = [0u8; 8192];
    let mut any = false;
    while let Ok(n) = f.read(&mut buf) {
        if n == 0 {
            return any;
        }
        if buf[..n].iter().any(|b| *b != 0) {
            return false;
        }
        any = true;
    }
    false
}

/// Whether a file is empty or starts with nothing but zeros, which no picture does.
pub fn starts_blank(file: &Path) -> bool {
    let mut head = [0u8; 16];
    match std::fs::File::open(file).and_then(|mut f| f.read(&mut head)) {
        Ok(n) => head[..n].iter().all(|b| *b == 0),
        Err(_) => false,
    }
}

/// Whether the last part of a file is blank: a download cut off by a power cut, with its size already set.
pub fn ends_blank(file: &Path) -> bool {
    let check = || -> std::io::Result<bool> {
        let mut f = std::fs::File::open(file)?;
        let n = f.metadata()?.len().min(4096);
        let mut buf = vec![0u8; n as usize];
        f.seek(SeekFrom::End(-(n as i64)))?;
        f.read_exact(&mut buf)?;
        Ok(n > 0 && buf.iter().all(|b| *b == 0))
    };
    check().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_replaced_whole_and_damage_is_noticed() {
        let d = std::env::temp_dir().join(format!("stellar-safe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("a.json");
        replace(&f, "one").unwrap();
        // What a crash left of an earlier try is simply written over.
        std::fs::write(d.join("a.json.stellar-tmp"), [0u8; 90]).unwrap();
        replace(&f, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "two");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        assert!(!is_blank(&f) && !starts_blank(&f) && !ends_blank(&f));
        std::fs::write(&f, vec![0u8; 20_000]).unwrap();
        assert!(is_blank(&f) && starts_blank(&f) && ends_blank(&f));
        // Written up to a point and blank from there.
        let mut half = vec![7u8; 20_000];
        half[8192..].fill(0);
        std::fs::write(&f, half).unwrap();
        assert!(!is_blank(&f) && !starts_blank(&f) && ends_blank(&f));
        std::fs::write(&f, b"").unwrap();
        assert!(!is_blank(&f) && starts_blank(&f));
        assert!(!starts_blank(&d.join("missing")) && !ends_blank(&d.join("missing")));
        let _ = std::fs::remove_dir_all(&d);
    }
}
