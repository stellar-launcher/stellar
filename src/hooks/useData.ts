import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isDesktop } from "@/services/api";
import type { Game, GamePatch } from "@/types";
import { useUi } from "@/stores/ui";
import { useSetting, ALL_PLATFORMS } from "@/stores/settings";

export const qk = {
  games: ["games"] as const,
  collections: ["collections"] as const,
  activity: (gameId?: number) => ["activity", gameId ?? "all"] as const,
  notifications: ["notifications"] as const,
  sessions: (gameId?: number) => ["sessions", gameId ?? "all"] as const,
  analytics: (since: number | null) => ["analytics", since] as const,
  running: ["running"] as const,
  downloads: ["downloads"] as const,
  platforms: ["platforms"] as const,
  duplicates: ["duplicates"] as const,
  wishlist: ["wishlist"] as const,
  appInfo: ["appInfo"] as const,
};

export function useGames() {
  return useQuery({ queryKey: qk.games, queryFn: api.listGames, enabled: isDesktop, staleTime: 30_000 });
}

/** Games for normal library views: not hidden, not merged, and not from a launcher switched off in Settings. */
export function useVisibleGames() {
  const q = useGames();
  const enabled = useSetting("enabledPlatforms");
  const all = q.data ?? [];
  const on = (g: Game) => !(ALL_PLATFORMS as string[]).includes(g.source) || enabled.includes(g.source);
  return { ...q, all, games: all.filter((g) => !g.hidden && g.mergedInto == null && on(g)) };
}

export function useGame(id: number) {
  const q = useGames();
  return { ...q, game: q.data?.find((g) => g.id === id) };
}

export function useCollections() {
  return useQuery({ queryKey: qk.collections, queryFn: api.listCollections, enabled: isDesktop });
}

export function useRunning() {
  return useQuery({ queryKey: qk.running, queryFn: api.runningGames, enabled: isDesktop, refetchInterval: 5000 });
}

export function useActivity(limit = 30, gameId?: number) {
  return useQuery({ queryKey: [...qk.activity(gameId), limit], queryFn: () => api.listActivity(limit, gameId), enabled: isDesktop, placeholderData: keepPreviousData });
}

export function useNotifications() {
  return useQuery({ queryKey: qk.notifications, queryFn: api.listNotifications, enabled: isDesktop });
}

export function useUpdateGame() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: GamePatch }) => api.updateGame(id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: qk.games });
      const prev = qc.getQueryData<Game[]>(qk.games);
      qc.setQueryData<Game[]>(qk.games, (old) => old?.map((g) => (g.id === id ? { ...g, ...patch } : g)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.games, ctx.prev);
      toast({ title: "Couldn't save changes", body: (e as Error).message, tone: "danger" });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.games });
      qc.invalidateQueries({ queryKey: ["activity"] });
    },
  });
}

/** When an install was last handed to a launcher, so Downloads looks more often until it shows up. */
export const installAsked = { at: 0 };

export function useLaunch() {
  const toast = useUi((s) => s.toast);
  const setLaunch = useUi((s) => s.setLaunch);
  return (game: Game) => {
    // A copy merged into another game starts as that game.
    const id = game.mergedInto ?? game.id;
    setLaunch(id, "preparing", null);
    api.launchGame(game.id).catch((e) => {
      setLaunch(id, "failed", (e as Error).message);
      toast({ title: `Couldn't launch ${game.title}`, body: (e as Error).message, tone: "danger" });
    });
  };
}

/** Closes a running game the way its own X does; one that stays open can then be forced. */
export function useStopGame() {
  const qc = useQueryClient();
  const stop = async (game: Game, force = false) => {
    const { toast, closing, setClosing } = useUi.getState();
    if (closing.includes(game.id)) return;
    setClosing(game.id, true);
    try {
      if (await api.stopGame(game.id, force)) await qc.invalidateQueries({ queryKey: qk.running });
      else
        toast({
          title: `${game.title} is still open`,
          body: "It may be asking you to save and anything unsaved is lost if you force it",
          tone: "warn",
          action: { label: "Force close", run: () => void stop(game, true) },
        });
    } catch (e) {
      toast({ title: `Couldn't close ${game.title}`, body: (e as Error).message, tone: "danger" });
    } finally {
      setClosing(game.id, false);
    }
  };
  return stop;
}
