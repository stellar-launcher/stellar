// Stellar's right click menus, chosen by what's clicked: data-ctx (and data-ctx-id), text fields, or the app itself.
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Settings, Copy, ExternalLink, Pencil, Trash2, Layers, EyeOff, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, ChevronLeft, ChevronRight } from "@/components/icons";
import { useContextMenus } from "@/components/ui/ContextMenu";
import type { MenuEntry } from "@/components/ui/Menu";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { useGameMenu, type GameDialog } from "@/components/game/gameMenu";
import { ArtworkDialog, EditDialog, LaunchDialog, SessionDialog } from "@/pages/GameDetail";
import { CollectionDialog } from "@/pages/Collections";
import { useCollections, useGames, useRunning, qk } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { NAV } from "@/app/nav";

type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const TEXT_INPUTS = /^(text|search|email|url|tel|password|number|)$/;

/** The text field under the pointer, if any. */
function editableOf(t: Element): Editable | null {
  const el = t.closest("input, textarea, [contenteditable]") as Editable | null;
  if (!el) return null;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.test(el.type) ? el : null;
  if (el instanceof HTMLTextAreaElement) return el;
  return el.isContentEditable ? el : null;
}

/** Cut, Copy, Paste and Select all, working on the field as it is: its focus and selection stay. */
function editEntries(el: Editable): MenuEntry[] {
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
  const locked = field ? field.readOnly || field.disabled : !el.isContentEditable;
  const secret = el instanceof HTMLInputElement && el.type === "password";
  let selected: boolean;
  if (field) {
    let start: number | null = null;
    let end: number | null = null;
    try {
      start = field.selectionStart;
      end = field.selectionEnd;
    } catch {
      /* number fields have no selection */
    }
    selected = start == null ? !!field.value : start !== end;
  } else selected = !!window.getSelection()?.toString();
  const empty = field ? !field.value : !el.textContent;
  const focus = () => {
    if (document.activeElement !== el) el.focus({ preventScroll: true });
  };
  return [
    { label: "Cut", disabled: locked || secret || !selected, onSelect: () => (focus(), document.execCommand("cut")) },
    { label: "Copy", disabled: secret || !selected, onSelect: () => (focus(), document.execCommand("copy")) },
    {
      label: "Paste",
      disabled: locked,
      onSelect: () => {
        focus();
        navigator.clipboard.readText().then(
          (text) => {
            if (!text) return;
            focus();
            // insertText keeps undo working and tells React the value changed.
            document.execCommand("insertText", false, text);
          },
          () => {},
        );
      },
    },
    "separator",
    {
      label: "Select all",
      disabled: empty,
      onSelect: () => {
        focus();
        if (field) field.select();
        else document.execCommand("selectAll");
      },
    },
  ];
}

export function ContextMenus() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const games = useGames().data;
  const running = useRunning().data;
  const collections = useCollections().data;
  const settings = useSettings((st) => st.s);
  const set = useSettings((st) => st.set);
  const gm = useGameMenu();

  // Windows a menu row opens. Kept after closing so they can fade out.
  const [gameDlg, setGameDlg] = useState<{ kind: GameDialog; id: number; open: boolean; n: number } | null>(null);
  const [collDlg, setCollDlg] = useState<{ kind: "edit" | "delete"; id: number; open: boolean; n: number } | null>(null);
  const dlgGame = gameDlg && games?.find((g) => g.id === gameDlg.id);
  const dlgColl = collDlg && collections?.find((c) => c.id === collDlg.id);
  const closeGame = () => setGameDlg((d) => d && { ...d, open: false });
  const closeColl = () => setCollDlg((d) => d && { ...d, open: false });

  const rescan = () =>
    api.startScan().then(
      () => toast({ title: "Scanning for games" }),
      (e) => toast({ title: (e as Error).message, tone: "warn" }),
    );

  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast({ title: `${what} copied`, tone: "ok" }),
      () => toast({ title: "Couldn't copy that", tone: "warn" }),
    );

  useContextMenus((target) => {
    const field = editableOf(target);
    if (field) return { items: editEntries(field), label: "Edit", keepFocus: true };

    const tagged = target.closest<HTMLElement>("[data-ctx]");
    const kind = tagged?.dataset.ctx;
    const id = tagged?.dataset.ctxId ?? "";

    if (kind === "game") {
      const game = games?.find((g) => g.id === Number(id));
      if (game) {
        const ls = useUi.getState().launch[game.id];
        const busy = !!ls && (ls.state === "preparing" || ls.state === "launching");
        const open = (d: GameDialog) => setGameDlg((p) => ({ kind: d, id: game.id, open: true, n: (p?.n ?? 0) + 1 }));
        return { items: gm.contextEntries(game, { running: !!running?.includes(game.id), busy }, open), label: game.title };
      }
    }

    if (kind === "collection") {
      const c = collections?.find((x) => String(x.id) === id);
      if (c) {
        const open = (k: "edit" | "delete") => setCollDlg((p) => ({ kind: k, id: c.id, open: true, n: (p?.n ?? 0) + 1 }));
        return {
          label: c.name,
          items: [
            { label: "Open", icon: <Layers size={14} />, onSelect: () => nav(`/collections/${c.id}`) },
            "separator",
            { label: c.isSmart ? "Edit rules" : "Rename", icon: <Pencil size={14} />, onSelect: () => open("edit") },
            { label: "Delete collection", icon: <Trash2 size={14} />, danger: true, onSelect: () => open("delete") },
          ],
        };
      }
    }

    if (kind === "nav" && NAV[id]) {
      const n = NAV[id];
      return {
        label: n.label,
        items: [
          { label: "Open", icon: <n.icon size={14} />, onSelect: () => nav(n.path) },
          "separator",
          id !== "library" && { label: "Hide from the sidebar", icon: <EyeOff size={14} />, onSelect: () => set("navHidden", [...settings.navHidden, id]) },
          "separator",
          { label: "Customise the sidebar", icon: <SlidersHorizontal size={14} />, onSelect: () => nav("/settings/appearance") },
        ],
      };
    }

    if (kind === "sidebar") {
      const collapsed = settings.sidebarCollapsed || settings.cinematic;
      return {
        label: "Sidebar",
        items: [
          !settings.cinematic && {
            label: collapsed ? "Expand the sidebar" : "Collapse the sidebar",
            icon: collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />,
            onSelect: () => set("sidebarCollapsed", !collapsed),
          },
          { label: "Customise the sidebar", icon: <SlidersHorizontal size={14} />, onSelect: () => nav("/settings/appearance") },
        ],
      };
    }

    // Links out of the app: a real link, or a button that opens one (data-ctx="link").
    const url = kind === "link" ? tagged?.dataset.ctxUrl : target.closest<HTMLAnchorElement>("a[href^='http']")?.href;
    if (url) {
      return {
        label: "Link",
        items: [
          { label: "Open link", icon: <ExternalLink size={14} />, onSelect: () => void api.openExternal(url).catch(() => window.open(url, "_blank")) },
          { label: "Copy link", icon: <Copy size={14} />, onSelect: () => copy(url, "Link") },
          tagged?.classList.contains("sidebar__discord") && "separator",
          tagged?.classList.contains("sidebar__discord") && { label: "Hide from the sidebar", icon: <EyeOff size={14} />, onSelect: () => set("navHidden", [...settings.navHidden, "discord"]) },
        ],
      };
    }

    // Anywhere else: copy what's selected, find your way, look for games, settings.
    const selected = window.getSelection()?.toString().trim() ?? "";
    return {
      label: "Stellar",
      items: [
        !!selected && { label: "Copy", icon: <Copy size={14} />, onSelect: () => copy(selected, "Text") },
        !!selected && "separator",
        { label: "Back", icon: <ChevronLeft size={14} />, disabled: window.history.state?.idx === 0, onSelect: () => nav(-1) },
        { label: "Forward", icon: <ChevronRight size={14} />, onSelect: () => nav(1) },
        "separator",
        isDesktop && { label: "Scan for games", icon: <RefreshCw size={14} />, disabled: !!useUi.getState().scan?.running, onSelect: rescan },
        !pathname.startsWith("/settings") && { label: "Settings", icon: <Settings size={14} />, onSelect: () => nav("/settings") },
      ],
    };
  });

  return (
    <>
      {gameDlg && dlgGame && gameDlg.kind === "edit" && <EditDialog key={gameDlg.n} game={dlgGame} open={gameDlg.open} onClose={closeGame} />}
      {gameDlg && dlgGame && gameDlg.kind === "art" && <ArtworkDialog key={gameDlg.n} game={dlgGame} open={gameDlg.open} onClose={closeGame} />}
      {gameDlg && dlgGame && gameDlg.kind === "launch" && <LaunchDialog key={gameDlg.n} game={dlgGame} open={gameDlg.open} onClose={closeGame} />}
      {gameDlg && dlgGame && gameDlg.kind === "session" && <SessionDialog key={gameDlg.n} game={dlgGame} open={gameDlg.open} onClose={closeGame} />}
      {gameDlg && dlgGame && gameDlg.kind === "remove" && (
        <ConfirmDialog
          open={gameDlg.open}
          title={`Remove ${dlgGame.title} from Stellar?`}
          description="Its playtime and collections go too but no files on your PC are touched"
          confirmLabel="Remove"
          danger
          onCancel={closeGame}
          onConfirm={() => {
            closeGame();
            const id = dlgGame.id;
            api.removeGame(id).then(
              () => {
                qc.invalidateQueries({ queryKey: qk.games });
                if (pathname === `/game/${id}`) nav("/library");
              },
              (e) => toast({ title: (e as Error).message, tone: "danger" }),
            );
          }}
        />
      )}
      {collDlg && dlgColl && collDlg.kind === "edit" && <CollectionDialog key={collDlg.n} open={collDlg.open} collection={dlgColl} smart={dlgColl.isSmart} onClose={closeColl} />}
      {collDlg && dlgColl && collDlg.kind === "delete" && (
        <ConfirmDialog
          open={collDlg.open}
          title={`Delete “${dlgColl.name}”?`}
          description="Its games stay in your library"
          confirmLabel="Delete"
          danger
          onCancel={closeColl}
          onConfirm={() => {
            const id = dlgColl.id;
            api.deleteCollection(id).then(
              () => {
                closeColl();
                if (pathname.startsWith(`/collections/${id}`)) nav("/collections", { replace: true });
                void qc.invalidateQueries({ queryKey: qk.collections });
              },
              (e) => toast({ title: (e as Error).message, tone: "danger" }),
            );
          }}
        />
      )}
    </>
  );
}
