//! Session care for the hub: frame rate, why a session ended badly, a health check, and a help report.

use super::*;

// ================================================================== sessions

/// One session of a build, kept with the build (the last few).
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionStat {
    /// When it started, ms since the epoch, and how long it lasted.
    pub at: i64,
    pub secs: i64,
    /// How much of that it was playable; none for sessions from before Stellar told them apart.
    pub played: Option<i64>,
    pub version: String,
    /// The frame rate the build logged during play: the average and an estimate of the 1% low.
    pub avg_fps: Option<f32>,
    pub low_fps: Option<f32>,
    pub samples: u32,
    pub console: String,
    pub frame_gen: String,
    pub upscale: String,
    pub resolution: String,
    /// "played", "stopped" (from Stellar), "failed" (stopped right away) or "crashed".
    pub outcome: String,
    pub code: Option<i32>,
    pub diagnosis: Option<Diagnosis>,
}

/// How many sessions a build keeps.
pub const SESSIONS_KEPT: usize = 8;

/// The frame rate in a build's log line; lines about a cap or a target are settings, not measurements.
pub fn parse_fps(line: &str) -> Option<f32> {
    static WITH_MS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(\d{1,3}(?:\.\d+)?)\s*fps\s*[,;(]\s*(\d{1,4}(?:\.\d+)?)\s*ms").unwrap());
    static NAMED: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(?:avg\s*)?fps\s*[:=]\s*(\d{1,3}(?:\.\d+)?)\b").unwrap());
    static SETTING: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(cap|capped|limit|limiter|target|lock|locked|max_fps|frame_rate|framerate)\b").unwrap());
    if SETTING.is_match(line) {
        return None;
    }
    let fps = if let Some(c) = WITH_MS.captures(line) {
        let fps: f32 = c[1].parse().ok()?;
        let ms: f32 = c[2].parse().ok()?;
        // Both say the same thing, give or take: otherwise it isn't a frame line.
        if ms > 0.0 && ((fps * ms) / 1000.0 - 1.0).abs() > 0.35 {
            return None;
        }
        fps
    } else {
        NAMED.captures(line)?[1].parse().ok()?
    };
    (1.0..=500.0).contains(&fps).then_some(fps)
}

/// Frame rate samples for one session.
#[derive(Default, Debug)]
pub struct FpsSampler {
    samples: Vec<f32>,
}

impl FpsSampler {
    pub fn feed(&mut self, line: &str) {
        if self.samples.len() < 40_000 {
            if let Some(f) = parse_fps(line) {
                self.samples.push(f);
            }
        }
    }

    /// The average, the 1% low and how many samples, once there are enough to say anything.
    pub fn summary(&self) -> (Option<f32>, Option<f32>, u32) {
        let n = self.samples.len();
        if n < 3 {
            return (None, None, n as u32);
        }
        let avg = self.samples.iter().sum::<f32>() / n as f32;
        let mut sorted = self.samples.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        // The average of the slowest 1%; with fewer than a hundred samples, the slowest one.
        let k = (n / 100).max(1);
        let low = sorted[..k].iter().sum::<f32>() / k as f32;
        let round = |x: f32| (x * 10.0).round() / 10.0;
        (Some(round(avg)), Some(round(low)), n as u32)
    }
}

/// What a log line says went wrong, when it says something went badly wrong.
pub fn crash_signal(line: &str) -> Option<&'static str> {
    let l = line.to_lowercase();
    if l.contains("887a0005") || l.contains("device_removed") || l.contains("device removed") || l.contains("vk_error_device_lost") || l.contains("device lost") || l.contains("-2005270523") {
        return Some("device-removed");
    }
    if l.contains("887a0006") || l.contains("device_hung") || l.contains("device hung") || l.contains("-2005270522") || l.contains("tdr") && l.contains("timeout") {
        return Some("device-hung");
    }
    if l.contains("out_of_device_memory") || l.contains("out of video memory") || l.contains("out of device memory") || l.contains("vram exhausted") {
        return Some("out-of-vram");
    }
    if l.contains("out_of_host_memory") || l.contains("out of memory") || l.contains("e_outofmemory") || l.contains("memory allocation failed") {
        return Some("out-of-memory");
    }
    if l.contains("not enough space on the disk") || l.contains("no space left") || l.contains("disk full") || l.contains("os error 112") {
        return Some("disk-full");
    }
    if l.contains("c0000005") || l.contains("-1073741819") || l.contains("access violation") || l.contains("exception_access_violation") {
        return Some("access-violation");
    }
    if l.contains("panicked at") || l.contains("fatal error") || l.contains("unhandled exception") {
        return Some("panic");
    }
    None
}

// ================================================================== what went wrong

/// Why a session ended badly, in words a player understands, with fixes the hub can run.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Diagnosis {
    pub kind: String,
    /// What happened, short ("Your graphics card stopped responding").
    pub title: String,
    /// The likely cause, in a sentence.
    pub cause: String,
    /// Fixes, likeliest first (ids such as "series-s", "clear-cache", "driver", "antivirus").
    pub fixes: Vec<String>,
    /// The log line that says so, when there is one.
    pub evidence: Option<String>,
}

/// An exit code a script printed on its way out ("exited with code -1073741819").
fn printed_code(lines: &[String]) -> Option<i64> {
    static CODE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:exit(?:ed)?(?:\s+with)?\s+code|exit status|error code)[:\s=]*(0x[0-9a-f]{1,8}|-?\d{1,11})").unwrap());
    lines.iter().rev().find_map(|l| {
        let c = CODE.captures(l)?;
        let v = &c[1];
        if let Some(hex) = v.strip_prefix("0x").or_else(|| v.strip_prefix("0X")) {
            u32::from_str_radix(hex, 16).ok().map(|n| n as i32 as i64)
        } else {
            v.parse().ok()
        }
    })
}

fn fixes(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Reads an ending from its exit code and the log's last lines.
pub fn diagnose(lines: &[String], code: Option<i32>) -> Diagnosis {
    let all = lines.join("\n").to_lowercase();
    let code = code.map(|c| c as i64).filter(|c| *c != 0 && *c != 1).or_else(|| printed_code(lines)).or(code.map(|c| c as i64));
    let signal = lines.iter().rev().find_map(|l| crash_signal(l).map(|k| (k, l.clone())));
    let evidence = |pred: &dyn Fn(&str) -> bool| lines.iter().rev().find(|l| pred(&l.to_lowercase())).map(|l| l.chars().take(200).collect::<String>());
    let d = |kind: &str, title: &str, cause: &str, f: &[&str], ev: Option<String>| Diagnosis { kind: kind.into(), title: title.into(), cause: cause.into(), fixes: fixes(f), evidence: ev };
    // 0xC0000135: a DLL it needs isn't on this PC. 0xC000007B: one is there but the wrong kind.
    if matches!(code, Some(-1073741515) | Some(-1073741701)) || all.contains("vcruntime140") || all.contains("msvcp140") || all.contains(".dll was not found") {
        return d("runtime", "A runtime is missing", "PC setup installs the runtime it needs", &["pc-setup", "repair"], evidence(&|l| l.contains(".dll")));
    }
    if all.contains("is not recognized") || all.contains("cannot find the path") || all.contains("could not find file") {
        return d("files", "One of its files is missing", "Repairing the build downloads the missing file again", &["repair"], evidence(&|l| l.contains("not recognized") || l.contains("cannot find") || l.contains("could not find")));
    }
    if all.contains("access is denied") || all.contains("unauthorizedaccess") {
        return d("blocked", "Windows blocked it", "Your antivirus may have quarantined one of its files", &["antivirus", "repair"], evidence(&|l| l.contains("access is denied") || l.contains("unauthorizedaccess")));
    }
    if all.contains("game_scarlett_master") && (all.contains("not found") || all.contains("missing")) {
        return d("game", "It couldn't find the game", "Check the game folder in Settings", &["game-folder"], evidence(&|l| l.contains("game_scarlett_master")));
    }
    let kind = match (&signal, code) {
        (Some((k, _)), _) => *k,
        (None, Some(-2005270523)) => "device-removed",
        (None, Some(-2005270522)) => "device-hung",
        (None, Some(-1073741819)) => "access-violation",
        (None, Some(-1073741571)) => "stack",
        _ if all.contains("out of memory") || all.contains("e_outofmemory") => "out-of-memory",
        _ if all.contains("vulkan") || all.contains("d3d12") || all.contains("dxgi") => "driver",
        _ => "unknown",
    };
    let ev = signal.map(|(_, l)| l.chars().take(200).collect::<String>());
    match kind {
        "device-removed" => d(
            "device-removed",
            "Your graphics card stopped responding",
            "The driver reset the card (0x887A0005) which usually means it ran out of memory or the shader heap is too small",
            &["series-s", "stream-budget", "pc-setup", "driver"],
            ev,
        ),
        "device-hung" => d(
            "device-hung",
            "Your graphics card hung",
            "A frame took too long and Windows reset the card (0x887A0006) so try lighter settings or a newer driver",
            &["series-s", "stream-budget", "driver", "rollback"],
            ev,
        ),
        "out-of-vram" => d("out-of-vram", "Graphics memory ran out", "The game wanted more graphics memory than the card has and Series S or a lower streaming budget need less", &["series-s", "stream-budget", "driver"], ev),
        "out-of-memory" => d("out-of-memory", "It ran out of memory", "Series S needs less memory and closing other programs helps", &["series-s", "stream-budget", "driver"], ev),
        "disk-full" => d("disk-full", "The drive filled up", "Shaders filled the drive so free some space or move the build to a bigger one", &["storage", "clear-cache"], ev),
        "access-violation" => d(
            "access-violation",
            "The game crashed",
            "The game read memory it shouldn't have (0xC0000005) which usually comes from a damaged shader cache or a new build version",
            &["clear-cache", "rollback", "update", "repair"],
            ev,
        ),
        "stack" => d("stack", "The game crashed", "The game ran out of room for its own work (0xC00000FD) and another version may not", &["rollback", "update", "other-console"], ev),
        "panic" => d("panic", "The build stopped with an error", "The build hit an error it couldn't recover from and another version often doesn't", &["update", "rollback", "clear-cache", "other-console"], ev),
        "driver" => d("driver", "Your graphics driver refused to start it", "Updating your graphics driver usually fixes this", &["driver", "other-console", "pc-setup"], evidence(&|l| l.contains("vulkan") || l.contains("d3d12") || l.contains("dxgi"))),
        _ => {
            let last = lines.last().map(|l| l.chars().take(200).collect::<String>());
            let cause = match code {
                Some(c) => format!("It stopped with exit code {c} and the log doesn't say why"),
                None => "It stopped and the log doesn't say why".to_string(),
            };
            d("unknown", "It stopped", &cause, &["other-console", "pc-setup", "repair"], last)
        }
    }
}

// ================================================================== health check before Play

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnownBadDriver {
    /// "nvidia", "amd" or "intel".
    pub vendor: String,
    /// The version as its maker shows it (NVIDIA "621.47"); a prefix matches every version under it.
    pub version: String,
    /// Builds it affects; empty means every build.
    #[serde(default)]
    pub builds: Vec<String>,
    pub note: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HealthItem {
    pub id: String,
    /// "ok", "warn" or "bad" (it likely won't start or will crash).
    pub status: &'static str,
    pub title: String,
    pub detail: String,
    pub fix: Option<String>,
    pub fix_label: Option<String>,
    pub url: Option<String>,
}

impl HealthItem {
    fn new(id: &str, status: &'static str, title: impl Into<String>, detail: impl Into<String>) -> Self {
        HealthItem { id: id.into(), status, title: title.into(), detail: detail.into(), fix: None, fix_label: None, url: None }
    }
    fn fix(mut self, fix: &str, label: &str) -> Self {
        self.fix = Some(fix.into());
        self.fix_label = Some(label.into());
        self
    }
}

/// Everything the health check goes by, gathered from the PC first so the check itself is plain.
#[derive(Default, Clone)]
pub struct HealthInput {
    pub game_found: bool,
    /// The build Play starts: its id, name and whether its files are there.
    pub build: Option<(String, String, bool)>,
    pub console: String,
    pub vram_mb: Option<u64>,
    pub vendor: String,
    /// The driver's version as Windows shows it.
    pub driver: Option<String>,
    pub known_bad: Vec<KnownBadDriver>,
    /// Free space on the drive the shader cache is on, and how big the cache is now.
    pub free_bytes: Option<u64>,
    pub cache_bytes: u64,
    pub frame_gen: String,
    pub last: Option<SessionStat>,
    /// Things builds can't start without that this PC lacks.
    pub missing: Vec<String>,
}

/// About what a build's full shader cache takes, and what to keep free besides.
pub const EXPECTED_CACHE: u64 = 8 * 1_073_741_824;
const HEADROOM: u64 = 2 * 1_073_741_824;
/// Series X's profile wants about this much of the card's own memory.
pub const SERIES_X_VRAM_MB: u64 = 11 * 1024;

/// A driver's version as its maker shows it: NVIDIA's 32.0.15.7216 is 572.16.
pub fn driver_version(vendor: &str, raw: &str) -> String {
    if vendor == "nvidia" {
        let parts: Vec<u32> = raw.split('.').filter_map(|p| p.parse().ok()).collect();
        if parts.len() == 4 {
            let joined = (parts[2] % 10) * 10000 + parts[3];
            return format!("{}.{:02}", joined / 100, joined % 100);
        }
    }
    raw.to_string()
}

fn gb(b: u64) -> String {
    let g = b as f64 / 1_073_741_824.0;
    if g >= 10.0 {
        format!("{g:.0} GB")
    } else {
        format!("{g:.1} GB").replace(".0 GB", " GB")
    }
}

pub fn health(i: &HealthInput) -> Vec<HealthItem> {
    let mut out = vec![];
    out.push(if i.game_found { HealthItem::new("game", "ok", "Game found", "Your own copy of the game") } else { HealthItem::new("game", "bad", "Choose your game folder", "Builds run your own copy of the game").fix("game-folder", "Choose folder") });
    match &i.build {
        None => out.push(HealthItem::new("build", "bad", "No build installed", "Install one that runs on your card").fix("builds", "Browse builds")),
        Some((_, name, false)) => out.push(HealthItem::new("build", "bad", format!("{name}'s files are missing"), "Reinstall it to play again").fix("repair", "Reinstall")),
        Some((_, name, true)) => out.push(HealthItem::new("build", "ok", format!("{name} is installed"), "Its files are in place")),
    }
    out.push(match i.missing.len() {
        0 => HealthItem::new("runtimes", "ok", "Runtimes installed", "Everything builds need is on this PC"),
        1 => HealthItem::new("runtimes", "bad", format!("{} is missing", i.missing[0]), "Builds usually stop right away without it").fix("pc-setup", "Install"),
        n => HealthItem::new("runtimes", "bad", format!("{n} things builds need are missing"), i.missing.join(", ")).fix("pc-setup", "Install"),
    });
    if let Some(free) = i.free_bytes {
        let need = EXPECTED_CACHE.saturating_sub(i.cache_bytes) + HEADROOM;
        out.push(if free < 1_073_741_824 {
            HealthItem::new("disk", "bad", format!("Only {} free for shaders", gb(free)), "The drive is nearly full so shaders can't be saved").fix("storage", "Free space")
        } else if free < need {
            HealthItem::new("disk", "warn", format!("Only {} free for shaders", gb(free)), format!("Shaders can take about {} so keep {} free", gb(EXPECTED_CACHE), gb(need))).fix("storage", "Free space")
        } else {
            HealthItem::new("disk", "ok", format!("{} free for shaders", gb(free)), "Plenty of room for the shader cache")
        });
    }
    if let Some(vram) = i.vram_mb {
        let card = gb(vram * 1_048_576);
        out.push(if i.console == "series-x" && vram < SERIES_X_VRAM_MB {
            HealthItem::new("vram", "warn", "Series X needs more graphics memory", format!("Your card has {card} and Series X wants about 11 GB so Series S runs smoother")).fix("series-s", "Use Series S")
        } else {
            HealthItem::new("vram", "ok", if i.console == "series-x" { "Series X fits your card".to_string() } else { "Series S fits your card".to_string() }, format!("{card} of graphics memory"))
        });
    }
    if let Some(raw) = &i.driver {
        let shown = driver_version(&i.vendor, raw);
        let id = i.build.as_ref().map(|b| b.0.as_str()).unwrap_or("");
        let bad = i.known_bad.iter().find(|k| k.vendor == i.vendor && (shown == k.version || shown.starts_with(&format!("{}.", k.version))) && (k.builds.is_empty() || k.builds.iter().any(|b| b == id)));
        out.push(match bad {
            Some(k) => {
                let mut h = HealthItem::new("driver", "bad", format!("Driver {shown} is known to crash"), k.note.clone()).fix("driver", "Get another driver");
                h.url = driver_page(&i.vendor).map(String::from);
                h
            }
            None => HealthItem::new("driver", "ok", format!("Driver {shown}"), "No known problems with this driver"),
        });
    }
    if i.frame_gen == "2x" {
        if let Some(fps) = i.last.as_ref().and_then(|s| s.avg_fps).filter(|f| *f < 30.0) {
            out.push(HealthItem::new("framegen", "warn", "Frame generation on a low frame rate", format!("It ran at {fps:.0} fps before frame generation last time and under 30 feels slow to respond")).fix("frame-gen-off", "Turn it off"));
        }
    }
    out
}

pub fn driver_page(vendor: &str) -> Option<&'static str> {
    match vendor {
        "nvidia" => Some("https://www.nvidia.com/en-us/drivers/"),
        "amd" => Some("https://www.amd.com/en/support/download/drivers.html"),
        "intel" => Some("https://www.intel.com/content/www/us/en/download-center/home.html"),
        _ => None,
    }
}

/// The shader cache folders of a build, expanded.
pub(crate) fn cache_dirs(p: &Project, st: &HubState) -> Vec<PathBuf> {
    let Some(i) = st.installed.get(&p.id) else { return vec![] };
    let ctx = Ctx::new(&st.settings, Some(&i.dir));
    p.caches.iter().map(|c| PathBuf::from(ctx.expand(c))).filter(|c| c.is_absolute()).collect()
}

/// Whether the hub is ready to play the build Play starts, as a list of checks.
#[tauri::command]
pub async fn gta_health(app: AppHandle, id: Option<String>) -> AppResult<Vec<HealthItem>> {
    let (cat, _) = catalog(&app).await;
    let st = load_state(&app);
    let pick = id.or_else(|| st.settings.default_project.clone()).filter(|x| st.installed.contains_key(x)).or_else(|| {
        // Else the one played last, as Play does.
        st.installed.iter().max_by_key(|(_, i)| i.last_played.unwrap_or(i.installed_at)).map(|(k, _)| k.clone())
    });
    let p = pick.as_ref().and_then(|x| cat.projects.iter().find(|p| &p.id == x)).cloned();
    let missing = match crate::pcsetup::gta_pc_checks(app.clone()).await {
        Ok(checks) => checks
            .into_iter()
            .filter(|c| c.status == "missing" && c.group != "recommended")
            // Another build's own runtimes don't hold this one up.
            .filter(|c| c.group != "runtimes" || p.as_ref().map(|p| c.section.as_deref() == Some(p.name.as_str())).unwrap_or(false))
            .filter(|c| !c.id.starts_with("setup:") || p.as_ref().map(|p| c.id == format!("setup:{}", p.id)).unwrap_or(false))
            .map(|c| c.title)
            .collect(),
        Err(_) => vec![],
    };
    let gpu_kind = effective_gpu(&st.settings);
    let gpu = detect_gpu().preferring(&gpu_kind);
    let st2 = st.clone();
    let p2 = p.clone();
    let projects_root = projects_root(&app, &st.settings);
    let (free, cache) = tauri::async_runtime::spawn_blocking(move || {
        let caches = p2.as_ref().map(|p| cache_dirs(p, &st2)).unwrap_or_default();
        let at = caches.first().cloned().or_else(|| p2.as_ref().and_then(|p| st2.installed.get(&p.id)).map(|i| PathBuf::from(&i.dir))).unwrap_or(projects_root);
        (free_bytes(&at), caches.iter().map(|c| dir_size(c)).sum::<u64>())
    })
    .await
    .unwrap_or((None, 0));
    let installed = p.as_ref().and_then(|p| st.installed.get(&p.id).map(|i| (p, i)));
    let input = HealthInput {
        game_found: check_game(&st.settings).found,
        build: installed.map(|(p, i)| (p.id.clone(), p.name.clone(), present(p, i))),
        console: st.settings.console.clone(),
        vram_mb: gpu.vram_mb,
        vendor: gpu.vendor.clone(),
        driver: gpu.driver.clone(),
        known_bad: cat.known_bad_drivers.clone(),
        free_bytes: free,
        cache_bytes: cache,
        frame_gen: st.settings.frame_gen.clone(),
        last: installed.and_then(|(_, i)| i.sessions.first().cloned()),
        missing,
    };
    Ok(health(&input))
}

// ================================================================== a report to paste

/// Takes the player's Windows user name and home folder out of a report.
pub fn strip_personal(text: &str, home: Option<&str>, user: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(h) = home.filter(|h| h.len() > 3) {
        for form in [h.to_string(), h.replace('\\', "/"), h.replace('\\', "\\\\")] {
            if let Ok(r) = Regex::new(&format!("(?i){}", regex::escape(&form))) {
                out = r.replace_all(&out, "%USERPROFILE%").into_owned();
            }
        }
    }
    static USERS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b([a-z]:[\\/]+users[\\/]+)([^\\/\r\n:*?<>|]+)").unwrap());
    out = USERS.replace_all(&out, "${1}<user>").into_owned();
    if let Some(u) = user.map(str::trim).filter(|u| u.chars().count() >= 3) {
        if let Ok(r) = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(u))) {
            out = r.replace_all(&out, "<user>").into_owned();
        }
    }
    out
}

/// One session in a line for a report or the hub.
pub fn session_line(s: &SessionStat) -> String {
    let mut parts = vec![format!("{} for {} min", s.version, (s.played.unwrap_or(s.secs) + 30) / 60)];
    if let Some(a) = s.avg_fps {
        parts.push(format!("{a:.0} fps average"));
    }
    if let Some(l) = s.low_fps {
        parts.push(format!("1% low {l:.0}"));
    }
    parts.push(s.outcome.clone());
    if let Some(d) = &s.diagnosis {
        parts.push(d.title.clone());
    }
    parts.join(", ")
}

// ================================================================== LarpCity's own advice

/// One line of `larp recommend`: the current value, the better one, why, and the reports behind it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BuildAdvice {
    pub key: String,
    pub now: String,
    pub to: String,
    pub why: String,
    pub evidence: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BuildAdviceReport {
    /// The PC as the build sees it ("NVIDIA GeForce RTX 4060 Ti, 16 GB · 32 GB RAM ...").
    pub pc: Option<String>,
    pub changes: Vec<BuildAdvice>,
    /// The build's general advice, as it words it.
    pub advice: Vec<String>,
}

/// Reads what `larp recommend` prints; it only prints, and Stellar never passes `--apply`.
pub fn parse_larp_recommend(text: &str) -> BuildAdviceReport {
    static CHANGE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s{1,4}([A-Za-z0-9_.]+)\s*:\s*(.*?)\s*->\s*(.+?)\s*$").unwrap());
    let mut out = BuildAdviceReport::default();
    for raw in text.lines() {
        let line = strip_ansi(raw);
        let t = line.trim();
        if let Some(pc) = t.strip_prefix("this PC") {
            out.pc = Some(pc.trim().to_string());
        } else if let Some(a) = line.strip_prefix("  - ") {
            out.advice.push(a.trim().to_string());
        } else if let Some(c) = CHANGE.captures(&line) {
            out.changes.push(BuildAdvice { key: c[1].to_string(), now: c[2].to_string(), to: c[3].to_string(), why: String::new(), evidence: String::new() });
        } else if let (true, Some(last)) = (line.starts_with("      "), out.changes.last_mut()) {
            if t.starts_with('[') && t.ends_with(']') {
                last.evidence = t.trim_matches(|c| c == '[' || c == ']').to_string();
            } else if last.why.is_empty() && !t.starts_with('(') {
                last.why = t.to_string();
            }
        }
    }
    out
}

static ADVICE: Lazy<Mutex<HashMap<String, (i64, BuildAdviceReport)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// The build's own program that answers `recommend`, for the builds of LarpCity's family.
fn larp_exe(id: &str, dir: &Path) -> Option<PathBuf> {
    if !["larpcity", "larp-amd", "cnf"].contains(&id) {
        return None;
    }
    [dir.join("bin").join("larp.exe"), dir.join("larp.exe")].into_iter().find(|p| p.is_file())
}

/// What LarpCity recommends for this PC, from `larp.exe recommend` (print only, no window).
#[tauri::command]
pub async fn gta_build_advice(app: AppHandle, id: String) -> AppResult<Option<BuildAdviceReport>> {
    let st = load_state(&app);
    let Some(i) = st.installed.get(&id).cloned() else { return Ok(None) };
    let Some(exe) = larp_exe(&id, Path::new(&i.dir)) else { return Ok(None) };
    let key = format!("{id}|{}|{}", i.version, st.settings.console);
    if let Some((at, r)) = ADVICE.lock().unwrap().get(&key) {
        if now_ms() - at < 10 * 60_000 {
            return Ok(Some(r.clone()));
        }
    }
    let game = check_game(&st.settings).exe;
    let text = tauri::async_runtime::spawn_blocking(move || -> Option<String> {
        let mut cmd = std::process::Command::new(&exe);
        cmd.arg("recommend");
        if let Some(g) = game {
            cmd.arg(g);
        }
        cmd.current_dir(exe.parent()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
        let mut child = cmd.spawn().ok()?;
        let start = std::time::Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if start.elapsed() > Duration::from_secs(8) => {
                    let _ = child.kill();
                    return None;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => return None,
            }
        }
        let mut s = String::new();
        child.stdout.take()?.read_to_string(&mut s).ok()?;
        Some(s)
    })
    .await
    .ok()
    .flatten();
    let Some(text) = text else { return Ok(None) };
    let report = parse_larp_recommend(&text);
    ADVICE.lock().unwrap().insert(key, (now_ms(), report.clone()));
    Ok(Some(report))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn frame_rates_come_from_frame_lines_only() {
        let larp = "2026-12-13T13:09:40Z  INFO larp_gpu::host: 53.8 fps, 18.6 ms/frame (0.1 ms preparing), 1 draws/frame";
        assert_eq!(parse_fps(larp), Some(53.8));
        assert_eq!(parse_fps("[perf] FPS: 60"), Some(60.0));
        assert_eq!(parse_fps("avg fps=41.5 over 5 s"), Some(41.5));
        // Settings and caps aren't measurements.
        assert_eq!(parse_fps("frame_rate cap: 60 fps"), None);
        assert_eq!(parse_fps("target fps: 30"), None);
        assert_eq!(parse_fps("Series S profile, 30 fps lock"), None);
        // Numbers that disagree with each other aren't a frame line.
        assert_eq!(parse_fps("30 fps, 90.0 ms of something"), None);
        assert_eq!(parse_fps("shader heap: 512 MiB"), None);
        assert_eq!(parse_fps("9999 fps, 0.1 ms/frame"), None);
    }

    #[test]
    fn a_session_gives_an_average_and_a_low() {
        let mut s = FpsSampler::default();
        s.feed("nothing here");
        assert_eq!(s.summary(), (None, None, 0));
        for f in [60.0, 58.0, 62.0, 30.0, 61.0, 59.0] {
            s.feed(&format!("{f:.1} fps, {:.1} ms/frame", 1000.0 / f));
        }
        let (avg, low, n) = s.summary();
        assert_eq!(n, 6);
        assert_eq!(avg, Some(55.0));
        assert_eq!(low, Some(30.0));
        let mut big = FpsSampler::default();
        for i in 0..200 {
            big.feed(&format!("fps: {}", if i < 2 { 20 } else { 60 }));
        }
        assert_eq!(big.summary().1, Some(20.0));
        assert_eq!(big.summary().0, Some(59.6));
    }

    #[test]
    fn endings_are_read_from_codes_and_lines() {
        assert_eq!(diagnose(&lines(&["ERROR present failed: DXGI_ERROR_DEVICE_REMOVED (0x887A0005)"]), Some(0)).kind, "device-removed");
        assert_eq!(diagnose(&[], Some(-2005270523)).kind, "device-removed");
        assert_eq!(diagnose(&[], Some(-2005270522)).kind, "device-hung");
        assert_eq!(diagnose(&[], Some(-1073741819)).kind, "access-violation");
        assert_eq!(diagnose(&lines(&["game exited with code 0xC0000005"]), Some(1)).kind, "access-violation");
        assert_eq!(diagnose(&lines(&["process exited with code -2005270523"]), None).kind, "device-removed");
        assert_eq!(diagnose(&lines(&["VK_ERROR_OUT_OF_DEVICE_MEMORY"]), Some(1)).kind, "out-of-vram");
        assert_eq!(diagnose(&lines(&["writing pipeline cache: There is not enough space on the disk. (os error 112)"]), Some(1)).fixes[0], "storage");
        assert_eq!(diagnose(&lines(&["thread 'main' panicked at src/x.rs:1"]), Some(101)).kind, "panic");
        let d = diagnose(&lines(&["Present: device removed"]), None);
        assert_eq!(d.fixes[0], "series-s");
        assert_eq!(d.evidence.as_deref(), Some("Present: device removed"));
        assert_eq!(diagnose(&[], Some(-1073741515)).fixes, vec!["pc-setup", "repair"]);
        let odd = diagnose(&lines(&["bye"]), Some(3));
        assert_eq!((odd.kind.as_str(), odd.fixes[0].as_str()), ("unknown", "other-console"));
        assert!(odd.cause.contains("exit code 3"));
    }

    fn input() -> HealthInput {
        HealthInput {
            game_found: true,
            build: Some(("vodka".into(), "VODKA".into(), true)),
            console: "series-s".into(),
            vram_mb: Some(8192),
            vendor: "nvidia".into(),
            driver: Some("32.0.15.6214".into()),
            known_bad: vec![KnownBadDriver { vendor: "nvidia".into(), version: "621.47".into(), builds: vec!["vodka".into()], note: "Blue screens with VODKA".into() }],
            free_bytes: Some(200 * 1_073_741_824),
            cache_bytes: 0,
            frame_gen: "".into(),
            last: None,
            missing: vec![],
        }
    }

    fn status(items: &[HealthItem], id: &str) -> &'static str {
        items.iter().find(|h| h.id == id).map(|h| h.status).unwrap_or("none")
    }

    #[test]
    fn a_ready_pc_passes_every_check() {
        let h = health(&input());
        assert!(h.iter().all(|x| x.status == "ok"), "{h:?}");
        assert_eq!(h.iter().find(|x| x.id == "driver").unwrap().title, "Driver 562.14");
    }

    #[test]
    fn the_health_check_finds_what_holds_play_up() {
        let mut i = input();
        i.game_found = false;
        i.missing = vec!["Visual C++ runtime".into()];
        i.console = "series-x".into();
        i.driver = Some("32.0.16.2147".into());
        i.free_bytes = Some(5 * 1_073_741_824);
        i.frame_gen = "2x".into();
        i.last = Some(SessionStat { avg_fps: Some(24.0), ..Default::default() });
        let h = health(&i);
        assert_eq!(status(&h, "game"), "bad");
        assert_eq!(status(&h, "runtimes"), "bad");
        assert_eq!(status(&h, "vram"), "warn");
        assert_eq!(h.iter().find(|x| x.id == "vram").unwrap().fix.as_deref(), Some("series-s"));
        assert_eq!(status(&h, "driver"), "bad");
        assert!(h.iter().find(|x| x.id == "driver").unwrap().url.is_some());
        assert_eq!(status(&h, "disk"), "warn");
        assert_eq!(status(&h, "framegen"), "warn");
        // A driver that's only bad for another build isn't flagged.
        i.build = Some(("larpcity".into(), "LarpCity".into(), true));
        assert_eq!(status(&health(&i), "driver"), "ok");
        // A shader cache already built needs little more room.
        i.cache_bytes = 7 * 1_073_741_824;
        assert_eq!(status(&health(&i), "disk"), "ok");
        i.free_bytes = Some(500 * 1_048_576);
        assert_eq!(status(&health(&i), "disk"), "bad");
        i.build = Some(("larpcity".into(), "LarpCity".into(), false));
        assert_eq!(health(&i).iter().find(|x| x.id == "build").unwrap().fix.as_deref(), Some("repair"));
        i.build = None;
        assert_eq!(status(&health(&i), "build"), "bad");
    }

    #[test]
    fn reports_leave_the_player_out() {
        let t = "Folder: C:\\Users\\Jane Doe\\AppData\\Local\\x\nother C:/Users/Bob/stuff and c:\\users\\jane doe\\y\nhello jane doe, JaneDoeX stays";
        let s = strip_personal(t, Some("C:\\Users\\Jane Doe"), Some("Jane Doe"));
        assert!(!s.to_lowercase().contains("jane doe"), "{s}");
        assert!(s.contains("%USERPROFILE%\\AppData\\Local\\x"));
        assert!(s.contains("C:/Users/<user>/stuff"));
        assert!(s.contains("hello <user>,"));
        assert!(s.contains("JaneDoeX stays"));
        // A short or missing name changes nothing else.
        assert_eq!(strip_personal("abc", None, Some("ab")), "abc");
    }

    #[test]
    fn larp_recommend_is_read_line_by_line() {
        let out = "nvidia         effective application: profile \"Larp\"\nthis PC        NVIDIA GeForce RTX 4060 Ti, 16 GB · 32 GB RAM\nclass          Rtx40, Gb16\nsettings       C:\\x\\settings.ini\n\nRecommended (now -> recommended):\n  upscaler_mode : default -> quality\n      The mode barely changes the frame rate.\n      [settings-by-spec: 8 reports (RTX 3080, 4070 family)]\n  console : series-x -> series-s\n      Smoother on every card.\n      [12 reports on 10-12 GB cards]\n      (the series-s.cmd and series-x.cmd launchers name the console themselves: start series-s.cmd)\n\nAdvice:\n  - Close the browser while shaders build\n\nNothing was changed. `larp recommend --apply` writes these lines.";
        let r = parse_larp_recommend(out);
        assert_eq!(r.pc.as_deref(), Some("NVIDIA GeForce RTX 4060 Ti, 16 GB · 32 GB RAM"));
        assert_eq!(r.changes.len(), 2);
        assert_eq!(r.changes[0], BuildAdvice { key: "upscaler_mode".into(), now: "default".into(), to: "quality".into(), why: "The mode barely changes the frame rate.".into(), evidence: "settings-by-spec: 8 reports (RTX 3080, 4070 family)".into() });
        assert_eq!(r.changes[1].evidence, "12 reports on 10-12 GB cards");
        assert_eq!(r.advice, vec!["Close the browser while shaders build"]);
        assert!(parse_larp_recommend("this PC  x\n\nNothing to change: the settings match.").changes.is_empty());
    }

    #[test]
    fn sessions_read_as_one_line() {
        let s = SessionStat { version: "v1.4".into(), secs: 7000, played: Some(4320), avg_fps: Some(52.4), low_fps: Some(34.0), outcome: "played".into(), ..Default::default() };
        assert_eq!(session_line(&s), "v1.4 for 72 min, 52 fps average, 1% low 34, played");
    }
}
