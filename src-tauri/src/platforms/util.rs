//! Shared helpers for platform detectors.

use std::path::{Path, PathBuf};

#[cfg(windows)]
pub use winreg::{enums::*, RegKey};

#[cfg(windows)]
pub fn reg_str(root: &RegKey, path: &str, name: &str) -> Option<String> {
    root.open_subkey(path).ok()?.get_value::<String, _>(name).ok()
}

#[cfg(windows)]
pub fn hklm() -> RegKey {
    RegKey::predef(HKEY_LOCAL_MACHINE)
}

#[cfg(windows)]
pub fn hkcu() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

/// An entry from the Windows "Apps & features" uninstall registry.
#[derive(Debug, Clone, Default)]
pub struct UninstallEntry {
    pub key: String,
    pub display_name: String,
    pub publisher: String,
    pub install_location: String,
    pub uninstall_string: String,
    pub estimated_size_kb: Option<i64>,
}

#[cfg(windows)]
pub fn uninstall_entries() -> Vec<UninstallEntry> {
    let mut out = vec![];
    let roots = [
        (hklm(), r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (hklm(), r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (hkcu(), r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ];
    for (root, path) in roots {
        let Ok(key) = root.open_subkey(path) else { continue };
        for name in key.enum_keys().flatten() {
            let Ok(sub) = key.open_subkey(&name) else { continue };
            let get = |n: &str| sub.get_value::<String, _>(n).unwrap_or_default();
            let display_name = get("DisplayName");
            if display_name.is_empty() {
                continue;
            }
            out.push(UninstallEntry {
                key: name.clone(),
                display_name,
                publisher: get("Publisher"),
                install_location: get("InstallLocation"),
                uninstall_string: get("UninstallString"),
                estimated_size_kb: sub.get_value::<u32, _>("EstimatedSize").ok().map(|v| v as i64),
            });
        }
    }
    out
}

#[cfg(not(windows))]
pub fn uninstall_entries() -> Vec<UninstallEntry> {
    vec![]
}

pub fn program_data() -> PathBuf {
    std::env::var_os("ProgramData").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
}

/// Fixed drive roots (C:\, D:\ …) that currently exist.
pub fn drive_roots() -> Vec<PathBuf> {
    (b'C'..=b'Z')
        .map(|c| PathBuf::from(format!("{}:\\", c as char)))
        .filter(|p| p.exists())
        .collect()
}

/// Recursive directory size with a file-count cap so huge folders can't stall a scan.
pub fn dir_size(path: &Path, cap_files: usize) -> Option<i64> {
    if !path.is_dir() {
        return None;
    }
    let mut total: u64 = 0;
    let mut count = 0usize;
    let mut stack = vec![path.to_path_buf()];
    while let Some(p) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&p) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                stack.push(e.path());
            } else if ft.is_file() {
                total += e.metadata().map(|m| m.len()).unwrap_or(0);
                count += 1;
                if count > cap_files {
                    return None;
                }
            }
        }
    }
    Some(total as i64)
}

/// Disk space actually used under `path`; unlike the logical size it tracks sparse-file download progress.
pub fn allocated_size(path: &Path, cap_files: usize) -> Option<i64> {
    if !path.is_dir() {
        return None;
    }
    let mut total: u64 = 0;
    let mut count = 0usize;
    let mut stack = vec![path.to_path_buf()];
    while let Some(p) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&p) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(e.path());
            } else if ft.is_file() {
                total += file_allocated(&e.path()).unwrap_or_else(|| e.metadata().map(|m| m.len()).unwrap_or(0));
                count += 1;
                if count > cap_files {
                    return Some(total as i64);
                }
            }
        }
    }
    Some(total as i64)
}

#[cfg(windows)]
fn file_allocated(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetCompressedFileSizeW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut high: u32 = 0;
    let low = unsafe { GetCompressedFileSizeW(wide.as_ptr(), &mut high) };
    if low == u32::MAX && std::io::Error::last_os_error().raw_os_error().unwrap_or(0) != 0 {
        return None;
    }
    Some(((high as u64) << 32) | low as u64)
}

#[cfg(not(windows))]
fn file_allocated(_path: &Path) -> Option<u64> {
    None
}

pub fn clean_path(p: &str) -> String {
    p.trim().trim_matches('"').replace('/', "\\").trim_end_matches('\\').to_string()
}

pub fn non_empty(s: String) -> Option<String> {
    if s.trim().is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Simple percent-encoding for URI path segments.
pub fn uri_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Case- and separator-insensitive path key for comparing install folders.
pub fn path_key(p: &str) -> String {
    p.trim().trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase()
}

/// ProductName (or FileDescription) from an executable's version resource.
#[cfg(windows)]
pub fn exe_product_name(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let size = GetFileVersionInfoSizeW(wide.as_ptr(), std::ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(wide.as_ptr(), 0, size, buf.as_mut_ptr().cast()) == 0 {
            return None;
        }
        // Language/code page of the first translation entry.
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len: u32 = 0;
        let q: Vec<u16> = "\\VarFileInfo\\Translation".encode_utf16().chain(Some(0)).collect();
        let lang = if VerQueryValueW(buf.as_ptr().cast(), q.as_ptr(), &mut ptr, &mut len) != 0 && len >= 4 {
            let t = std::slice::from_raw_parts(ptr as *const u16, 2);
            format!("{:04x}{:04x}", t[0], t[1])
        } else {
            "040904b0".to_string()
        };
        for field in ["ProductName", "FileDescription"] {
            let q: Vec<u16> = format!("\\StringFileInfo\\{lang}\\{field}").encode_utf16().chain(Some(0)).collect();
            if VerQueryValueW(buf.as_ptr().cast(), q.as_ptr(), &mut ptr, &mut len) != 0 && len > 1 {
                let v = String::from_utf16_lossy(std::slice::from_raw_parts(ptr as *const u16, len as usize - 1));
                let v = v.trim_matches(char::from(0)).trim().to_string();
                if !v.is_empty() {
                    return Some(v);
                }
            }
        }
        None
    }
}

#[cfg(not(windows))]
pub fn exe_product_name(_path: &Path) -> Option<String> {
    None
}
