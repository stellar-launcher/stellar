use super::*;

fn folder(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("stellar-options-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A place in a scratch folder; JustCity's and FoxHound's files are the player's own, so those aren't written here.
fn at<'a>(id: &'a str, install: &'a str, data: &'a Path) -> Place<'a> {
    Place { id, install, data: Some(data) }
}

fn read(at: &Place, o: &Opt) -> Option<String> {
    let (p, spaced) = at.path(&o.file)?;
    let text = gamecfg::read_text(&p).unwrap_or_default();
    lines(&text, spaced).into_iter().rev().find(|(sec, k, _)| *k == o.key && (o.file != "lmb" || o.section.as_deref() == Some(sec))).map(|l| l.2)
}

#[test]
fn every_build_has_its_settings_listed_well() {
    assert!(LIST.len() >= 12);
    let groups = ["frames", "picture", "detail", "light", "hdr", "camera", "controls", "overlay", "memory", "other"];
    for (id, list) in LIST.iter() {
        assert!(list.len() > 15, "{id}");
        let mut seen = HashSet::new();
        for o in list {
            assert!(seen.insert((&o.file, &o.key)), "{id} {} twice", o.key);
            assert!(!o.label.is_empty() && groups.contains(&o.group.as_str()), "{id} {}", o.key);
            assert!(o.number.is_some() != !o.values.is_empty(), "{id} {}", o.key);
            assert!(o.values.iter().all(|(v, n)| !n.is_empty() && !v.contains(['"', '\n'])), "{id} {}", o.key);
            assert!(o.file == "env" || config_file(id, &o.file, Some("C:\\x"), None).is_some(), "{id} has no {}", o.file);
        }
    }
}

/// Every value of every setting, into one text per file as if someone tried them all.
#[test]
fn every_setting_of_every_build_is_written_and_read_back() {
    let mut checked = 0;
    for (id, list) in LIST.iter() {
        let mut files: HashMap<&str, String> = HashMap::new();
        let spaced = |o: &Opt| config_file(id, &o.file, Some("C:\\x"), None).is_some_and(|(_, s)| s);
        let last = |o: &Opt| o.number.as_ref().map(|n| n.1.to_string()).unwrap_or_else(|| o.values.last().unwrap().0.clone());
        let read = |text: &str, o: &Opt| lines(text, spaced(o)).into_iter().rev().find(|(sec, k, _)| *k == o.key && (o.file != "lmb" || o.section.as_deref() == Some(sec))).map(|l| l.2);
        for o in list {
            let text = files.entry(&o.file).or_default();
            let all: Vec<String> = match &o.number {
                Some((lo, hi, _, _)) => vec![lo.to_string(), hi.to_string()],
                None => o.values.iter().map(|(v, _)| v.clone()).collect(),
            };
            for v in all {
                *text = edited(text, o, Some(&v), spaced(o));
                assert_eq!(read(text, o).as_deref(), Some(v.as_str()), "{id} {}", o.key);
                checked += 1;
            }
        }
        // Each kept its own line whatever was written after it, and goes back to the build's own.
        for o in list {
            let text = files.get_mut(o.file.as_str()).unwrap();
            assert_eq!(read(text, o), Some(last(o)), "{id} {} changed with another", o.key);
            *text = edited(text, o, None, spaced(o));
            assert!(read(text, o).is_none_or(|v| v == "default"), "{id} {}", o.key);
        }
    }
    assert!(checked > 6000, "{checked}");
}

/// The hub writes the same few settings for every build: each has to be a value that build knows.
#[test]
fn every_build_understands_the_hubs_game_settings() {
    let mut checked = 0;
    let mut misfits = std::collections::BTreeSet::new();
    for (id, list) in LIST.iter() {
        let d = folder(&format!("hub-{id}"));
        let install = d.to_string_lossy().into_owned();
        let data = d.join("data");
        let at = at(id, &install, &data);
        for n in 0..10 {
            let s = HubSettings {
                gpu: ["nvidia", "amd"][n / 5].into(),
                resolution: ["3840x2160", "2560x1440", "1920x1080", "3440x1440", "1280x720"][n % 5].into(),
                frame_rate: ["30", "40", "60", "60", "30"][n % 5].into(),
                frame_gen: ["off", "2x", "2x", "off", "2x"][n % 5].into(),
                upscale: ["native", "quality", "balanced", "performance", "ultra performance"][n % 5].into(),
                window_mode: ["fullscreen", "windowed", "fullscreen", "windowed", "fullscreen"][n % 5].into(),
                console: ["series-x", "series-s"][n % 2].into(),
                ..Default::default()
            };
            // Before the nearest is taken: only what's written down here may not fit.
            for p in gamecfg::plan(id, &d, Some(&data), &s) {
                let Some(o) = p.value.as_ref().and_then(|_| list.iter().find(|o| o.key == p.key && at.path(&o.file).is_some_and(|(x, _)| x == p.path))) else { continue };
                let v = p.value.unwrap().trim_matches('"').to_string();
                if o.number.is_none() && !o.values.iter().any(|(x, _)| *x == v) {
                    misfits.insert(format!("{id} {} {v}", o.key));
                }
            }
            for ((path, key), v) in shared(&at, &Installed::default(), &s) {
                let Some(o) = list.iter().find(|o| o.key == key && at.path(&o.file).is_some_and(|(p, _)| p == path)) else { continue };
                let fits = o.values.iter().any(|(x, _)| *x == v) || o.number.as_ref().is_some_and(|(lo, hi, _, _)| v.parse::<i64>().is_ok_and(|v| v >= *lo && v <= *hi));
                assert!(fits, "{id} doesn't know {key} = {v}, only {:?}", o.values);
                checked += 1;
            }
        }
        std::fs::remove_dir_all(&d).unwrap();
    }
    assert!(checked > 150, "{checked}");
    // These two get the nearest value, or are left to the build. Anything new here needs a look.
    assert_eq!(misfits.into_iter().collect::<Vec<_>>(), ["cnf upscaler_mode native", "kestrel-next resolution 3440x1440"]);
}

#[test]
fn a_build_keeps_its_own_value_over_the_hubs() {
    let d = folder("own");
    let (install, data) = (d.to_string_lossy().into_owned(), d.join("data"));
    let s = HubSettings { frame_rate: "60".into(), frame_gen: "2x".into(), resolution: "1920x1080".into(), ..Default::default() };
    let mut i = Installed { dir: install.clone(), ..Default::default() };
    for (id, file, key, theirs) in [("larpcity", "settings", "frame_generation", "4x"), ("larp-more-better", "lmb", "fg_multiplier", "4x"), ("larpcity", "settings", "frame_rate", "25")] {
        let at = at(id, &install, &data);
        let view = |i: &Installed| views(&at, i, &s).into_iter().find(|v| v.opt.key == key && v.opt.file == file).unwrap();
        i.own.clear();
        gamecfg::apply(id, &d, Some(&data), &s, &i.own);
        assert_eq!((view(&i).value, view(&i).shared.is_some()), (None, true), "{id} {key}");
        i.own.insert(own_key(file, key), theirs.into());
        gamecfg::apply(id, &d, Some(&data), &s, &i.own);
        let v = view(&i);
        assert_eq!(v.value.as_deref(), Some(theirs));
        assert_eq!(read(&at, &v.opt).as_deref(), Some(theirs), "{id} {key}");
    }
    // Both names Larp More Better may read, and LarpCity's second file.
    let toml = std::fs::read_to_string(d.join("lmb.toml")).unwrap();
    assert!(toml.contains("frame_generation = \"4x\"") && toml.contains("fg_multiplier = \"4x\"") && toml.contains("resolution = \"1920x1080\""), "{toml}");
    assert!(std::fs::read_to_string(d.join("options.ini")).unwrap().contains("frame_rate = 25"));
    std::fs::remove_dir_all(&d).unwrap();
}

/// The hub's game settings start out empty, which leaves them to the build: its own value goes in all the same.
#[test]
fn a_builds_own_value_works_while_the_hub_leaves_it_open() {
    let d = folder("open");
    let (install, data) = (d.to_string_lossy().into_owned(), d.join("data"));
    let s = HubSettings::default();
    let at = at("larpcity", &install, &data);
    let own = BTreeMap::from([("settings.frame_rate".to_string(), "25".to_string()), ("settings.frame_generation".to_string(), "4x".to_string())]);
    std::fs::write(d.join("user.env"), "LARP_FRAME_GENERATION=2x\nLARP_HDR=1\n").unwrap();
    gamecfg::apply("larpcity", &d, Some(&data), &s, &own);
    let ini = d.join("data").join(GAME_TITLE).join("settings.ini");
    let text = std::fs::read_to_string(&ini).unwrap();
    assert!(text.contains("frame_rate = 25") && text.contains("frame_generation = 4x"), "{text}");
    assert!(std::fs::read_to_string(d.join("options.ini")).unwrap().contains("frame_rate = 25"));
    // The launch variable would have won over it.
    assert_eq!(std::fs::read_to_string(d.join("user.env")).unwrap(), "LARP_HDR=1\n");
    // Changed in the game since: that's the newer choice.
    std::fs::write(&ini, text.replace("frame_generation = 4x", "frame_generation = 3x").replace("frame_rate = 25", "frame_rate = default")).unwrap();
    gamecfg::apply("larpcity", &d, Some(&data), &s, &own);
    let text = std::fs::read_to_string(&ini).unwrap();
    assert!(text.contains("frame_generation = 3x") && text.contains("frame_rate = default"), "{text}");
    // A variable shows as what it does, and goes when the setting is chosen.
    let i = Installed { dir: install.clone(), ..Default::default() };
    let hdr = |i: &Installed| views(&at, i, &s).into_iter().find(|v| v.opt.key == "hdr").unwrap();
    assert_eq!(hdr(&i).value.as_deref(), Some("on"));
    write_all(&at, &[(hdr(&i), Some("off".into()))]).unwrap();
    assert_eq!(hdr(&i).value.as_deref(), Some("off"));
    std::fs::remove_dir_all(&d).unwrap();
}

#[test]
fn a_window_stays_a_window_when_the_build_was_told_so() {
    let s = HubSettings { window_mode: "fullscreen".into(), ..Default::default() };
    let own = |k: &str, v: &str| Installed { own: BTreeMap::from([(k.to_string(), v.to_string())]), ..Default::default() };
    assert_eq!(window_mode(&s, &Installed::default()), "fullscreen");
    assert_eq!(window_mode(&s, &own("settings.display_mode", "windowed")), "windowed");
    assert_eq!(window_mode(&s, &own("settings.borderless", "off")), "windowed");
    assert_eq!(window_mode(&s, &own("lmb.window_mode", "borderless")), "fullscreen");
}

#[test]
fn a_hand_written_toml_stays_valid() {
    let text = "[graphics] # mine\nskip = [\n  \"a\",\n  \"b\",\n]\nupscaler = \"dl#ss\" # best\n[display]\nvsync = true\n";
    let out = gamecfg::line_in(text, Some("graphics"), "sharpen_mode", Some("\"cas\""), true, true);
    assert!(out.starts_with("[graphics] # mine\nsharpen_mode = \"cas\"\nskip = [") && out.matches("[graphics]").count() == 1, "{out}");
    let out = gamecfg::line_in(&out, Some("graphics"), "upscaler", Some("\"fsr\""), true, true);
    assert!(out.contains("upscaler = \"fsr\" # best\n[display]"), "{out}");
}

#[test]
fn a_settings_file_that_explains_itself_is_understood() {
    let text = "; The settings.\n;\n[picture]\n\n; Resolution. Output size, all of it. More words.\n; Values: default, 3840x2160, 1920x1080. Takes effect at the next start (why). X wins over it.\nresolution = 1920x1080 ; mine\n\n; Map. Which map.\n; Values: default, 1 to 6. Takes effect at once.\nmap = default\n\n[layer]\n; Cache folder. Where.\n; Values: default, a folder's path. Takes effect at the next start.\npipeline_cache_dir = default\n";
    let o = explained(text);
    assert_eq!(o.iter().map(|o| (o.key.as_str(), o.label.as_str(), o.values.len())).collect::<Vec<_>>(), [("resolution", "Resolution", 2), ("map", "Map", 6)]);
    assert_eq!(o[0].about.as_deref(), Some("Output size, all of it"));
    assert_eq!(lines(text, true)[0], ("picture".into(), "resolution".into(), "1920x1080".into()));
}

#[test]
fn a_toml_key_stays_in_its_section() {
    let d = folder("toml");
    let f = d.join("lmb.toml");
    std::fs::write(&f, "[other]\nenabled = false\n\n[achievements]\nenabled = true\n").unwrap();
    gamecfg::set_line(&f, Some("achievements"), "enabled", Some("false"), true, false).unwrap();
    gamecfg::set_line(&f, Some("ui"), "enabled", Some("true"), true, false).unwrap();
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "[other]\nenabled = false\n\n[achievements]\nenabled = false\n\n[ui]\nenabled = true\n");
    std::fs::remove_dir_all(&d).unwrap();
}

/// Looks into the builds installed on this PC: cargo test installed_builds -- --ignored --nocapture
#[test]
#[ignore]
fn installed_builds_have_what_is_listed() {
    let root = gamecfg::local().join("app.stellar.launcher").join("gta6").join("projects");
    for id in LIST.keys().filter(|id| root.join(id).is_dir()) {
        let i = Installed { dir: root.join(id).to_string_lossy().into_owned(), ..Default::default() };
        let at = Place { id, install: &i.dir, data: None };
        let t = std::time::Instant::now();
        let has: HashSet<String> = at.options(&i).into_iter().map(|o| o.key).collect();
        let gone: Vec<_> = LIST[id].iter().filter(|o| !has.contains(&o.key)).map(|o| &o.key).collect();
        println!("{id}: {} of {} in {:?}, not in this version: {gone:?}", has.len(), LIST[id].len(), t.elapsed());
    }
}
