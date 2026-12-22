import type { Collection, Game, SmartCondition, SmartRules } from "@/types";
import { useSettings, type LibraryFilters, type SortKey } from "@/stores/settings";
import { totalPlaySec } from "./format";

const DAY = 86_400_000;

/** Store programs that aren't games (Wallpaper Engine, overlays...): in the library, never "recently played" or a banner. */
const APP_TITLES = [
  "wallpaper engine",
  "lossless scaling",
  "soundpad",
  "voicemod",
  "obs studio",
  "steamvr",
  "steamworks common redistributables",
  "vtube studio",
  "bongo cat",
  "desktop mate",
  "rainmeter",
  "displayfusion",
  "borderless gaming",
  "fps monitor",
  "process lasso",
  "msi afterburner",
  "rivatuner",
  "discord",
  "spotify",
  "medal",
  "medal tv",
  "nvidia app",
  "geforce experience",
  "icue",
  "signalrgb",
  "aseprite",
  "rpg maker",
  "blender",
  "krita",
  "steam link",
  "spacewar",
];

export function isBackgroundApp(g: Pick<Game, "title"> & { id?: number }): boolean {
  // The user's own choice on the game page wins.
  const mark = g.id != null ? useSettings.getState().s.appMarks?.[String(g.id)] : undefined;
  if (mark != null) return mark;
  const t = g.title.toLowerCase().replace(/[™®]/g, "").replace(/[^a-z0-9: ]/g, " ").replace(/\s+/g, " ").trim();
  return APP_TITLES.some((a) => t === a || t.startsWith(a + " ") || t.startsWith(a + ":"));
}

export function searchGames(games: Game[], q: string, collections: Collection[] = []): Game[] {
  const query = q.trim().toLowerCase();
  if (!query) return games;
  const terms = query.split(/\s+/);
  const colNames = new Map(collections.map((c) => [c.id, c.name.toLowerCase()]));
  return games.filter((g) => {
    const hay = [
      g.title,
      g.developer ?? "",
      g.publisher ?? "",
      g.source,
      ...g.genres,
      ...g.collections.map((id) => colNames.get(id) ?? ""),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export function filterGames(games: Game[], f: LibraryFilters, now = Date.now()): Game[] {
  return games.filter((g) => {
    if (f.status === "installed" && !g.installed) return false;
    if (f.status === "notInstalled" && g.installed) return false;
    if (f.platforms.length && !f.platforms.includes(g.source)) return false;
    if (f.genres.length && !g.genres.some((x) => f.genres.includes(x))) return false;
    if (f.favoritesOnly && !g.favorite) return false;
    if (f.played === "recent" && !(g.lastPlayedAt && now - g.lastPlayedAt < 14 * DAY)) return false;
    if (f.played === "never" && (g.lastPlayedAt || g.trackedPlaytimeSec > 0 || (g.importedPlaytimeMin ?? 0) > 0)) return false;
    return true;
  });
}

/** When a release date is, as stores write them ("10 Dec, 2020", "Q4 2025"); unknown ones come last. */
export function releaseTime(date: string | null): number {
  if (!date) return 0;
  const quarter = /Q([1-4])\D+(\d{4})/i.exec(date);
  const t = quarter ? Date.UTC(Number(quarter[2]), Number(quarter[1]) * 3 - 1, 1) : Date.parse(date.replace(",", ""));
  return Number.isFinite(t) ? t : 0;
}

export function sortGames(games: Game[], key: SortKey, includeImported = true): Game[] {
  const arr = [...games];
  const byTitle = (a: Game, b: Game) => a.sortTitle.localeCompare(b.sortTitle, undefined, { numeric: true, sensitivity: "base" });
  const play = (g: Game) => totalPlaySec(g, includeImported);
  switch (key) {
    case "alpha":
      return arr.sort(byTitle);
    case "alphaDesc":
      return arr.sort((a, b) => byTitle(b, a));
    case "recent":
      return arr.sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || byTitle(a, b));
    case "mostPlayed":
      return arr.sort((a, b) => play(b) - play(a) || byTitle(a, b));
    case "leastPlayed":
      return arr.sort((a, b) => play(a) - play(b) || byTitle(a, b));
    case "added":
      return arr.sort((a, b) => b.addedAt - a.addedAt || byTitle(a, b));
    case "platform":
      return arr.sort((a, b) => a.source.localeCompare(b.source) || byTitle(a, b));
    case "release":
      return arr.sort((a, b) => releaseTime(b.releaseDate) - releaseTime(a.releaseDate) || byTitle(a, b));
    case "size":
      return arr.sort((a, b) => (b.installSize ?? 0) - (a.installSize ?? 0) || byTitle(a, b));
  }
}

export function allGenres(games: Game[]): string[] {
  const set = new Set<string>();
  for (const g of games) for (const x of g.genres) set.add(x);
  return [...set].sort();
}

function matches(g: Game, c: SmartCondition, now: number): boolean {
  switch (c.field) {
    case "installed":
      return g.installed === c.value;
    case "favorite":
      return g.favorite === c.value;
    case "platform":
      return g.source === c.value;
    case "genre":
      return g.genres.some((x) => x.toLowerCase() === c.value.toLowerCase());
    case "playedWithinDays":
      return !!g.lastPlayedAt && now - g.lastPlayedAt <= c.value * DAY;
    case "playtimeHoursLessThan":
      return totalPlaySec(g, true) < c.value * 3600;
    case "playtimeHoursMoreThan":
      return totalPlaySec(g, true) > c.value * 3600;
    case "neverPlayed":
      return (!g.lastPlayedAt && totalPlaySec(g, true) === 0) === c.value;
  }
}

export function evaluateSmart(games: Game[], rules: SmartRules, now = Date.now()): Game[] {
  if (!rules.conditions.length) return [];
  return games.filter((g) =>
    rules.match === "all" ? rules.conditions.every((c) => matches(g, c, now)) : rules.conditions.some((c) => matches(g, c, now)),
  );
}

export function collectionGames(c: Collection, games: Game[]): Game[] {
  const visible = games.filter((g) => !g.hidden && g.mergedInto == null);
  if (c.isSmart && c.rules) return evaluateSmart(visible, c.rules);
  const byId = new Map(visible.map((g) => [g.id, g]));
  return c.gameIds.map((id) => byId.get(id)).filter((g): g is Game => !!g);
}

export const SORT_LABELS: Record<SortKey, string> = {
  alpha: "Alphabetical (A–Z)",
  alphaDesc: "Alphabetical (Z–A)",
  recent: "Recently played",
  mostPlayed: "Most played",
  leastPlayed: "Least played",
  added: "Date added",
  platform: "Platform",
  release: "Release date",
  size: "Install size",
};
