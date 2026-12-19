import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { installMorph } from "@/utils/morph";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { TitleBar } from "./TitleBar";
import { Sidebar } from "./Sidebar";
import { NotificationDrawer } from "./NotificationDrawer";
import { GtaLogWindow } from "@/components/gta/Projects";
import { HelpDialog } from "@/components/gta/Extras";
import { Toasts } from "@/components/ui/Toasts";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { TooltipLayer } from "@/components/ui/Tooltip";
import { ContextMenuHost } from "@/components/ui/ContextMenu";
import { ContextMenus } from "@/components/ContextMenus";
import { Onboarding } from "@/components/Onboarding";
import { AppUpdateDialog } from "@/components/AppUpdateDialog";
import { useAppUpdate } from "@/stores/appUpdate";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { api, events, isDesktop, on } from "@/services/api";
import { qk } from "@/hooks/useData";
import { applyAppearance } from "@/utils/appearance";
import type { LaunchEvent, ScanProgress } from "@/types";
import { NAV } from "@/app/nav";
import { useGamepadNav } from "@/hooks/useGamepadNav";

function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const fn = () => setMatch(m.matches);
    m.addEventListener("change", fn);
    return () => m.removeEventListener("change", fn);
  }, [query]);
  return match;
}

/** Keeps the look and accessibility settings on the document as they or Windows change. */
function useAppearance() {
  const s = useSettings((st) => st.s);
  const prefersDark = useMedia("(prefers-color-scheme: dark)");
  const prefersReduced = useMedia("(prefers-reduced-motion: reduce)");
  useLayoutEffect(() => applyAppearance(s), [s, prefersDark, prefersReduced]);
}

function useBackendEvents(onExitRequested: () => void) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const setScan = useUi((s) => s.setScan);
  const setLaunch = useUi((s) => s.setLaunch);
  const toast = useUi((s) => s.toast);
  useEffect(() => {
    if (!isDesktop) return;
    api.scanProgress().then(setScan).catch(() => {});
    const subs = [
      on<ScanProgress>(events.scanProgress, (p) => {
        setScan(p);
        if (!p.running) qc.invalidateQueries({ queryKey: qk.platforms });
      }),
      on(events.libraryChanged, () => {
        qc.invalidateQueries({ queryKey: qk.games });
        qc.invalidateQueries({ queryKey: qk.collections });
        qc.invalidateQueries({ queryKey: ["activity"] });
        qc.invalidateQueries({ queryKey: ["analytics"] });
        qc.invalidateQueries({ queryKey: qk.duplicates });
        qc.invalidateQueries({ queryKey: qk.downloads });
      }),
      on<LaunchEvent>(events.launch, (e) => {
        setLaunch(e.gameId, e.state, e.message);
        if (e.state === "running" || e.state === "closed") {
          qc.invalidateQueries({ queryKey: qk.running });
          qc.invalidateQueries({ queryKey: qk.games });
          qc.invalidateQueries({ queryKey: ["activity"] });
          qc.invalidateQueries({ queryKey: ["sessions"] });
          qc.invalidateQueries({ queryKey: ["analytics"] });
        }
        if (e.state === "closed" && e.message) toast({ title: "Session not tracked", body: e.message, tone: "warn" });
      }),
      on(events.notification, () => qc.invalidateQueries({ queryKey: qk.notifications })),
      on<string>(events.navigate, (route) => nav(route)),
      on(events.exitRequested, onExitRequested),
    ];
    // What the tray asked for while the window was still opening.
    void Promise.all(subs)
      .then(api.pageReady)
      .then((ask) => (ask === "exit" ? onExitRequested() : ask && nav(ask)))
      .catch(() => {});
    return () => {
      subs.forEach((p) => p.then((un) => un()));
    };
  }, [qc, nav, setScan, setLaunch, toast, onExitRequested]);
}

function useShortcuts() {
  const enabled = useSettings((s) => s.s.keyboardShortcuts);
  const navOrder = useSettings((s) => s.s.navOrder);
  const navHidden = useSettings((s) => s.s.navHidden);
  const nav = useNavigate();
  const focusSearch = useUi((s) => s.focusSearch);
  const toast = useUi((s) => s.toast);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
      if (e.ctrlKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        focusSearch();
      } else if (e.ctrlKey && e.key === ",") {
        e.preventDefault();
        nav("/settings");
      } else if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        const visible = navOrder.filter((id) => NAV[id] && !navHidden.includes(id));
        const target = visible[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          nav(NAV[target].path);
        }
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        nav(-1);
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        nav(1);
      } else if (e.key === "F5" && !typing) {
        e.preventDefault();
        api.startScan().then(
          () => toast({ title: "Scanning for games…" }),
          (err) => toast({ title: (err as Error).message, tone: "warn" }),
        );
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        focusSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, nav, focusSearch, navOrder, navHidden, toast]);
}

/** Whether this run had its check at start: only that one may install by itself, never one mid game. */
let startCheckDone = false;
/** The newest version the player was told about, so each is announced once. */
let announced: string | null = null;

function useAppUpdateCheck() {
  const checks = useSettings((st) => st.s.updateChecks && st.s.onboardingDone);
  const channel = useSettings((st) => st.s.updateChannel);
  const check = useAppUpdate((st) => st.check);
  const install = useAppUpdate((st) => st.install);
  useEffect(() => {
    if (!isDesktop || !checks) return;
    let t = 0;
    const run = async () => {
      const atStart = !startCheckDone;
      startCheckDone = true;
      const info = await check(channel, true);
      // Without an answer (no internet yet) it asks again soon.
      t = window.setTimeout(run, useAppUpdate.getState().answered ? 4 * 60 * 60_000 : 10 * 60_000);
      if (!info || announced === info.version) return;
      announced = info.version;
      if (atStart && useSettings.getState().s.autoInstallUpdates) return install(true);
      await api.pushNotification("appUpdates", `Stellar ${info.version} is available`, "Click the yellow mark on the left to update", "/settings/updates").catch(() => {});
    };
    t = window.setTimeout(run, 3000);
    return () => window.clearTimeout(t);
  }, [checks, channel, check, install]);
}

export function AppShell({ children }: { children: ReactNode }) {
  // Buttons and boxes marked data-morph glide to a new size instead of snapping (utils/morph).
  useEffect(() => installMorph(), []);
  const [exitOpen, setExitOpen] = useState(false);
  const askToQuit = useCallback(() => setExitOpen(true), []);
  useAppearance();
  useBackendEvents(askToQuit);
  useShortcuts();
  useGamepadNav(useSettings((st) => st.s.controllerNav));
  useAppUpdateCheck();

  return (
    <div className="app">
      <a href="#main" className="skip-link" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        Skip to content
      </a>
      <TitleBar />
      <Sidebar />
      <main
        id="main"
        className="main"
        tabIndex={-1}
      >
        {children}
      </main>
      <NotificationDrawer />
      <GtaLogWindow />
      <HelpDialog />
      <AppUpdateDialog />
      <Toasts />
      <Onboarding />
      <ContextMenus />
      <ContextMenuHost />
      <TooltipLayer />
      <ConfirmDialog
        open={exitOpen}
        title="Quit Stellar?"
        description="Playtime tracking stops while Stellar is closed"
        confirmLabel="Quit"
        onCancel={() => setExitOpen(false)}
        onConfirm={() => api.quitApp()}
      />
    </div>
  );
}
