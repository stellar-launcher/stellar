//! Things Stellar asks of Windows directly: administrator rights, shortcuts and signatures. No scripts are involved.
#![cfg(windows)]

use crate::error::{AppError, AppResult};
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// What Windows answers when the player says no to its permission prompt.
pub const DECLINED: i32 = 1223;

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}

/// Arguments as one line, quoted the way programs read them back: backslashes before a quote count double.
pub fn arg_line<S: AsRef<str>>(args: &[S]) -> String {
    let quote = |a: &str| {
        let mut out = String::from("\"");
        let mut slashes = 0;
        for c in a.chars() {
            if c == '"' {
                out.push_str(&"\\".repeat(slashes + 1));
            }
            slashes = if c == '\\' { slashes + 1 } else { 0 };
            out.push(c);
        }
        out + &"\\".repeat(slashes) + "\""
    };
    args.iter().map(|a| quote(a.as_ref())).collect::<Vec<_>>().join(" ")
}

/// COM on this thread for as long as it lives.
struct Com(bool);
impl Com {
    fn new() -> Self {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        // SAFETY: balanced by the uninitialise on drop, only when this succeeded.
        Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok())
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: matches the successful initialise in `new`, on the same thread.
            unsafe { windows::Win32::System::Com::CoUninitialize() }
        }
    }
}

/// Runs a program with administrator rights through Windows' prompt and waits; its exit code, or DECLINED.
pub fn elevated(program: &Path, args: &[&str]) -> AppResult<i32> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let _com = Com::new();
    let (verb, file, line) = (wide("runas"), wide(program), wide(arg_line(args)));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: line.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // SAFETY: every string is NUL-terminated and outlives the call; the process handle is closed once.
    unsafe {
        if ShellExecuteExW(&mut info) == 0 {
            let code = GetLastError() as i32;
            return if code == DECLINED { Ok(DECLINED) } else { Err(AppError::msg(format!("Couldn't ask Windows for permission (code {code})"))) };
        }
        if info.hProcess.is_null() {
            return Err(AppError::msg("Windows didn't start it"));
        }
        WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 0u32;
        let known = GetExitCodeProcess(info.hProcess, &mut code) != 0;
        CloseHandle(info.hProcess);
        Ok(if known { code as i32 } else { -1 })
    }
}

/// Ends a program right away. One that has ended already is fine.
pub fn end_process(pid: u32) -> std::io::Result<()> {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};
    // SAFETY: the handle is checked and closed once.
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            let e = std::io::Error::last_os_error();
            // Windows' answer for a number no program has.
            return if e.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) { Ok(()) } else { Err(e) };
        }
        let mut done = TerminateProcess(h, 1) != 0;
        let e = std::io::Error::last_os_error();
        if !done {
            // Refused as well when it has ended but something still holds on to it (259 is still running).
            let mut code = 259u32;
            done = GetExitCodeProcess(h, &mut code) != 0 && code != 259;
        }
        CloseHandle(h);
        if done { Ok(()) } else { Err(e) }
    }
}

/// The player's desktop, wherever Windows or OneDrive keeps it.
fn desktop() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    // SAFETY: Windows allocates the string; it's read once and then freed.
    unsafe {
        let p = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s.map(PathBuf::from)
    }
}

/// Writes a shortcut file.
fn write_shortcut(at: &Path, target: &Path, args: &str, about: &str) -> windows::core::Result<()> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    let _com = Com::new();
    // SAFETY: plain COM calls on objects made here, with strings that outlive each call.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(target))?;
        link.SetArguments(&HSTRING::from(args))?;
        link.SetDescription(&HSTRING::from(about))?;
        if let Some(dir) = target.parent() {
            link.SetWorkingDirectory(&HSTRING::from(dir))?;
        }
        link.cast::<IPersistFile>()?.Save(&HSTRING::from(at), true)
    }
}

/// Puts a shortcut on the desktop and returns where it is.
pub fn desktop_shortcut(name: &str, target: &Path, args: &str, about: &str) -> AppResult<PathBuf> {
    let no = || AppError::msg("Windows didn't let Stellar put a shortcut on the desktop");
    let at = desktop().ok_or_else(no)?.join(format!("{name}.lnk"));
    write_shortcut(&at, target, args, about).map_err(|e| {
        log::warn!("shortcut {}: {e}", at.display());
        no()
    })?;
    if at.is_file() { Ok(at) } else { Err(no()) }
}

/// Who signed a file, by the organisation in the certificate. None unless Windows trusts the signature.
pub fn signer(file: &Path) -> Option<String> {
    use windows_sys::Win32::Security::Cryptography::{CertGetNameStringW, CERT_NAME_ATTR_TYPE};
    use windows_sys::Win32::Security::WinTrust::*;
    let path = wide(file);
    let mut info = WINTRUST_FILE_INFO { cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32, pcwszFilePath: path.as_ptr(), ..Default::default() };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: the structures live across both calls, and the state from VERIFY is read before CLOSE frees it.
    unsafe {
        let trusted = WinVerifyTrust(std::ptr::null_mut(), &mut action, &mut data as *mut _ as *mut _) == 0;
        let mut name = None;
        if trusted {
            let prov = WTHelperProvDataFromStateData(data.hWVTStateData);
            let sgnr = if prov.is_null() { std::ptr::null_mut() } else { WTHelperGetProvSignerFromChain(prov, 0, 0, 0) };
            let cert = if sgnr.is_null() { std::ptr::null_mut() } else { WTHelperGetProvCertFromChain(sgnr, 0) };
            if !cert.is_null() {
                // The certificate's organisation (O=).
                let organisation = c"2.5.4.10";
                let mut buf = [0u16; 256];
                let n = CertGetNameStringW((*cert).pCert, CERT_NAME_ATTR_TYPE, 0, organisation.as_ptr() as *const _, buf.as_mut_ptr(), buf.len() as u32);
                name = (n > 1).then(|| String::from_utf16_lossy(&buf[..n as usize - 1]));
            }
        }
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(std::ptr::null_mut(), &mut action, &mut data as *mut _ as *mut _);
        name
    }
}

/// Whether Windows marked a file as downloaded from the internet.
pub fn from_internet(file: &Path) -> bool {
    let mut s = file.as_os_str().to_os_string();
    s.push(":Zone.Identifier");
    std::fs::read_to_string(PathBuf::from(s)).is_ok_and(|t| t.lines().any(|l| matches!(l.trim(), "ZoneId=3" | "ZoneId=4")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stellar-win-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn arguments_survive_the_trip() {
        assert_eq!(arg_line(&["a b", r"C:\x\", r#"say "hi""#]), r#""a b" "C:\x\\" "say \"hi\"""#);
    }

    #[test]
    fn ends_a_program() {
        let mut c = std::process::Command::new("ping.exe").args(["-n", "30", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        end_process(c.id()).unwrap();
        assert_eq!(c.wait().unwrap().code(), Some(1));
        assert!(end_process(c.id()).is_ok());
    }

    #[test]
    fn knows_who_signed_a_file() {
        // Signed inside the file itself, unlike most of System32.
        let edge = [r"C:\Program Files (x86)\Microsoft\EdgeUpdate\MicrosoftEdgeUpdate.exe", r"C:\Program Files\Windows Defender\MpCmdRun.exe"];
        if let Some(f) = edge.iter().map(Path::new).find(|f| f.is_file()) {
            assert_eq!(signer(f).as_deref(), Some("Microsoft Corporation"));
        }
        let d = temp("sign");
        let f = d.join("fake.exe");
        std::fs::write(&f, b"MZ not a program").unwrap();
        assert_eq!(signer(&f), None);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_shortcut_keeps_its_target_and_arguments() {
        let d = temp("lnk");
        let at = d.join("GTA VI Tëst.lnk");
        write_shortcut(&at, &std::env::current_exe().unwrap(), "--gta-play some-build", "Play it").unwrap();
        // The uninstaller finds Stellar's own shortcuts by these exact words (setup/src/uninstall.rs).
        let want: Vec<u8> = "--gta-play ".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert!(std::fs::read(&at).unwrap().windows(want.len()).any(|w| w == want));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn tells_downloads_from_own_files() {
        let d = temp("zone");
        let f = d.join("a.ps1");
        std::fs::write(&f, "1").unwrap();
        assert!(!from_internet(&f));
        std::fs::write(d.join("a.ps1:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        assert!(from_internet(&f));
        std::fs::remove_dir_all(d).unwrap();
    }
}
