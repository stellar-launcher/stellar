//! Other GTA VI launchers on this PC: their game folder, builds and saves, for switching to Stellar. Theirs stays as it is.

use super::*;

/// The folders launchers keep their things in.
pub(super) struct Home {
    pub local: PathBuf,
    pub roaming: PathBuf,
}

impl Home {
    pub fn here() -> Home {
        let var = |k: &str| std::env::var(k).map(PathBuf::from).unwrap_or_default();
        Home { local: var("LOCALAPPDATA"), roaming: var("APPDATA") }
    }
}

/// Saves another launcher keeps: a save folder, or a zip of one.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Source {
    pub label: String,
    pub path: PathBuf,
    pub zip: bool,
}

#[derive(Debug, Default)]
pub(super) struct Launcher {
    pub id: &'static str,
    pub name: &'static str,
    /// The game folder it's set to, which may not exist any more.
    pub game: Option<PathBuf>,
    /// Builds it has that Stellar knows too, by project id.
    pub builds: Vec<String>,
    pub saves: Vec<Source>,
}

fn read_json(file: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(file).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// A text in a settings file, whatever the case of its name. Empty counts as not set.
fn text(v: &Value, name: &str) -> Option<String> {
    let found = v.as_object()?.iter().find(|(k, _)| k.eq_ignore_ascii_case(name))?.1.as_str()?.trim();
    (!found.is_empty()).then(|| found.to_string())
}

fn folder(v: &Value, name: &str) -> Option<PathBuf> {
    text(v, name).map(PathBuf::from)
}

fn folders_in(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|r| r.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default()
}

fn name_of(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The save folders in a build's data folder: straight in it, or in a folder per title.
pub(super) fn saves_in(data: &Path) -> Vec<PathBuf> {
    std::iter::once(data.join("saves")).chain(folders_in(data).into_iter().map(|d| d.join("saves"))).filter(|s| count_files(s) > 0).collect()
}

fn sources(label: &str, data: &Path) -> Vec<Source> {
    saves_in(data).into_iter().map(|path| Source { label: label.to_string(), path, zip: false }).collect()
}

/// VILauncher: a workspace with a data folder per build, named after its repository, and save profiles in it.
fn vilauncher(h: &Home, projects: &[Project]) -> Option<Launcher> {
    let set = read_json(&h.roaming.join("VILauncher").join("settings.json"));
    let space = set.as_ref().and_then(|s| folder(s, "install_dir")).unwrap_or_else(|| h.local.join("VILauncher"));
    if set.is_none() && !space.join("data").is_dir() {
        return None;
    }
    // A mirror of a repository that left GitHub ("github/owner--name") still answers to "owner_name".
    let known = |slug: &str| {
        projects.iter().find(|p| {
            let repo = p.source.repo.strip_prefix("github/").map(|r| r.replacen("--", "/", 1));
            repo.as_deref().unwrap_or(&p.source.repo).replace('/', "_").eq_ignore_ascii_case(slug)
        })
    };
    let mut l = Launcher { id: "vilauncher", name: "VILauncher", game: set.as_ref().and_then(|s| folder(s, "game_dir")), ..Default::default() };
    l.builds = folders_in(&space.join("target")).iter().filter_map(|d| known(&name_of(d))).map(|p| p.id.clone()).collect();
    let mut add = |label: &str, data: &Path| {
        l.saves.extend(sources(label, data));
        folders_in(&data.join("profiles")).iter().for_each(|p| l.saves.extend(sources(label, p)));
    };
    for data in folders_in(&space.join("data")) {
        let slug = name_of(&data);
        let label = known(&slug).map(|p| p.name.clone()).unwrap_or_else(|| slug.split_once('_').map(|(_, n)| n.to_string()).unwrap_or(slug));
        add(&label, &data);
    }
    if let Some(shared) = set.as_ref().and_then(|s| folder(s, "saves_dir")) {
        add("VILauncher", &shared);
    }
    Some(l)
}

/// Vice Launcher's names for builds Stellar has under another one.
const VICE_NAMES: [(&str, &str); 2] = [("cnf", "larpcity"), ("victoryx", "revive")];

/// Vice Launcher: a ports folder beside the game, and named saves as zips in its own folder.
fn vice(h: &Home, projects: &[Project]) -> Option<Launcher> {
    let root = h.local.join("ViceLauncher");
    let set = read_json(&root.join("settings.json"))?;
    let game = folder(&set, "gameFolder");
    let beside_game = || game.as_ref().and_then(|g| g.ancestors().last().map(|drive| drive.join("ViceLauncher").join("ports")));
    let ports = folder(&set, "workspaceRoot").or_else(beside_game).unwrap_or_else(|| root.join("ports"));
    let known = |port: &str| {
        let id = VICE_NAMES.iter().find(|(v, _)| v.eq_ignore_ascii_case(port)).map(|(_, s)| *s).unwrap_or(port);
        projects.iter().find(|p| p.id.eq_ignore_ascii_case(id))
    };
    let label = |port: &str| known(port).map(|p| p.name.clone()).unwrap_or_else(|| port.to_string());
    let mut l = Launcher { id: "vice", name: "Vice Launcher", game: game.clone(), ..Default::default() };
    for port in folders_in(&ports) {
        let id = name_of(&port);
        if count_files(&port.join("app")) > 0 {
            l.builds.extend(known(&id).map(|p| p.id.clone()));
        }
        l.saves.extend(sources(&label(&id), &port.join("app").join("data")));
    }
    for kept in folders_in(&root.join("saves")) {
        let slots = read_json(&kept.join("slots.json")).and_then(|v| v.get("slots").and_then(|s| s.as_array()).cloned()).unwrap_or_default();
        for s in slots {
            let Some(file) = text(&s, "archive").filter(|f| !f.contains(['/', '\\', ':'])).map(|f| kept.join(f)).filter(|f| f.is_file()) else { continue };
            l.saves.push(Source { label: text(&s, "name").unwrap_or_else(|| label(&name_of(&kept))), path: file, zip: true });
        }
    }
    Some(l)
}

/// Scarlett Launcher: a folder per port, each with its data inside.
fn scarlett(h: &Home) -> Option<Launcher> {
    let root = h.local.join("ScarlettLauncher");
    let set = read_json(&root.join("config.json"))?;
    let ports = folder(&set, "RunnerDir").unwrap_or_else(|| root.join("ports"));
    let mut l = Launcher { id: "scarlett", name: "Scarlett Launcher", game: folder(&set, "GameDir"), ..Default::default() };
    let build = match text(&set, "ActiveRunnerId").as_deref() {
        Some("larpcity-nvidia") => Some("larpcity"),
        Some("vodka-nvidia") => Some("vodka"),
        _ => None,
    };
    l.builds.extend(build.map(String::from));
    for port in folders_in(&ports) {
        let at = std::iter::once(port.clone()).chain(folders_in(&port)).map(|d| d.join("data"));
        at.for_each(|d| l.saves.extend(sources(&name_of(&port), &d)));
    }
    Some(l)
}

/// VODKA's own launcher keeps its saves apart from where VODKA does by itself.
fn vodka(h: &Home) -> Option<Launcher> {
    let root = h.roaming.join("app.skuza.vodka");
    let set = read_json(&root.join("launcher-config.json"))?;
    let paths = set.get("paths").cloned().unwrap_or(Value::Null);
    let data = folder(&paths, "dataDir").unwrap_or_else(|| root.join("data"));
    Some(Launcher { id: "vodka", name: "VODKA launcher", game: folder(&paths, "gameDir"), builds: vec!["vodka".into()], saves: sources("VODKA", &data) })
}

/// American's Launcher: a folder per build it runs, chosen in its settings or where it puts them, and exported saves.
fn americas(h: &Home) -> Option<Launcher> {
    let root = h.local.join("AmericasLauncher");
    let set = read_json(&root.join("config.json")).unwrap_or(Value::Null);
    let usual = |name: &str| h.local.join(name);
    let places: [(&str, &str, Option<PathBuf>); 8] = [
        ("LarpCity", "CnfCommunityFolder", Some(usual("CNF-Larp-Community"))),
        ("CNF Larp", "CnfFolder", Some(usual("CNF-Larp"))),
        ("Larp AMD", "CnfAmdFolder", Some(usual("CNF-Larp-AMD"))),
        ("Gimzzy", "", Some(usual("gimzzylarp"))),
        ("MiniXS", "MiniXsFolder", Some(usual("minixs"))),
        ("VODKA", "VodkaRoot", None),
        ("ReVIctory", "ReVIctoryFolder", None),
        ("FoxHound", "FoxHoundFolder", None),
    ];
    let mut l = Launcher { id: "americas", name: "American's Launcher", game: folder(&set, "GameFolder"), ..Default::default() };
    for (label, key, default) in places {
        let mut at: Vec<PathBuf> = folder(&set, key).into_iter().chain(default).collect();
        at.dedup();
        at.iter().for_each(|d| l.saves.extend(sources(label, &d.join("data"))));
    }
    for e in std::fs::read_dir(root.join("saves")).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(stem) = name.strip_prefix("saves.").and_then(|x| x.strip_suffix(".zip")) {
            l.saves.push(Source { label: stem.into(), path: e.path(), zip: true });
        }
    }
    (set.is_object() || !l.saves.is_empty()).then_some(l)
}

/// Every other launcher found on this PC.
pub(super) fn all(h: &Home, projects: &[Project]) -> Vec<Launcher> {
    [americas(h), vilauncher(h, projects), vice(h, projects), scarlett(h), vodka(h)].into_iter().flatten().collect()
}

/// Where builds keep saves when they're started by themselves, without any launcher.
pub(super) fn by_themselves(h: &Home) -> Vec<Source> {
    let (l, r) = (&h.local, &h.roaming);
    [
        ("Darner", l.join("darner").join("data")),
        ("VIctory builds", l.join("victory").join("data")),
        ("VODKA", l.join("larp").join("data")),
        ("ReVIctory", l.join("revictory").join("data")),
        ("FoxHound", l.join("foxhound").join("data")),
        ("JustCity", l.join("JustCity").join("data")),
        ("ReVIve", l.join("VictoryX").join("game").join("data")),
        ("Old Wolf", l.join("OldWolf").join("data-simo")),
        ("Gimzzy", r.join("GimzzyLarp").join("data")),
        ("VODKA RDNA", r.join("app.vglalala.vodka-rdna").join("data")),
    ]
    .iter()
    .flat_map(|(label, data)| sources(label, data))
    .collect()
}

/// What Stellar can bring over from another launcher.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LauncherView {
    pub id: String,
    pub name: String,
    /// Its game folder, when Stellar doesn't have one yet.
    pub game: Option<String>,
    /// Saves that aren't in Stellar yet.
    pub saves: usize,
}

/// The game folder a launcher is set to, when the game is there and Stellar has none.
fn game_to_take(st: &HubState, l: &Launcher) -> Option<String> {
    if check_game(&st.settings).found {
        return None;
    }
    let dir = l.game.as_ref()?.to_string_lossy().into_owned();
    let check = check_game(&HubSettings { game_dir: Some(dir), ..st.settings.clone() });
    check.dir.filter(|_| check.found)
}

#[tauri::command]
pub async fn gta_launchers(app: AppHandle) -> AppResult<Vec<LauncherView>> {
    let (cat, _) = catalog(&app).await;
    let found = saves::gta_found_saves(app.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let st = load_state(&app);
        all(&Home::here(), &cat.projects)
            .into_iter()
            .map(|l| LauncherView { game: game_to_take(&st, &l), saves: found.iter().filter(|f| f.source == l.id && f.save.is_none()).count(), id: l.id.into(), name: l.name.into() })
            .collect()
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BroughtOver {
    pub game: bool,
    pub saves: usize,
    /// Saves that couldn't be read.
    pub failed: usize,
}

/// Brings a launcher's game folder and saves into Stellar. Its own files stay where they are.
#[tauri::command]
pub async fn gta_bring_over(app: AppHandle, id: String) -> AppResult<BroughtOver> {
    let (cat, _) = catalog(&app).await;
    let (app2, projects, from) = (app.clone(), cat.projects.clone(), id.clone());
    let game = tauri::async_runtime::spawn_blocking(move || {
        let l = all(&Home::here(), &projects).into_iter().find(|l| l.id == from).ok_or_else(|| AppError::msg("That launcher isn't on this PC any more"))?;
        let Some(dir) = game_to_take(&load_state(&app2), &l) else { return Ok(false) };
        update_state(&app2, |s| s.settings.game_dir = Some(dir)).map(|_| true)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))??;
    let (saves, failed) = saves::bring_over(&app, &id, cat.projects).await?;
    let _ = app.emit(EV_CHANGED, "launchers");
    Ok(BroughtOver { game, saves, failed })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, files: &[(&str, &str)]) {
        for (f, text) in files {
            let p = root.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
    }

    #[test]
    fn other_launchers_are_found_with_their_builds_and_saves() {
        let d = std::env::temp_dir().join(format!("stellar-launchers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let h = Home { local: d.join("local"), roaming: d.join("roaming") };
        let projects = bundled_catalog().projects;
        assert!(all(&h, &projects).is_empty(), "nothing on a fresh PC");
        let esc = |p: PathBuf| p.to_string_lossy().replace('\\', "\\\\");
        let vi = esc(d.join("vi space"));
        let ports = esc(d.join("ports"));
        put(&d, &[
            // VILauncher, moved to another folder, with a save profile and a build Stellar doesn't know.
            ("roaming/VILauncher/settings.json", &format!(r#"{{"game_dir":"D:\\GTA","install_dir":"{vi}","saves_dir":""}}"#)),
            ("vi space/target/larpcity_larp/larp.exe", "x"),
            ("vi space/data/larpcity_larp/7952987A/saves/u/SARC0000", "one"),
            ("vi space/data/larpcity_larp/profiles/12/7952987A/saves/u/SARC0000", "two"),
            ("vi space/data/someone_mybuild/7952987A/saves/u/SARC0000", "three"),
            ("vi space/data/skuza-oss_vodka/last-run.txt", "no saves here"),
            // Vice Launcher, its settings with a byte order mark, with a named save and one whose zip is gone.
            ("local/ViceLauncher/settings.json", &format!("\u{feff}{{\"gameFolder\":\"D:\\\\GTA\",\"workspaceRoot\":\"{ports}\"}}")),
            ("ports/cnf/app/series-x.cmd", "x"),
            ("ports/cnf/app/data/7952987A/saves/u/SARC0000", "four"),
            ("ports/mandy/app/data/7952987A/saves/u/SARC0000", "five"),
            ("local/ViceLauncher/saves/cnf/slots.json", r#"{"slots":[{"name":"Before the heist","archive":"a.zip"},{"name":"Gone","archive":"b.zip"},{"name":"Bad","archive":"..\\..\\x.zip"}]}"#),
            ("local/ViceLauncher/saves/cnf/a.zip", "zip"),
            // Scarlett Launcher in its usual folder.
            ("local/ScarlettLauncher/config.json", r#"{"GameDir":"","RunnerDir":"","ActiveRunnerId":"larpcity-nvidia"}"#),
            ("local/ScarlettLauncher/ports/LarpCity/Larp/data/7952987A/saves/u/SARC0000", "six"),
            ("roaming/app.skuza.vodka/launcher-config.json", r#"{"paths":{"gameDir":"D:\\GTA"}}"#),
            ("roaming/app.skuza.vodka/data/7952987A/saves/u/SARC0000", "seven"),
            ("local/AmericasLauncher/config.json", r#"{"GameFolder":"E:\\Games\\GTA","CnfCommunityFolder":""}"#),
            ("local/CNF-Larp-Community/data/7952987A/saves/u/SARC0000", "eight"),
            ("local/AmericasLauncher/saves/saves.Story.zip", "zip"),
            ("local/darner/data/7952987A/saves/u/SARC0000", "nine"),
        ]);
        let found = all(&h, &projects);
        let names: Vec<&str> = found.iter().map(|l| l.id).collect();
        assert_eq!(names, ["americas", "vilauncher", "vice", "scarlett", "vodka"]);
        let labels = |i: usize| {
            let mut v: Vec<(String, bool)> = found[i].saves.iter().map(|s| (s.label.clone(), s.zip)).collect();
            v.sort();
            v
        };
        let own = |l: &[(&str, bool)]| l.iter().map(|(a, b)| (a.to_string(), *b)).collect::<Vec<_>>();
        assert_eq!(labels(0), own(&[("LarpCity", false), ("Story", true)]));
        assert_eq!(labels(1), own(&[("LarpCity", false), ("LarpCity", false), ("mybuild", false)]));
        assert_eq!(labels(2), own(&[("Before the heist", true), ("LarpCity", false), ("mandy", false)]));
        assert_eq!(labels(3), own(&[("LarpCity", false)]));
        assert_eq!(labels(4), own(&[("VODKA", false)]));
        assert_eq!((found[1].builds.clone(), found[2].builds.clone(), found[3].builds.clone()), (vec!["larpcity".to_string()], vec!["larpcity".to_string()], vec!["larpcity".to_string()]));
        assert_eq!(found[0].game, Some(PathBuf::from("E:\\Games\\GTA")));
        assert!(found[3].game.is_none() && found[4].game == Some(PathBuf::from("D:\\GTA")));
        assert_eq!(by_themselves(&h).len(), 1);
        // Settings that can't be read don't hide the others.
        std::fs::write(h.local.join("ViceLauncher/settings.json"), [0u8; 40]).unwrap();
        assert_eq!(all(&h, &projects).len(), 4);
        let _ = std::fs::remove_dir_all(&d);
    }
}
