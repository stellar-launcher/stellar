//! Live performance of a running game, sampled once a second; frame rate from the build's log, the rest from Windows.

use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// Ten minutes at one sample a second.
const KEEP: usize = 600;
/// A frame rate older than this isn't "now" any more (the build stopped printing it).
const FPS_FRESH: Duration = Duration::from_secs(6);

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub t: i64,
    pub fps: Option<f32>,
    /// Share of the whole processor, 0 to 100.
    pub cpu: f32,
    pub ram_mb: f32,
    /// The busiest 3D engine of the graphics card it uses, 0 to 100.
    pub gpu: Option<f32>,
    pub vram_mb: Option<f32>,
}

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct Range {
    pub avg: f32,
    pub max: f32,
    /// The slowest 1% (frame rate only: the dips you feel).
    pub low: f32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveView {
    pub running: bool,
    pub started: i64,
    pub ended: Option<i64>,
    pub samples: Vec<Sample>,
    pub fps: Option<Range>,
    pub cpu: Option<Range>,
    pub ram: Option<Range>,
    pub gpu: Option<Range>,
    pub vram: Option<Range>,
    /// The PC's memory, for "of 32 GB".
    pub total_ram_mb: f32,
}

struct Series {
    started: i64,
    ended: Option<i64>,
    pids: Vec<u32>,
    fps: Option<(f32, Instant)>,
    samples: VecDeque<Sample>,
}

static LIVE: Lazy<Mutex<HashMap<String, Series>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static STARTED: std::sync::Once = std::sync::Once::new();

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// These processes are the game called `key` right now. The first call starts a new session.
pub fn watch(key: &str, pids: &[u32]) {
    let mut live = LIVE.lock().unwrap();
    match live.get_mut(key) {
        Some(s) if s.ended.is_none() => s.pids = pids.to_vec(),
        _ if pids.is_empty() => {}
        _ => {
            live.insert(key.to_string(), Series { started: now_ms(), ended: None, pids: pids.to_vec(), fps: None, samples: VecDeque::new() });
        }
    }
    drop(live);
    STARTED.call_once(|| {
        std::thread::Builder::new().name("perf-sampler".into()).spawn(sampler).ok();
    });
}

/// The Library's running games and their processes, all at once: those missing have stopped.
pub fn watch_games(running: &HashMap<i64, Vec<u32>>) {
    for (id, pids) in running {
        watch(&format!("game:{id}"), pids);
    }
    let gone: Vec<String> = {
        let live = LIVE.lock().unwrap();
        live.iter()
            .filter(|(k, s)| s.ended.is_none() && k.strip_prefix("game:").and_then(|id| id.parse::<i64>().ok()).is_some_and(|id| !running.contains_key(&id)))
            .map(|(k, _)| k.clone())
            .collect()
    };
    for k in gone {
        end(&k);
    }
}

/// A frame rate the game just reported.
pub fn fps(key: &str, fps: f32) {
    if let Some(s) = LIVE.lock().unwrap().get_mut(key) {
        s.fps = Some((fps, Instant::now()));
    }
}

/// The game stopped: its samples stay for its page, marked as over.
pub fn end(key: &str) {
    if let Some(s) = LIVE.lock().unwrap().get_mut(key) {
        if s.ended.is_none() {
            s.ended = Some(now_ms());
            s.pids.clear();
        }
    }
}

fn range(values: impl Iterator<Item = f32>) -> Option<Range> {
    let mut v: Vec<f32> = values.collect();
    if v.is_empty() {
        return None;
    }
    let avg = v.iter().sum::<f32>() / v.len() as f32;
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let k = (v.len() / 100).max(1);
    let low = v[..k].iter().sum::<f32>() / k as f32;
    let r = |x: f32| (x * 10.0).round() / 10.0;
    Some(Range { avg: r(avg), max: r(*v.last().unwrap()), low: r(low) })
}

pub fn view(key: &str) -> Option<LiveView> {
    let live = LIVE.lock().unwrap();
    let s = live.get(key)?;
    let samples: Vec<Sample> = s.samples.iter().copied().collect();
    let mut sys = System::new();
    sys.refresh_memory();
    Some(LiveView {
        running: s.ended.is_none(),
        started: s.started,
        ended: s.ended,
        fps: range(samples.iter().filter_map(|x| x.fps)),
        cpu: range(samples.iter().map(|x| x.cpu)),
        ram: range(samples.iter().map(|x| x.ram_mb)),
        gpu: range(samples.iter().filter_map(|x| x.gpu)),
        vram: range(samples.iter().filter_map(|x| x.vram_mb)),
        samples,
        total_ram_mb: sys.total_memory() as f32 / 1_048_576.0,
    })
}

#[tauri::command]
pub fn perf_live(key: String) -> Option<LiveView> {
    view(&key)
}

/// Once a second, for every game running: what its processes use. Sleeps longer while nothing runs.
fn sampler() {
    let mut sys = System::new();
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f32;
    let mut gpu = gpu::Counters::open();
    loop {
        let keys: Vec<(String, Vec<u32>, Option<f32>)> = {
            let live = LIVE.lock().unwrap();
            live.iter()
                .filter(|(_, s)| s.ended.is_none() && !s.pids.is_empty())
                .map(|(k, s)| (k.clone(), s.pids.clone(), s.fps.filter(|(_, at)| at.elapsed() < FPS_FRESH).map(|(f, _)| f)))
                .collect()
        };
        if keys.is_empty() {
            std::thread::sleep(Duration::from_secs(2));
            continue;
        }
        let all: Vec<Pid> = keys.iter().flat_map(|(_, p, _)| p.iter().map(|x| Pid::from_u32(*x))).collect();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&all), true, ProcessRefreshKind::nothing().with_cpu().with_memory());
        let by_pid = gpu.as_mut().map(|g| g.read()).unwrap_or_default();
        let t = now_ms();
        let mut live = LIVE.lock().unwrap();
        for (key, pids, fps) in keys {
            let (mut cpu, mut ram) = (0.0f32, 0u64);
            for pid in &pids {
                if let Some(p) = sys.process(Pid::from_u32(*pid)) {
                    cpu += p.cpu_usage();
                    ram += p.memory();
                }
            }
            let (mut g, mut vram, mut seen) = (0.0f64, 0.0f64, false);
            for pid in &pids {
                if let Some((u, m)) = by_pid.get(pid) {
                    g = g.max(*u);
                    vram += m;
                    seen = true;
                }
            }
            let sample = Sample {
                t,
                fps,
                cpu: ((cpu / cores) * 10.0).round() / 10.0,
                ram_mb: (ram as f32 / 1_048_576.0).round(),
                gpu: seen.then(|| (g.min(100.0) * 10.0).round() as f32 / 10.0),
                vram_mb: seen.then(|| (vram / 1_048_576.0).round() as f32),
            };
            if let Some(s) = live.get_mut(&key) {
                s.samples.push_back(sample);
                while s.samples.len() > KEEP {
                    s.samples.pop_front();
                }
            }
        }
        drop(live);
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Windows' GPU counters (as in Task Manager): per-process 3D load and video memory; none on old drivers or VMs.
#[cfg(windows)]
mod gpu {
    use std::collections::HashMap;
    use windows_sys::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
    };

    const PDH_MORE_DATA: u32 = 0x800007D2;
    /// Values over 100 are kept (windows-sys leaves this flag out).
    const PDH_FMT_NOCAP100: u32 = 0x8000;

    pub struct Counters {
        query: isize,
        engine: isize,
        memory: isize,
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The process an instance belongs to: "pid_1234_luid_..." gives 1234.
    pub fn pid_of(instance: &str) -> Option<u32> {
        instance.strip_prefix("pid_")?.split('_').next()?.parse().ok()
    }

    impl Counters {
        pub fn open() -> Option<Self> {
            unsafe {
                let mut query = std::mem::zeroed();
                if PdhOpenQueryW(std::ptr::null(), 0, &mut query) != 0 {
                    return None;
                }
                let (mut engine, mut memory) = (std::mem::zeroed(), std::mem::zeroed());
                let a = PdhAddEnglishCounterW(query, wide(r"\GPU Engine(*)\Utilization Percentage").as_ptr(), 0, &mut engine);
                let b = PdhAddEnglishCounterW(query, wide(r"\GPU Process Memory(*)\Dedicated Usage").as_ptr(), 0, &mut memory);
                if a != 0 || b != 0 {
                    return None;
                }
                // Rates need two readings: the first one only sets the starting point.
                PdhCollectQueryData(query);
                Some(Counters { query: query as isize, engine: engine as isize, memory: memory as isize })
            }
        }

        fn items(&self, counter: isize) -> Vec<(String, f64)> {
            unsafe {
                let (mut size, mut count) = (0u32, 0u32);
                let r = PdhGetFormattedCounterArrayW(counter as _, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, &mut size, &mut count, std::ptr::null_mut());
                if r as u32 != PDH_MORE_DATA || size == 0 {
                    return vec![];
                }
                // Room for the items and the names they point into, aligned for the items.
                let mut buf: Vec<u64> = vec![0; (size as usize).div_ceil(8)];
                let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
                if PdhGetFormattedCounterArrayW(counter as _, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, &mut size, &mut count, items) != 0 {
                    return vec![];
                }
                (0..count as usize)
                    .filter_map(|i| {
                        let it = &*items.add(i);
                        if it.FmtValue.CStatus != 0 || it.szName.is_null() {
                            return None;
                        }
                        let mut n = 0;
                        while *it.szName.add(n) != 0 {
                            n += 1;
                        }
                        let name = String::from_utf16_lossy(std::slice::from_raw_parts(it.szName, n));
                        Some((name, it.FmtValue.Anonymous.doubleValue))
                    })
                    .collect()
            }
        }

        /// For each process: its busiest 3D engine (percent) and its dedicated video memory (bytes).
        pub fn read(&mut self) -> HashMap<u32, (f64, f64)> {
            unsafe {
                if PdhCollectQueryData(self.query as _) != 0 {
                    return HashMap::new();
                }
            }
            let mut out: HashMap<u32, (f64, f64)> = HashMap::new();
            // The busiest 3D engine is how loaded the card is, as in Task Manager.
            let mut per_engine: HashMap<(u32, String), f64> = HashMap::new();
            for (name, v) in self.items(self.engine) {
                if !name.ends_with("engtype_3D") {
                    continue;
                }
                if let Some(pid) = pid_of(&name) {
                    let luid = name.split("_eng_").next().unwrap_or("").to_string();
                    *per_engine.entry((pid, luid)).or_default() += v;
                }
            }
            for ((pid, _), v) in per_engine {
                let e = out.entry(pid).or_default();
                e.0 = e.0.max(v);
            }
            for (name, v) in self.items(self.memory) {
                if let Some(pid) = pid_of(&name) {
                    out.entry(pid).or_default().1 += v;
                }
            }
            out
        }
    }
}

#[cfg(not(windows))]
mod gpu {
    use std::collections::HashMap;
    pub struct Counters;
    impl Counters {
        pub fn open() -> Option<Self> {
            None
        }
        pub fn read(&mut self) -> HashMap<u32, (f64, f64)> {
            HashMap::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_is_summed_up() {
        let r = range([60.0, 58.0, 62.0, 30.0].into_iter()).unwrap();
        assert_eq!(r, Range { avg: 52.5, max: 62.0, low: 30.0 });
        assert!(range(std::iter::empty()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn gpu_instances_name_their_process() {
        assert_eq!(gpu::pid_of("pid_1234_luid_0x00000000_0x0000D1A5_phys_0_eng_0_engtype_3D"), Some(1234));
        assert_eq!(gpu::pid_of("_Total"), None);
    }

    #[test]
    fn games_come_and_go() {
        let key = "game:-42";
        watch(key, &[1, 2]);
        fps(key, 61.0);
        assert!(view(key).unwrap().running);
        watch_games(&HashMap::new());
        let v = view(key).unwrap();
        assert!(!v.running && v.ended.is_some());
        // Starting again is a new session.
        watch(key, &[3]);
        assert!(view(key).unwrap().running);
    }
}
