// Build script: embeds the NSIS installer, app metadata, payload size estimate, icon and manifest.
use std::{env, fs, path::{Path, PathBuf}, time::Duration};

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let repo = manifest_dir.parent().unwrap().to_path_buf();
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());

    for v in ["STELLAR_INSTALLER", "STELLAR_PAYLOAD_BYTES", "STELLAR_SETUP_PREVIEW_ONLY", "STELLAR_UNINSTALLER"] {
        println!("cargo:rerun-if-env-changed={v}");
    }
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=res");
    println!("cargo:rerun-if-changed=ui");

    // App identity from tauri.conf.json
    let conf_path = repo.join("src-tauri").join("tauri.conf.json");
    println!("cargo:rerun-if-changed={}", conf_path.display());
    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&conf_path).expect("read src-tauri/tauri.conf.json")).unwrap();
    let version = conf["version"].as_str().unwrap_or("0.0.0").to_string();
    let product = conf["productName"].as_str().unwrap_or("Stellar").to_string();
    let main_bin = conf["mainBinaryName"].as_str().unwrap_or("stellargames").to_string();
    println!("cargo:rustc-env=STELLAR_VERSION={version}");
    println!("cargo:rustc-env=STELLAR_PRODUCT={product}");
    println!("cargo:rustc-env=STELLAR_MAIN_BINARY={main_bin}");
    println!("cargo:rustc-env=STELLAR_ID={}", conf["identifier"].as_str().expect("identifier"));
    println!("cargo:rustc-env=STELLAR_PUBLISHER={}", conf["bundle"]["publisher"].as_str().unwrap_or(&product));
    // The same window without an installer inside is what uninstalls Stellar.
    let uninstaller = env::var("STELLAR_UNINSTALLER").is_ok_and(|v| v == "1");
    println!("cargo:rustc-env=STELLAR_ROLE={}", if uninstaller { "uninstall" } else { "install" });
    let (name, file) = if uninstaller { (format!("Uninstall {product}"), format!("Uninstall {product}.exe")) } else { (format!("{product} Setup"), format!("{product}-Setup.exe")) };

    // The NSIS installer
    let nsis_dir = repo.join("src-tauri").join("target").join("release").join("bundle").join("nsis");
    let installer = match env::var("STELLAR_INSTALLER") {
        _ if uninstaller => None,
        Ok(p) if !p.is_empty() => Some(PathBuf::from(p)),
        _ => {
            let exact = nsis_dir.join(format!("{product}_{version}_x64-setup.exe"));
            if exact.exists() { Some(exact) } else { newest_setup(&nsis_dir) }
        }
    };
    let preview_only = uninstaller || env::var("STELLAR_SETUP_PREVIEW_ONLY").is_ok_and(|v| v == "1");
    let payload_rs = out.join("payload.rs");
    let (installer_len, payload_bytes) = match installer.filter(|p| p.exists()) {
        Some(path) => {
            let path = fs::canonicalize(&path).unwrap();
            println!("cargo:rerun-if-changed={}", path.display());
            let len = fs::metadata(&path).unwrap().len();
            fs::write(
                &payload_rs,
                format!("pub static INSTALLER: &[u8] = include_bytes!(r#\"{}\"#);\n", strip_verbatim(&path)),
            )
            .unwrap();
            println!("cargo:warning=Embedding {} ({:.1} MB)", path.display(), len as f64 / 1048576.0);
            (len, payload_estimate(&repo, &main_bin, &path, len))
        }
        None if preview_only => {
            fs::write(&payload_rs, "pub static INSTALLER: &[u8] = &[];\n").unwrap();
            if !uninstaller {
                println!("cargo:warning=No NSIS installer embedded: this build only works with --preview");
            }
            (0, 20_000_000)
        }
        None => panic!(
            "\n\nNo NSIS installer found in {}.\nBuild it first with `npx tauri build`, or set STELLAR_INSTALLER to a *-setup.exe.\n\
             Set STELLAR_SETUP_PREVIEW_ONLY=1 to build a UI-only binary for --preview.\n",
            nsis_dir.display()
        ),
    };
    println!("cargo:rustc-env=STELLAR_INSTALLER_BYTES={installer_len}");
    println!("cargo:rustc-env=STELLAR_PAYLOAD_BYTES={payload_bytes}");

    // Icon and manifest
    let icon = repo.join("src-tauri").join("icons").join("icon.ico");
    println!("cargo:rerun-if-changed={}", icon.display());
    let manifest = manifest_dir.join("res").join("setup.manifest");
    let rc = out.join("setup.rc");
    let esc = |p: &Path| strip_verbatim(p).replace('\\', "\\\\");
    let (maj, min, pat) = split_version(&version);
    fs::write(
        &rc,
        format!(
            "#include <winver.h>\n\
             1 ICON \"{icon}\"\n\
             1 24 \"{manifest}\"\n\
             VS_VERSION_INFO VERSIONINFO\n\
             FILEVERSION {maj},{min},{pat},0\nPRODUCTVERSION {maj},{min},{pat},0\n\
             BEGIN\n BLOCK \"StringFileInfo\"\n BEGIN\n  BLOCK \"080904b0\"\n  BEGIN\n\
             \x20  VALUE \"CompanyName\", \"{product}\"\n\
             \x20  VALUE \"FileDescription\", \"{name}\"\n\
             \x20  VALUE \"FileVersion\", \"{version}\"\n\
             \x20  VALUE \"ProductName\", \"{product}\"\n\
             \x20  VALUE \"ProductVersion\", \"{version}\"\n\
             \x20  VALUE \"OriginalFilename\", \"{file}\"\n\
             \x20 END\n END\n BLOCK \"VarFileInfo\"\n BEGIN\n  VALUE \"Translation\", 0x809, 1200\n END\nEND\n",
            icon = esc(&icon),
            manifest = esc(&manifest),
        ),
    )
    .unwrap();
    embed_resource::compile(&rc, embed_resource::NONE).manifest_required().unwrap();
}

fn newest_setup(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.to_string_lossy().ends_with("-setup.exe"))
        .max_by_key(|p| fs::metadata(p).and_then(|m| m.modified()).ok())
}

/// Bytes the installer writes into the install folder (main exe plus uninstaller).
fn payload_estimate(repo: &Path, main_bin: &str, installer: &Path, installer_len: u64) -> u64 {
    if let Some(n) = env::var("STELLAR_PAYLOAD_BYTES").ok().and_then(|v| v.parse().ok()) {
        return n;
    }
    const UNINSTALLER: u64 = 400_000;
    let exe = repo.join("src-tauri").join("target").join("release").join(format!("{main_bin}.exe"));
    if let (Ok(e), Ok(i)) = (fs::metadata(&exe), fs::metadata(installer)) {
        if let (Ok(et), Ok(it)) = (e.modified(), i.modified()) {
            // Only trust the release exe if it was built for this installer.
            let fresh = it.duration_since(et).map(|d| d < Duration::from_secs(3600)).unwrap_or(false);
            if fresh {
                return e.len() + UNINSTALLER;
            }
        }
    }
    installer_len * 33 / 10
}

fn split_version(v: &str) -> (u32, u32, u32) {
    let core = v.split(['-', '+']).next().unwrap_or("0");
    let mut it = core.split('.').map(|s| s.parse().unwrap_or(0));
    (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0))
}

fn strip_verbatim(p: &Path) -> String {
    let s = p.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}
