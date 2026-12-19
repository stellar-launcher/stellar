import type { Game } from "@/types";

let id = 1;
export function game(p: Partial<Game> = {}): Game {
  const n = id++;
  const title = p.title ?? `Game ${n}`;
  return {
    id: n,
    source: "steam",
    sourceId: String(n),
    title,
    sortTitle: title.toLowerCase(),
    developer: null,
    publisher: null,
    releaseDate: null,
    genres: [],
    description: null,
    installPath: null,
    installSize: null,
    installed: true,
    launchUri: null,
    exePath: null,
    workingDir: null,
    launchArgs: null,
    ownExe: null,
    ownDir: null,
    ownArgs: null,
    storeUrl: null,
    coverUrl: null,
    heroUrl: null,
    logoUrl: null,
    favorite: false,
    hidden: false,
    excludeTracking: false,
    addedAt: 0,
    lastPlayedAt: null,
    importedPlaytimeMin: null,
    trackedPlaytimeSec: 0,
    trackedSessions: 0,
    updateState: null,
    trailerUrl: null,
    trailerPoster: null,
    pegiRating: null,
    pegiDescriptors: [],
    mergedInto: null,
    collections: [],
    ...p,
  };
}
