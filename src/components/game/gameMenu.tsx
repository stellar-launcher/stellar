// What you can do with a game, as menu rows shared by its page, buttons and right click menus.
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Play,
  Stop,
  Download,
  Gamepad2,
  Heart,
  FolderPlus,
  FolderOpen,
  ExternalLink,
  Eye,
  EyeOff,
  Plus,
  Clock,
  Settings2,
  Pencil,
  ImagePlus,
  Trash2,
  Split,
  Timer,
  Update,
} from "@/components/icons";
import { installAsked, useCollections, useLaunch, useStopGame, useUpdateGame, qk } from "@/hooks/useData";
import { api } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { PLATFORMS } from "@/utils/platforms";
import { isBackgroundApp } from "@/utils/library";
import type { MenuEntry, MenuItem } from "@/components/ui/Menu";
import type { Game } from "@/types";

/** Windows a game's menu can open. Their owner (the game page, or ContextMenus) draws them. */
export type GameDialog = "edit" | "art" | "launch" | "session" | "remove";

export function useGameMenu() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const update = useUpdateGame();
  const launch = useLaunch();
  const stop = useStopGame();
  const appMarks = useSettings((st) => st.s.appMarks);
  const setSetting = useSettings((st) => st.set);
  const collections = useCollections().data ?? [];

  const run = (p: Promise<unknown>, ok?: string) =>
    p.then(
      () => ok && toast({ title: ok, tone: "ok" }),
      (e) => toast({ title: (e as Error).message, tone: "danger" }),
    );

  const install = (game: Game) =>
    run(
      api.installGame(game.id).then((how) => {
        installAsked.at = Date.now();
        if (how === "started") nav("/downloads");
        else if (how === "launcher")
          toast({ title: `Installing with ${PLATFORMS[game.source].client}`, body: `Confirm the install in ${PLATFORMS[game.source].client} and it shows up here when it's done` });
      }),
    );
  const updateNow = (game: Game) => run(api.openLauncherDownloads(game.source));

  const favourite = (game: Game): MenuItem => ({
    label: game.favorite ? "Remove from favourites" : "Add to favourites",
    icon: <Heart size={14} fill={game.favorite ? "currentColor" : "none"} />,
    onSelect: () => update.mutate({ id: game.id, patch: { favorite: !game.favorite } }),
  });

  /** The collections you made yourself, ticked where the game is in one, and a new one. */
  const collectionEntries = (game: Game): MenuEntry[] => {
    const manual = collections.filter((c) => !c.isSmart);
    const fresh: MenuItem = { label: manual.length ? "New collection" : "Create a collection", icon: <Plus size={14} />, onSelect: () => nav("/collections?new=1") };
    return [
      ...manual.map((c): MenuItem => {
        const inIt = game.collections.includes(c.id);
        return {
          label: c.name,
          checked: inIt,
          onSelect: () =>
            api.toggleCollectionGame(c.id, game.id, !inIt).then(
              () => {
                qc.invalidateQueries({ queryKey: qk.collections });
                qc.invalidateQueries({ queryKey: qk.games });
              },
              (e) => toast({ title: (e as Error).message, tone: "danger" }),
            ),
        };
      }),
      "separator",
      fresh,
    ];
  };

  /** The game's folder, its launcher and its store page. */
  const openEntries = (game: Game): MenuEntry[] => [
    game.installed && { label: "Open install folder", icon: <FolderOpen size={14} />, disabled: !game.installPath, onSelect: () => run(api.openInstallFolder(game.id)) },
    game.source !== "standalone" && { label: `Open ${PLATFORMS[game.source].client}`, icon: <ExternalLink size={14} />, onSelect: () => run(api.openPlatformClient(game.source)) },
    !!game.storeUrl && { label: "View store page", icon: <ExternalLink size={14} />, onSelect: () => run(api.openStorePage(game.id)) },
  ];

  const hide = (game: Game): MenuItem => ({
    label: game.hidden ? "Unhide game" : "Hide game",
    icon: game.hidden ? <Eye size={14} /> : <EyeOff size={14} />,
    onSelect: () => {
      update.mutate({ id: game.id, patch: { hidden: !game.hidden } });
      toast({ title: game.hidden ? `${game.title} is visible again` : `${game.title} hidden`, body: game.hidden ? undefined : "Find it under Hidden games", tone: "ok" });
    },
  });

  /** Playtime tracking, game or app, hiding, a merged entry and removing. */
  const manageEntries = (game: Game, open: (d: GameDialog) => void): MenuEntry[] => [
    {
      label: game.excludeTracking ? "Track playtime for this game" : "Don't track playtime for this game",
      icon: <Clock size={14} />,
      onSelect: () => update.mutate({ id: game.id, patch: { excludeTracking: !game.excludeTracking } }),
    },
    {
      label: isBackgroundApp(game) ? "Treat as a game" : "Treat as an app (not a game)",
      icon: <Settings2 size={14} />,
      onSelect: () => {
        const nowApp = !isBackgroundApp(game);
        setSetting("appMarks", { ...appMarks, [String(game.id)]: nowApp });
        toast({
          title: nowApp ? `${game.title} is treated as an app` : `${game.title} is treated as a game`,
          body: nowApp ? "It stays out of recently played, banners and Stats" : undefined,
          tone: "ok",
        });
      },
    },
    hide(game),
    !!game.mergedInto && { label: "Show as a separate entry", icon: <Split size={14} />, onSelect: () => run(api.unmergeGame(game.id), "Entry separated") },
    (game.source === "standalone" || !game.installed) && { label: "Remove from library", icon: <Trash2 size={14} />, danger: true, onSelect: () => open("remove") },
  ];

  /** Edits made in a window on the game's page. */
  const editEntries = (open: (d: GameDialog) => void): MenuEntry[] => [
    { label: "Edit game details", icon: <Pencil size={14} />, onSelect: () => open("edit") },
    { label: "Change artwork", icon: <ImagePlus size={14} />, onSelect: () => open("art") },
    { label: "Launch options", icon: <Settings2 size={14} />, onSelect: () => open("launch") },
    { label: "Add a play session", icon: <Timer size={14} />, onSelect: () => open("session") },
  ];

  /** The right click menu of a game anywhere in the app. */
  const contextEntries = (game: Game, state: { running: boolean; busy: boolean }, open: (d: GameDialog) => void): MenuEntry[] => {
    const needsUpdate = game.installed && game.updateState === "updateRequired" && !state.running;
    return [
      state.running && { label: "Close game", icon: <Stop size={14} />, onSelect: () => void stop(game) },
      game.installed && !state.running && !needsUpdate && { label: state.busy ? "Launching" : "Play", icon: <Play size={14} fill="currentColor" />, disabled: state.busy, onSelect: () => launch(game) },
      needsUpdate && { label: "Update", icon: <Update size={14} />, onSelect: () => updateNow(game) },
      !game.installed && { label: "Install", icon: <Download size={14} />, onSelect: () => install(game) },
      { label: "View game", icon: <Gamepad2 size={14} />, onSelect: () => nav(`/game/${game.id}`) },
      "separator",
      favourite(game),
      { label: "Add to collection", icon: <FolderPlus size={14} />, submenu: collectionEntries(game) },
      { label: "Manage", icon: <Settings2 size={14} />, submenu: [...editEntries(open), "separator", ...manageEntries(game, open).slice(0, 2)] },
      "separator",
      ...openEntries(game),
      "separator",
      ...manageEntries(game, open).slice(2),
    ];
  };

  return { run, install, updateNow, favourite, collectionEntries, openEntries, manageEntries, editEntries, contextEntries };
}
