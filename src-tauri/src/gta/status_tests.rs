//! Whole sessions of the most played builds, second by second, through `RunWatch`, using real log lines.

use super::extras::Win;
use super::*;

/// One build's session as the watch sees it.
struct Sim {
    rw: RunWatch,
    watch: Watch,
    launcher: bool,
    secs: u64,
    tail: Vec<String>,
    wrote_at: Option<u64>,
    alive: bool,
    wins: Vec<Win>,
    quiet_build: bool,
}

impl Sim {
    fn new(watch: Watch, launcher: bool) -> Self {
        Sim { rw: RunWatch::default(), watch, launcher, secs: 0, tail: vec![], wrote_at: None, alive: true, wins: vec![], quiet_build: false }
    }

    /// The build's programs run (or not) and these windows are up, from now on.
    fn programs(&mut self, alive: bool, wins: &[Win]) -> &mut Self {
        self.alive = alive;
        self.wins = wins.to_vec();
        self
    }

    /// One second in which the build writes these lines. What the Play button says after it.
    fn log(&mut self, lines: &[&str]) -> String {
        self.secs += 1;
        let new: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
        if !new.is_empty() {
            self.wrote_at = Some(self.secs);
        }
        self.tail.extend(new.iter().cloned());
        let cut = self.tail.len().saturating_sub(40);
        self.tail.drain(..cut);
        let fresh = self.wrote_at.map(|w| self.secs - w < 8).unwrap_or(false);
        let m = Moment { secs: self.secs, new: &new, tail: &self.tail, alive: Some(self.alive), wins: &self.wins, asking: false, fresh, quiet_build: self.quiet_build };
        let (status, playing, _) = self.rw.step(&m, &self.watch, self.launcher);
        // As the hub's button shows it.
        status.unwrap_or_else(|| if playing { "Playing".into() } else { "Starting".into() })
    }

    /// Quiet seconds until `secs` into the session. What the button says at the end.
    fn until(&mut self, secs: u64) -> String {
        let mut last = String::new();
        while self.secs < secs {
            last = self.log(&[]);
        }
        last
    }

    /// Quiet seconds until `secs`, and every different thing the button said on the way.
    fn said_until(&mut self, secs: u64) -> Vec<String> {
        let mut said: Vec<String> = vec![];
        while self.secs < secs {
            let now = self.log(&[]);
            if said.last() != Some(&now) {
                said.push(now);
            }
        }
        said
    }
}

fn win(title: &str) -> Win {
    Win { hwnd: 7, title: title.into(), big: true, ..Default::default() }
}

fn minimised(title: &str) -> Win {
    Win { hwnd: 7, title: title.into(), minimised: true, ..Default::default() }
}

fn watch_of(id: &str) -> Watch {
    bundled_catalog().projects.into_iter().find(|p| p.id == id).map(|p| p.watch).unwrap_or_default()
}

fn launches_a_launcher(id: &str) -> bool {
    bundled_catalog().projects.into_iter().find(|p| p.id == id).map(|p| p.launch.launcher).unwrap_or(false)
}

fn sim(id: &str) -> Sim {
    Sim::new(watch_of(id), launches_a_launcher(id))
}

/// The larp family's frame line every five seconds (LarpCity, VODKA, CNF, Gimzzy, MiniXS, ReVIve, Darner).
fn frame(target: &str, at: &str, made: u64, tail: &str) -> String {
    format!("{at}  INFO {target}: 60.0 fps, 16.7 ms/frame (0.2 ms preparing: copies 0.0 ms 0.0 MB; 0.0 ms on the GPU; 0.0 ms copying back 0.0 MB), 1 draws/frame; dropped per frame: 0 without a host pipeline ({made} being made), 0 indirect executions{tail}")
}

const LARP_GAME: &str = "Grand Theft Auto VI | larp 60 fps 16.6 ms/frame 4000 draws/frame";

#[test]
fn larpcity_from_its_script_to_closing() {
    let mut s = sim("larpcity");
    // launch.ps1 says what it starts in Stellar's log, then larp.exe writes play.log.err.
    assert_eq!(
        s.log(&[
            "LarpCity v1.3.1 - Windows NVIDIA (FULL) - official builds: github.com/larpcity/larp/releases",
            "game: C:\\Games\\GTA VI\\game\\game_scarlett_master.exe, as an Xbox Series S",
            "options.ini: 60 frames a second, stream budget default",
            "log:  C:\\Builds\\larpcity\\logs\\play.log",
        ]),
        "Starting"
    );
    s.until(15);
    assert_eq!(s.log(&["2026-12-14T17:03:34.602295Z  INFO larp_gpu::pipeline::make: pipelines: draws and dispatches wait for every pipeline being made, however long (where the title's watchdog is fed) on=true"]), "Starting");
    assert_eq!(s.log(&["2026-12-14T17:03:35.057533Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=88665 queued=88665 quad_mask_variants=326 without_a_stored_shader=0 ms=1620"]), "Compiling shaders");
    // Its window opens at once and shows the menu while the shaders are made: not playing yet.
    s.programs(true, &[win("Grand Theft Auto VI")]);
    s.until(20);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-14T17:03:40Z", 87066, "; the card about 11% busy")]), "Compiling shaders 1%");
    s.until(30);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-14T17:03:50Z", 35191, "; the card about 6% busy")]), "Compiling shaders 60%");
    // Nothing for a while between frame lines: it holds, it doesn't go back to starting.
    assert_eq!(s.until(34), "Compiling shaders 60%");
    s.log(&[&frame("larp_gpu::host", "2026-12-14T17:04:05Z", 13129, "; the card about 14% busy")]);
    assert_eq!(s.log(&["2026-12-14T17:04:12.295854Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=88991 resident_graphics=2809"]), "Playing");
    // In the world: a busy card, the session watch and an odd shader don't change anything.
    s.programs(true, &[win(LARP_GAME)]);
    for n in 0..30u64 {
        let line = frame("larp_gpu::host", &format!("2026-12-14T17:05:{n:02}Z"), n % 3, "; the card about 91% busy");
        assert_eq!(s.log(&[&line, "2026-12-14T17:05:35.565006Z  INFO larp_gpu::sessionwatch: session watch (LARP_SESSION_WATCH=0 for none): minute 2: in the world 14.4 fps with 0.0 ms a frame waiting for the GPU"]), "Playing");
    }
    // Closed from its window: closing at once, while the window is still going away.
    assert_eq!(s.log(&["2026-12-14T17:11:41Z  INFO larp_hle::modules::lifecycle: title: constraining then suspending (window closed)"]), "Closing");
    assert_eq!(s.log(&["2026-12-14T17:11:42Z  INFO larp_hle::modules::lifecycle: title: ending (suspended)"]), "Closing");
    s.programs(false, &[]);
    assert_eq!(s.log(&["exit 0"]), "Closing");
}

#[test]
fn larpcity_1_4_keeps_compiling_while_the_menu_takes_input() {
    let mut s = sim("larpcity");
    s.programs(true, &[win(LARP_GAME)]);
    s.log(&["2026-12-14T06:10:01Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=1000 queued=1000"]);
    // The title takes input during the warm up, which goes on: still compiling.
    assert_eq!(s.log(&["2026-12-14T06:10:02Z  INFO larp_gpu::pipeline::make: pipelines: the title gets its input during warmup waiting=1000"]), "Compiling shaders");
    s.log(&[&frame("larp_gpu::host", "2026-12-14T06:10:07Z", 600, "; the card about 70% busy")]);
    assert_eq!(s.until(40), "Compiling shaders 40%");
    s.log(&[&frame("larp_gpu::host", "2026-12-14T06:10:45Z", 0, "; the card about 70% busy")]);
    assert_eq!(s.log(&["2026-12-14T06:10:46Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, startup warmup complete made=1000"]), "Playing");
}

#[test]
fn vodka_counts_down_and_a_crash_mid_compile_is_closing() {
    let mut s = sim("vodka");
    // VODKA runs from vodka.exe straight: its lines go to Stellar's own log.
    s.log(&["2026-12-13T15:09:12.440537Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=83528 queued=83528 quad_mask_variants=7053 drawn_preloads=1997 their_target_sets=3 without_a_stored_shader=0 ms=3920"]);
    s.programs(true, &[win(LARP_GAME)]);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-13T15:09:14.638308Z", 39038, "")]), "Compiling shaders 53%");
    s.until(100);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-13T15:11:31.223961Z", 9397, "")]), "Compiling shaders 88%");
    // It crashes while still making them: the game is gone, so closing, not a frozen 88%.
    s.programs(false, &[]);
    assert_eq!(s.log(&["2026-12-13T15:11:33Z ERROR larp: unhandled exception 0xc0000005 at larp_gpu+0x1234"]), "Closing");
    assert_eq!(s.until(130), "Closing");

    // A start that ends its queue: playing once the window has settled.
    let mut s = sim("vodka");
    s.programs(true, &[win(LARP_GAME)]);
    s.log(&["2026-12-13T15:09:12Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=83528 queued=83528"]);
    s.log(&[&frame("larp_gpu::host", "2026-12-13T15:09:14Z", 39038, "")]);
    s.until(190);
    assert_eq!(s.log(&["2026-12-13T15:12:05.448604Z  INFO larp_gpu::pipeline::make: pipelines: startup queue drained, switching to steady workers made=95582 skipped_with_blob=73041"]), "Playing");
}

#[test]
fn revive_counts_what_it_makes_as_it_goes() {
    let mut s = sim("revive");
    // revive.exe hands over to revive-runtime.exe and ends; the run log is in VictoryX\logs.
    assert!(watch_of("revive").logs.iter().any(|l| l.ends_with("VictoryX\\logs")));
    s.log(&["2026-12-13T13:22:44.321481Z  INFO vx_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=0 queued=0 fast_skipped=0 hold_tier=0 background_tier=0 quad_mask_variants=0 without_a_stored_shader=0 ms=1"]);
    s.programs(true, &[win("Grand Theft Auto VI | ReVIve dev-116 60 fps 16.7 ms/frame 1 draws/frame")]);
    assert_eq!(s.log(&[&frame("vx_gpu::host", "2026-12-13T13:22:50Z", 51742, "; the card about 4% busy")]), "Compiling shaders 0%");
    s.until(60);
    assert_eq!(s.log(&[&frame("vx_gpu::host", "2026-12-13T13:23:50Z", 25871, "; the card about 30% busy")]), "Compiling shaders 50%");
    s.log(&[&frame("vx_gpu::host", "2026-12-13T13:24:30Z", 0, "; the card about 90% busy")]);
    assert_eq!(s.log(&["2026-12-13T13:24:31Z  INFO vx_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=51742"]), "Playing");
    assert_eq!(s.log(&["2026-12-13T13:40:00Z  INFO vx_hle::modules::lifecycle: title: constraining then suspending (window closed)"]), "Closing");
}

#[test]
fn gimzzy_restarted_from_its_menu_compiles_again_then_plays() {
    let mut s = sim("gimzzy");
    assert!(watch_of("gimzzy").logs.iter().any(|l| l.ends_with("GimzzyLarp\\logs")));
    let game = win("Americas | GimzzyLarp | larp 60 fps 16.6 ms/frame 3000 draws/frame");
    s.programs(true, std::slice::from_ref(&game));
    s.log(&["2026-12-14T00:10:00Z  INFO larp-pipelines larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=500 queued=500"]);
    s.log(&["2026-12-14T00:10:01Z DEBUG main larp_gpu::host: the card's clock per frame: nothing of ours queued 3.1 ms (the card about 36% busy by this count)"]);
    assert_eq!(s.until(10), "Compiling shaders");
    s.log(&["2026-12-14T00:10:12Z  INFO larp-pipelines-progress larp_gpu::pipeline::make: pipelines: startup queue drained, the title gets its input made=500"]);
    assert_eq!(s.until(20), "Playing");
    // Played for a few minutes: in the game for good.
    s.until(200);
    assert!(s.rw.seen.in_game);
    // F10 > Restart: the game ends, its script starts it again and it queues anew.
    assert_eq!(s.log(&["2026-12-14T00:13:20Z  INFO main larp_hle::modules::lifecycle: title: suspending (quit from the menu)"]), "Closing");
    s.programs(false, &[]);
    assert_eq!(s.until(203), "Closing");
    s.programs(true, &[]);
    assert_eq!(s.log(&["2026-12-14T00:13:26Z  INFO larp-pipelines larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=520 queued=520"]), "Compiling shaders");
    assert!(!s.rw.seen.in_game);
    s.programs(true, &[game]);
    s.log(&[&frame("larp_gpu::host", "2026-12-14T00:13:31Z", 260, "")]);
    assert_eq!(s.log(&[]), "Compiling shaders 50%");
    s.log(&["2026-12-14T00:13:40Z  INFO larp-pipelines-progress larp_gpu::pipeline::make: pipelines: startup queue drained, the title gets its input made=520"]);
    // Its window is up again but has to settle first.
    assert_eq!(s.until(215), "Starting");
    assert_eq!(s.until(230), "Playing");

    // Its skip mode: the world starts while the rest is made beside it.
    let mut s = sim("gimzzy");
    s.programs(true, &[win("Americas | GimzzyLarp | larp 60 fps")]);
    s.log(&["2026-12-14T00:10:00Z  INFO larp-pipelines larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=500 queued=500"]);
    s.log(&["2026-12-14T00:10:00Z  INFO larp-pipelines larp_gpu::pipeline::make: pipelines: the world starts without waiting for them queued=500"]);
    assert_eq!(s.until(20), "Playing");
}

#[test]
fn darner_asks_windows_preloads_then_plays() {
    let mut s = sim("darner");
    // A first start on a card whose shader heap is too small: Windows asks for a yes.
    s.log(&["log            C:\\Users\\player\\AppData\\Local\\darner\\logs\\darner-play-20261214-101500-4242.log"]);
    assert_eq!(s.log(&["nvidia         shader heap below 1024 MiB: setting it to 2048 MiB (Windows asks for an administrator's yes)"]), ALLOW_IN_WINDOWS);
    // However long the player takes.
    assert_eq!(s.until(40), ALLOW_IN_WINDOWS);
    assert_eq!(s.log(&["nvidia         shader heap set to 2048 MiB; starting again for the driver to use it"]), "Starting");
    // The new darner.exe opens its preload window, in the same program as the game: not the game.
    s.programs(true, &[win("Darner v2026.12.13.02")]);
    assert_eq!(s.log(&["Pipelines to preload: those of earlier runs"]), "Starting");
    assert_eq!(s.log(&["translating shaders: 1200 of 6000, 10 s"]), "Compiling shaders 20%");
    s.log(&["translating shaders: 6000 of 6000, 52 s", "6000 shaders translated in 52 s (0 do not translate)"]);
    // The next step counts from its own start.
    assert_eq!(s.log(&["making pipelines: 9000 of 90000, 4 s"]), "Compiling shaders 10%");
    for n in 1..=8u64 {
        s.until(s.secs + 20);
        assert_eq!(s.log(&[&format!("making pipelines: {} of 90000, {} s", 9000 + n * 10000, 4 + n * 20)]), format!("Compiling shaders {}%", (9000 + n * 10000) * 100 / 90000));
    }
    // A long while in the preload window with nothing logged: never playing, never closing, last figure fades.
    s.until(s.secs + 45);
    assert_eq!(s.log(&[]), "Starting");
    s.log(&["preload done in 3.4 min"]);
    // The game's window: its title gets Darner's frame rate once it draws.
    s.programs(true, &[win("Grand Theft Auto VI")]);
    assert_eq!(s.log(&["2026-12-14T10:19:00Z  INFO darner_gpu::pipeline::known: title pipelines known from earlier runs pipelines=90000 shaders=6000"]), "Starting");
    let game = win("Grand Theft Auto VI | Darner v2026.12.13.02 60 fps 16.6 ms/frame 4000 draws/frame");
    s.programs(true, &[game]);
    assert_eq!(s.log(&[&frame("darner_gpu::host", "2026-12-14T10:19:05Z", 40, "; the card about 36% busy")]), "Compiling shaders 0%");
    s.log(&["2026-12-14T10:19:20Z  INFO darner_gpu::world: the world: the first frame of 500 draws or more"]);
    let said = s.said_until(s.secs + 20);
    assert_eq!(said.last().map(|x| x.as_str()), Some("Playing"));
    assert!(!said.iter().any(|x| x.contains('%')), "{said:?}");
    // Minimised while the player looks at something else: still being played.
    s.programs(true, &[minimised("Grand Theft Auto VI | Darner v2026.12.13.02 60 fps 16.6 ms/frame 4000 draws/frame")]);
    assert_eq!(s.until(s.secs + 30), "Playing");
}

#[test]
fn justcity_waits_in_its_launcher_then_plays() {
    let mut s = sim("justcity");
    // JustCity.exe opens its own launcher in the same program as the game.
    s.programs(true, &[win("JustCity")]);
    assert_eq!(s.log(&[]), IN_LAUNCHER);
    // However long the player stays there, and its launcher isn't the game closing either.
    assert_eq!(s.until(120), IN_LAUNCHER);
    // Compile chosen there: its preload window has the same title, its count wins.
    assert_eq!(s.log(&["Preloading shaders: every shader of the title is translated, then its pipelines made"]), "Compiling shaders");
    assert_eq!(s.log(&["4100 shaders in the cache, file 12 of 40 (30 %, 28 % of bytes), 22 s"]), "Compiling shaders 30%");
    assert_eq!(s.log(&["312 of 2000, 20 s"]), "Compiling shaders 15%");
    s.log(&["Shaders preloaded in 4.2 min. Starting the game."]);
    // Play: the launcher closes, the game's window comes up and gets JustCity's frame rate.
    s.programs(true, &[]);
    assert_eq!(s.log(&["Log: C:\\Users\\player\\AppData\\Local\\JustCity\\logs\\justcity-play-20261214-101500-77.log"]), "Starting");
    s.programs(true, &[win("Grand Theft Auto VI | JustCity 58 fps 17.1 ms/frame 3900 draws/frame")]);
    let busy = "2026-12-14T10:16:00Z  INFO darner_gpu::host: 58.0 fps, 17.1 ms/frame (3.0 preparing: copies 0.0 ms 0.0 MB, textures 0.0 ms 0.0 MB; 1.0 on the GPU; 0.0 copying back 0.0 MB), 3900 draws/frame, dropped 4 draws or dispatches (320 being made) and 0 indirect (0 of all these left out on purpose: ray-tracing passes without the structure builder)";
    assert_eq!(s.log(&[busy]), "Compiling shaders 0%");
    s.log(&["2026-12-14T10:16:04Z  INFO darner_gpu::host: the card's clock per frame: nothing of ours queued 2.1 ms (the card about 36% busy by this count)"]);
    s.log(&["2026-12-14T10:16:05Z  INFO darner_gpu: the world: the first frame of 500 draws or more frames=310"]);
    assert_eq!(s.until(s.secs + 15), "Playing");
}

#[test]
fn minixs_lines_read_twice_are_one_start() {
    let mut s = sim("minixs");
    s.programs(true, &[win("Grand Theft Auto VI | MiniXS 60 fps 16.6 ms/frame 3000 draws/frame")]);
    let queue = "2026-12-14T07:10:00.000001Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=2000 queued=2000 quad_mask_variants=0 without_a_stored_shader=0 ms=12";
    let ram = "; RAM 9000 MB (8.79 GiB), commit 12000 MB (11.72 GiB)";
    s.log(&["MiniXS v2.2.1 (4265fff) | Log: C:\\Users\\player\\AppData\\Local\\victory\\logs\\minixs-play-20261214-081000.log", queue]);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-14T07:10:05Z", 1000, ram)]), "Compiling shaders 50%");
    // Its own log file catches up with the same lines later: not a second start.
    assert_eq!(s.log(&[queue, &frame("larp_gpu::host", "2026-12-14T07:10:05Z", 1000, ram)]), "Compiling shaders 50%");
    s.log(&["2026-12-14T07:10:30Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=2000"]);
    assert_eq!(s.until(100), "Playing");
    assert!(s.rw.seen.in_game);
    assert_eq!(s.log(&[queue]), "Playing");
    assert!(s.rw.seen.in_game);
    // A stalled menu compile lets the player in all the same.
    let mut s = sim("minixs");
    s.programs(true, &[win("Grand Theft Auto VI | MiniXS 60 fps")]);
    s.log(&[queue]);
    s.log(&["2026-12-14T07:12:00Z  WARN larp_gpu::pipeline::make: pipelines: menu compile stalled; releasing title input after timeout made=1990 waiting=10 busy=10 seconds=90"]);
    assert_eq!(s.until(20), "Playing");
}

#[test]
fn larp_amd_shows_no_figure_from_its_busy_card() {
    let mut s = sim("larp-amd");
    s.programs(true, &[win(LARP_GAME)]);
    s.log(&["2026-12-13T02:30:00Z  INFO larp_gpu::pipeline::make: pipelines: the title is held for the pipelines draws and dispatches of earlier runs asked for, the rest is made after it in the background (LARP_PIPELINE_HOLD=drawn)"]);
    // Its re-armed hold mentions the input it's about to give: not done.
    s.log(&["2026-12-13T02:30:00Z  WARN larp_gpu::pipeline::make: pipelines: the host has lost pipelines the cache has entries of (the driver's own cache was emptied or begun anew); every one is created now, the lost ones compiled, before the title gets its input"]);
    s.log(&["2026-12-13T02:30:01Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=4000 queued=4000"]);
    let busy = "2026-12-13T02:30:06Z  INFO larp_gpu::host: 45.0 fps, 22.2 ms/frame (2.0 ms preparing: copies 0.0 ms 0.0 MB; 1.0 ms waiting for the GPU; 0.0 ms copying back 0.0 MB; the GPU had work of ours queued 36% of the time), 900 draws/frame; dropped per frame: 0 without a host pipeline (3000 being made), 0 indirect executions";
    assert_eq!(s.log(&[busy]), "Compiling shaders 25%");
    assert_eq!(s.log(&["2026-12-13T02:31:00Z  INFO larp_gpu::pipeline::make: pipelines: those drawn and dispatched before are made, the title gets its input (LARP_PIPELINE_HOLD=drawn) made=1200 held_ms=40000"]), "Starting");
    assert_eq!(s.until(30), "Playing");
}

#[test]
fn cnf_and_vodka_rdna_start_from_their_scripts() {
    // CNF's lines are the original larp's.
    let mut s = sim("cnf");
    s.programs(true, &[win(LARP_GAME)]);
    s.log(&["2026-12-06T02:00:00Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=300 queued=300 quad_mask_variants=0 their_target_sets=1 without_a_stored_shader=0 ms=9"]);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-06T02:00:05Z", 150, "")]), "Compiling shaders 50%");
    s.log(&["2026-12-06T02:00:30Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=300"]);
    assert_eq!(s.until(40), "Playing");
    assert_eq!(s.log(&["2026-12-06T02:30:00Z  INFO larp_hle::modules::lifecycle: title: suspending (window closed) routines=3"]), "Closing");

    // VODKA RDNA's play.ps1 fetches its shaders at every start, then says what comes.
    let mut s = sim("vodka-rdna");
    assert_eq!(s.log(&["Downloading OG VODKA v0.7.2 replacement shaders..."]), "Downloading");
    assert_eq!(s.log(&["Starting. The first start compiles shaders and pipelines: 10 to 25 minutes at the start screen."]), "Starting");
    s.log(&["If the game closes during that first start, run this again: what was compiled is kept."]);
    s.programs(true, &[win(LARP_GAME)]);
    s.log(&["2026-12-14T05:30:00Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=0 queued=0 quad_mask_variants=0 drawn_preloads=0 their_target_sets=0 without_a_stored_shader=0 ms=1"]);
    assert_eq!(s.log(&[&frame("larp_gpu::host", "2026-12-14T05:30:05Z", 20000, "")]), "Compiling shaders 0%");
    // Ten minutes at the start screen, a frame line every five seconds.
    let mut left = 20000u64;
    while s.secs < 600 {
        s.until(s.secs + 4);
        left -= 125;
        assert!(s.log(&[&frame("larp_gpu::host", &format!("2026-12-14T05:3x:{}Z", s.secs), left, "")]).starts_with("Compiling shaders"));
    }
    assert_eq!(s.log(&[]), format!("Compiling shaders {}%", (20000 - left) * 100 / 20000));
    s.log(&["2026-12-14T05:45:00Z  INFO larp_gpu::pipeline::make: pipelines: every queued one is made, the title gets its input made=20000"]);
    assert_eq!(s.until(620), "Playing");
    // Without a game folder its script asks for one: a question for the player.
    assert!(asks_user("The folder of your copy of the game:"));
}

#[test]
fn revictory_prepares_in_its_launcher_then_plays() {
    let mut s = sim("revictory");
    assert!(s.launcher, "victory.exe opens ReVIctory's launcher first");
    // Only the launcher runs: it isn't the game.
    s.programs(false, &[]);
    assert_eq!(s.log(&[]), IN_LAUNCHER);
    assert_eq!(s.until(60), IN_LAUNCHER);
    // PLAY: its tools translate and warm shaders without a window, for minutes.
    s.programs(true, &[]);
    assert_eq!(s.log(&["=== Translating shaders ==="]), "Compiling shaders");
    assert_eq!(s.until(200), "Compiling shaders");
    s.log(&["=== Warming every known pipeline ==="]);
    assert_eq!(s.until(400), "Compiling shaders");
    // The game: launcher-output.txt starts again with its lines.
    s.log(&["10:15:00.120 INFO  [pipe] title pipelines known from earlier runs pipelines=4000 shaders=900"]);
    s.log(&["10:15:00.130 INFO  [pipe] title pipelines to start early pipelines=4000"]);
    s.programs(true, &[win("Revictory")]);
    assert_eq!(s.log(&["10:15:05.000 INFO  [gpu] 60.0 fps | 16.7ms (prep 1.0ms, gpu 3.0ms, present 0.1ms, idle 2.0ms, thin 0.0ms, readback 0.0ms) | focused=true | draws=120 | pipe=3000 making"]), "Compiling shaders 25%");
    s.until(430);
    s.log(&["10:15:35.000 INFO  [gpu] 60.0 fps | 16.7ms (prep 1.0ms, gpu 3.0ms, present 0.1ms, idle 2.0ms, thin 0.0ms, readback 0.0ms) | focused=true | draws=3500"]);
    assert_eq!(s.until(450), "Playing");
    assert_eq!(s.log(&["10:40:00.000 INFO  [life] window closed: suspending the title constrained=true routines=3"]), "Closing");
    // Back in its launcher, then Play again: not still closing.
    s.programs(false, &[]);
    assert_eq!(s.log(&[]), IN_LAUNCHER);
    s.programs(true, &[win("Revictory")]);
    assert_eq!(s.until(s.secs + 15), "Playing");
}

#[test]
fn foxhound_and_old_wolf_say_it_in_the_games_title() {
    let mut s = sim("foxhound");
    assert!(s.launcher);
    s.programs(false, &[]);
    assert_eq!(s.log(&[]), IN_LAUNCHER);
    // Its tools write prepare.log while its "Getting ready" window is up.
    s.programs(true, &[]);
    s.log(&["> victory.exe shaders \"C:\\Games\\GTA VI\\game\""]);
    assert_eq!(s.log(&["12000 shaders in the cache, 14 s"]), "Compiling shaders");
    s.log(&["victory.exe exited with code 0", "> victory.exe warm"]);
    s.log(&["90000 pipelines known, 80000 made before (abc), 0 bad; 10000 to make, 8 processes of 2 threads (16 at once; 0 other processes of this program)"]);
    assert_eq!(s.log(&["2500 of 10000, 12 s"]), "Compiling shaders 25%");
    s.log(&["victory.exe exited with code 0"]);
    // The game: its title says how many pipelines it's still making.
    s.programs(true, &[win("Grand Theft Auto VI | VIctory 30 fps 33.3 ms/frame 120 draws/frame, making 800 pipelines")]);
    assert_eq!(s.log(&[]), "Compiling shaders 0%");
    s.programs(true, &[win("Grand Theft Auto VI | VIctory 31 fps 32.3 ms/frame 900 draws/frame, making 200 pipelines")]);
    assert_eq!(s.log(&[]), "Compiling shaders 75%");
    s.programs(true, &[win("Grand Theft Auto VI | VIctory 60 fps 16.6 ms/frame 3000 draws/frame")]);
    assert_eq!(s.until(s.secs + 15), "Playing");

    let mut s = sim("victory-rx580");
    assert!(s.launcher);
    assert!(watch_of("victory-rx580").logs.iter().any(|l| l.ends_with("\\*")), "a folder for each run");
    s.programs(true, &[win("SimLauncher | building shaders (4000 left) | 12 fps 83.3 ms/frame 10 draws/frame")]);
    assert_eq!(s.log(&["2026-12-10T00:30:00Z  INFO victory_gpu::pipeline::make: pipelines: boot-time used-set precompile queued total=8000 secs=3 wanted=8000 matched_known=8000 queued=8000 already_made=0 skipped_bad=0"]), "Compiling shaders 0%");
    s.log(&["2026-12-10T00:30:05Z  INFO victory_gpu::host: 12.0 fps, 83.3 ms/frame (1.0 preparing: copies 0.0 ms 0.0 MB, textures 0.0 ms 0.0 MB; 1.0 on the GPU; 0.0 copying back 0.0 MB), 10 draws/frame, dropped 0 without a host pipeline (4000 being made), skipped 0 by skip list (0 builder off), and 0 indirect"]);
    assert_eq!(s.log(&[]), "Compiling shaders 50%");
    s.log(&["2026-12-10T00:40:00Z  INFO victory_gpu::pipeline::prep: pipelines: boot preparation finished made=8000 total=8000 from=boot dxcache_mb=900 capped=false"]);
    s.programs(true, &[win("SimLauncher | running | 30 fps 33.3 ms/frame 3000 draws/frame")]);
    assert_eq!(s.until(s.secs + 15), "Playing");
}

#[test]
fn kilo_says_almost_nothing_so_its_window_and_cache_tell() {
    // Its script turns the log down to warnings: only the window and the cache are left.
    let mut s = sim("kilo-nvidia");
    s.programs(true, &[win("Grand Theft Auto VI | VIctory-NVIDIA 60 fps 16.6 ms/frame 10 draws/frame")]);
    s.quiet_build = true;
    assert_eq!(s.until(100), "Compiling shaders");
    s.quiet_build = false;
    assert_eq!(s.until(115), "Playing");
}

#[test]
fn odd_sessions() {
    // A build that never prints anything and has no window to go by: played after a minute.
    let mut s = Sim::new(Watch::default(), false);
    assert_eq!(s.until(50), "Starting");
    assert_eq!(s.until(61), "Playing");
    // One whose window is the only word (its launcher is the same program): never by itself.
    let mut s = sim("darner");
    s.programs(true, &[]);
    assert_eq!(s.until(300), "Starting");
    // A game whose window is minimised from the start of play isn't closing.
    let mut s = Sim::new(Watch::default(), false);
    s.programs(true, &[win(LARP_GAME)]);
    s.until(30);
    s.programs(true, &[minimised(LARP_GAME)]);
    assert_eq!(s.until(90), "Playing");
    // The window going away for good while the program lingers: closing.
    s.programs(true, &[]);
    assert_eq!(s.log(&[]), "Closing");
    // The game starting itself again (LarpCity's XLaunchNewGame) isn't it closing.
    let mut s = sim("larpcity");
    s.programs(true, &[win(LARP_GAME)]);
    assert_eq!(s.until(30), "Playing");
    let relaunch = [
        "2026-12-14T17:20:00Z  INFO larp_hle::modules::xgame: XLaunchNewGame: relaunching exe=game_scarlett_master.exe args=-restart",
        "2026-12-14T17:20:00Z  INFO larp_hle::modules::lifecycle: title: constraining then suspending (XLaunchNewGame)",
    ];
    assert_eq!(s.log(&relaunch), "Playing");
    assert_eq!(s.log(&["2026-12-14T17:20:01Z  INFO larp_hle::modules::lifecycle: title: ending (suspended)", "2026-12-14T17:20:01Z  INFO larp_hle::modules::lifecycle: relaunch: started pid=4242"]), "Playing");
    // A splash before the game isn't the game closing.
    let mut s = Sim::new(Watch::default(), false);
    s.programs(true, &[win("Splash")]);
    s.until(5);
    s.programs(true, &[]);
    assert_eq!(s.until(10), "Starting");
}

#[test]
fn the_games_window_is_told_from_the_builds_others() {
    let darner = watch_of("darner");
    let preload = win("Darner v2026.12.13.02");
    let chooser = win("Darner");
    let game = win("Grand Theft Auto VI | Darner v2026.12.13.02 60 fps 16.6 ms/frame 4000 draws/frame");
    assert_eq!(game_windows(std::slice::from_ref(&preload), &darner), GameWindows::default());
    assert_eq!(game_windows(std::slice::from_ref(&chooser), &darner), GameWindows { launcher: true, ..Default::default() });
    assert_eq!(game_windows(&[chooser, preload, game.clone()], &darner), GameWindows { shown: vec![7], up: true, launcher: false });
    // Minimised it's up, though not on screen to fill or give an icon.
    let mut small = game.clone();
    small.big = false;
    small.minimised = true;
    assert_eq!(game_windows(&[small], &darner), GameWindows { shown: vec![], up: true, launcher: false });
    // A dialog of the game isn't another game window.
    let mut dialog = win("ReVIve");
    dialog.owned = true;
    assert_eq!(game_windows(&[dialog], &Watch::default()), GameWindows::default());
    // Builds whose title says nothing: any big window of theirs.
    assert!(game_windows(&[win("Revictory")], &watch_of("revictory")).up);

    assert_eq!(title_count("Grand Theft Auto VI | VIctory 30 fps 33.3 ms/frame 120 draws/frame, making 800 pipelines"), Some(800));
    assert_eq!(title_count("SimLauncher | building shaders (4000 left) | 12 fps"), Some(4000));
    assert_eq!(title_count(LARP_GAME), Some(0));
    assert_eq!(title_count("Revictory"), None);
    assert!(!shows_fps("60fps mode"));
}

#[test]
fn questions_are_told_from_ordinary_lines() {
    assert!(asks_user("Download them now? [Y/n]"));
    assert!(asks_user("Apply them now? [Y/n] (no answer in 10 s: not applied)"));
    assert!(asks_user("Make a zip of the log on your Desktop for a bug report? (y/n)"));
    assert!(asks_user("Press Enter to close this window."));
    assert!(!asks_user("log:  C:\\Builds\\larpcity\\logs\\play.log"));
    assert!(!asks_user("game: C:\\Games\\GTA VI\\game\\game_scarlett_master.exe, as an Xbox Series S"));
}

#[test]
fn each_builds_logs_are_looked_for_where_it_writes_them() {
    let d = std::env::temp_dir().join(format!("stellar-logdirs-{}", std::process::id()));
    let runs = d.join("OldWolf").join("logs");
    std::fs::create_dir_all(runs.join("victory_simo_1")).unwrap();
    std::fs::create_dir_all(runs.join("victory_simo_2")).unwrap();
    let specs = vec![d.join("OldWolf").to_string_lossy().into_owned(), format!("{}\\*", runs.display())];
    let dirs = game_log_dirs(&specs, &d.join("build"));
    assert!(dirs.contains(&runs.join("victory_simo_1")) && dirs.contains(&runs.join("victory_simo_2")));
    assert!(dirs.contains(&d.join("build").join("logs")));
    std::fs::write(runs.join("victory_simo_2").join("run.log"), "x").unwrap();
    assert_eq!(newest_log(&dirs, 0), Some(runs.join("victory_simo_2").join("run.log")));
    // Every build with a log of its own elsewhere names that folder.
    for id in ["vodka", "gimzzy", "minixs", "darner", "revive", "revictory", "foxhound", "victory-rx580", "justcity"] {
        assert!(!watch_of(id).logs.is_empty(), "{id}");
    }
    let _ = std::fs::remove_dir_all(&d);
}

/// VODKA 0.7.2: with its window up and pipelines still compiling it's compiling until its queue drains.
#[test]
fn vodka_compiles_behind_its_menu_until_its_queue_drains() {
    let mut s = sim("vodka");
    s.log(&["2026-12-14T18:49:31.750648Z  INFO vodka::hooks: pipelines: menu input enabled during startup, waiting at render phases"]);
    s.log(&["2026-12-14T18:49:45.746316Z  INFO larp_gpu::pipeline::make: pipelines: those of the title's creations in earlier runs are queued listed=88530 drawn_only=false related_preloads=0 selected=88530 stored_shaders=19050 queued=88530"]);
    s.programs(true, &[win("Americas | larp 60 fps 16.7 ms/frame 11 draws/frame")]);
    for n in 0..30u64 {
        let left = 95449 - n * 2000;
        let now = s.log(&[&format!("2026-12-14T18:50:{:02}.0Z  INFO larp_gpu::host: 60.0 fps, 16.7 ms/frame, 11 draws/frame; dropped per frame: 0 without a host pipeline ({left} being made), 0 indirect ex", n % 60)]);
        assert!(now.starts_with("Compiling shaders"), "{now}");
    }
    // Its queue drained: the world starts, and with the window up that long it's playing.
    assert_eq!(s.log(&["2026-12-14T18:51:00.0Z  INFO vodka::hooks: pipelines: startup queue drained, switching to steady workers"]), "Playing");
    assert_eq!(s.until(80), "Playing");
}

/// A first start that makes shaders for twenty minutes, then ten minutes of play: only the ten count.
#[test]
fn only_playable_time_is_playtime() {
    let mut t = PlayTime::default();
    let second = Duration::from_secs(1);
    (0..1200).for_each(|_| assert_eq!(t.add(false, second), 0));
    assert_eq!((t.secs(), t.due(false)), (0, 0));
    let mut kept = 0;
    for _ in 0..600 {
        t.add(true, second);
        kept += t.due(false);
    }
    assert_eq!((t.secs(), kept), (600, 600));
    // Shaders again in the middle, the PC asleep for an hour, and a last bit under a minute.
    (0..300).for_each(|_| assert_eq!(t.add(false, second), 0));
    assert_eq!(t.add(true, Duration::from_secs(3600)), 5000);
    (0..20).for_each(|_| assert_eq!(t.add(true, second), 1000));
    assert_eq!((t.due(false), t.due(true), t.due(true), t.secs()), (0, 25, 0, 625));
}

/// A build started outside Stellar counts once its window is up and says nothing of shaders.
#[test]
fn a_window_making_shaders_is_not_playing() {
    let win = |title: &str, big: bool| extras::Win { hwnd: 1, title: title.into(), big, minimised: false, owned: false };
    let play = |w: &[extras::Win]| windows_playable(w, &["LarpCity".to_string()]);
    assert!(!play(&[]) && !play(&[win("splash", false)]) && !play(&[win("LarpCity", true)]));
    assert!(!play(&[win("Grand Theft Auto VI | building shaders (812 left)", true)]));
    assert!(!play(&[win("GTA VI | making 40 pipelines", true)]));
    assert!(play(&[win("Grand Theft Auto VI | larp 60 fps 16.6 ms/frame", true)]) && play(&[win("Grand Theft Auto VI", true)]));
}

#[test]
fn a_script_starts_whatever_its_folder_is_called() {
    let line = |p: &[&str]| shell_line(&p.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(line(&["C:\\b\\series-x.cmd"]), r#"/s /c "C:\b\series-x.cmd""#);
    assert_eq!(line(&["D:\\My Games (SSD)\\a.cmd", "-GameDir", "D:\\Grand Theft Auto VI", "-Console", "series-x"]), r#"/s /c ""D:\My Games (SSD)\a.cmd" -GameDir "D:\Grand Theft Auto VI" -Console series-x""#);
}

/// Really runs a script from a folder with spaces, brackets and `&`, with a second path that has spaces.
#[cfg(windows)]
#[test]
fn a_script_in_an_awkward_folder_gets_its_arguments() {
    let d = std::env::temp_dir().join(format!("stellar cmd (a) & b {}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("play.cmd"), "@echo off\r\necho got %~1 and %~2\r\n").unwrap();
    let c = Cmd { program: "cmd.exe".into(), args: vec!["/d".into(), "/c".into(), "{install}\\play.cmd".into(), "-GameDir".into()], ..Default::default() };
    let ctx = Ctx::new(&HubSettings::default(), Some(&d.to_string_lossy()));
    let out = build_cmd(&c, &ctx, &d, "\"D:\\Grand Theft (Auto)\"", &BTreeMap::new()).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "got -GameDir and D:\\Grand Theft (Auto)");
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn a_card_never_gets_another_cards_download() {
    let larp = bundled_catalog().projects.into_iter().find(|p| p.id == "larpcity").unwrap();
    let asset = |n: &str| ReleaseAsset { name: n.into(), url: String::new(), size: 1, digest: None };
    let rel = |tag: &str, names: &[&str]| Release { tag: tag.into(), name: tag.into(), published: None, prerelease: false, notes: String::new(), url: String::new(), assets: names.iter().map(|n| asset(n)).collect() };
    let old = ["larp-v1-windows-FULL.zip", "larp-v1-windows-amd-FULL.zip"];
    let list = [rel("v2", &["larp-v2-windows-FULL.zip"]), rel("v1", &old)];
    let pick = |gpu: &str| latest(&larp, &list, gpu, false).map(|(r, a)| (r.tag.clone(), a.name.clone()));
    assert_eq!(pick("nvidia").unwrap().0, "v2");
    if let Some((tag, name)) = pick("amd") {
        assert!(tag == "v1" && name.contains("amd"), "{tag} {name}");
    }
}

#[test]
fn test_releases_are_known_without_githubs_list() {
    let rel = |tag: &str, pre: bool| Release { tag: tag.into(), name: tag.into(), published: None, prerelease: pre, notes: String::new(), url: String::new(), assets: vec![] };
    let mut list = vec![rel("v1.5-test", false), rel("v1.4", false), rel("v1.3-rc", true), rel("v1.2", false)];
    mark_tests(&mut list, &[], Some("v1.4"));
    assert_eq!(list.iter().map(|r| r.prerelease).collect::<Vec<_>>(), [true, false, true, false]);
    // What was known from before counts most, and without GitHub's word the tag's own name does.
    mark_tests(&mut list, &[rel("v1.4", true)], None);
    assert_eq!(list.iter().map(|r| r.prerelease).collect::<Vec<_>>(), [true, true, true, false]);
}

#[test]
fn only_the_end_of_a_long_log_is_read() {
    let f = std::env::temp_dir().join(format!("stellar-long-{}.log", std::process::id()));
    let text: String = (0..40_000).map(|i| format!("line {i}\r\n")).collect();
    std::fs::write(&f, &text).unwrap();
    assert_eq!(log_tail(&f, 2), ["line 39998", "line 39999"]);
    assert!(log_end(&f, 1000).unwrap().0.len() <= 1002);
    let wide: Vec<u8> = [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect();
    std::fs::write(&f, wide).unwrap();
    assert_eq!(log_tail(&f, 1), ["line 39999"]);
    let _ = std::fs::remove_file(&f);
}

#[test]
fn scripts_run_under_the_usual_policy() {
    let mut a: Vec<String> = ["-NoProfile", "-ExecutionPolicy", "Unrestricted", "-File", "x.ps1"].map(String::from).to_vec();
    usual_policy("powershell.exe", &mut a);
    assert_eq!(a[2], SCRIPT_POLICY);
    let mut other: Vec<String> = ["-ExecutionPolicy", "x"].map(String::from).to_vec();
    usual_policy("game.exe", &mut other);
    assert_eq!(other[1], "x");
}

#[test]
fn a_stopped_build_takes_what_it_started_along() {
    // cmd (10) started a launcher (20), which started the game (30). 40 only looks like a child: it's older than 10.
    let all = [(10, Some(1), 100), (20, Some(10), 101), (30, Some(20), 105), (40, Some(10), 50), (50, Some(1), 100)];
    assert_eq!(tree_of(10, &all), [30, 20, 10]);
    assert_eq!(tree_of(99, &all), [99]);
}
