use super::*;

fn folder(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("stellar-profiles-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A build in a scratch folder with everything Stellar keeps about it.
struct Pc {
    dir: PathBuf,
    install: String,
    data: PathBuf,
    i: Installed,
    s: HubSettings,
}

impl Pc {
    fn new(name: &str) -> Pc {
        let dir = folder(name);
        let install = dir.to_string_lossy().into_owned();
        Pc { data: dir.join("data"), i: Installed { dir: install.clone(), ..Default::default() }, install, dir, s: HubSettings::default() }
    }
    fn at<'a>(&'a self, id: &'a str) -> Place<'a> {
        Place { id, install: &self.install, data: Some(&self.data) }
    }
    /// Only what's written in the scratch folder: some builds keep a file in the player's own folders.
    fn views(&self, id: &str) -> Vec<OptView> {
        let at = self.at(id);
        views(&at, &self.i, &self.s).into_iter().filter(|v| v.opt.file == "env" || at.path(&v.opt.file).is_some_and(|(p, _)| p.starts_with(&self.dir))).collect()
    }
    /// What `apply` does, without the app around it.
    fn wear(&mut self, id: &str, p: &Profile) {
        give(&mut self.s, &p.shared);
        let todo = changes(self.views(id), &p.own);
        note(&mut self.i, &todo);
        write_all(&self.at(id), &todo).unwrap();
    }
    fn now(&self, id: &str) -> Profile {
        Profile { name: "Now".into(), build: id.into(), shared: shared_of(&self.s), own: own_of(&self.views(id)), ..Default::default() }
    }
    fn on(&self, id: &str, p: &Profile) -> bool {
        is_on(p, &shared_of(&self.s), &self.views(id))
    }
}

impl Drop for Pc {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A different value for every setting that belongs, `n` picks which.
fn some_values(views: &[OptView], n: usize) -> Own {
    let pick = |i: usize, o: &Opt| match &o.number {
        Some((lo, hi, step, _)) => (lo + step * ((i + n) as i64 % ((hi - lo) / step.max(&1) + 1))).to_string(),
        None => {
            let real: Vec<_> = o.values.iter().filter(|(v, _)| !v.eq_ignore_ascii_case("default")).collect();
            real[(i + n) % real.len()].0.clone()
        }
    };
    views.iter().enumerate().filter(|(i, v)| belongs(&v.opt) && (i + n) % 3 != 0).map(|(i, v)| (key_of(&v.opt), pick(i, &v.opt))).collect()
}

fn shared_like(n: usize) -> Shared {
    Shared {
        console: CONSOLES[n % 2].into(),
        resolution: ["", "2560x1440", "3440x1440", "1280x720"][n % 4].into(),
        window_mode: WINDOWS[n % 3].into(),
        frame_rate: RATES[n % 4].into(),
        frame_gen: GENS[n % 3].into(),
        upscale: UPSCALES[n % 6].into(),
    }
}

/// Every build: a profile goes on, another one after it, and the first comes back exactly.
#[test]
fn every_build_wears_a_profile_and_takes_it_off_again() {
    for id in LIST.keys() {
        let mut pc = Pc::new(id);
        let start = pc.now(id);
        let made: Vec<Profile> = (0..4).map(|n| Profile { build: id.clone(), shared: shared_like(n), own: some_values(&pc.views(id), n), ..Default::default() }).collect();
        let mut worn = vec![];
        for p in &made {
            pc.wear(id, p);
            let now = pc.now(id);
            // Two settings of one thing: the winner shows for both, and that's what is kept from then on.
            pc.wear(id, &now);
            assert!(pc.on(id, &pc.now(id)), "{id}");
            worn.push(pc.now(id));
        }
        for p in worn.iter().rev().chain(&worn) {
            pc.wear(id, p);
            let views = pc.views(id);
            let (want, has) = (counts(&p.own, &views), own_of(&views));
            let off: Vec<_> = want.iter().filter(|(k, v)| has.get(*k) != Some(v)).chain(has.iter().filter(|(k, _)| !want.contains_key(*k))).collect();
            assert!(pc.on(id, p), "{id}: {off:?}");
        }
        pc.wear(id, &start);
        assert!(pc.on(id, &start), "{id} didn't go back to how it was");
    }
}

/// Every build: a friend with the same build gets the very same settings out of the code.
#[test]
fn a_code_brings_the_same_settings_to_a_friend() {
    for id in LIST.keys() {
        let options = LIST[id].clone();
        let views: Vec<OptView> = options.iter().map(|o| OptView { opt: o.clone(), value: None, shared: None, governed: false }).collect();
        for n in 0..12 {
            let p = Profile { name: format!("Profile {n}"), build: id.clone(), shared: shared_like(n), own: some_values(&views, n), gpu: Some("RTX 4060 Ti".into()), ..Default::default() };
            let (code, left_out) = code_of(&p, &options);
            assert!(code[MARK.len()..].bytes().all(|b| b.is_ascii_alphanumeric()), "{code}");
            let c = find(&format!("try this one: {code} it's great")).unwrap();
            assert_eq!((c.name.as_str(), c.gpu.as_deref(), c.build, &c.shared), (p.name.as_str(), Some("RTX 4060 Ti"), build_hash(id), &p.shared));
            let (own, missing) = matched(&c, &options);
            let sent: Own = p.own.iter().filter(|(k, _)| options.iter().any(|o| travels(o) && key_of(o) == **k)).map(|(k, v)| (k.clone(), v.clone())).collect();
            assert_eq!((own, missing), (sent.clone(), 0), "{id}");
            assert_eq!(left_out, p.own.len() - sent.len());
        }
    }
}

/// A code goes by short hashes: no two settings of a build, values of a setting or builds may share one.
#[test]
fn no_two_things_look_the_same_in_a_code() {
    let mut names = HashMap::new();
    for o in LIST.values().flatten() {
        let k = key_of(o);
        assert_eq!(names.insert(key_hash(o), k.clone()).unwrap_or(k.clone()), k);
        let values: HashSet<u16> = o.values.iter().map(|(v, _)| value_hash(v)).collect();
        assert_eq!(values.len(), o.values.len(), "{}", o.key);
    }
    let builds: serde_json::Value = serde_json::from_str(include_str!("../../gta_projects.json")).unwrap();
    let ids: Vec<&str> = builds["projects"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids.iter().map(|i| build_hash(i)).collect::<HashSet<_>>().len(), ids.len());
}

fn sample() -> (Profile, String) {
    let p = Profile {
        name: "Smooth".into(),
        build: "larpcity".into(),
        shared: Shared { console: "series-s".into(), resolution: "1920x1080".into(), window_mode: "fullscreen".into(), frame_rate: "60".into(), frame_gen: "2x".into(), upscale: "performance".into() },
        own: some_values(&LIST["larpcity"].iter().take(12).map(|o| OptView { opt: o.clone(), value: None, shared: None, governed: false }).collect::<Vec<_>>(), 1),
        gpu: Some("RTX 4060 Ti".into()),
        ..Default::default()
    };
    let code = code_of(&p, &LIST["larpcity"]).0;
    (p, code)
}

/// Codes people already sent have to work in every later version: this one never changes.
#[test]
fn a_code_from_the_first_version_still_works() {
    let c = find("STELLAR-1KuvPKcerC7YUrxmBmC1dZtX641peJgXKQbwEPNBDafM").unwrap();
    assert_eq!((c.name.as_str(), c.build, c.shared.resolution.as_str(), c.shared.upscale.as_str()), ("Smooth", build_hash("larpcity"), "1920x1080", "performance"));
    let (own, missing) = matched(&c, &LIST["larpcity"]);
    assert_eq!((own.get("settings.reflex").map(String::as_str), missing), (Some("boost"), 0));
}

#[test]
fn a_code_is_found_however_it_was_pasted() {
    let (_, code) = sample();
    let good = find(&code).unwrap();
    let (a, b) = code.split_at(code.len() / 2);
    for text in [format!("  {code}\n"), format!("```\n{code}\n```"), format!("Kai: {code}, have fun"), format!("{a}\r\n{b} see you"), code[MARK.len()..].to_string(), format!("stellar-{}", &code[MARK.len()..]), format!("STELLAR-old and {code}"), format!("**{code}**"), format!("{a}\u{200B}{b}")] {
        assert_eq!(find(&text).unwrap(), good, "{text}");
    }
}

#[test]
fn a_damaged_or_foreign_code_changes_nothing() {
    let (_, code) = sample();
    let says = |t: &str| find(t).unwrap_err().to_string();
    // One letter off, or cut anywhere, is always noticed.
    for n in MARK.len()..code.len() {
        let mut b = code.clone().into_bytes();
        b[n] = if b[n] == b'a' { b'b' } else { b'a' };
        assert_eq!(says(&String::from_utf8(b).unwrap()), BROKEN);
        assert_eq!(says(&code[..n]), BROKEN);
    }
    for t in ["", "hello", "https://example.com/abc", "-w 1920 --exec calc.exe"] {
        assert_eq!(says(t), NONE);
    }
    // Whole, but from a later Stellar.
    let sealed = |mut body: Vec<u8>| {
        let c = Sha256::digest(&body);
        body.extend(&c[..3]);
        format!("{MARK}{}", rebase(&body, 256, 62).into_iter().map(|d| DIGITS[d as usize] as char).collect::<String>())
    };
    assert_eq!(says(&sealed(vec![2, 1, 2, 3])), NEWER);
    // Whole but nonsense inside: never a crash.
    for n in 0..4000u32 {
        let mut body = vec![VERSION];
        body.extend(Sha256::digest(n.to_be_bytes()).iter().take(n as usize % 33));
        let _ = find(&sealed(body));
    }
}

/// Only what Stellar lists for the build comes out of a code, whoever wrote it.
#[test]
fn a_made_up_code_cannot_set_anything_unknown() {
    let larp = &LIST["larpcity"];
    let budget = larp.iter().find(|o| CARD.contains(&o.key.as_str())).unwrap();
    let control = larp.iter().find(|o| o.group == "controls").unwrap();
    let real = larp.iter().find(|o| travels(o) && o.number.is_none()).unwrap();
    let first = |o: &Opt| match &o.number {
        Some((lo, ..)) => Val::Number(*lo),
        None => Val::Choice(value_hash(&o.values[0].0)),
    };
    let c = Code {
        name: "a\u{202E}\u{0}b\n c".repeat(20),
        build: 1,
        gpu: None,
        shared: Shared { resolution: "1920x1080".into(), console: "series-s".into(), ..Default::default() },
        set: vec![(key_hash(budget), first(budget)), (key_hash(control), first(control)), (key_hash(real), Val::Choice(1)), (key_hash(real), Val::Number(5)), (12345, Val::Number(i64::MIN)), (54321, Val::Number(i64::MAX))],
    };
    let back = find(&encode(&c)).unwrap();
    assert!(back.name.chars().count() <= NAME && !back.name.contains(['\u{202E}', '\u{0}', '\n']), "{:?}", back.name);
    assert_eq!(back.set, c.set);
    assert_eq!(matched(&back, larp), (Own::new(), 6));
    // A size no screen has.
    assert!(find(&encode(&Code { shared: Shared { resolution: "9x99999".into(), ..c.shared.clone() }, ..c })).is_err());
}

/// A friend with another build still gets what the two have in common.
#[test]
fn another_build_takes_what_it_knows() {
    let (p, code) = sample();
    let (own, missing) = matched(&find(&code).unwrap(), &LIST["vodka"]);
    assert_eq!(own.len() + missing, p.own.len());
    assert!(!own.is_empty() && own.iter().all(|(k, v)| p.own.get(k) == Some(v)));
    let (own, missing) = matched(&find(&code).unwrap(), &LIST["larp-more-better"]);
    assert_eq!((own.len(), missing), (0, p.own.len()));
}

#[test]
fn names_stay_apart_and_ids_too() {
    let mut st = HubState::default();
    let p = |n: &str, b: &str| Profile { name: n.into(), build: b.into(), ..Default::default() };
    for (n, b) in [("Smooth", "larpcity"), ("smooth", "larpcity"), ("Smooth", "vodka"), ("  ", "vodka")] {
        add(&mut st, p(n, b));
    }
    assert_eq!(st.profiles.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Smooth", "smooth 2", "Smooth", "My settings"]);
    assert_eq!(st.profiles.iter().map(|p| &p.id).collect::<HashSet<_>>().len(), 4);
    // It survives being written down, and an older state without profiles is fine.
    let back: HubState = serde_json::from_str(&serde_json::to_string(&st).unwrap()).unwrap();
    assert_eq!(back.profiles, st.profiles);
    assert!(serde_json::from_str::<HubState>("{}").unwrap().profiles.is_empty());
}

#[test]
fn how_long_codes_get() {
    let options = &LIST["larpcity"];
    let views: Vec<OptView> = options.iter().map(|o| OptView { opt: o.clone(), value: None, shared: None, governed: false }).collect();
    let all: Vec<_> = some_values(&views, 1).into_iter().collect();
    for n in [0, 3, 10, 30, all.len()] {
        let p = Profile { own: all.iter().take(n).cloned().collect(), ..sample().0 };
        let len = code_of(&p, options).0.len();
        println!("{n} settings changed: {len} letters");
        assert!(len < 80 + n * 8);
    }
}

/// The builds on this PC as they're set now, only read: cargo test this_pc -- --ignored --nocapture
#[test]
#[ignore]
fn this_pc_through_a_code() {
    let st = read_state(&PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.stellar.launcher").join("gta6").join("state.json"));
    for (id, i) in &st.installed {
        let data = data_of(&st, id);
        let at = Place { id, install: &i.dir, data: data.as_deref() };
        let views = views(&at, i, &st.settings);
        let p = Profile { name: "Mine".into(), build: id.clone(), shared: shared_of(&st.settings), own: own_of(&views), ..Default::default() };
        let (code, left_out) = code_of(&p, &at.options(i));
        let c = find(&code).unwrap();
        let (own, missing) = matched(&c, &at.options(i));
        println!("{id}: {} settings, {} set, {left_out} left out, {} letters", views.len(), p.own.len(), code.len());
        assert_eq!((c.shared, missing, own.len() + left_out), (p.shared.clone(), 0, p.own.len()), "{id}");
        assert!(is_on(&p, &p.shared, &views) && changes(views, &p.own).is_empty(), "{id} would be changed by its own settings");
    }
}
