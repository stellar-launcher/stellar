import { describe, expect, it } from "vitest";
import { collectionGames, evaluateSmart, filterGames, searchGames, sortGames } from "@/utils/library";
import { DEFAULT_FILTERS } from "@/stores/settings";
import type { Collection } from "@/types";
import { game } from "./fixtures";

const NOW = Date.UTC(2026, 0, 31);
const DAY = 86_400_000;

describe("searchGames", () => {
  const games = [
    game({ title: "Hollow Depths", developer: "Cave Co", genres: ["Metroidvania"] }),
    game({ title: "Star Freight", source: "epic", genres: ["Simulation"], collections: [7] }),
  ];
  it("matches title, developer, genre and platform", () => {
    expect(searchGames(games, "hollow").map((g) => g.title)).toEqual(["Hollow Depths"]);
    expect(searchGames(games, "cave co")).toHaveLength(1);
    expect(searchGames(games, "simulation")).toHaveLength(1);
    expect(searchGames(games, "epic")).toHaveLength(1);
  });
  it("requires every term to match", () => {
    expect(searchGames(games, "star hollow")).toHaveLength(0);
  });
  it("matches collection names", () => {
    const cols: Collection[] = [{ id: 7, name: "Backlog", description: null, isSmart: false, rules: null, createdAt: 0, gameIds: [] }];
    expect(searchGames(games, "backlog", cols).map((g) => g.title)).toEqual(["Star Freight"]);
  });
  it("returns everything for an empty query", () => {
    expect(searchGames(games, "  ")).toHaveLength(2);
  });
});

describe("filterGames", () => {
  const a = game({ installed: true, favorite: true, lastPlayedAt: NOW - DAY });
  const b = game({ installed: false, source: "gog" });
  const c = game({ installed: true, importedPlaytimeMin: 30 });
  it("filters by install status, platform and favourites", () => {
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, status: "installed" }, NOW)).toEqual([a, c]);
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, status: "notInstalled" }, NOW)).toEqual([b]);
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, platforms: ["gog"] }, NOW)).toEqual([b]);
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, favoritesOnly: true }, NOW)).toEqual([a]);
  });
  it("treats imported playtime as played", () => {
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, played: "never" }, NOW)).toEqual([b]);
    expect(filterGames([a, b, c], { ...DEFAULT_FILTERS, played: "recent" }, NOW)).toEqual([a]);
  });
});

describe("sortGames", () => {
  const x = game({ title: "Game 10", trackedPlaytimeSec: 100 });
  const y = game({ title: "Game 2", importedPlaytimeMin: 60 });
  it("sorts titles naturally", () => {
    expect(sortGames([x, y], "alpha").map((g) => g.title)).toEqual(["Game 2", "Game 10"]);
  });
  it("respects the imported-playtime preference", () => {
    expect(sortGames([x, y], "mostPlayed", true)[0]).toBe(y);
    expect(sortGames([x, y], "mostPlayed", false)[0]).toBe(x);
  });
  it("does not mutate its input", () => {
    const arr = [x, y];
    sortGames(arr, "alphaDesc");
    expect(arr).toEqual([x, y]);
  });
});

describe("smart collections", () => {
  const short = game({ installed: true, trackedPlaytimeSec: 2 * 3600 });
  const long = game({ installed: true, importedPlaytimeMin: 600 });
  const off = game({ installed: false, source: "epic", genres: ["RPG"] });
  it("matches all conditions", () => {
    const r = evaluateSmart([short, long, off], { match: "all", conditions: [{ field: "installed", value: true }, { field: "playtimeHoursLessThan", value: 5 }] }, NOW);
    expect(r).toEqual([short]);
  });
  it("matches any condition", () => {
    const r = evaluateSmart([short, long, off], { match: "any", conditions: [{ field: "platform", value: "epic" }, { field: "playtimeHoursMoreThan", value: 9 }] }, NOW);
    expect(r).toEqual([long, off]);
  });
  it("genre matching is case-insensitive", () => {
    expect(evaluateSmart([off], { match: "all", conditions: [{ field: "genre", value: "rpg" }] }, NOW)).toEqual([off]);
  });
  it("never matches with no conditions", () => {
    expect(evaluateSmart([short], { match: "all", conditions: [] }, NOW)).toEqual([]);
  });
  it("excludes hidden and merged games and keeps manual order", () => {
    const h = game({ hidden: true });
    const m = game({ mergedInto: short.id });
    const col: Collection = { id: 1, name: "c", description: null, isSmart: false, rules: null, createdAt: 0, gameIds: [long.id, h.id, short.id, m.id] };
    expect(collectionGames(col, [short, long, h, m])).toEqual([long, short]);
  });
});

it("release dates sort by when they are, not by their letters", () => {
  const g = ["10 Dec, 2020", "9 May, 2011", "Q4 2025", "Coming soon", null].map((releaseDate, i) => game({ title: `G${i}`, releaseDate }));
  expect(sortGames(g, "release").map((x) => x.releaseDate)).toEqual(["Q4 2025", "10 Dec, 2020", "9 May, 2011", "Coming soon", null]);
});
