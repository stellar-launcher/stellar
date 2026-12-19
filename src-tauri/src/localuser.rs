//! The Windows account's name and picture for the sidebar; read locally, never stored or sent.

use serde::Serialize;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalUser {
    /// The account's full name when it has one ("Sam Example"), else its sign-in name.
    pub name: String,
    /// The account picture as a `data:` address, when the account has its own.
    pub picture: Option<String>,
    /// Stellar's version.
    pub version: String,
}

/// The name Windows shows for the account, when it has a full one.
fn display_name() -> Option<String> {
    #[cfg(windows)]
    {
        #[link(name = "secur32")]
        extern "system" {
            fn GetUserNameExW(format: i32, buffer: *mut u16, size: *mut u32) -> u8;
        }
        const NAME_DISPLAY: i32 = 3;
        let mut buf = [0u16; 256];
        let mut len = buf.len() as u32;
        // SAFETY: the buffer and its length are passed together; Windows writes at most `len`.
        if unsafe { GetUserNameExW(NAME_DISPLAY, buf.as_mut_ptr(), &mut len) } != 0 && len > 0 {
            let name = String::from_utf16_lossy(&buf[..(len as usize).min(buf.len())]).trim().to_string();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

/// The account's picture file near the given size, found through the security id of its profile folder.
#[cfg(windows)]
fn picture_file() -> Option<std::path::PathBuf> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    let home = std::env::var("USERPROFILE").ok()?.to_lowercase();
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let profiles = hklm.open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList").ok()?;
    let sid = profiles.enum_keys().flatten().find(|sid| {
        profiles.open_subkey(sid).and_then(|k| k.get_value::<String, _>("ProfileImagePath")).map(|p| p.to_lowercase() == home).unwrap_or(false)
    })?;
    let pictures = hklm.open_subkey(format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\{sid}")).ok()?;
    ["Image96", "Image192", "Image208", "Image240", "Image64", "Image48", "Image448"]
        .iter()
        .filter_map(|v| pictures.get_value::<String, _>(v).ok())
        .map(std::path::PathBuf::from)
        .find(|p| p.is_file())
}

#[cfg(not(windows))]
fn picture_file() -> Option<std::path::PathBuf> {
    None
}

/// Plain base64, for putting a small picture into a `data:` address.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn picture() -> Option<String> {
    let file = picture_file()?;
    let bytes = std::fs::read(&file).ok()?;
    // An account picture is a few kilobytes; anything large isn't one.
    if bytes.is_empty() || bytes.len() > 512 * 1024 {
        return None;
    }
    let kind = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else {
        return None;
    };
    Some(format!("data:{kind};base64,{}", base64(&bytes)))
}

#[tauri::command]
pub fn local_user(app: tauri::AppHandle) -> LocalUser {
    let name = display_name().or_else(|| std::env::var("USERNAME").ok().filter(|n| !n.is_empty())).unwrap_or_default();
    LocalUser { name, picture: picture(), version: app.package_info().version.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xFF, 0xD8, 0xFF]), "/9j/");
    }
}
