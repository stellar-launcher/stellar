// Exports the library from a Stellar database into data.js for the browser capture mock.
// Usage: node design/thumbnail/capture/export.mjs [path/to/stellar.db]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const db = process.argv[2] ?? join(homedir(), "Library/Application Support/app.stellar.launcher/stellar.db");
const q = (sql) => JSON.parse(execFileSync("sqlite3", ["-json", db, sql], { encoding: "utf8" }) || "[]");

const sessions = q("select id, game_id as gameId, started_at as startedAt, ended_at as endedAt, duration_sec as durationSec, kind from sessions order by started_at desc");
const byGame = new Map();
for (const s of sessions) {
  const g = byGame.get(s.gameId) ?? { sec: 0, n: 0, last: null };
  g.sec += s.durationSec;
  g.n += 1;
  g.last = Math.max(g.last ?? 0, s.endedAt ?? s.startedAt);
  byGame.set(s.gameId, g);
}
const list = (v) => {
  try {
    return v ? JSON.parse(v) : [];
  } catch {
    return String(v).split(",").map((x) => x.trim()).filter(Boolean);
  }
};
const games = q("select * from games where merged_into is null").map((r) => {
  const t = byGame.get(r.id);
  const title = r.u_title ?? r.title;
  return {
    id: r.id,
    source: r.source,
    sourceId: r.source_id,
    title,
    sortTitle: title.toLowerCase().replace(/^the /, ""),
    developer: r.u_developer ?? r.developer,
    publisher: r.u_publisher ?? r.publisher,
    releaseDate: r.u_release_date ?? r.release_date,
    genres: list(r.u_genres ?? r.genres),
    description: r.u_description ?? r.description,
    installPath: r.install_path,
    installSize: r.install_size,
    installed: !!r.installed,
    launchUri: r.launch_uri,
    exePath: r.u_exe_path ?? r.exe_path,
    workingDir: r.u_working_dir ?? r.working_dir,
    launchArgs: r.u_launch_args ?? r.launch_args,
    storeUrl: r.store_url,
    coverUrl: r.u_cover_url ?? r.cover_url,
    heroUrl: r.u_hero_url ?? r.hero_url,
    logoUrl: r.logo_url,
    favorite: !!r.favorite,
    hidden: !!r.hidden,
    excludeTracking: !!r.exclude_tracking,
    addedAt: r.added_at,
    lastPlayedAt: t?.last ?? r.imported_last_played ?? null,
    importedPlaytimeMin: r.imported_playtime_min,
    trackedPlaytimeSec: t?.sec ?? 0,
    trackedSessions: t?.n ?? 0,
    updateState: r.update_state,
    trailerUrl: r.trailer_url,
    trailerPoster: r.trailer_poster,
    pegiRating: r.pegi_rating,
    pegiDescriptors: list(r.pegi_descriptors),
    mergedInto: null,
    collections: [],
  };
});
const settings = Object.fromEntries(q("select key, value from settings").map((r) => [r.key, JSON.parse(r.value)]));

const out = join(dirname(fileURLToPath(import.meta.url)), "data.js");
writeFileSync(out, `window.__STELLAR_DATA__ = ${JSON.stringify({ games, sessions, settings })};\n`);
console.log(`${games.length} games, ${sessions.length} sessions -> ${out}`);
