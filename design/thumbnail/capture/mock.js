// Stands in for the desktop backend in a plain browser, read-only. URL options: ?look=cinematic|classic
(function () {
  const data = window.__STELLAR_DATA__ || { games: [], sessions: [], settings: {} };
  const look = new URLSearchParams(location.search).get("look") || "cinematic";
  const settings = Object.assign({}, data.settings, { onboardingDone: true, fetchArtwork: true, cinematic: look === "cinematic", updateChecks: false, showGreeting: false });
  const DAY = 86400000;
  // ?art=1: only games with artwork, so no tile in the pictures is blank.
  if (new URLSearchParams(location.search).get("art")) data.games = data.games.filter((g) => g.coverUrl && g.heroUrl);
  // ?feature=<title>: that game was played last, so Home features it.
  const feature = new URLSearchParams(location.search).get("feature");
  if (feature) for (const g of data.games) if (g.title === feature) g.lastPlayedAt = Date.now() - 3600000;

  function analytics() {
    const g = data.games;
    const s = data.sessions;
    const tracked = s.reduce((a, x) => a + x.durationSec, 0);
    const now = Date.now();
    const daily = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * DAY);
      const key = d.toISOString().slice(0, 10);
      const sec = s.filter((x) => new Date(x.startedAt).toISOString().slice(0, 10) === key).reduce((a, x) => a + x.durationSec, 0);
      daily.push({ day: key, sec });
    }
    const perGame = g
      .filter((x) => x.trackedPlaytimeSec || x.importedPlaytimeMin)
      .map((x) => ({ gameId: x.id, title: x.title, source: x.source, trackedSec: x.trackedPlaytimeSec, importedMin: x.importedPlaytimeMin || 0, sessions: x.trackedSessions, lastPlayedAt: x.lastPlayedAt }))
      .sort((a, b) => b.trackedSec - a.trackedSec);
    const plat = {};
    for (const x of g) {
      const p = (plat[x.source] = plat[x.source] || { source: x.source, games: 0, trackedSec: 0, importedMin: 0 });
      p.games++;
      p.trackedSec += x.trackedPlaytimeSec;
      p.importedMin += x.importedPlaytimeMin || 0;
    }
    const week = s.filter((x) => x.startedAt > now - 7 * DAY);
    const month = s.filter((x) => x.startedAt > now - 30 * DAY);
    return {
      totalGames: g.length,
      installedGames: g.filter((x) => x.installed).length,
      trackedSec: tracked,
      importedMin: g.reduce((a, x) => a + (x.importedPlaytimeMin || 0), 0),
      sessions: s.length,
      avgSessionSec: s.length ? tracked / s.length : 0,
      playedThisWeek: new Set(week.map((x) => x.gameId)).size,
      playedThisMonth: new Set(month.map((x) => x.gameId)).size,
      daily,
      perGame,
      perPlatform: Object.values(plat),
      perGenre: [],
    };
  }

  const answers = {
    list_games: () => data.games,
    get_settings: () => settings,
    list_sessions: (a) => (a && a.gameId ? data.sessions.filter((x) => x.gameId === a.gameId) : data.sessions),
    analytics_summary: analytics,
    local_user: () => ({ name: "Alex", picture: null, version: "1.0.0" }),
    get_running_games: () => [],
    get_platform_status: () => [],
    list_collections: () => [],
    list_activity: () => [],
    list_notifications: () => [],
    list_downloads: () => [],
    find_duplicates: () => [],
    list_drives: () => [],
    get_scan_progress: () => ({ running: false, done: 0, total: 0 }),
    // Art: straight from where it lives on the web (the desktop app keeps a copy on disk).
    cache_image: (a) => a.url,
    cache_logo: (a) => a.url,
  };

  // ?click=<text>: once the page is up, click the button that says this (a tab, a range).
  const click = new URLSearchParams(location.search).get("click");
  if (click)
    setTimeout(() => {
      const el = [...document.querySelectorAll("button, [role=tab], a")].find((b) => b.textContent.trim() === click);
      if (el) el.click();
    }, 2500);

  let cb = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => ++cb,
    unregisterCallback: () => {},
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      if (cmd.startsWith("plugin:")) return cmd.endsWith("|listen") ? ++cb : null;
      const f = answers[cmd];
      if (f) return f(args);
      if (/^(list_|gta_saves|gta_mods|gta_folders)/.test(cmd)) return [];
      // Anything else: nothing to tell (and nothing is changed).
      throw new Error(`Not in the picture: ${cmd}`);
    },
  };
})();
