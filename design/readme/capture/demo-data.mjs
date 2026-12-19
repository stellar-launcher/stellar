// Builds the demo library (data.js) for the README pictures from public store art and made-up playtime.
// Usage: node design/readme/capture/demo-data.mjs design/readme/capture/data.js
import { writeFileSync } from "node:fs";

const LIB = [
  // [appid, source, favorite, installed]
  [1091500, "gog", true, true], // Cyberpunk 2077
  [1245620, "steam", true, true], // Elden Ring
  [1086940, "steam", false, true], // Baldur's Gate 3
  [1174180, "steam", false, true], // RDR2
  [730, "steam", false, true], // CS2
  [553850, "steam", false, true], // Helldivers 2
  [1145350, "steam", true, true], // Hades II
  [413150, "steam", false, true], // Stardew
  [2379780, "steam", false, true], // Balatro
  [2358720, "steam", false, false], // Wukong
  [367520, "steam", false, true], // Hollow Knight
  [1903340, "steam", true, true], // Clair Obscur
  [2246340, "steam", false, false], // MH Wilds
  [252950, "epic", false, true], // Rocket League
  [990080, "epic", false, false], // Hogwarts Legacy
  [1551360, "xbox", true, true], // Forza Horizon 5
  [1240440, "xbox", false, false], // Halo Infinite
  [1172470, "ea", false, true], // Apex
  [2669320, "ea", false, false], // FC 25
  [3159330, "ubisoft", false, true], // AC Shadows
  [292030, "gog", false, false], // Witcher 3
  [2344520, "battlenet", false, true], // Diablo IV
  [2357570, "battlenet", false, false], // Overwatch 2
  [3240220, "steam", false, true], // GTA V Enhanced
  [1888930, "steam", false, false], // The Last of Us Part I
  [2651280, "steam", false, false], // Spider-Man 2
];

const ids = LIB.map(([id]) => ({ appid: id }));
const input = {
  ids,
  context: { language: "english", country_code: "US" },
  data_request: { include_assets: true, include_basic_info: true, include_release: true, include_tag_count: 4 },
};
const url = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=" + encodeURIComponent(JSON.stringify(input));
const v = await (await fetch(url)).json();
const items = new Map(v.response.store_items.map((i) => [i.appid ?? i.id, i]));
const BASE = "https://shared.akamai.steamstatic.com/store_item_assets/";

// Deterministic randomness so the pictures don't change between runs.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const now = Date.now();
const DAY = 86400000;
const games = [];
const sessions = [];
let sid = 1;
LIB.forEach(([appid, source, favorite, installed], i) => {
  const it = items.get(appid);
  if (!it) return console.warn("missing", appid);
  const a = it.assets || {};
  const fmt = (a.asset_url_format || "").split("?")[0];
  const asset = (keys) => {
    for (const k of keys) if (a[k]) return BASE + fmt.replace("${FILENAME}", a[k]);
    return null;
  };
  const title = ({ 292030: "The Witcher 3: Wild Hunt", 2357570: "Overwatch 2", 553850: "Helldivers 2" })[appid] ?? it.name.replace(/[™®]/g, "").replace("’", "'");
  const b = it.basic_info || {};
  const id = i + 1;
  // A few games get most of the play, like a real library.
  const weight = [3, 5, 2, 1, 4, 2, 5, 1, 3, 0, 1, 6, 0, 2, 0, 4, 0, 2, 0, 3, 0, 1, 0, 2, 0, 0][i] ?? 0;
  let tracked = 0;
  let n = 0;
  let last = null;
  for (let d = 0; d < 60; d++) {
    if (rnd() * 10 < weight) {
      const start = now - d * DAY - (14 + rnd() * 8) * 3600000 + (d === 0 ? 8 * 3600000 : 0);
      const dur = Math.round((0.6 + rnd() * 2.6) * 3600);
      sessions.push({ id: sid++, gameId: id, startedAt: Math.round(start), endedAt: Math.round(start + dur * 1000), durationSec: dur, kind: "tracked" });
      tracked += dur;
      n++;
      last = Math.max(last ?? 0, Math.round(start + dur * 1000));
    }
  }
  games.push({
    id,
    source,
    sourceId: String(appid),
    title,
    sortTitle: title.toLowerCase().replace(/^the /, ""),
    developer: b.developers?.[0]?.name ?? null,
    publisher: b.publishers?.[0]?.name ?? null,
    releaseDate: it.release?.steam_release_date ? new Date(it.release.steam_release_date * 1000).toISOString().slice(0, 10) : null,
    genres: [],
    description: b.short_description ?? null,
    installPath: installed ? `D:\\Games\\${title}` : null,
    installSize: installed ? Math.round((20 + rnd() * 120) * 1e9) : null,
    installed,
    launchUri: null,
    exePath: null,
    workingDir: null,
    launchArgs: null,
    storeUrl: `https://store.steampowered.com/app/${appid}`,
    coverUrl: asset(["library_capsule_2x", "library_capsule"]),
    heroUrl: asset(["library_hero", "library_hero_2x", "page_background"]),
    logoUrl: asset(["library_logo_2x", "library_logo"]) ?? `${BASE}steam/apps/${appid}/logo.png`,
    favorite,
    hidden: false,
    excludeTracking: false,
    addedAt: now - (90 - i) * DAY,
    lastPlayedAt: last,
    importedPlaytimeMin: source === "steam" ? Math.round(rnd() * 3000) : null,
    trackedPlaytimeSec: tracked,
    trackedSessions: n,
    updateState: null,
    trailerUrl: null,
    trailerPoster: null,
    pegiRating: null,
    pegiDescriptors: [],
    mergedInto: null,
    collections: [],
  });
});
sessions.sort((x, y) => y.startedAt - x.startedAt);
const settings = {};

// GTA VI: the store listing (art, logo) as the app reads it, and the builds catalog.
const ms = await (await fetch("https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=9NP019G7NZXT&market=US&languages=en-US&fieldsTemplate=details")).json();
const lp = ms.Products[0].LocalizedProperties[0];
const img = (purpose, w) => {
  const i = lp.Images.find((x) => x.ImagePurpose === purpose);
  return i ? `${i.Uri.startsWith("//") ? "https:" : ""}${i.Uri}?w=${w}` : null;
};
const gtaInfo = {
  title: "Grand Theft Auto VI",
  description: lp.ShortDescription || null,
  releaseTs: null,
  price: null,
  poster: img("Poster", 600),
  hero: img("SuperHeroArt", 1920),
  titledHero: img("TitledHeroArt", 1920),
  logo: img("Logo", 800),
  square: img("BoxArt", 600),
  screenshots: [...new Set(lp.Images.filter((x) => x.ImagePurpose === "Screenshot").map((x) => `${x.Uri.startsWith("//") ? "https:" : ""}${x.Uri}?w=1920`))],
  trailers: [],
  pegi: "18",
  storeUrl: "https://www.xbox.com/games/store/grand-theft-auto-vi/9NP019G7NZXT",
};
const { readFileSync } = await import("node:fs");
const catalog = JSON.parse(readFileSync(new URL("../../../src-tauri/gta_projects.json", import.meta.url), "utf8"));
writeFileSync(process.argv[2], `window.__STELLAR_DATA__ = ${JSON.stringify({ games, sessions, settings, gtaInfo, gtaCatalog: catalog })};\n`);
console.log(`${games.length} games, ${sessions.length} sessions`);
for (const g of games) console.log(g.title, "|", !!g.coverUrl, !!g.heroUrl, !!g.logoUrl);
