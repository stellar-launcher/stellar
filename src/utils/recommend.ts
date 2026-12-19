// Works out which Steam tags describe the games you love on this PC; only tag names go to Steam search.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, isDesktop } from "@/services/api";
import { useVisibleGames } from "@/hooks/useData";
import { useSettings } from "@/stores/settings";
import { isBackgroundApp } from "@/utils/library";
import type { Game } from "@/types";

/** Store genres (Steam and Microsoft Store naming) mapped to Steam tag names. */
const GENRE_TO_TAGS: Record<string, string[]> = {
  action: ["Action"],
  adventure: ["Adventure"],
  "action & adventure": ["Action", "Adventure"],
  racing: ["Racing"],
  "racing & flying": ["Racing"],
  sports: ["Sports"],
  simulation: ["Simulation"],
  strategy: ["Strategy"],
  rpg: ["RPG"],
  "role playing": ["RPG"],
  "role-playing": ["RPG"],
  shooter: ["Shooter"],
  "multi-player online battle arena": ["MOBA"],
  moba: ["MOBA"],
  puzzle: ["Puzzle"],
  "puzzle & trivia": ["Puzzle"],
  platformer: ["Platformer"],
  fighting: ["Fighting"],
  music: ["Music"],
  "family & kids": ["Family Friendly"],
  "massively multiplayer": ["Massively Multiplayer"],
  "card & board": ["Card Game"],
  casual: ["Casual"],
  "free to play": ["Free to Play"],
};
/** Broad tags count for less, so the specific ones ("Racing", "Shooter") lead. */
const BROAD = new Set(["Action", "Adventure", "Casual", "Free to Play", "Simulation", "Massively Multiplayer"]);

function weight(g: Game) {
  const minutes = (g.trackedPlaytimeSec ?? 0) / 60 + (g.importedPlaytimeMin ?? 0);
  const recent = g.lastPlayedAt && Date.now() - g.lastPlayedAt < 30 * 86_400_000 ? 2 : 0;
  return Math.log2(1 + minutes) + (g.favorite ? 3 : 0) + recent + (g.installed ? 0.5 : 0);
}

export function favouriteTags(games: Game[]): { tags: string[]; basis: Game[] } {
  const scored = games.filter((g) => !g.hidden && !isBackgroundApp(g)).map((g) => ({ g, w: weight(g) })).filter((x) => x.w > 0.5);
  const tagScore = new Map<string, number>();
  const tagGames = new Map<string, { g: Game; w: number }[]>();
  for (const { g, w } of scored) {
    const tags = new Set((g.genres ?? []).flatMap((genre) => GENRE_TO_TAGS[genre.toLowerCase().trim()] ?? []));
    for (const t of tags) {
      tagScore.set(t, (tagScore.get(t) ?? 0) + w * (BROAD.has(t) ? 0.55 : 1));
      tagGames.set(t, [...(tagGames.get(t) ?? []), { g, w }]);
    }
  }
  const tags = [...tagScore.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);
  const basis = [...new Map(tags.flatMap((t) => tagGames.get(t) ?? []).sort((a, b) => b.w - a.w).map((x) => [x.g.id, x.g])).values()].slice(0, 3);
  return { tags, basis };
}

/** Steam games that share your favourite tags, owned games left out. */
export function useForYou() {
  const { all } = useVisibleGames();
  const storeEnabled = useSettings((s) => s.s.storeEnabled);
  const on = useSettings((s) => s.s.recommendations);
  const marks = useSettings((s) => s.s.appMarks);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fav = useMemo(() => favouriteTags(all), [all, marks]);
  const enabled = isDesktop && storeEnabled && on && fav.tags.length > 0;
  const q = useQuery({
    queryKey: ["store", "for-you", fav.tags.join("|")],
    queryFn: () => api.storeForYou(fav.tags),
    enabled,
    staleTime: 6 * 60 * 60_000,
  });
  return { ...fav, q, enabled };
}

/** "Because you play Fortnite and Forza Horizon 5". */
export function becauseText(basis: Game[]) {
  const names = basis.map((g) => g.title);
  if (!names.length) return "";
  if (names.length === 1) return `Because you play ${names[0]}`;
  return `Because you play ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
