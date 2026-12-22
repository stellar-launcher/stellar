//! What to take from a mod's zip and where it goes in a build's mods folder.

use std::collections::BTreeSet;

/// Windows files that loaders replace. A mod bringing one changes how the game starts.
pub const PROXIES: [&str; 13] = ["dxgi", "dinput8", "version", "winmm", "d3d9", "d3d11", "d3d12", "xinput1_3", "xinput1_4", "winhttp", "dsound", "opengl32", "hid"];
/// Setup scripts and installers: a download with one of these at its top wants its own setup.
const SETUP: [&str; 7] = ["msi", "cmd", "bat", "ps1", "vbs", "reg", "scr"];
/// Folders that are the mod's making or papers, not the mod.
const NOT_MOD: [&str; 10] = ["source", "src", "sdk", "tools", "docs", "examples", "licenses", "licences", "images", "screenshots"];
/// Folders that mean something where they are, so they're never taken for the release's own wrapper.
const OWN_FOLDERS: [&str; 4] = ["mods", "plugins", "scripts", "bin"];
/// Programs that come along but aren't what starts the mod.
const NOT_OPENED: [&str; 17] = ["unins", "remove", "restore", "crash", "update", "helper", "vc_redist", "vcredist", "cloudflared", "node.exe", "check", "log", "status", "build", "preview", "demo", "-bot"];
/// Libraries many mods bring: one copy serves them all.
pub const SHARED: [&str; 1] = ["vicehook.dll"];

#[derive(Debug, PartialEq, Eq)]
pub enum PlanError {
    /// Only source code or papers: nothing that could be installed.
    Nothing,
    /// It comes in builds, and none of them is for this one.
    NotForThisBuild,
}

/// One file to copy: its path in the zip, and where it goes under the mods folder or beside the game program.
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Step {
    pub from: String,
    pub to: String,
    pub beside_game: bool,
}

/// What a mod's download turns out to be.
#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Download {
    /// Files to put in place; `vise` when the VISE loader has to be there to load them.
    Files { steps: Vec<Step>, vise: bool },
    /// Its own launcher, setup or tool: kept in its own folder, with what to open (below `base`).
    Program { base: String, open: Option<String> },
}

fn ext(path: &str) -> String {
    path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

fn stem(name: &str) -> String {
    name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name).to_ascii_lowercase()
}

pub fn is_plugin(path: &str) -> bool {
    matches!(ext(path).as_str(), "asi" | "dll")
}

fn is_proxy(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    is_plugin(name) && PROXIES.contains(&stem(name).as_str())
}

/// A readme, licence, changelog or picture: the mod's papers, not the mod.
fn is_paper(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    matches!(ext(&l).as_str(), "md" | "txt" | "pdf" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "html" | "sha256")
        || l.starts_with("license")
        || l.starts_with("licence")
        || l.starts_with("notice")
        || l.starts_with("copying")
        || l.starts_with("credits")
        || l.starts_with("changelog")
}

/// A readme, licence or changelog inside a mod's folder; its pictures and text lists are part of the mod.
fn is_about(path: &str) -> bool {
    let l = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    matches!(ext(&l).as_str(), "md" | "pdf" | "sha256")
        || ["license", "licence", "notice", "copying", "credits", "changelog", "readme", "third_party", "third-party", "sha256sums"].iter().any(|w| l.starts_with(w))
}

fn is_setup(path: &str) -> bool {
    SETUP.contains(&ext(path).as_str())
}

fn is_setup_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    l.contains("setup") || l.contains("install")
}

fn is_host_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    ["launcher", "server", "client"].iter().any(|w| l.contains(w))
}

/// Letters and digits only, for matching folder names to builds ("for-VODKA" and "vodka").
fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

/// The first component of a path, and the rest.
fn split_top(p: &str) -> (&str, &str) {
    p.split_once('/').unwrap_or((p, ""))
}

/// Files only, as `/` paths: no clutter from macOS or Windows, and nothing that could land outside a folder.
fn tidy(entries: &[String]) -> Vec<String> {
    let mut files: Vec<String> = entries
        .iter()
        .map(|e| e.replace('\\', "/"))
        .filter(|e| !e.ends_with('/') && !e.starts_with("__MACOSX/") && !e.ends_with(".DS_Store") && !e.ends_with("Thumbs.db"))
        .filter(|e| !e.split('/').any(|c| c.is_empty() || c == "." || c == ".." || c.contains(':')))
        .collect();
    files.sort();
    files
}

/// The part of a path below `base`.
fn below<'a>(files: &'a [String], base: &str) -> Vec<&'a str> {
    files.iter().filter(|f| f.starts_with(base)).map(|f| &f[base.len()..]).collect()
}

fn is_script(path: &str) -> bool {
    matches!(ext(path).as_str(), "cmd" | "bat" | "ps1" | "vbs")
}

fn is_program(path: &str) -> bool {
    matches!(ext(path).as_str(), "exe" | "msi")
}

fn in_sources(rel: &str) -> bool {
    NOT_MOD.contains(&split_top(rel).0.to_ascii_lowercase().as_str())
}

/// The shallowest folder called `name` holding a file `want` likes, as the path in front of it.
fn holder(files: &[String], name: &str, want: fn(&str) -> bool) -> Option<String> {
    files
        .iter()
        .filter(|f| want(f))
        .filter_map(|f| {
            let parts: Vec<&str> = f.split('/').collect();
            let at = parts.iter().position(|p| p.eq_ignore_ascii_case(name))?;
            let front = &parts[..at];
            (at <= 2 && at + 1 < parts.len() && !front.iter().any(|p| NOT_MOD.contains(&p.to_ascii_lowercase().as_str()))).then(|| front.iter().map(|p| format!("{p}/")).collect::<String>())
        })
        .min_by_key(|p| p.len())
}

/// Reads a download's file list: what goes where, or that it's a program of its own; `builds` are id and name.
pub fn read(entries: &[String], builds: &[(String, String)]) -> Result<Download, PlanError> {
    let files = tidy(entries);
    if files.is_empty() {
        return Err(PlanError::Nothing);
    }

    // Everything inside one folder named after the release: look inside it.
    let mut base = String::new();
    loop {
        let rel = below(&files, &base);
        let tops: BTreeSet<&str> = rel.iter().map(|r| split_top(r).0).collect();
        match tops.iter().next() {
            Some(t) if tops.len() == 1 && rel.iter().all(|r| r.contains('/')) && !OWN_FOLDERS.contains(&t.to_ascii_lowercase().as_str()) => base.push_str(&format!("{t}/")),
            _ => break,
        }
    }
    let rel = below(&files, &base);
    let top: Vec<&str> = rel.iter().copied().filter(|r| !r.contains('/')).collect();
    let programs: Vec<&str> = top.iter().copied().filter(|r| is_program(r)).collect();
    let own_program = programs.iter().any(|p| !is_setup_name(p));
    let program = || Ok(Download::Program { base: base.clone(), open: opens(&rel) });

    // A `mods/` folder: copied as it is. Its own launcher, or a loader that goes beside the game, means it sets itself up.
    if let Some(front) = holder(&files, "mods", |f| is_plugin(f) && !is_proxy(f)) {
        let around = below(&files, &front);
        let loader = around.iter().any(|r| !split_top(r).0.eq_ignore_ascii_case("mods") && !in_sources(r) && is_proxy(r));
        if own_program || (loader && top.iter().any(|r| is_script(r))) {
            return program();
        }
        let mut steps = vec![];
        for r in &around {
            let (dir, rest) = split_top(r);
            if dir.eq_ignore_ascii_case("mods") && !rest.is_empty() && !is_proxy(rest) {
                steps.push(Step { from: format!("{front}{r}"), to: rest.to_string(), beside_game: false });
            } else if dir.eq_ignore_ascii_case("bin") && !rest.contains('/') && is_plugin(rest) {
                steps.push(Step { from: format!("{front}{r}"), to: rest.to_string(), beside_game: true });
            }
        }
        return Ok(Download::Files { steps, vise: false });
    }

    // Plugins and scripts for VISE, in the folders it has beside the game (some zips put `bin/` in front).
    let vise = [holder(&files, "plugins", is_plugin), holder(&files, "scripts", |f| ext(f) == "luau")].into_iter().flatten().min_by_key(|p| p.len());
    if let Some(front) = vise.filter(|f| f.strip_prefix(base.as_str()).is_some_and(|x| x.is_empty() || x.eq_ignore_ascii_case("bin/"))) {
        if !programs.is_empty() {
            return program();
        }
        let steps = below(&files, &front)
            .into_iter()
            .filter_map(|r| {
                let (dir, rest) = split_top(r);
                let dir = ["plugins", "scripts"].into_iter().find(|d| dir.eq_ignore_ascii_case(d))?;
                (!rest.is_empty() && !is_about(rest)).then(|| Step { from: format!("{front}{r}"), to: format!("{dir}/{rest}"), beside_game: true })
            })
            .collect();
        return Ok(Download::Files { steps, vise: true });
    }
    // Scripts at the top, with their sounds and pictures beside them.
    if top.iter().any(|r| ext(r) == "luau") && !top.iter().any(|r| is_plugin(r)) && programs.is_empty() {
        let steps = rel
            .iter()
            .filter(|r| !in_sources(r) && !is_about(r) && !is_setup(r) && (r.contains('/') || !is_paper(r)))
            .map(|r| Step { from: format!("{base}{r}"), to: format!("scripts/{r}"), beside_game: true })
            .collect();
        return Ok(Download::Files { steps, vise: true });
    }

    // One folder per build: take this build's, else the one for the loader its mods folder has.
    let mut at = base.clone();
    let root_plugins = top.iter().any(|r| is_plugin(r));
    let plugin_dirs: BTreeSet<&str> = rel.iter().filter(|r| r.contains('/') && is_plugin(r) && !in_sources(r)).map(|r| split_top(r).0).collect();
    if plugin_dirs.len() >= 2 && !root_plugins && programs.is_empty() {
        let names: Vec<String> = builds.iter().flat_map(|(id, name)| [squash(id), squash(name)]).filter(|s| !s.is_empty()).collect();
        let is_for = |dir: &str| {
            let d = squash(dir);
            names.iter().any(|n| d.strip_prefix("for").unwrap_or(&d) == n)
        };
        match plugin_dirs.iter().find(|d| is_for(d)).or_else(|| plugin_dirs.iter().find(|d| d.eq_ignore_ascii_case("vicehook"))) {
            Some(d) => at.push_str(&format!("{d}/")),
            None if top.iter().any(|r| is_script(r)) => return program(),
            None => return Err(PlanError::NotForThisBuild),
        }
    }

    let rel = below(&files, &at);
    let top: Vec<&str> = rel.iter().copied().filter(|r| !r.contains('/')).collect();
    let plugins: Vec<&str> = top.iter().copied().filter(|r| is_plugin(r)).collect();
    // A program beside an .asi is that plugin's helper; on its own, or beside a .dll, it's the mod.
    let helper = plugins.iter().any(|p| ext(p) == "asi") && !programs.iter().any(|p| is_setup_name(p) || is_host_name(p));
    let own_setup = (!programs.is_empty() && !helper) || top.iter().any(|r| is_setup(r));
    if !plugins.is_empty() && !own_setup {
        let beside_game = plugins.iter().any(|p| is_proxy(p));
        // A package for a mod loader keeps its own folder, named in its mod.toml's place.
        let folder = if top.iter().any(|r| r.eq_ignore_ascii_case("mod.toml")) {
            let name = at.trim_end_matches('/').rsplit('/').next().filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| stem(plugins[0]));
            format!("{name}/")
        } else {
            String::new()
        };
        let steps = rel
            .iter()
            .filter(|r| !in_sources(r) && !is_about(r) && (r.contains('/') || !is_paper(r)))
            .map(|r| Step { from: format!("{at}{r}"), to: format!("{folder}{r}"), beside_game })
            .collect();
        return Ok(Download::Files { steps, vise: false });
    }

    let payload = |r: &&str| !in_sources(r) && (is_program(r) || is_script(r) || is_plugin(r) || matches!(ext(r).as_str(), "addon64" | "luau" | "pak"));
    let built_from = |r: &&str| matches!(r.to_ascii_lowercase().as_str(), "cargo.toml" | "cmakelists.txt" | "build.md" | ".gitignore" | ".gitattributes");
    if rel.iter().any(payload) && !(top.iter().any(built_from) && programs.is_empty() && plugins.is_empty()) {
        return program();
    }
    Err(PlanError::Nothing)
}

/// What starts a program that came as a zip: its launcher, else its setup; None when there's only a folder to look in.
pub fn opens(rel: &[&str]) -> Option<String> {
    // A graphics add-on goes into ReShade by hand, whatever tools it brings.
    if rel.iter().any(|r| ext(r) == "addon64") {
        return None;
    }
    let score = |r: &&str| -> Option<i32> {
        let depth = r.matches('/').count() as i32;
        let name = r.rsplit('/').next().unwrap_or(r).to_ascii_lowercase();
        let program = is_program(r);
        // PowerShell scripts open in an editor, so they don't count.
        if in_sources(r) || depth > 2 || !(program || matches!(ext(r).as_str(), "cmd" | "bat")) || NOT_OPENED.iter().any(|w| name.contains(w)) {
            return None;
        }
        let mut s = if program { 40 } else { 28 } - depth * 25;
        if program && name.contains("launcher") {
            s += 30;
        }
        if name.contains("setup") || name.contains("install") {
            s += if program { 5 } else { 14 };
        }
        if name.starts_with("play") || name.starts_with("start") || name.starts_with("launch") {
            s += 14;
        }
        if name.contains("server") || name.contains("client") {
            s -= 30;
        }
        Some(s)
    };
    let mut all: Vec<(i32, &&str)> = rel.iter().filter_map(|r| score(r).map(|s| (s, r))).collect();
    all.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.len().cmp(&b.1.len())));
    all.first().map(|(_, r)| r.to_string())
}

/// The unit a file turns on and off with: its top folder, or what's one below VISE's shared folders.
pub fn unit(to: &str) -> String {
    let (dir, rest) = split_top(to);
    if matches!(dir, "plugins" | "scripts") && !rest.is_empty() {
        return format!("{dir}/{}", split_top(rest).0);
    }
    dir.to_string()
}

/// The words a release uses for these builds: their own names first, then the family they come from.
fn build_words(builds: &[(String, String)]) -> (Vec<String>, Vec<&'static str>) {
    let own: Vec<String> = builds.iter().flat_map(|(id, name)| [squash(id), squash(name)]).filter(|s| s.len() >= 3).collect();
    let mut family = vec![];
    for (id, _) in builds {
        family.extend_from_slice(match id.as_str() {
            "vodka" | "vodka-rdna" => &["vodka", "larp"][..],
            "larpcity" | "larp-amd" | "larp-more-better" | "cnf" | "gimzzy" => &["larp"],
            "minixs" => &["minixs", "larp", "victory"],
            "foxhound" | "kilo-nvidia" | "victory-rx580" => &["victory"],
            "revictory" => &["revictory", "victory"],
            "revive" => &["revive", "victoryx"],
            _ => &[],
        });
    }
    (own, family)
}

/// A release's files worth trying for these builds, best first; empty when they're all for other builds or systems.
pub fn rank<'a>(names: &[&'a str], mod_name: &str, builds: &[(String, String)]) -> Vec<&'a str> {
    const BUILDS: [&str; 9] = ["vodka", "larp", "darner", "victory", "cnf", "pengvin", "foxhound", "revive", "kelvaroq"];
    const NEVER: [&str; 18] = ["source", "-src", "_src", "sdk", "symbols", "debug", "linux", "macos", "android", "ps5", "aarch64", "arm64", "devkit", "voice-resource", "runtimes", "hello_mod", "corresponding", "patch-only"];
    const ASIDE: [&str; 12] = ["update", "resource", "example", "chrome", "loader", "optional", "addon", "extras", "importer", "standalone", "easysetup", "with-"];
    const GOOD: [&str; 12] = ["windows", "win64", "win-x64", "x64", "launcher", "multiplayer", "complete", "universal", "portable", "install.zip", "pc-xbox", "nativeoverlay"];
    let title = squash(mod_name);
    let (own, family) = build_words(builds);
    let mut out: Vec<(i32, &str)> = vec![];
    for &name in names {
        let l = name.to_ascii_lowercase();
        let s = squash(name);
        let mut score = match ext(&l).as_str() {
            "zip" => 50,
            "asi" | "dll" if !is_proxy(&l) => 40,
            "luau" => 40,
            "exe" | "msi" => 30,
            "cmd" | "bat" => 10,
            _ => continue,
        };
        if NEVER.iter().any(|w| l.contains(w)) || (l.contains("server") && !title.contains("server")) {
            continue;
        }
        // Named for a build: this one's is best, another's is no use. A build's name in the mod's own name says nothing.
        if own.iter().any(|w| s.contains(w.as_str())) {
            score += 100;
        } else if let Some(n) = family.iter().position(|w| s.contains(w) && !title.contains(w)) {
            score += 80 - n as i32 * 10;
        } else if BUILDS.iter().any(|w| s.contains(w) && !title.contains(w)) {
            continue;
        }
        score += if stem(&s).len() >= 4 && title.len() >= 4 && (s.contains(&title[..title.len().min(8)]) || title.contains(&stem(&squash(&l[..l.rfind('.').unwrap_or(l.len())])))) { 15 } else { 0 };
        if title.len() >= 4 && s.contains(&title) {
            score += 10;
        }
        score += GOOD.iter().filter(|w| l.contains(*w)).count().min(2) as i32 * 8;
        score -= ASIDE.iter().filter(|w| l.contains(*w)).count() as i32 * 18;
        if ext(&l) == "zip" && is_setup_name(&l) {
            score -= 4;
        }
        out.push((score, name));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.len().cmp(&b.1.len())));
    out.into_iter().map(|(_, n)| n).collect()
}

/// A file that isn't a zip: a plugin for the mods folder, a script for VISE, or a program.
pub fn loose(name: &str) -> Result<Download, PlanError> {
    let step = |to: String, beside_game| vec![Step { from: name.to_string(), to, beside_game }];
    if is_plugin(name) {
        return Ok(Download::Files { steps: step(name.to_string(), false), vise: false });
    }
    if ext(name) == "luau" {
        return Ok(Download::Files { steps: step(format!("scripts/{name}"), true), vise: true });
    }
    if is_program(name) || is_script(name) {
        return Ok(Download::Program { base: String::new(), open: Some(name.to_string()) });
    }
    Err(PlanError::Nothing)
}

/// Which of the downloads read so far to use: files Stellar can place itself win over the mod's own setup.
pub fn best(read: &[&Result<Download, PlanError>]) -> Option<usize> {
    let placed = read.iter().position(|d| matches!(d, Ok(Download::Files { .. })));
    let program = read.iter().position(|d| matches!(d, Ok(Download::Program { .. })));
    match (placed, program) {
        // A launcher or setup that ranked first is what the creator means people to use, unless it's only a script.
        (Some(f), Some(p)) if p < f && !matches!(read[p], Ok(Download::Program { open: Some(o), .. }) if is_script(o)) => Some(p),
        (Some(f), _) => Some(f),
        (None, Some(p)) => read.iter().position(|d| matches!(d, Ok(Download::Program { open: Some(_), .. }))).or(Some(p)),
        (None, None) => None.or(if read.is_empty() { None } else { Some(0) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }
    fn builds() -> Vec<(String, String)> {
        vec![("vodka".into(), "VODKA".into())]
    }
    fn larp() -> Vec<(String, String)> {
        vec![("larpcity".into(), "LarpCity".into())]
    }
    /// Where each file goes: `+` in front when it's beside the game, and whether VISE is needed.
    fn files(list: &[&str], b: &[(String, String)]) -> (Vec<String>, bool) {
        match read(&v(list), b) {
            Ok(Download::Files { steps, vise }) => (steps.iter().map(|s| format!("{}{}", if s.beside_game { "+" } else { "" }, s.to)).collect(), vise),
            other => panic!("{other:?}"),
        }
    }
    fn opened(list: &[&str]) -> Option<String> {
        match read(&v(list), &builds()) {
            Ok(Download::Program { open, .. }) => open,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn nothing_lands_outside_the_mods_folder() {
        assert_eq!(files(&["mods/C:/Users/x/evil.asi", "mods/../evil.asi", "mods/./x.asi", "mods/good.asi"], &builds()).0, ["good.asi"]);
        assert_eq!(read(&v(&["../evil.dll"]), &builds()), Err(PlanError::Nothing));
    }

    #[test]
    fn a_lone_plugin_with_its_papers() {
        assert_eq!(files(&["gta6_tr.dll", "README.md"], &builds()), (v(&["gta6_tr.dll"]), false));
        assert_eq!(files(&["NativeQuit.asi", "NativeQuit.ini", "INSTALL.txt", "ding.wav"], &builds()).0, ["NativeQuit.asi", "NativeQuit.ini", "ding.wav"]);
    }

    #[test]
    fn a_mods_folder_inside_a_release_folder() {
        let zip = ["Map-1.13/README.md", "Map-1.13/mods/LeonidaNativeMap.asi", "Map-1.13/mods/LeonidaMap/data/calibration.json"];
        assert_eq!(files(&zip, &builds()).0, ["LeonidaMap/data/calibration.json", "LeonidaNativeMap.asi"]);
        assert_eq!(files(&["Larp/mods/LeonidaFPV.dll", "Larp/mods/LeonidaFPV/quad.bin", "licenses/GPL-3.0.txt"], &builds()).0, ["LeonidaFPV.dll", "LeonidaFPV/quad.bin"]);
    }

    #[test]
    fn a_mod_keeps_its_pictures_and_lists() {
        let zip = ["HudMeters.asi", "HudMeters/README.md", "HudMeters/icons/profile-0.png", "HudMeters/peds.txt", "licenses/MIT.txt"];
        assert_eq!(files(&zip, &builds()).0, ["HudMeters.asi", "HudMeters/icons/profile-0.png", "HudMeters/peds.txt"]);
        assert_eq!(files(&["x3Vice.dll", "x3viceStuff/natives.txt"], &builds()).0, ["x3Vice.dll", "x3viceStuff/natives.txt"]);
    }

    #[test]
    fn a_mods_folder_beside_an_install_script() {
        assert_eq!(files(&["Install.cmd", "install.ps1", "mods/ViceLiving.asi", "mods/ViceLiving/homes.txt"], &builds()).0, ["ViceLiving.asi", "ViceLiving/homes.txt"]);
        // Riptide for LARP: its library goes beside the game.
        assert_eq!(files(&["INSTALL.txt", "bin/ViceHook.dll", "mods/Riptide.asi"], &larp()).0, ["+ViceHook.dll", "Riptide.asi"]);
    }

    #[test]
    fn plugins_and_scripts_go_to_vise() {
        assert_eq!(files(&["plugins/GpsArrows.asi", "README.md"], &builds()), (v(&["+plugins/GpsArrows.asi"]), true));
        let zip = ["Bank-1.0/bin/plugins/alarm.asi", "Bank-1.0/bin/scripts/bhm.luau", "Bank-1.0/Install.bat", "Bank-1.0/README.md"];
        assert_eq!(files(&zip, &builds()), (v(&["+plugins/alarm.asi", "+scripts/bhm.luau"]), true));
        assert_eq!(files(&["helpme.luau", "helpme/answer.opus", "README.md"], &builds()), (v(&["+scripts/helpme.luau", "+scripts/helpme/answer.opus"]), true));
    }

    #[test]
    fn one_folder_per_build() {
        let zip = ["for-CNF\\winmm.dll", "for-Darner\\vicki-mod.dll", "for-VODKA\\vicki-mod.dll", "source\\Cargo.toml", "source\\src\\lib.rs"];
        assert_eq!(files(&zip, &builds()).0, ["vicki-mod.dll"]);
        assert_eq!(read(&v(&zip), &[("justcity".into(), "JustCity".into())]), Err(PlanError::NotForThisBuild));
        // One that stands in for a Windows file goes beside the game, not in the mods folder.
        assert_eq!(files(&zip, &[("cnf".into(), "CNF".into())]).0, ["+winmm.dll"]);
    }

    #[test]
    fn launchers_and_setups_are_programs() {
        let zip = ["ReVIved-0.1/Hosting.pdf", "ReVIved-0.1/ReVIved-Launcher.exe", "ReVIved-0.1/WebView2Loader.dll", "ReVIved-0.1/server/revived-server.exe"];
        assert_eq!(opened(&zip).as_deref(), Some("ReVIved-Launcher.exe"));
        let coop = ["mods/larp_coop.dll", "coop-server.exe", "coop-client.exe", "coop-launcher.exe", "run-server.bat"];
        assert_eq!(opened(&coop).as_deref(), Some("coop-launcher.exe"));
        assert_eq!(opened(&["MKTrainer-Setup.cmd", "MKTrainer-Remove.cmd", "mktrainervi.dll"]).as_deref(), Some("MKTrainer-Setup.cmd"));
        assert_eq!(opened(&["Install GotTwoApples.cmd", "files/dxgi.dll", "files/GotTwoApples/server.exe"]).as_deref(), Some("Install GotTwoApples.cmd"));
        assert_eq!(opened(&["install.bat", "update.bat", "bin/xinput1_4.dll", "mods/Kerosene.asi"]).as_deref(), Some("install.bat"));
        assert_eq!(opened(&["sixm-launcher.exe", "launcher.bat", "Open Mods Folder.bat"]).as_deref(), Some("sixm-launcher.exe"));
        // Goes into ReShade by hand: only its folder can be opened.
        assert_eq!(opened(&["larp-hdr.addon64", "ReShade.ini"]), None);
    }

    #[test]
    fn source_code_is_nothing_to_install() {
        assert_eq!(read(&v(&["sawgrass/src/main.rs", "sawgrass/Cargo.toml"]), &builds()), Err(PlanError::Nothing));
        assert_eq!(read(&v(&["first-person/0001.patch", "README.md"]), &builds()), Err(PlanError::Nothing));
    }

    #[test]
    fn a_program_the_plugin_runs_comes_along() {
        let zip = ["mods/DoloresClock.asi", "mods/ifruit/apps/dolores/Dolores.exe", "source/Dolores.cs", "source/build.ps1"];
        assert_eq!(files(&zip, &builds()).0, ["DoloresClock.asi", "ifruit/apps/dolores/Dolores.exe"]);
        assert_eq!(files(&["ViceCrash.asi", "ViceCrashUI.exe", "LICENSE"], &builds()).0, ["ViceCrash.asi", "ViceCrashUI.exe"]);
    }

    #[test]
    fn a_loader_package_keeps_its_folder() {
        assert_eq!(files(&["lards-speedo/LardsSpeedo.dll", "lards-speedo/mod.toml", "lards-speedo/themes/a.speedo"], &builds()).0, ["lards-speedo/LardsSpeedo.dll", "lards-speedo/mod.toml", "lards-speedo/themes/a.speedo"]);
    }

    #[test]
    fn picks_the_player_edition() {
        let first = |names: &[&'static str], of: &str, b: &[(String, String)]| rank(names, of, b).first().copied();
        assert_eq!(first(&["ReVIved-0.1-server-windows-x86_64.zip", "ReVIved-0.1-L4-Multiplayer-Windows.zip"], "ReVIvedMP", &builds()), Some("ReVIved-0.1-L4-Multiplayer-Windows.zip"));
        assert_eq!(first(&["GTM_v0.8.6_PC-XBOX.zip", "GTM_v0.8.6_PS5.zip"], "GTM", &builds()), Some("GTM_v0.8.6_PC-XBOX.zip"));
        assert_eq!(first(&["Brokestar-Launcher-Setup.exe", "Brokestar-Launcher.zip"], "Brokestar MP", &builds()), Some("Brokestar-Launcher.zip"));
        assert_eq!(first(&["a6modloader.dll", "hello_mod-package.zip"], "Audacity 6 Modloader", &builds()), Some("a6modloader.dll"));
    }

    #[test]
    fn picks_the_file_for_this_build() {
        let names = ["Riptide-1.9.0-darner.zip", "Riptide-1.9.0-larp.zip", "Riptide-1.9.0-vodka.zip"];
        assert_eq!(rank(&names, "Riptide", &builds())[0], "Riptide-1.9.0-vodka.zip");
        assert_eq!(rank(&names, "Riptide", &larp()), ["Riptide-1.9.0-larp.zip"]);
        assert!(rank(&names, "Riptide", &[("justcity".into(), "JustCity".into())]).is_empty());
        // VODKA comes from larp, so Kerosene's larp download is the one for it.
        assert_eq!(rank(&["Kerosene-0.14-larp.zip", "Kerosene-0.14-victory-darner.zip"], "Kerosene", &builds()), ["Kerosene-0.14-larp.zip"]);
    }
}
