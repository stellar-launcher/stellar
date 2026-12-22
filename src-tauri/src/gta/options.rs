//! Every setting a build offers, not only the ones the hub sets for all of them: read from the list in
//! gta_options.json and the build's own file, and written where the build reads them.

use super::*;
use std::collections::{HashMap, HashSet};

/// One setting as gta_options.json lists it (scripts/gta-options.py makes that from the builds' source).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Opt {
    /// Which of the build's files it's in, as `config_file` names them; "env" is a launch variable.
    pub file: String,
    pub key: String,
    pub label: String,
    pub group: String,
    #[serde(default, skip_serializing)]
    pub section: Option<String>,
    #[serde(default)]
    pub about: Option<String>,
    /// The values it takes and their names; none for a number.
    #[serde(default)]
    pub values: Vec<(String, String)>,
    /// Lowest, highest, step and unit.
    #[serde(default)]
    pub number: Option<(i64, i64, i64, String)>,
    /// The build's makers don't know yet what it does.
    #[serde(default)]
    pub untested: bool,
    /// What it is when nothing is set, where the build says so.
    #[serde(default)]
    pub default: Option<String>,
}

/// One setting with what it's set to.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OptView {
    #[serde(flatten)]
    pub opt: Opt,
    /// Set for this build; none leaves it to the build, or to the hub's setting in `shared`.
    pub value: Option<String>,
    /// What the hub's game settings give it at every start.
    pub shared: Option<String>,
    #[serde(skip)]
    governed: bool,
}

static LIST: Lazy<BTreeMap<String, Vec<Opt>>> = Lazy::new(|| serde_json::from_str(include_str!("../../gta_options.json")).expect("gta_options.json"));

/// The LarpCity family without a list of its own: known from the others by name.
fn relative(key: &str) -> Option<&'static Opt> {
    ["larpcity", "cnf", "vodka", "darner"].iter().filter_map(|b| LIST.get(*b)).flatten().find(|o| o.file == "settings" && o.key == key)
}

/// A file's `key = value` lines with their section; the last one for a key counts.
fn lines(text: &str, comments: bool) -> Vec<(String, String, String)> {
    let mut section = String::new();
    let mut out = vec![];
    for l in text.trim_start_matches('\u{FEFF}').lines() {
        let t = l.trim();
        if t.starts_with('[') {
            section = t.trim_matches(['[', ']']).to_lowercase();
        } else if !t.is_empty() && !t.starts_with([';', '#']) {
            let Some((k, v)) = t.split_once('=') else { continue };
            let v = v.trim();
            let v = match v.strip_prefix('"').and_then(|r| r.split_once('"')) {
                Some((inside, _)) => inside,
                None if comments => v[..gamecfg::comment_at(v).unwrap_or(v.len())].trim_end(),
                None => v,
            };
            out.push((section.clone(), k.trim().to_string(), v.to_string()));
        }
    }
    out
}

/// The options a LarpCity-style settings.ini explains itself: a name, a sentence and its values above each.
fn explained(text: &str) -> Vec<Opt> {
    let (mut out, mut section, mut said) = (vec![], String::new(), Vec::<&str>::new());
    for l in text.trim_start_matches('\u{FEFF}').lines() {
        let t = l.trim();
        if let Some(c) = t.strip_prefix(';') {
            said.push(c.trim());
            continue;
        }
        if t.starts_with('[') {
            section = t.trim_matches(['[', ']']).to_string();
        }
        if let (Some((k, _)), Some(at)) = (t.split_once('='), said.iter().position(|c| c.starts_with("Values: "))) {
            let list = said[at].trim_start_matches("Values: ").split(". ").next().unwrap_or_default().trim_end_matches('.');
            let mut values = vec![];
            for v in list.split(", ").filter(|v| !v.starts_with("default")) {
                match v.split_once(" to ").and_then(|(a, b)| Some((a.parse::<i64>().ok()?, b.parse::<i64>().ok()?))) {
                    Some((a, b)) if b - a < 200 => values.extend((a..=b).map(|n| n.to_string())),
                    _ => values.push(v.to_string()),
                }
            }
            // A folder or "a number" isn't a choice.
            if !values.is_empty() && values.iter().all(|v| v.len() < 24 && !v.contains("path") && !v.contains("number") && !v.contains('(')) {
                let words = said[..at].join(" ");
                let (label, about) = words.split_once(". ").unwrap_or((&words, ""));
                out.push(Opt {
                    file: "settings".into(),
                    key: k.trim().into(),
                    label: label.into(),
                    group: "other".into(),
                    section: Some(section.clone()),
                    about: about.split(". ").next().map(|a| a.trim_end_matches('.').to_string()).filter(|a| !a.is_empty() && a.len() < 170),
                    values: values.into_iter().map(|v| (v.clone(), capital(&v))).collect(),
                    number: None,
                    untested: section == "untested",
                    default: None,
                });
            }
        }
        said.clear();
    }
    out
}

fn capital(v: &str) -> String {
    let mut c = v.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

// ------------------------------------------------------------------ what the installed version has

type Seen = (Vec<(PathBuf, Option<std::time::SystemTime>)>, Arc<HashSet<String>>);
static IN_PROGRAM: Lazy<Mutex<HashMap<String, Seen>>> = Lazy::new(Default::default);

/// The build's own programs: beside each other in its folder, or the files Stellar put in the game's.
fn programs(i: &Installed) -> Vec<PathBuf> {
    let exe = |p: &PathBuf| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")) && std::fs::metadata(p).is_ok_and(|m| m.len() > 1_000_000 && m.len() < 400_000_000);
    if !i.files.is_empty() {
        return i.files.iter().map(PathBuf::from).filter(exe).collect();
    }
    let read = |d: &Path| std::fs::read_dir(d).map(|r| r.flatten().map(|e| e.path()).collect::<Vec<_>>()).unwrap_or_default();
    let top = read(Path::new(&i.dir));
    let below: Vec<PathBuf> = top.iter().filter(|p| p.is_dir()).flat_map(|d| read(d)).collect();
    top.into_iter().chain(below).filter(exe).collect()
}

/// Which of these names are in the build's programs, so an older version isn't shown a newer one's settings.
/// None when that can't be told (packed, or names kept another way).
fn in_program(id: &str, i: &Installed, keys: &HashSet<String>) -> Option<Arc<HashSet<String>>> {
    if keys.is_empty() {
        return None;
    }
    let files: Vec<_> = programs(i).into_iter().map(|p| (p.clone(), std::fs::metadata(&p).and_then(|m| m.modified()).ok())).collect();
    let mut seen = IN_PROGRAM.lock().unwrap();
    if seen.get(id).is_none_or(|(f, _)| *f != files) {
        let names: Vec<&String> = keys.iter().collect();
        let find = aho_corasick::AhoCorasick::new(&names).ok()?;
        let mut found = HashSet::new();
        for (p, _) in &files {
            let Ok(bytes) = std::fs::read(p) else { continue };
            for m in find.find_overlapping_iter(&bytes) {
                found.insert(names[m.pattern().as_usize()].clone());
            }
        }
        seen.insert(id.into(), (files, Arc::new(found)));
    }
    let found = seen[id].1.clone();
    (found.len() * 10 > keys.len() * 6).then_some(found)
}

// ------------------------------------------------------------------ reading

/// Where a build keeps things: its folder and its data folder.
struct Place<'a> {
    id: &'a str,
    install: &'a str,
    data: Option<&'a Path>,
}

impl Place<'_> {
    fn path(&self, file: &str) -> Option<(PathBuf, bool)> {
        config_file(self.id, file, Some(self.install), self.data)
    }

    /// The options this installed version has, from the list and from its own file.
    fn options(&self, i: &Installed) -> Vec<Opt> {
        let own_text = larp_file(self.id).then(|| self.path("settings")).flatten().and_then(|(p, _)| gamecfg::read_text(&p)).unwrap_or_default();
        let listed = LIST.get(self.id);
        let mut all: Vec<Opt> = match listed {
            Some(l) => l.clone(),
            None if larp_file(self.id) => LIST.get("larpcity").into_iter().chain(LIST.get("cnf")).flatten().filter(|o| o.file == "settings").cloned().collect(),
            None => vec![],
        };
        let keys: HashSet<String> = all.iter().map(|o| o.key.clone()).collect();
        match in_program(self.id, i, &keys) {
            Some(has) => all.retain(|o| has.contains(&o.key)),
            // Another build's list says nothing when this one can't be looked into.
            None if listed.is_none() => all.clear(),
            None => {}
        }
        for o in explained(&own_text) {
            // Nothing is known of this build but what its file says: that goes before another build's list.
            if let Some(a) = all.iter_mut().find(|a| listed.is_none() && a.key == o.key) {
                a.values.retain(|(v, _)| o.values.iter().any(|(x, _)| x == v));
            }
            if !all.iter().any(|a| a.file == o.file && a.key == o.key) {
                let known = relative(&o.key).filter(|k| k.values.len() >= o.values.len()).cloned();
                all.push(known.unwrap_or(o));
            }
        }
        let mut seen = HashSet::new();
        all.retain(|o| seen.insert((o.file.clone(), o.key.clone())));
        all
    }
}

fn larp_file(id: &str) -> bool {
    gamecfg::larp_family(id)
}

/// The hub's settings are the same for every build: one that doesn't know a value gets the nearest it does know,
/// or keeps its own when there's none.
pub(crate) fn fit(id: &str, install: &Path, data: Option<&Path>, puts: &mut Vec<gamecfg::Put>) {
    const FASTER: [&str; 6] = ["native", "ultra quality", "quality", "balanced", "performance", "ultra performance"];
    let Some(list) = LIST.get(id) else { return };
    let install = install.to_string_lossy();
    puts.retain_mut(|p| {
        let Some(v) = p.value.clone() else { return true };
        let known = list.iter().find(|o| o.key == p.key && !o.values.is_empty() && config_file(id, &o.file, Some(&install), data).is_some_and(|(at, _)| at == p.path));
        let Some(o) = known else { return true };
        let has = |v: &str| o.values.iter().any(|(x, _)| x.eq_ignore_ascii_case(v));
        if has(v.trim_matches('"')) {
            return true;
        }
        if let Some(at) = FASTER.iter().position(|f| *f == v) {
            let near = (0..FASTER.len()).filter(|n| has(FASTER[*n])).min_by_key(|n| n.abs_diff(at));
            p.value = near.map(|n| FASTER[n].to_string());
            return near.is_some();
        }
        false
    });
}

/// What the hub gives each setting at a start, by file and key.
fn shared(at: &Place, i: &Installed, s: &HubSettings) -> HashMap<(PathBuf, String), String> {
    let mut puts = gamecfg::plan(at.id, Path::new(at.install), at.data, s);
    fit(at.id, Path::new(at.install), at.data, &mut puts);
    let mut out: HashMap<_, _> = puts
        .into_iter()
        .filter_map(|p| Some(((p.path, p.key), p.value?.trim_matches('"').to_string())))
        .collect();
    out.extend(gamecfg::launch_env(at.id, s, i).into_iter().map(|(k, v)| ((PathBuf::new(), k), v)));
    out
}

/// A setting's place in one file and the launch variable that wins over it in another.
const WINNERS: [(&str, &str, &str, &str); 6] = [
    ("settings", "hdr", "userenv", "LARP_HDR"),
    ("settings", "frame_generation", "userenv", "LARP_FRAME_GENERATION"),
    ("menu", "mfg_unlocker", "userenv", "LARP_MFG_UNLOCKER"),
    ("settings", "reflex", "darner", "DARNER_REFLEX"),
    ("settings", "texture_detail", "darner", "DARNER_TEXTURE_QUALITY"),
    ("menu", "card_budget", "darner", "DARNER_VRAM_BUDGET_MB"),
];

/// A variable's 1 and 0 the way the settings files say it.
fn plainly(file: &str, v: &str) -> String {
    match (file, v) {
        ("settings", "1") => "on".into(),
        ("settings", "0") => "off".into(),
        _ => v.into(),
    }
}

/// What a launch variable decides is what the setting shows.
pub(crate) fn show_winners(id: &str, all: &mut BTreeMap<String, BTreeMap<String, String>>) {
    for (file, key, var_file, var) in WINNERS {
        let Some(v) = all.get(var_file).and_then(|f| f.get(var)).filter(|v| !v.is_empty()).cloned() else { continue };
        if LIST.get(id).is_some_and(|l| l.iter().any(|o| o.file == file && o.key == key)) {
            all.entry(file.into()).or_default().insert(key.into(), plainly(file, &v));
        }
    }
}

/// Setting the one takes the other away, or the change would do nothing.
pub(crate) fn clear_winner(id: &str, install: &str, data: Option<&Path>, file: &str, key: &str) -> AppResult<()> {
    for (_, _, var_file, var) in WINNERS.iter().filter(|w| w.0 == file && w.1 == key) {
        if let Some((path, spaced)) = config_file(id, var_file, Some(install), data) {
            gamecfg::set_line(&path, None, var, None, spaced, true)?;
        }
    }
    Ok(())
}

/// The hub's settings with every one of them chosen, to see which of a build's lines they'd decide.
fn all_chosen(s: &HubSettings) -> HubSettings {
    let or = |v: &str, other: &str| if v.is_empty() || v == "default" { other.to_string() } else { v.to_string() };
    HubSettings {
        resolution: or(&s.resolution, "1920x1080"),
        frame_rate: or(&s.frame_rate, "60"),
        frame_gen: or(&s.frame_gen, "2x"),
        upscale: or(&s.upscale, "quality"),
        window_mode: or(&s.window_mode, "fullscreen"),
        ..s.clone()
    }
}

/// Whether the build plays in a window or over the whole screen, by its own setting before the hub's.
pub(crate) fn window_mode(s: &HubSettings, i: &Installed) -> String {
    const ITS: [&str; 6] = ["borderless", "fullscreen", "display_mode", "window_mode", "display", "DARNER_FULLSCREEN"];
    let own = i.own.iter().find(|(k, _)| k.split_once('.').is_some_and(|(_, k)| ITS.contains(&k))).map(|(_, v)| v.as_str());
    match own.or(i.env.get("VICTORY_FULLSCREEN").map(String::as_str)) {
        Some("off" | "0" | "" | "windowed" | "window" | "false") => "windowed".into(),
        Some(_) => "fullscreen".into(),
        None => s.window_mode.clone(),
    }
}

fn views(at: &Place, i: &Installed, s: &HubSettings) -> Vec<OptView> {
    // The hub's own part, whatever this build was given instead.
    let plain = Installed { env: Default::default(), own: Default::default(), ..i.clone() };
    let hub = shared(at, &plain, s);
    // What the hub would decide if it were chosen there: this build's own value for it is noted, not only written.
    let governed = shared(at, &plain, &all_chosen(s));
    let mut winners: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for f in ["userenv", "darner"] {
        if let Some((p, spaced)) = at.path(f) {
            winners.insert(f.into(), lines(&gamecfg::read_text(&p).unwrap_or_default(), spaced).into_iter().map(|(_, k, v)| (k, v)).collect());
        }
    }
    show_winners(at.id, &mut winners);
    let mut read: HashMap<String, (PathBuf, Vec<(String, String, String)>)> = HashMap::new();
    at.options(i)
        .into_iter()
        .filter_map(|mut o| {
            let (path, lines) = match read.get(&o.file) {
                Some(r) => r,
                None if o.file == "env" => read.entry("env".into()).or_insert_with(|| (PathBuf::new(), i.env.iter().map(|(k, v)| (String::new(), k.clone(), v.clone())).collect())),
                None => {
                    let (p, spaced) = at.path(&o.file)?;
                    let text = gamecfg::read_text(&p).unwrap_or_default();
                    read.entry(o.file.clone()).or_insert_with(|| (p, lines(&text, spaced)))
                }
            };
            let strict = o.file == "lmb";
            let now = lines.iter().rev().find(|(sec, k, _)| *k == o.key && (!strict || o.section.as_deref() == Some(sec))).map(|(_, _, v)| v.clone());
            let place = (path.clone(), o.key.clone());
            let shared = hub.get(&place).cloned();
            let now = winners.get(&o.file).filter(|_| shared.is_none()).and_then(|f| f.get(&o.key)).cloned().or(now);
            let given = match (&shared, o.file.as_str()) {
                (Some(_), "env") | (None, _) => now,
                (Some(_), _) => i.own.get(&own_key(&o.file, &o.key)).cloned(),
            };
            let governed = governed.contains_key(&place);
            let mut same = |v: String| -> String {
                if o.number.is_some() {
                    return v;
                }
                let number = v.parse::<f64>().ok();
                match o.values.iter().find(|(x, _)| x.eq_ignore_ascii_case(&v) || number.is_some() && x.parse().ok() == number) {
                    Some((x, _)) => x.clone(),
                    // Set by hand or by another version: shown as it is.
                    None => {
                        o.values.push((v.clone(), capital(&v)));
                        v
                    }
                }
            };
            let value = given.filter(|v| !v.eq_ignore_ascii_case("default")).map(&mut same);
            let shared = shared.map(&mut same);
            // Written out at what it is anyway, as Larp More Better does with all of them.
            let value = value.filter(|v| shared.is_some() || o.default.as_ref() != Some(v));
            Some(OptView { opt: o, value, shared, governed })
        })
        .collect()
}

/// How a hub setting this build has its own value for is noted.
fn own_key(file: &str, key: &str) -> String {
    format!("{file}.{key}")
}

/// This build's own values over the hub's, before they're written. Some settings are in two files at once.
pub(crate) fn over(id: &str, install: &Path, data: Option<&Path>, s: &HubSettings, puts: &mut Vec<gamecfg::Put>, own: &BTreeMap<String, String>) {
    if own.is_empty() {
        return;
    }
    // A value changed in the game's own menu since then is the newer one, where the hub leaves it open.
    let hub: Vec<String> = gamecfg::plan(id, install, data, s).into_iter().filter(|p| p.value.is_some()).map(|p| p.key).collect();
    let at = install.to_string_lossy();
    let mut own = own.clone();
    own.retain(|k, v| {
        let Some((file, key)) = k.split_once('.') else { return false };
        if hub.iter().any(|h| h == key) {
            return true;
        }
        let Some((p, spaced)) = config_file(id, file, Some(&at), data) else { return true };
        match lines(&gamecfg::read_text(&p).unwrap_or_default(), spaced).into_iter().rev().find(|(_, x, _)| x == key) {
            Some((_, _, now)) if now.eq_ignore_ascii_case("default") => false,
            Some((_, _, now)) => {
                *v = now;
                true
            }
            None => true,
        }
    });
    let mine = |key: &str| own.keys().any(|k| k.split_once('.').is_some_and(|(_, k)| k == key));
    // Left open in the hub: this build's own value still goes everywhere the hub's would have gone.
    for p in gamecfg::plan(id, install, data, &all_chosen(s)) {
        let its = mine(&p.key) || p.key == "frame_generation" && mine("fg_multiplier") || p.key == "LARP_FRAME_GENERATION" && mine("frame_generation");
        if its && !puts.iter().any(|x| x.path == p.path && x.key == p.key) {
            puts.push(p);
        }
    }
    for p in puts.iter_mut().filter(|p| p.value.is_some()) {
        let quoted = p.value.as_deref().is_some_and(|v| v.starts_with('"'));
        let key = if p.key == "frame_generation" && own.contains_key("lmb.fg_multiplier") { "fg_multiplier" } else { &p.key };
        if let Some((_, v)) = own.iter().find(|(k, _)| k.split_once('.').is_some_and(|(_, k)| k == key)) {
            p.value = Some(if quoted { format!("\"{v}\"") } else { v.clone() });
        }
    }
}

/// The value as the build's file spells it: lmb.toml has quotes around words.
fn written(o: &Opt, v: &str) -> String {
    let plain = o.number.is_some() || ["true", "false"].contains(&v) || o.values.iter().all(|(x, _)| x.parse::<f64>().is_ok());
    if o.file == "lmb" && !plain {
        format!("\"{v}\"")
    } else {
        v.to_string()
    }
}

/// Notes the values Stellar itself passes on: launch variables, and this build's own over the hub's.
fn note(i: &mut Installed, todo: &[(OptView, Option<String>)]) {
    for (v, value) in todo.iter().filter(|(v, _)| v.opt.file == "env" || v.governed) {
        let env = v.opt.file == "env";
        let name = if env { v.opt.key.clone() } else { own_key(&v.opt.file, &v.opt.key) };
        let to = if env { &mut i.env } else { &mut i.own };
        match value {
            Some(x) => to.insert(name, x.clone()),
            None => to.remove(&name),
        };
    }
}

/// Puts values in the build's files or takes them away, each file written once.
fn write_all(at: &Place, todo: &[(OptView, Option<String>)]) -> AppResult<()> {
    // The hub's own values are written at every start.
    let mine: Vec<_> = todo.iter().filter(|(v, value)| v.opt.file != "env" && (value.is_some() || v.shared.is_none())).collect();
    // First, as what's cleared may be one of the values that follow.
    for (v, _) in &mine {
        clear_winner(at.id, at.install, at.data, &v.opt.file, &v.opt.key)?;
    }
    let files: std::collections::BTreeSet<&str> = mine.iter().map(|(v, _)| v.opt.file.as_str()).collect();
    for f in files {
        let (path, spaced) = at.path(f).ok_or_else(|| AppError::msg("This build doesn't have that settings file"))?;
        gamecfg::edit(&path, |text| mine.iter().filter(|(v, _)| v.opt.file == f).fold(text.to_string(), |t, (v, value)| edited(&t, &v.opt, value.as_deref(), spaced)))?;
    }
    Ok(())
}

fn edited(text: &str, o: &Opt, value: Option<&str>, spaced: bool) -> String {
    let new = value.map(|v| written(o, v));
    // A LarpCity-style file explains the line above it, so the line stays and says default.
    let there = o.file == "settings" && lines(text, true).iter().any(|(_, k, _)| *k == o.key);
    let new = if new.is_none() && there { Some("default".to_string()) } else { new };
    let strict = o.file == "lmb";
    let text = gamecfg::line_in(text, o.section.as_deref(), &o.key, new.as_deref(), spaced, strict);
    if o.key == "fg_multiplier" {
        // The older name its launcher reads.
        return gamecfg::line_in(&text, o.section.as_deref(), "frame_generation", new.as_deref(), spaced, strict);
    }
    text
}

// ------------------------------------------------------------------ commands

async fn with_build<T: Send + 'static>(app: AppHandle, id: String, f: impl FnOnce(&AppHandle, &Place, &Installed, &HubSettings) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let p = project(&app, &id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let st = load_state(&app);
        let i = st.installed.get(&id).ok_or_else(|| AppError::msg("Install the build first"))?;
        let data = save_roots(&st, &p).into_iter().next();
        f(&app, &Place { id: &id, install: &i.dir, data: data.as_deref() }, i, &st.settings)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?
}

/// Every setting an installed build has, with what it's set to.
#[tauri::command]
pub async fn gta_build_options(app: AppHandle, id: String) -> AppResult<Vec<OptView>> {
    with_build(app, id, |_, at, i, s| Ok(views(at, i, s))).await
}

/// Sets one of them; none leaves it to the build, or to the hub's game settings.
#[tauri::command]
pub async fn gta_build_option_set(app: AppHandle, id: String, file: String, key: String, value: Option<String>) -> AppResult<()> {
    if value.as_deref().is_some_and(|v| v.contains(['\r', '\n', '"'])) {
        return Err(AppError::msg("Invalid value"));
    }
    if file != "env" {
        may_write(&id)?;
    }
    with_build(app, id, move |app, at, i, s| {
        let view = views(at, i, s).into_iter().find(|v| v.opt.file == file && v.opt.key == key).ok_or_else(|| AppError::msg("This version of the build doesn't have that setting"))?;
        let todo = [(view, value)];
        if file == "env" || todo[0].0.governed {
            update_state(app, |s| {
                note(s.installed.get_mut(at.id).ok_or_else(|| AppError::msg("Install the build first"))?, &todo);
                Ok::<_, AppError>(())
            })??;
        }
        write_all(at, &todo)
    })
    .await
}

/// Back to the hub's game settings for everything this build had its own value for.
#[tauri::command]
pub fn gta_build_options_share(app: AppHandle, id: String) -> AppResult<()> {
    update_state(&app, |s| {
        if let Some(i) = s.installed.get_mut(&id) {
            i.own.clear();
        }
    })
}

#[path = "profiles.rs"]
pub mod profiles;

#[cfg(test)]
#[path = "options_tests.rs"]
mod tests;
