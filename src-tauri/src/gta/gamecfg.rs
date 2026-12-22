//! The hub's game settings, written where each build really reads them before every start.

use super::*;

/// One value in one of a build's settings files. `value: None` takes the line away.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Put {
    pub path: PathBuf,
    /// The `[section]` a new line goes under, for files that have them.
    pub section: Option<&'static str>,
    pub key: String,
    pub value: Option<String>,
    /// `key = value` (ini) or `KEY=value` (env files).
    pub spaced: bool,
    /// Only change a line that's already there (a file the build may not read otherwise).
    pub only_existing: bool,
}

fn put(path: &Path, section: Option<&'static str>, key: &str, value: Option<&str>, spaced: bool) -> Put {
    Put { path: path.to_path_buf(), section, key: key.into(), value: value.map(String::from), spaced, only_existing: false }
}

/// The LarpCity family: settings in `<data>\7952987A\settings.ini`, the file their F10 menu saves.
pub(crate) fn larp_family(id: &str) -> bool {
    matches!(id, "larpcity" | "larp-amd" | "cnf" | "gimzzy" | "vodka" | "vodka-rdna" | "kestrel-next" | "minixs" | "darner" | "revive")
}

pub(crate) fn local() -> PathBuf {
    std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default()
}

/// The folder a LarpCity family build keeps its settings in; VODKA prefers a `data` folder beside it.
pub(crate) fn larp_data(id: &str, install: &Path, data: Option<&Path>) -> PathBuf {
    let beside = install.join("data");
    let root = match (id, data) {
        ("vodka", _) if beside.is_dir() => beside,
        // MiniXS keeps larp's own default, whatever the VIctory folder holds.
        ("minixs", _) => local().join("larp").join("data"),
        (_, Some(d)) => d.to_path_buf(),
        _ => beside,
    };
    root.join(GAME_TITLE)
}

/// "1920x1080" when it's a size, else none.
fn size(s: &str) -> Option<(u32, u32)> {
    let (w, h) = s.trim().split_once(['x', 'X'])?;
    Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
}

/// Launch variables for builds whose script would otherwise fix a setting for the run.
pub(crate) fn launch_env(id: &str, s: &HubSettings, i: &Installed) -> Vec<(String, String)> {
    let mut out = vec![];
    // VODKA RDNA's play.ps1 sets a cap of 60 unless one is passed in.
    let fps = i.own.get("settings.frame_rate").unwrap_or(&s.frame_rate);
    if id == "vodka-rdna" && fps.parse::<u32>().is_ok() {
        out.push(("LARP_FRAME_RATE".into(), fps.clone()));
    }
    // kilo-nvidia's script keeps what it's given, and has no settings file on its way in.
    if id == "kilo-nvidia" {
        // Its milestones (shaders queued, made) are logged at info.
        out.push(("VICTORY_LOG".into(), "info".into()));
        if s.window_mode == "fullscreen" {
            out.push(("VICTORY_FULLSCREEN".into(), "1".into()));
        }
        match s.frame_rate.as_str() {
            "30" => out.push(("VICTORY_FRAME_INTERVAL_US".into(), "33333".into())),
            "40" => out.push(("VICTORY_FRAME_INTERVAL_US".into(), "25000".into())),
            "60" => out.push(("VICTORY_FRAME_INTERVAL_US".into(), "16667".into())),
            _ => {}
        }
    }
    // Darner reads these from its environment; Build settings keeps them in Stellar's file.
    if id == "darner" {
        if let Some((path, _)) = config_file(id, "darner", None, None) {
            out.extend(read_kv(&path).into_iter().filter(|(k, v)| k.starts_with("DARNER_") && !v.is_empty()));
        }
    }
    out
}

/// Everything to write for one build before it starts. `data` is its data folder.
pub(crate) fn plan(id: &str, install: &Path, data: Option<&Path>, s: &HubSettings) -> Vec<Put> {
    let mut out = vec![];
    let res = size(&s.resolution).map(|(w, h)| format!("{w}x{h}"));
    let fps = Some(s.frame_rate.as_str()).filter(|v| ["30", "40", "60"].contains(v));
    let fg = Some(s.frame_gen.as_str()).filter(|v| ["off", "2x"].contains(v));
    let up = Some(s.upscale.as_str()).filter(|v| ["native", "quality", "balanced", "performance", "ultra performance"].contains(v));
    let win = Some(s.window_mode.as_str()).filter(|v| ["fullscreen", "windowed"].contains(v));
    let full = win == Some("fullscreen");
    let console = if s.console == "series-x" { "series-x" } else { "series-s" };

    if larp_family(id) {
        let dir = larp_data(id, install, data);
        let ini = dir.join("settings.ini");
        let menu = dir.join("menu_style.ini");
        let pic = Some("picture");
        let mut ini_put = |key: &str, v: &str, only_existing: bool| {
            let mut p = put(&ini, pic, key, Some(v), true);
            p.only_existing = only_existing;
            out.push(p);
        };
        // Read from the file by LarpCity, larp-amd and Kestrel; VODKA and CNF take it at launch.
        if let Some(r) = &res {
            if matches!(id, "larpcity" | "larp-amd" | "kestrel-next" | "minixs" | "darner" | "revive") {
                ini_put("resolution", r, false);
            }
        }
        if let Some(f) = fps {
            ini_put("frame_rate", f, false);
        }
        if let Some(f) = fg {
            ini_put("frame_generation", f, false);
        }
        if let Some(u) = up {
            ini_put("upscaler_mode", u, false);
        }
        if win.is_some() {
            let on = if full { "on" } else { "off" };
            match id {
                "larp-amd" | "kestrel-next" => ini_put("borderless", on, false),
                "gimzzy" => ini_put("fullscreen", on, false),
                "vodka" | "vodka-rdna" => ini_put("display_mode", if full { "borderless" } else { "windowed" }, false),
                // Started from the menu file's display mode (Revive: its launcher's).
                "minixs" | "darner" | "revive" => {}
                // LarpCity and CNF: only where their file has the option.
                _ => ini_put("borderless", on, true),
            }
        }
        if let Some(f) = fps {
            // LarpCity's script reads the cap from options.ini, so it goes there too.
            if matches!(id, "larpcity" | "larp-amd" | "cnf") {
                let mut p = put(&install.join("options.ini"), None, "frame_rate", Some(f), true);
                p.only_existing = id != "larpcity";
                out.push(p);
            }
        }
        if let (Some(r), "cnf") = (&res, id) {
            // CNF takes its resolution from options.ini.
            let mut p = put(&install.join("options.ini"), None, "resolution", Some(r), true);
            p.only_existing = true;
            out.push(p);
        }
        if fg.is_some() && matches!(id, "larpcity" | "larp-amd" | "cnf") {
            // A launch variable would win over the file, so the cap is not set through user.env.
            let mut p = put(&install.join("user.env"), None, "LARP_FRAME_GENERATION", None, false);
            p.only_existing = true;
            out.push(p);
        }
        if matches!(id, "larpcity" | "cnf" | "minixs" | "darner") {
            if let Some(w) = win {
                // LarpCity: the menu's display mode, started that way.
                out.push(put(&menu, None, "display_mode", Some(if w == "fullscreen" { "borderless" } else { "windowed" }), true));
            }
        }
        if id == "revive" && win.is_some() {
            // Only a line that's there: a new one could land in a table further down.
            let mut p = put(&local().join("VictoryX").join("launcher.toml"), None, "display_mode", Some(if full { "\"borderless\"" } else { "\"windowed\"" }), true);
            p.only_existing = true;
            out.push(p);
        }
        if matches!(id, "larpcity" | "larp-amd" | "cnf" | "minixs" | "darner") {
            // The console the menu picks for the next start, for scripts that don't pass one.
            out.push(put(&menu, None, "console", Some(console), true));
        }
    }

    // Gimzzy starts with the console and size it used last: "console;size;1", 0 for Series X.
    if id == "gimzzy" {
        let appdata = std::env::var("APPDATA").map(PathBuf::from).unwrap_or_default();
        let last = appdata.join("GimzzyLarp").join("last-choice.txt");
        let before = std::fs::read_to_string(&last).unwrap_or_default();
        let old: Vec<&str> = before.lines().next().unwrap_or("").split(';').collect();
        let size_now = res.clone().or_else(|| (old.len() == 3).then(|| old[1].trim().to_string())).filter(|v| size(v).is_some());
        if let Some(sz) = size_now {
            out.push(Put { path: last, section: None, key: String::new(), value: Some(format!("{};{sz};1", if console == "series-s" { 1 } else { 0 })), spaced: false, only_existing: false });
        }
    }

    // JustCity: its own settings file, read when it starts.
    if id == "justcity" {
        if let Some((path, _)) = config_file(id, "justcity", None, None) {
            let mut d = |k: &str, v: Option<&str>| out.push(put(&path, None, k, v, false));
            if let Some(r) = &res {
                let v = match r.as_str() {
                    "3840x2160" => Some("4k"),
                    "2560x1440" | "3440x1440" => Some("1440"),
                    "1920x1080" | "1280x720" | "1664x936" => Some("1080to1440"),
                    _ => None,
                };
                if v.is_some() {
                    d("DARNER_MENU_RES", v);
                }
            }
            if let Some(f) = fg {
                d("DARNER_MENU_FRAMEGEN", Some(if f == "2x" { "2" } else { "0" }));
            }
            if let Some(f) = fps {
                d("DARNER_MENU_FPS", Some(if f == "30" { "30" } else { "60" }));
            }
            if let Some(u) = up {
                d(
                    "DARNER_MENU_DLSS",
                    Some(match u {
                        "native" => "dlaa",
                        "quality" => "quality",
                        "balanced" => "balanced",
                        "performance" => "performance",
                        _ => "ultraperformance",
                    }),
                );
            }
            if win.is_some() {
                d("DARNER_FULLSCREEN", Some(if full { "1" } else { "" }));
            }
            d("DARNER_MENU_CONSOLE", Some(console));
        }
    }

    // ReVIctory: what its launcher passes on, in launcher.txt and overlay.txt.
    if id == "revictory" {
        let home = local().join("revictory");
        let launcher = home.join("launcher.txt");
        let overlay = home.join("overlay.txt");
        if let Some(r) = &res {
            out.push(put(&launcher, None, "output", Some(r), false));
        }
        out.push(put(&launcher, None, "series_s", Some(if console == "series-s" { "1" } else { "0" }), false));
        if win.is_some() {
            out.push(put(&launcher, None, "borderless", Some(if full { "1" } else { "0" }), false));
        }
        if let Some(f) = fps {
            out.push(put(&overlay, None, "frame_interval_ms", Some(if f == "30" { "33.333" } else if f == "40" { "25.000" } else { "16.667" }), false));
        }
        if let Some(f) = fg {
            out.push(put(&overlay, None, "fsr_framegen", Some(if f == "2x" { "1" } else { "0" }), false));
        }
        if let Some(u) = up {
            out.push(put(&overlay, None, "fsr_profile", Some(if u == "ultra performance" { "ultra-performance" } else { u }), false));
        }
    }

    // Larp More Better: one lmb.toml for its launcher and its F10 menu. It finds the game through game-dir.txt.
    if id == "larp-more-better" {
        let toml = install.join("lmb.toml");
        let text = |v: &str| format!("\"{v}\"");
        if let Some(dir) = check_game(s).dir {
            out.push(Put { path: install.join("game-dir.txt"), section: None, key: String::new(), value: Some(dir), spaced: false, only_existing: false });
            // A folder picked in its own launcher would win over the one picked in Stellar.
            let mut p = put(&toml, Some("meta"), "game_dir", None, true);
            p.only_existing = true;
            out.push(p);
        }
        let mut t = |section: &'static str, key: &str, v: String| out.push(put(&toml, Some(section), key, Some(&v), true));
        t("meta", "console", text(console));
        t("meta", "setup_done", "true".into());
        if let Some(r) = &res {
            t("display", "resolution", text(r));
        }
        if win.is_some() {
            t("display", "window_mode", text(if full { "borderless" } else { "windowed" }));
        }
        if let Some(f) = fps {
            t("display", "frame_rate", f.into());
        }
        if let Some(u) = up {
            t("graphics", "upscaler_mode", text(match u {
                "performance" => "perf",
                "ultra performance" => "ultra-perf",
                u => u,
            }));
        }
        if let Some(f) = fg {
            // Its launcher reads the first; the game moves that to the second and then only listens to it.
            t("graphics", "frame_generation", text(f));
            t("graphics", "fg_multiplier", text(f));
        }
    }

    // Foxhound: its launcher's settings, read when Play is pressed there.
    if id == "foxhound" {
        let ini = local().join("foxhound").join("launcher.ini");
        if let Some(r) = &res {
            let v = match r.as_str() {
                "3840x2160" => Some("4k"),
                "3440x1440" => Some("3440"),
                "2560x1440" => Some("1440"),
                "1920x1080" => Some("1080"),
                _ => None,
            };
            if let Some(v) = v {
                out.push(put(&ini, None, "resolution", Some(v), false));
            }
        }
        if win.is_some() {
            out.push(put(&ini, None, "display", Some(if full { "borderless" } else { "windowed" }), false));
        }
        if let Some(f) = fps {
            out.push(put(&ini, None, "fps", Some(if f == "30" { "title" } else { f }), false));
        }
        // DLSS on NVIDIA cards and FSR on the others, which is what its launcher offers each.
        let nvidia = effective_gpu(s) == "nvidia";
        if let Some(u) = up {
            let mode = if u == "ultra performance" { "ultraperformance" } else { u };
            if nvidia {
                out.push(put(&ini, None, "dlss", Some(if mode == "native" { "dlaa" } else { mode }), false));
            } else {
                out.push(put(&ini, None, "fsr", Some("auto"), false));
                out.push(put(&ini, None, "fsr_mode", Some(if mode == "native" { "quality" } else { mode }), false));
            }
        }
        if let Some(f) = fg {
            out.push(put(&ini, None, "framegen", Some(if f == "off" { "0" } else if nvidia { "1" } else { "fsr" }), false));
        }
    }
    out
}

/// Writes a build's settings before it starts; a file that can't be written is logged and skipped.
pub(crate) fn apply(id: &str, install: &Path, data: Option<&Path>, s: &HubSettings, own: &BTreeMap<String, String>) {
    let mut puts = plan(id, install, data, s);
    options::fit(id, install, data, &mut puts);
    options::over(id, install, data, s, &mut puts, own);
    for p in puts {
        if p.only_existing && !p.path.is_file() {
            continue;
        }
        if p.key.is_empty() {
            // A file that is one line of its own.
            let text = format!("{}\r\n", p.value.unwrap_or_default());
            if std::fs::read_to_string(&p.path).ok().as_deref() != Some(text.as_str()) {
                if let Err(e) = p.path.parent().map(std::fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| crate::safe::replace(&p.path, &text)) {
                    log::warn!("couldn't write {}: {e}", p.path.display());
                }
            }
            continue;
        }
        if let Err(e) = set_line(&p.path, p.section, &p.key, p.value.as_deref(), p.spaced, p.only_existing) {
            log::warn!("couldn't set {} in {}: {e}", p.key, p.path.display());
        }
    }
}

/// How a settings file is written, so a change never turns its letters into others.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Letters {
    Utf8,
    Utf8Bom,
    Utf16,
    /// Windows' own code page: every byte is kept as it is.
    Bytes,
}

fn decode(bytes: &[u8]) -> (String, Letters) {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let wide: Vec<u16> = bytes[2..].as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return (String::from_utf16_lossy(&wide), Letters::Utf16);
    }
    match std::str::from_utf8(bytes) {
        Ok(t) => match t.strip_prefix('\u{FEFF}') {
            Some(t) => (t.to_string(), Letters::Utf8Bom),
            None => (t.to_string(), Letters::Utf8),
        },
        Err(_) => (bytes.iter().map(|b| *b as char).collect(), Letters::Bytes),
    }
}

fn encode(text: &str, how: Letters) -> Vec<u8> {
    match how {
        Letters::Utf8 => text.as_bytes().to_vec(),
        Letters::Utf8Bom => [&[0xEF, 0xBB, 0xBF], text.as_bytes()].concat(),
        Letters::Utf16 => [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect(),
        Letters::Bytes => text.chars().map(|c| u8::try_from(c as u32).unwrap_or(b'?')).collect(),
    }
}

/// A settings file's text and how it's written; empty when there's none, or when a power cut left it blank.
fn read_file(path: &Path) -> std::io::Result<(String, Letters)> {
    match std::fs::read(path) {
        Ok(b) if b.iter().all(|x| *x == 0) => Ok((String::new(), Letters::Utf8)),
        Ok(b) => Ok(decode(&b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((String::new(), Letters::Utf8)),
        Err(e) => Err(e),
    }
}

pub(crate) fn read_text(path: &Path) -> Option<String> {
    path.is_file().then(|| read_file(path).ok().map(|(t, _)| t)).flatten()
}

fn entry_key(line: &str) -> Option<&str> {
    let t = line.trim();
    if t.is_empty() || t.starts_with([';', '#', '[']) {
        return None;
    }
    let (k, _) = t.split_once('=')?;
    Some(k.trim())
}

/// Where a comment starts after a value; one that begins with a # (a card's number) is a value itself.
pub(crate) fn comment_at(value: &str) -> Option<usize> {
    let start = value.len() - value.trim_start().len();
    let first = match value[start..].strip_prefix('"').and_then(|r| r.find('"')) {
        // Nothing inside quotes is a comment.
        Some(end) => end + 2,
        None => value[start..].chars().next()?.len_utf8(),
    };
    value[start + first..].find([';', '#']).map(|n| start + first + n)
}

/// The name in a `[section]` line, which may have a comment after it.
fn header_of(line: &str) -> Option<&str> {
    let (name, rest) = line.trim().strip_prefix('[')?.split_once(']')?;
    (rest.trim().is_empty() || rest.trim_start().starts_with(['#', ';'])).then_some(name.trim())
}

/// The text with `key` set to `value` (or removed); every other line stays as written.
#[cfg(test)]
pub(crate) fn with_line(text: &str, section: Option<&str>, key: &str, value: Option<&str>, spaced: bool) -> String {
    line_in(text, section, key, value, spaced, false)
}

/// `strict`: a line under another section is another setting (toml); elsewhere a key counts wherever it stands.
pub(crate) fn line_in(text: &str, section: Option<&str>, key: &str, value: Option<&str>, spaced: bool, strict: bool) -> String {
    let crlf = text.contains("\r\n") || text.is_empty();
    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    let line = |v: &str| if spaced { format!("{key} = {v}") } else { format!("{key}={v}") };
    let is_it = |l: &str| section.is_some_and(|s| header_of(l).is_some_and(|h| h.eq_ignore_ascii_case(s)));
    let mut under = section.is_none();
    let mut at: Vec<usize> = vec![];
    for (i, l) in lines.iter().enumerate() {
        if header_of(l).is_some() {
            under = is_it(l);
        } else if entry_key(l) == Some(key) && (under || !strict) {
            at.push(i);
        }
    }
    match (value, at.last()) {
        (None, _) => {
            for i in at.iter().rev() {
                lines.remove(*i);
            }
        }
        (Some(v), Some(&i)) => {
            let comment = lines[i].split_once('=').and_then(|(_, rest)| comment_at(rest).map(|n| rest[n..].trim_end().to_string()));
            lines[i] = match comment {
                Some(c) => format!("{} {c}", line(v)),
                None => line(v),
            };
            // Earlier lines for the same key would only confuse whoever reads the file next.
            for j in at[..at.len() - 1].iter().rev() {
                lines.remove(*j);
            }
        }
        (Some(v), None) => match section {
            Some(sec) => {
                match lines.iter().position(|l| is_it(l)) {
                    // A toml value can go on over the next lines, so a new one goes first.
                    Some(start) if strict => lines.insert(start + 1, line(v)),
                    Some(start) => {
                        let end = lines[start + 1..].iter().position(|l| header_of(l).is_some()).map_or(lines.len(), |n| start + 1 + n);
                        let after = (start + 1..end).rev().find(|&i| entry_key(&lines[i]).is_some()).unwrap_or(start);
                        lines.insert(after + 1, line(v));
                    }
                    None => {
                        if lines.last().map(|l| !l.trim().is_empty()).unwrap_or(false) {
                            lines.push(String::new());
                        }
                        lines.push(format!("[{sec}]"));
                        lines.push(line(v));
                    }
                }
            }
            None => lines.push(line(v)),
        },
    }
    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    out.push_str(nl);
    out
}

/// Sets one line of a settings file on disk, through a new file put in its place.
pub(crate) fn set_line(path: &Path, section: Option<&str>, key: &str, value: Option<&str>, spaced: bool, only_existing: bool) -> std::io::Result<()> {
    let strict = section.is_some() && path.extension().is_some_and(|x| x == "toml");
    edit(path, |text| {
        if only_existing && !text.lines().any(|l| entry_key(l) == Some(key)) {
            return text.to_string();
        }
        line_in(text, section, key, value, spaced, strict)
    })
}

/// Changes a settings file on disk, keeping how its letters are written.
pub(crate) fn edit(path: &Path, change: impl FnOnce(&str) -> String) -> std::io::Result<()> {
    // One change at a time: two at once would both start from the same text and one would be lost.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // One that can't be read right now is left alone, never taken for an empty one.
    let (text, letters) = read_file(path)?;
    let new = change(&text);
    if new == text {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    crate::safe::replace(path, encode(&new, letters))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_keeps_every_other_letter_as_it_was_written() {
        let d = std::env::temp_dir().join(format!("stellar-letters-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("user.env");
        let text = "LARP_GAME=C:\\Spiele\\M\u{fc}ller\r\nLARP_FPS=30\r\n";
        let want = text.replace("=30", "=60");
        for how in [Letters::Utf8, Letters::Utf8Bom, Letters::Utf16, Letters::Bytes] {
            std::fs::write(&f, encode(text, how)).unwrap();
            set_line(&f, None, "LARP_FPS", Some("60"), false, false).unwrap();
            assert_eq!(std::fs::read(&f).unwrap(), encode(&want, how), "{how:?}");
            assert_eq!(read_text(&f).unwrap(), want);
        }
        // One another program holds isn't taken for an empty file.
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&f).unwrap();
            assert!(set_line(&f, None, "LARP_FPS", Some("30"), false, false).is_err());
            drop(held);
            assert_eq!(read_text(&f).unwrap(), want);
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    fn settings(f: impl FnOnce(&mut HubSettings)) -> HubSettings {
        let mut s = HubSettings::default();
        f(&mut s);
        s
    }

    #[test]
    fn larp_more_better_starts_with_the_hubs_settings() {
        let d = std::env::temp_dir().join(format!("stellar-lmb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let s = settings(|s| {
            (s.console, s.resolution, s.frame_rate) = ("series-s".into(), "1920x1080".into(), "60".into());
            (s.frame_gen, s.upscale, s.window_mode) = ("2x".into(), "balanced".into(), "fullscreen".into());
        });
        apply("larp-more-better", &d, None, &s, &Default::default());
        let first = std::fs::read_to_string(d.join("lmb.toml")).unwrap().replace("\r\n", "\n");
        assert_eq!(first, "[meta]\nsetup_done = true\nconsole = \"series-s\"\n\n[display]\nframe_rate = 60\nwindow_mode = \"borderless\"\nresolution = \"1920x1080\"\n\n[graphics]\nfg_multiplier = \"2x\"\nframe_generation = \"2x\"\nupscaler_mode = \"balanced\"\n");
        // What the player changed in F10 stays, apart from the hub's own settings.
        std::fs::write(d.join("lmb.toml"), "[meta]\nconsole = \"series-x\"\n\n[graphics]\nupscaler = \"xess\"\nupscaler_mode = \"quality\"\nfg_multiplier = \"off\"\n").unwrap();
        apply("larp-more-better", &d, None, &s, &Default::default());
        let now = std::fs::read_to_string(d.join("lmb.toml")).unwrap();
        assert!(now.contains("fg_multiplier = \"2x\"") && !now.contains("\"off\""), "{now}");
        assert!(now.contains("upscaler = \"xess\"") && now.contains("upscaler_mode = \"balanced\"") && now.contains("console = \"series-s\""), "{now}");
        // Its own names for the two fastest modes.
        for (ours, theirs) in [("performance", "perf"), ("ultra performance", "ultra-perf")] {
            apply("larp-more-better", &d, None, &settings(|s| s.upscale = ours.into()), &Default::default());
            let now = std::fs::read_to_string(d.join("lmb.toml")).unwrap();
            assert!(now.contains(&format!("upscaler_mode = \"{theirs}\"")), "{now}");
        }
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_line_changes_in_place_and_keeps_its_comment() {
        let text = "[picture]\r\nlanguage = default\r\nresolution = 3840x2160 ; the screen\r\nframe_rate = default\r\n[untested]\r\nwater_quality = default\r\n";
        let out = with_line(text, Some("picture"), "resolution", Some("1920x1080"), true);
        assert_eq!(out, "[picture]\r\nlanguage = default\r\nresolution = 1920x1080 ; the screen\r\nframe_rate = default\r\n[untested]\r\nwater_quality = default\r\n");
    }

    #[test]
    fn a_new_key_goes_at_the_end_of_its_section() {
        let text = "[picture]\nlanguage = default\n\n[untested]\nwater_quality = default\n";
        let out = with_line(text, Some("picture"), "borderless", Some("on"), true);
        assert_eq!(out, "[picture]\nlanguage = default\nborderless = on\n\n[untested]\nwater_quality = default\n");
        // No section yet: it's made.
        let out = with_line("console = series-s\n", Some("picture"), "resolution", Some("1280x720"), true);
        assert_eq!(out, "console = series-s\n\n[picture]\nresolution = 1280x720\n");
        // An empty file.
        assert_eq!(with_line("", None, "LARP_HDR", Some("1"), false), "LARP_HDR=1\r\n");
    }

    #[test]
    fn a_key_is_taken_away_and_comments_stay() {
        let text = "# LARP_FRAME_GENERATION=2x\r\nLARP_FRAME_GENERATION=3x\r\nLARP_HDR=1\r\n";
        assert_eq!(with_line(text, None, "LARP_FRAME_GENERATION", None, false), "# LARP_FRAME_GENERATION=2x\r\nLARP_HDR=1\r\n");
    }

    #[test]
    fn a_utf16_file_is_read() {
        let dir = std::env::temp_dir().join(format!("stellar-gamecfg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("menu_style.ini");
        let mut bytes = vec![0xFF, 0xFE];
        bytes.extend("console = series-x\r\n".encode_utf16().flat_map(u16::to_le_bytes));
        std::fs::write(&path, bytes).unwrap();
        set_line(&path, None, "console", Some("series-s"), true, false).unwrap();
        assert_eq!(read_text(&path).unwrap(), "console = series-s\r\n");
        assert!(std::fs::read(&path).unwrap().starts_with(&[0xFF, 0xFE]), "still written the way it was");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn larp_builds_get_every_setting_in_their_settings_file() {
        let s = settings(|s| {
            s.resolution = "1920x1080".into();
            s.frame_rate = "60".into();
            s.frame_gen = "2x".into();
            s.upscale = "quality".into();
            s.window_mode = "fullscreen".into();
        });
        let install = Path::new(r"C:\b\larp-amd");
        let plan = plan("larp-amd", install, Some(&install.join("data")), &s);
        let ini = install.join("data").join(GAME_TITLE).join("settings.ini");
        let got = |k: &str| plan.iter().find(|p| p.path == ini && p.key == k).and_then(|p| p.value.clone());
        assert_eq!(got("resolution").as_deref(), Some("1920x1080"));
        assert_eq!(got("frame_rate").as_deref(), Some("60"));
        assert_eq!(got("frame_generation").as_deref(), Some("2x"));
        assert_eq!(got("upscaler_mode").as_deref(), Some("quality"));
        assert_eq!(got("borderless").as_deref(), Some("on"));
        // The console for the menu, and the old launch variable taken away where it's there.
        assert!(plan.iter().any(|p| p.key == "console" && p.value.as_deref() == Some("series-s")));
        assert!(plan.iter().any(|p| p.key == "LARP_FRAME_GENERATION" && p.value.is_none() && p.only_existing));
        // larp-amd's options.ini only where it has the line; LarpCity's always.
        assert!(plan.iter().any(|p| p.key == "frame_rate" && p.path.ends_with("options.ini") && p.only_existing));
        let lc = super::plan("larpcity", Path::new(r"C:\b\larpcity"), None, &s);
        assert!(lc.iter().any(|p| p.key == "frame_rate" && p.path.ends_with("options.ini") && !p.only_existing));
        assert!(lc.iter().any(|p| p.key == "display_mode" && p.value.as_deref() == Some("borderless")));
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "uses Windows paths")]
    fn each_larp_build_gets_its_own_words() {
        let s = settings(|s| {
            s.resolution = "1920x1080".into();
            s.frame_rate = "60".into();
            s.window_mode = "fullscreen".into();
        });
        let keys = |id: &str, data: Option<&Path>| -> Vec<(String, Option<String>)> {
            plan(id, Path::new(r"C:\b\x"), data, &s).into_iter().filter(|p| p.path.ends_with("settings.ini")).map(|p| (p.key, p.value)).collect()
        };
        let has = |v: &[(String, Option<String>)], k: &str, val: &str| v.iter().any(|(a, b)| a == k && b.as_deref() == Some(val));
        // VODKA: display mode in the file, resolution at launch.
        let vodka = keys("vodka", Some(Path::new(r"C:\local\larp\data")));
        assert!(has(&vodka, "display_mode", "borderless") && !vodka.iter().any(|(k, _)| k == "resolution"));
        assert!(plan("vodka", Path::new(r"C:\b\x"), Some(Path::new(r"C:\local\larp\data")), &s)[0].path.starts_with(r"C:\local\larp\data\7952987A"));
        // Kestrel: resolution and a borderless switch in the file.
        let kn = keys("kestrel-next", None);
        assert!(has(&kn, "resolution", "1920x1080") && has(&kn, "borderless", "on"));
        // Gimzzy: its own full screen switch, and the console and size it starts with.
        let gz = keys("gimzzy", Some(Path::new(r"C:\roam\GimzzyLarp\data")));
        assert!(has(&gz, "fullscreen", "on"));
        let last = plan("gimzzy", Path::new(r"C:\b\x"), None, &s).into_iter().find(|p| p.path.ends_with("last-choice.txt")).unwrap();
        assert_eq!(last.value.as_deref(), Some("1;1920x1080;1"));
        // VODKA RDNA's script takes the cap as a launch variable.
        assert_eq!(launch_env("vodka-rdna", &s, &Default::default()), vec![("LARP_FRAME_RATE".to_string(), "60".to_string())]);
        assert!(launch_env("larpcity", &s, &Default::default()).is_empty());
    }

    #[test]
    fn victory_builds_get_their_own_files_and_switches() {
        let s = settings(|s| {
            s.resolution = "2560x1440".into();
            s.frame_rate = "30".into();
            s.upscale = "ultra performance".into();
            s.window_mode = "fullscreen".into();
        });
        let x = Path::new(r"C:\b\x");
        let find = |id: &str, file: &str, key: &str| plan(id, x, None, &s).into_iter().find(|p| p.path.ends_with(file) && p.key == key).and_then(|p| p.value);
        // MiniXS, Darner, Revive: the larp settings file, under their own data folders.
        assert_eq!(find("minixs", "settings.ini", "resolution").as_deref(), Some("2560x1440"));
        assert!(plan("minixs", x, None, &s)[0].path.starts_with(local().join("larp").join("data")));
        assert_eq!(find("darner", "menu_style.ini", "display_mode").as_deref(), Some("borderless"));
        assert_eq!(find("revive", "launcher.toml", "display_mode").as_deref(), Some("\"borderless\""));
        // ReVIctory, Foxhound and JustCity: their launchers' files, in their words.
        assert_eq!(find("revictory", "launcher.txt", "output").as_deref(), Some("2560x1440"));
        assert_eq!(find("revictory", "launcher.txt", "series_s").as_deref(), Some("1"));
        assert_eq!(find("revictory", "overlay.txt", "frame_interval_ms").as_deref(), Some("33.333"));
        assert_eq!(find("revictory", "overlay.txt", "fsr_profile").as_deref(), Some("ultra-performance"));
        assert_eq!(find("foxhound", "launcher.ini", "resolution").as_deref(), Some("1440"));
        assert_eq!(find("foxhound", "launcher.ini", "fps").as_deref(), Some("title"));
        assert_eq!(find("justcity", "justcity-settings.txt", "DARNER_MENU_RES").as_deref(), Some("1440"));
        assert_eq!(find("justcity", "justcity-settings.txt", "DARNER_FULLSCREEN").as_deref(), Some("1"));
        // kilo-nvidia: launch variables its script keeps.
        let kilo = launch_env("kilo-nvidia", &s, &Default::default());
        assert!(kilo.contains(&("VICTORY_FULLSCREEN".into(), "1".into())) && kilo.contains(&("VICTORY_FRAME_INTERVAL_US".into(), "33333".into())));
    }

    #[test]
    fn builds_own_writes_nothing_but_the_console() {
        let own = settings(|s| s.window_mode = String::new());
        let plan = plan("larpcity", Path::new(r"C:\b\larpcity"), None, &own);
        assert!(plan.iter().all(|p| p.key == "console"), "{plan:?}");
        assert!(super::plan("revive", Path::new(r"C:\b\revive"), None, &own).is_empty());
    }

    #[test]
    fn a_larpcity_settings_file_is_set_and_read_back_by_its_own_rules() {
        let dir = std::env::temp_dir().join(format!("stellar-gamecfg-larp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let data = dir.join("data").join(GAME_TITLE);
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("settings.ini"), "[picture]\nlanguage = default\nresolution = default\nframe_rate = default\nframe_generation = default\n[untested]\nwater_quality = default\n").unwrap();
        std::fs::write(dir.join("options.ini"), "; cap\nframe_rate = 30\n").unwrap();
        std::fs::write(dir.join("user.env"), "LARP_FRAME_GENERATION=3x\nLARP_HDR=1\n").unwrap();
        let s = settings(|s| {
            s.resolution = "2560x1440".into();
            s.frame_rate = "60".into();
            s.frame_gen = "2x".into();
        });
        apply("larpcity", &dir, Some(&dir.join("data")), &s, &Default::default());
        let ini = read_kv(&data.join("settings.ini"));
        assert_eq!(ini.get("resolution").map(String::as_str), Some("2560x1440"));
        assert_eq!(ini.get("frame_rate").map(String::as_str), Some("60"));
        assert_eq!(ini.get("frame_generation").map(String::as_str), Some("2x"));
        assert_eq!(read_kv(&dir.join("options.ini")).get("frame_rate").map(String::as_str), Some("60"));
        assert_eq!(std::fs::read_to_string(dir.join("user.env")).unwrap(), "LARP_HDR=1\n");
        assert_eq!(read_kv(&data.join("menu_style.ini")).get("console").map(String::as_str), Some("series-s"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
