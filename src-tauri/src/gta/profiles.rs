//! Setting profiles: a build's settings kept under a name, and codes that carry them to a friend.
//!
//! There's no server. The code itself holds the settings, as small as they go: which build, the hub's game
//! settings and every setting changed on the build, each as a short hash of its name and value. A code can only
//! pick from settings and values this Stellar knows, so it never brings in a path, a command or any text but a name.

use super::*;
use sha2::{Digest, Sha256};

/// The hub's game settings, the same for every build.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Shared {
    pub console: String,
    pub resolution: String,
    pub window_mode: String,
    pub frame_rate: String,
    pub frame_gen: String,
    pub upscale: String,
}

type Own = BTreeMap<String, String>;

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub build: String,
    pub shared: Shared,
    /// What the build had set of its own, by file and key.
    pub own: Own,
    /// The card it was made on.
    pub gpu: Option<String>,
    pub from_code: bool,
    pub made: i64,
}

// ------------------------------------------------------------------ what belongs in one

/// About the player or their PC, not about how the game looks and runs.
const PERSONAL: [&str; 7] = ["screenshot_folder", "adapter", "monitor", "phone_youtube", "true_keys", "swap_face_buttons", "vr_head_look"];
/// How much memory to use hangs on the card, so these stay in the player's own profiles and out of codes.
const CARD: [&str; 7] = ["card_budget", "stream_budget", "DARNER_VRAM_BUDGET_MB", "vram", "vram_limit", "hair_gpu_memory_budget", "texture_pass_budget"];

fn belongs(o: &Opt) -> bool {
    !["controls", "overlay"].contains(&o.group.as_str()) && !PERSONAL.contains(&o.key.as_str())
}

fn travels(o: &Opt) -> bool {
    belongs(o) && !CARD.contains(&o.key.as_str())
}

fn key_of(o: &Opt) -> String {
    own_key(&o.file, &o.key)
}

fn shared_of(s: &HubSettings) -> Shared {
    Shared {
        console: s.console.clone(),
        resolution: s.resolution.clone(),
        window_mode: s.window_mode.clone(),
        frame_rate: s.frame_rate.clone(),
        frame_gen: s.frame_gen.clone(),
        upscale: s.upscale.clone(),
    }
}

fn give(s: &mut HubSettings, to: &Shared) {
    s.console_chosen |= s.console != to.console;
    s.console = to.console.clone();
    s.resolution = to.resolution.clone();
    s.window_mode = to.window_mode.clone();
    s.frame_rate = to.frame_rate.clone();
    s.frame_gen = to.frame_gen.clone();
    s.upscale = to.upscale.clone();
}

/// Everything set on the build now that belongs in a profile.
fn own_of(views: &[OptView]) -> Own {
    views.iter().filter(|v| belongs(&v.opt)).filter_map(|v| Some((key_of(&v.opt), v.value.clone()?))).collect()
}

/// The part of `own` that changes anything on this version: known here and not what it is anyway.
fn counts(own: &Own, views: &[OptView]) -> Own {
    views
        .iter()
        .filter(|v| belongs(&v.opt))
        .filter_map(|v| {
            let k = key_of(&v.opt);
            let x = own.get(&k)?;
            (v.shared.is_some() || v.opt.default.as_ref() != Some(x)).then(|| (k, x.clone()))
        })
        .collect()
}

/// What to change to get from how the build is to `own`: a setting that isn't in it goes back to the build's own.
fn changes(views: Vec<OptView>, own: &Own) -> Vec<(OptView, Option<String>)> {
    let want = counts(own, &views);
    views
        .into_iter()
        .filter(|v| belongs(&v.opt))
        .filter_map(|v| {
            let to = want.get(&key_of(&v.opt)).cloned();
            (to != v.value).then_some((v, to))
        })
        .collect()
}

/// A name from someone else: no control or direction marks, not endless.
fn clean(name: &str, most: usize) -> String {
    let odd = |c: char| c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
    let words: String = name.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !odd(*c)).collect();
    words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect::<String>().trim().to_string()
}
const NAME: usize = 28;
const GPU: usize = 28;

// ------------------------------------------------------------------ the code

const MARK: &str = "STELLAR-";
const VERSION: u8 = 1;
/// Only ever add at the end: a code holds the place in these lists.
const CONSOLES: [&str; 2] = ["series-s", "series-x"];
const WINDOWS: [&str; 3] = ["", "fullscreen", "windowed"];
const RATES: [&str; 4] = ["", "30", "40", "60"];
const GENS: [&str; 3] = ["", "off", "2x"];
const UPSCALES: [&str; 6] = ["", "native", "quality", "balanced", "performance", "ultra performance"];
const SIZES: [&str; 5] = ["", "1280x720", "1920x1080", "2560x1440", "3840x2160"];
/// A size that isn't in the list follows as two numbers.
const OTHER_SIZE: u8 = 15;

const NONE: &str = "There's no Stellar code in that";
const BROKEN: &str = "Part of the code is missing so copy it again";
const NEWER: &str = "This code was made with a newer Stellar so update first";

/// Letters and digits only: chats turn _ and * into formatting and would break the code.
const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

fn rebase(from: &[u8], base: u32, to: u32) -> Vec<u8> {
    let mut out: Vec<u8> = vec![];
    for d in from {
        let mut carry = *d as u32;
        for o in out.iter_mut() {
            carry += *o as u32 * base;
            *o = (carry % to) as u8;
            carry /= to;
        }
        while carry > 0 {
            out.push((carry % to) as u8);
            carry /= to;
        }
    }
    out.reverse();
    out
}

fn hash(text: &str) -> u32 {
    let h = Sha256::digest(text.as_bytes());
    u32::from_be_bytes([0, h[0], h[1], h[2]])
}

/// A setting's name in a code: 23 bits, the top one says whether a number follows.
fn key_hash(o: &Opt) -> u32 {
    hash(&key_of(o)) & 0x7F_FFFF
}

fn value_hash(v: &str) -> u16 {
    hash(&v.to_lowercase()) as u16
}

fn build_hash(id: &str) -> u16 {
    hash(&format!("build {id}")) as u16
}

fn put_number(out: &mut Vec<u8>, mut n: u64) {
    while n > 127 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
}

fn put_text(out: &mut Vec<u8>, s: &str) {
    put_number(out, s.len() as u64);
    out.extend(s.as_bytes());
}

/// Reads a code from front to back; every step can run out.
struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
    fn byte(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }
    fn number(&mut self) -> Option<u64> {
        let mut n = 0u64;
        for shift in (0..64).step_by(7) {
            let b = self.byte()?;
            n |= ((b & 127) as u64) << shift;
            if b < 128 {
                return Some(n);
            }
        }
        None
    }
    fn text(&mut self) -> Option<String> {
        let n = self.number()?;
        String::from_utf8(self.take(usize::try_from(n).ok()?)?.to_vec()).ok()
    }
}

#[derive(Debug, PartialEq, Clone)]
enum Val {
    Number(i64),
    Choice(u16),
}

/// What a code says, before it's held against a build's settings.
#[derive(Debug, PartialEq, Clone)]
struct Code {
    name: String,
    build: u16,
    gpu: Option<String>,
    shared: Shared,
    set: Vec<(u32, Val)>,
}

/// One setting for a code, or none when its value isn't one Stellar knows (typed into the file by hand).
fn packed(o: &Opt, v: &str) -> Option<(u32, Val)> {
    let val = match &o.number {
        Some((lo, hi, ..)) => Val::Number(v.parse::<i64>().ok().filter(|n| (lo..=hi).contains(&n))?),
        None => Val::Choice(o.values.iter().find(|(x, _)| x == v).map(|(x, _)| value_hash(x))?),
    };
    Some((key_hash(o), val))
}

fn place(list: &[&str], v: &str) -> u8 {
    list.iter().position(|x| *x == v).unwrap_or(0) as u8
}

fn encode(c: &Code) -> String {
    let s = &c.shared;
    let mut out = vec![VERSION];
    out.extend(c.build.to_be_bytes());
    let size = match SIZES.iter().position(|x| *x == s.resolution) {
        Some(n) => n as u8,
        None => OTHER_SIZE,
    };
    out.push(place(&CONSOLES, &s.console) | place(&WINDOWS, &s.window_mode) << 2 | place(&RATES, &s.frame_rate) << 4);
    out.push(place(&GENS, &s.frame_gen) | place(&UPSCALES, &s.upscale) << 4);
    out.push(size);
    if size == OTHER_SIZE {
        for n in s.resolution.split('x') {
            put_number(&mut out, n.parse().unwrap_or(0));
        }
    }
    put_text(&mut out, &c.name);
    put_text(&mut out, c.gpu.as_deref().unwrap_or(""));
    for (k, v) in &c.set {
        let number = matches!(v, Val::Number(_)) as u32;
        out.extend(&(k | number << 23).to_be_bytes()[1..]);
        match v {
            Val::Number(n) => put_number(&mut out, ((n << 1) ^ (n >> 63)) as u64),
            Val::Choice(h) => out.extend(h.to_be_bytes()),
        }
    }
    let check = Sha256::digest(&out);
    out.extend(&check[..3]);
    let digits = rebase(&out, 256, 62);
    format!("{MARK}{}", digits.into_iter().map(|d| DIGITS[d as usize] as char).collect::<String>())
}

/// None when it isn't whole; an error when it's whole but says something this Stellar can't read.
fn decode(code: &str) -> Option<AppResult<Code>> {
    let digits: Vec<u8> = code.bytes().map(|b| DIGITS.iter().position(|d| *d == b).map(|p| p as u8)).collect::<Option<_>>()?;
    let bytes = rebase(&digits, 62, 256);
    let (body, check) = bytes.split_at_checked(bytes.len().checked_sub(3)?)?;
    if body.is_empty() || Sha256::digest(body)[..3] != *check {
        return None;
    }
    Some(if body[0] == VERSION { unpack(&body[1..]).ok_or_else(|| AppError::msg(NEWER)) } else { Err(AppError::msg(NEWER)) })
}

fn unpack(body: &[u8]) -> Option<Code> {
    let mut b = Bytes(body);
    let build = u16::from_be_bytes(b.take(2)?.try_into().ok()?);
    let (one, two, size) = (b.byte()?, b.byte()?, b.byte()?);
    let at = |list: &[&str], n: u8| list.get(n as usize).map(|v| v.to_string());
    let resolution = if size == OTHER_SIZE {
        let (w, h) = (b.number()?, b.number()?);
        ((320..=16384).contains(&w) && (200..=16384).contains(&h)).then(|| format!("{w}x{h}"))?
    } else {
        at(&SIZES, size)?
    };
    let shared = Shared {
        console: at(&CONSOLES, one & 3)?,
        window_mode: at(&WINDOWS, one >> 2 & 3)?,
        frame_rate: at(&RATES, one >> 4)?,
        frame_gen: at(&GENS, two & 15)?,
        upscale: at(&UPSCALES, two >> 4)?,
        resolution,
    };
    let name = clean(&b.text()?, NAME);
    let gpu = Some(clean(&b.text()?, GPU)).filter(|g| !g.is_empty());
    let mut set = vec![];
    while !b.0.is_empty() {
        let k = b.take(3)?;
        let k = u32::from_be_bytes([0, k[0], k[1], k[2]]);
        let v = if k >> 23 == 1 {
            let n = b.number()?;
            Val::Number((n >> 1) as i64 ^ -((n & 1) as i64))
        } else {
            Val::Choice(u16::from_be_bytes(b.take(2)?.try_into().ok()?))
        };
        set.push((k & 0x7F_FFFF, v));
    }
    Some(Code { name, build, gpu, shared, set })
}

/// Finds the code in whatever was pasted: a whole message around it, or a line break through it.
fn find(text: &str) -> AppResult<Code> {
    let text: String = text.chars().filter(|c| !matches!(c, '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}')).take(20_000).collect();
    let upper = text.to_ascii_uppercase();
    let mut from: Vec<&str> = upper.match_indices(MARK).map(|(i, m)| &text[i + m.len()..]).take(5).collect();
    let marked = !from.is_empty();
    if !marked && text.trim().len() > 20 && text.trim().bytes().all(|b| b.is_ascii_alphanumeric()) {
        // Copied without its first word.
        from.push(&text);
    }
    for rest in &from {
        let mut code = String::new();
        for piece in rest.split_whitespace().take(12) {
            let end = piece.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(piece.len());
            code.push_str(&piece[..end]);
            if code.len() > 6_000 {
                break;
            }
            if let Some(c) = decode(&code) {
                return c;
            }
            if end < piece.len() {
                break;
            }
        }
    }
    Err(AppError::msg(if marked { BROKEN } else { NONE }))
}

/// The settings of a code that this build has, and how many it doesn't.
fn matched(c: &Code, options: &[Opt]) -> (Own, usize) {
    let mut own = Own::new();
    for (k, v) in &c.set {
        let found = options.iter().filter(|o| travels(o) && key_hash(o) == *k).find_map(|o| {
            let value = match (v, &o.number) {
                (Val::Number(n), Some((lo, hi, ..))) => (lo..=hi).contains(&n).then(|| n.to_string())?,
                (Val::Choice(h), None) => o.values.iter().find(|(x, _)| value_hash(x) == *h)?.0.clone(),
                _ => return None,
            };
            Some((key_of(o), value))
        });
        own.extend(found);
    }
    let missing = c.set.len() - own.len();
    (own, missing)
}

/// The code of a profile, and how many of its settings stay out of it.
fn code_of(p: &Profile, options: &[Opt]) -> (String, usize) {
    let set: Vec<_> = p.own.iter().filter_map(|(k, v)| options.iter().find(|o| travels(o) && key_of(o) == *k).and_then(|o| packed(o, v))).collect();
    let out = p.own.len() - set.len();
    (encode(&Code { name: clean(&p.name, NAME), build: build_hash(&p.build), gpu: p.gpu.as_deref().map(|g| clean(g, GPU)), shared: p.shared.clone(), set }), out)
}

// ------------------------------------------------------------------ commands

/// One setting in words.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    key: String,
    label: String,
    value: String,
}

fn said(own: &Own, views: &[OptView]) -> Vec<Line> {
    views
        .iter()
        .filter_map(|v| {
            let x = own.get(&key_of(&v.opt))?;
            let value = match &v.opt.number {
                Some((.., unit)) => format!("{x} {unit}").trim().to_string(),
                None => v.opt.values.iter().find(|(a, _)| a == x).map(|(_, n)| n.clone()).unwrap_or_else(|| x.clone()),
            };
            Some(Line { key: key_of(&v.opt), label: v.opt.label.clone(), value })
        })
        .collect()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    id: String,
    name: String,
    gpu: Option<String>,
    from_code: bool,
    shared: Shared,
    lines: Vec<Line>,
    /// The build is set to exactly this now.
    on: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Profiles {
    list: Vec<ProfileView>,
    /// How it was before the last profile is still kept and differs from now.
    can_go_back: bool,
}

fn is_on(p: &Profile, shared: &Shared, views: &[OptView]) -> bool {
    p.shared == *shared && counts(&p.own, views) == own_of(views)
}

fn free_name(st: &HubState, build: &str, name: &str, but: Option<&str>) -> String {
    let name = Some(clean(name, NAME)).filter(|n| !n.is_empty()).unwrap_or_else(|| "My settings".into());
    let taken = |n: &str| st.profiles.iter().any(|p| p.build == build && Some(p.id.as_str()) != but && p.name.eq_ignore_ascii_case(n));
    if !taken(&name) {
        return name;
    }
    (2..).map(|n| format!("{name} {n}")).find(|n| !taken(n)).unwrap()
}

fn add(st: &mut HubState, mut p: Profile) -> String {
    p.name = free_name(st, &p.build, &p.name, None);
    p.made = now_ms();
    p.id = (p.made..).map(|n| format!("{n:x}")).find(|id| st.profiles.iter().all(|x| x.id != *id)).unwrap();
    let id = p.id.clone();
    st.profiles.push(p);
    id
}

fn the(st: &HubState, id: &str) -> AppResult<Profile> {
    st.profiles.iter().find(|p| p.id == id).cloned().ok_or_else(|| AppError::msg("That profile isn't there anymore"))
}

/// Sets the hub's game settings and the build to a profile. How it was is kept first, so there's a way back.
fn apply(app: &AppHandle, at: &Place, p: &Profile) -> AppResult<()> {
    may_write(at.id)?;
    let gone = || AppError::msg("Install the build first");
    let st = load_state(app);
    let views_now = views(at, st.installed.get(at.id).ok_or_else(gone)?, &st.settings);
    let before = Profile { build: at.id.into(), shared: shared_of(&st.settings), own: own_of(&views_now), made: now_ms(), ..Default::default() };
    // With the hub's new settings in place, as those decide what the build needs of its own.
    let mut settings = st.settings.clone();
    give(&mut settings, &p.shared);
    let todo = changes(views(at, &st.installed[at.id], &settings), &p.own);
    update_state(app, |s| {
        let i = s.installed.get_mut(at.id).ok_or_else(gone)?;
        note(i, &todo);
        give(&mut s.settings, &p.shared);
        if before.shared != p.shared || before.own != counts(&p.own, &views_now) {
            s.profile_before.insert(at.id.into(), before);
        }
        Ok::<_, AppError>(())
    })??;
    write_all(at, &todo)
}

async fn on_build_of<T: Send + 'static>(app: AppHandle, profile: String, f: impl FnOnce(&AppHandle, &Place, &Profile) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let p = the(&load_state(&app), &profile)?;
    with_build(app, p.build.clone(), move |app, at, _, _| f(app, at, &p)).await
}

/// The profiles kept for a build.
#[tauri::command]
pub async fn gta_profiles(app: AppHandle, id: String) -> AppResult<Profiles> {
    with_build(app, id, |app, at, i, s| {
        let st = load_state(app);
        let (views, shared) = (views(at, i, s), shared_of(s));
        let list = st.profiles.iter().filter(|p| p.build == at.id).map(|p| ProfileView { id: p.id.clone(), name: p.name.clone(), gpu: p.gpu.clone(), from_code: p.from_code, shared: p.shared.clone(), lines: said(&p.own, &views), on: is_on(p, &shared, &views) }).collect();
        Ok(Profiles { list, can_go_back: st.profile_before.get(at.id).is_some_and(|b| !is_on(b, &shared, &views)) })
    })
    .await
}

/// Keeps how the build is set now, under a new name or in a profile that's there.
#[tauri::command]
pub async fn gta_profile_save(app: AppHandle, id: String, name: String, gpu: Option<String>, over: Option<String>) -> AppResult<String> {
    with_build(app, id, move |app, at, i, s| {
        let (shared, own) = (shared_of(s), own_of(&views(at, i, s)));
        let gpu = gpu.map(|g| clean(&g, GPU)).filter(|g| !g.is_empty());
        let build = at.id.to_string();
        update_state(app, |st| match over {
            Some(o) => {
                let p = st.profiles.iter_mut().find(|p| p.id == o).ok_or_else(|| AppError::msg("That profile isn't there anymore"))?;
                (p.shared, p.own, p.gpu, p.from_code) = (shared, own, gpu, false);
                Ok(o)
            }
            None => Ok(add(st, Profile { name, build, shared, own, gpu, ..Default::default() })),
        })?
    })
    .await
}

#[tauri::command]
pub fn gta_profile_rename(app: AppHandle, profile: String, name: String) -> AppResult<()> {
    update_state(&app, |st| {
        let p = the(st, &profile)?;
        let name = free_name(st, &p.build, &name, Some(&p.id));
        st.profiles.iter_mut().filter(|x| x.id == p.id).for_each(|x| x.name = name.clone());
        Ok(())
    })?
}

#[tauri::command]
pub fn gta_profile_delete(app: AppHandle, profile: String) -> AppResult<()> {
    update_state(&app, |st| st.profiles.retain(|p| p.id != profile))
}

#[tauri::command]
pub async fn gta_profile_use(app: AppHandle, profile: String) -> AppResult<()> {
    on_build_of(app, profile, apply).await
}

/// Back to how the build was before the last profile; doing it again swaps the two.
#[tauri::command]
pub async fn gta_profile_back(app: AppHandle, id: String) -> AppResult<()> {
    with_build(app, id, |app, at, _, _| {
        let p = load_state(app).profile_before.get(at.id).cloned().ok_or_else(|| AppError::msg("There's nothing to go back to"))?;
        apply(app, at, &p)
    })
    .await
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Shareable {
    code: String,
    /// Settings that stay out of it: memory limits and values typed by hand.
    left_out: usize,
}

#[tauri::command]
pub async fn gta_profile_code(app: AppHandle, profile: String) -> AppResult<Shareable> {
    let p = the(&load_state(&app), &profile)?;
    with_build(app, p.build.clone(), move |_, at, i, _| {
        let (code, left_out) = code_of(&p, &at.options(i));
        Ok(Shareable { code, left_out })
    })
    .await
}

/// What a code would set, before anything changes.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CodeView {
    name: String,
    gpu: Option<String>,
    /// The build it was made for, when Stellar knows it.
    made_for: Option<String>,
    /// The build it goes to here: that one when it's installed, else the one in view.
    build: String,
    shared: Shared,
    lines: Vec<Line>,
    /// Settings this build or its version doesn't have.
    missing: usize,
}

/// Which installed build a code goes to, and the one it was made for.
async fn target(app: &AppHandle, c: &Code, view: String) -> (String, Option<String>) {
    let made_for = catalog(app).await.0.projects.into_iter().find(|p| build_hash(&p.id) == c.build).map(|p| p.id);
    let has = made_for.clone().filter(|b| load_state(app).installed.contains_key(b));
    (has.unwrap_or(view), made_for)
}

#[tauri::command]
pub async fn gta_code_read(app: AppHandle, text: String, id: String) -> AppResult<CodeView> {
    let c = find(&text)?;
    let (build, made_for) = target(&app, &c, id).await;
    with_build(app, build, move |_, at, i, s| {
        let views = views(at, i, s);
        let (own, missing) = matched(&c, &at.options(i));
        Ok(CodeView { name: c.name, gpu: c.gpu, made_for, build: at.id.into(), shared: c.shared, lines: said(&own, &views), missing })
    })
    .await
}

/// Keeps a code's settings as a profile and gives its id. The player's memory limits, and their resolution when they want it, stay.
#[tauri::command]
pub async fn gta_code_add(app: AppHandle, text: String, id: String, keep_resolution: bool) -> AppResult<String> {
    let c = find(&text)?;
    let (build, _) = target(&app, &c, id).await;
    with_build(app, build, move |app, at, i, s| {
        let (mut own, _) = matched(&c, &at.options(i));
        own.extend(views(at, i, s).iter().filter(|v| belongs(&v.opt) && !travels(&v.opt)).filter_map(|v| Some((key_of(&v.opt), v.value.clone()?))));
        let mut shared = c.shared;
        if keep_resolution {
            shared.resolution = s.resolution.clone();
        }
        let p = Profile { name: if c.name.is_empty() { "From a friend".into() } else { c.name }, build: at.id.into(), shared, own, gpu: c.gpu, from_code: true, ..Default::default() };
        // The same code again is the same profile.
        let same = load_state(app).profiles.into_iter().find(|x| x.from_code && x.build == p.build && x.shared == p.shared && x.own == p.own && x.gpu == p.gpu);
        match same {
            Some(x) => Ok(x.id),
            None => update_state(app, |st| add(st, p)),
        }
    })
    .await
}

#[cfg(test)]
#[path = "profiles_tests.rs"]
mod tests;
