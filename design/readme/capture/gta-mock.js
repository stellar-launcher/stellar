// The GTA VI hub's mock answers for the README pictures, on top of ../../thumbnail/capture/mock.js.
(function () {
  const data = window.__STELLAR_DATA__ || {};
  const HOUR = 3600000;
  const DAY = 24 * HOUR;
  const now = Date.now();
  const cmd = (c) => (c ? { label: c.label ?? null, program: c.program, args: c.args ?? [], env: c.env ?? {}, window: !!c.window, needs: c.needs ?? null } : null);

  const session = (ago, secs, avg, low, outcome = "played") => ({
    at: now - ago,
    secs,
    version: "v2.4.1",
    avgFps: avg,
    lowFps: low,
    samples: 120,
    console: "series-x",
    frameGen: "2x",
    upscale: "quality",
    resolution: "2560x1440",
    outcome,
    code: outcome === "played" ? 0 : null,
    diagnosis: null,
  });
  const installs = {
    vodka: {
      version: "v2.4.1",
      asset: "vodka-win64.zip",
      dir: "D:\\Stellar\\GTA VI\\VODKA",
      files: [],
      installedAt: now - 9 * DAY,
      verified: true,
      gpu: "nvidia",
      setupDone: true,
      playSec: 41 * 3600 + 1200,
      lastPlayed: now - 2 * HOUR,
      launches: 38,
      extraArgs: "",
      env: {},
      sessions: [session(2 * HOUR, 7420, 118, 92), session(DAY + 3 * HOUR, 5200, 121, 95), session(2 * DAY, 9100, 116, 88)],
      previous: null,
    },
    larpcity: {
      version: "v1.9.0",
      asset: "larpcity-windows-FULL.zip",
      dir: "D:\\Stellar\\GTA VI\\LarpCity",
      files: [],
      installedAt: now - 20 * DAY,
      verified: true,
      gpu: "nvidia",
      setupDone: true,
      playSec: 12 * 3600,
      lastPlayed: now - 6 * DAY,
      launches: 11,
      extraArgs: "",
      env: {},
      sessions: [session(6 * DAY, 4800, 84, 66)],
      previous: null,
    },
  };
  const catalog = data.gtaCatalog || { projects: [], mods: [] };
  const projects = catalog.projects.map((p) => {
    const installed = installs[p.id] || null;
    return {
      id: p.id,
      name: p.name,
      author: p.author,
      tagline: p.tagline,
      description: p.description,
      gpus: p.gpus,
      tags: p.tags || [],
      source: { host: p.source.host, base: p.source.base ?? null, repo: p.source.repo },
      prerelease: false,
      kind: p.kind,
      place: p.place,
      setup: cmd(p.setup),
      launch: cmd(p.launch),
      companion: cmd(p.companion),
      saves: p.saves || [],
      mods: p.mods ?? null,
      caches: p.caches || [],
      portwatch: p.portwatch ?? null,
      website: p.website ?? null,
      help: p.help ?? null,
      icon: p.icon ?? null,
      page: p.source.host === "gitea" ? `${p.source.base || "https://git.gtahub.st"}/${p.source.repo}` : `https://github.com/${p.source.repo}`,
      installed,
      present: !!installed,
      running: false,
      busy: false,
      supported: p.gpus.includes("nvidia"),
      installDir: installed ? installed.dir : null,
    };
  });
  const settings = {
    gameDir: "D:\\Games\\Grand Theft Auto VI",
    gameExe: "game_scarlett_master.exe",
    gpu: "auto",
    console: "series-x",
    consoleChosen: true,
    resolution: "2560x1440",
    projectsDir: "D:\\Stellar\\GTA VI",
    prereleases: false,
    checkUpdates: true,
    autoUpdate: false,
    showConsole: false,
    minimizeOnLaunch: true,
    keepDownloads: false,
    backupBeforeRestore: true,
    defaultProject: "vodka",
    notifyReady: true,
    gameIcon: true,
    autoBackup: true,
    keepAwake: true,
    windowMode: "fullscreen",
    frameRate: "60",
    frameGen: "2x",
    upscale: "quality",
  };
  const hub = {
    settings,
    gpu: { names: ["NVIDIA GeForce RTX 4070 SUPER"], vendor: "nvidia", vramMb: 12288, driver: "591.44" },
    effectiveGpu: "nvidia",
    ramMb: 32768,
    suggestedConsole: "series-x",
    game: { dir: settings.gameDir, exe: settings.gameExe, found: true, message: "Found the game" },
    projects,
    mods: catalog.mods || [],
    favorites: ["vodka"],
    history: [],
    catalogUpdated: catalog.updated,
    catalogSource: "online",
    dataDir: "D:\\Stellar\\GTA VI\\data",
    projectsDir: settings.projectsDir,
  };
  const saves = {
    saves: [
      { id: "s1", name: "Main story", created: now - 18 * DAY, updated: now - 2 * HOUR, playedWith: "vodka", playedAt: now - 2 * HOUR, origin: "new", files: 6, bytes: 4_800_000, versions: 14, path: "", playing: false },
      { id: "s2", name: "100% run", created: now - 30 * DAY, updated: now - 5 * DAY, playedWith: "larpcity", playedAt: now - 5 * DAY, origin: "imported", files: 6, bytes: 5_200_000, versions: 9, path: "", playing: false },
      { id: "s3", name: "Fresh start", created: now - 3 * DAY, updated: now - 3 * DAY, playedWith: null, playedAt: null, origin: "new", files: 0, bytes: 0, versions: 0, path: "", playing: false },
    ],
    current: "s1",
    dir: "D:\\Stellar\\GTA VI\\saves",
    builds: [{ project: "vodka", save: "s1" }, { project: "larpcity", save: "s1" }],
  };
  const health = [
    { id: "game", status: "ok", title: "Game folder", detail: "Found", fix: null, fixLabel: null, url: null },
    { id: "driver", status: "ok", title: "Graphics driver", detail: "591.44", fix: null, fixLabel: null, url: null },
    { id: "runtimes", status: "ok", title: "Runtimes", detail: "Installed", fix: null, fixLabel: null, url: null },
  ];
  const latest = projects.map((p) => ({ id: p.id, tag: p.installed ? p.installed.version : "v1.0.0", published: new Date(now - 3 * DAY).toISOString(), prerelease: false, asset: null, size: 0, notes: "", url: null, error: null, behind: false }));

  const answers = {
    gta_info: () => data.gtaInfo,
    gta_hub: () => hub,
    gta_check_updates: () => latest,
    gta_health: () => health,
    gta_pc_checks: () => [],
    gta_running: () => [],
    gta_saves: () => saves,
    gta_library_id: () => null,
    gta_build_advice: () => null,
    gta_releases: () => [],
    gta_mod_status: () => [],
    gta_portwatch_mods: () => [],
    gta_portwatch_installed: () => [],
    gta_community_saves: () => [],
    gta_found_saves: () => [],
    gta_americas_builds: () => [],
    gta_build_config: () => ({}),
    gta_accepts_input: () => false,
    gta_port_status: () => null,
    // The store serves logos on a black square; the desktop app cuts them out, and so does this.
    cache_logo: (a) => (/s-microsoft\.com/.test(a.url) ? cutout(a.url) : a.url),
  };

  function cutout(url) {
    return new Promise((done) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth;
        c.height = im.naturalHeight;
        const x = c.getContext("2d");
        x.drawImage(im, 0, 0);
        try {
          const d = x.getImageData(0, 0, c.width, c.height);
          const p = d.data;
          for (let i = 0; i < p.length; i += 4) {
            const m = Math.max(p[i], p[i + 1], p[i + 2]);
            if (m < 40) p[i + 3] = Math.round((p[i + 3] * Math.max(0, m - 12)) / 28);
          }
          x.putImageData(d, 0, 0);
          done(c.toDataURL("image/png"));
        } catch {
          done(url);
        }
      };
      im.onerror = () => done(url);
      im.src = url;
    });
  }
  const base = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (c, args) => (answers[c] ? answers[c](args) : base(c, args));
})();
