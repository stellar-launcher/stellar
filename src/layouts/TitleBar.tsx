import { useEffect, useRef, useState } from "react";
import { RecentSwitcher } from "./RecentSwitcher";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronLeft, ChevronRight, Minus, WindowMaximise, WindowRestore, X } from "@/components/icons";
import { Bell, RefreshCw } from "@/components/icons";
import { GlobalSearch } from "./GlobalSearch";
import { useToneBehind } from "./useToneBehind";
import { useSetting } from "@/stores/settings";
import logo from "@/assets/stellar-mark.svg";
import { IconButton } from "@/components/ui/Controls";
import { useNotifications, useRunning, useVisibleGames } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { api, isDesktop } from "@/services/api";
import { isBackgroundApp } from "@/utils/library";
import { CachedImage } from "@/components/game/CachedImage";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { useLivePerf } from "@/components/game/LivePerf";
import { useQuery } from "@tanstack/react-query";

/** Pages with their own game search; the title bar's would just duplicate it. */
const OWN_SEARCH = /^\/(library|installed|favorites|recent|hidden|collections)(\/|$)/;

export function TitleBar() {
  const nav = useNavigate();
  const loc = useLocation();
  const hasOwnGameSearch = OWN_SEARCH.test(loc.pathname);
  // React Router numbers history entries, so the arrows can show when there's nowhere to go.
  const navType = useNavigationType();
  const idx: number = window.history.state?.idx ?? 0;
  const furthest = useRef(idx);
  if (navType === "PUSH") furthest.current = idx;
  else furthest.current = Math.max(furthest.current, idx);
  const canForward = idx < furthest.current;
  const [maximized, setMaximized] = useState(false);
  const notifications = useNotifications();
  const unread = (notifications.data ?? []).filter((n) => !n.read).length;
  const setOpen = useUi((s) => s.setNotificationsOpen);
  const open = useUi((s) => s.notificationsOpen);
  const scan = useUi((s) => s.scan);

  useEffect(() => {
    if (!isDesktop) return;
    const w = getCurrentWindow();
    w.isMaximized().then(setMaximized);
    const un = w.onResized(() => w.isMaximized().then(setMaximized));
    return () => {
      un.then((f) => f());
    };
  }, []);

  const win = isDesktop ? getCurrentWindow() : null;
  // Cinematic: the buttons sit right on the picture, so they turn dark over a bright one.
  const bar = useRef<HTMLElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  useToneBehind(bar, buttons, useSetting("cinematic"));

  return (
    <header ref={bar} className="titlebar" data-tauri-drag-region>
      <div className="titlebar__brand" data-tauri-drag-region>
        <img src={logo} alt="Stellar" />
        <div className="titlebar__nav">
          <button className="titlebar__arrow" aria-label="Back (Alt+Left)" data-tip="Back" disabled={idx === 0} onClick={() => nav(-1)}>
            <ChevronLeft size={15} />
          </button>
          <button className="titlebar__arrow" aria-label="Forward (Alt+Right)" data-tip="Forward" disabled={!canForward} onClick={() => nav(1)}>
            <ChevronRight size={15} />
          </button>
        </div>
        <NowPlaying />
      </div>
      <div className="titlebar__drag" data-tauri-drag-region />
      <GlobalSearch pill={!hasOwnGameSearch} />
      <div className="titlebar__drag" data-tauri-drag-region />
      <RecentSwitcher />
      <div className="titlebar__actions">
        {/* Its place is always kept, so a scan never pushes the icons beside it. */}
        <span className="titlebar__scan" role="status" data-on={scan?.running || undefined} data-tip={scan?.running ? "Looking for games" : undefined}>
          {scan?.running && <span className="sr-only">Looking for games</span>}
          <RefreshCw size={16} className={scan?.running ? "spin-slow" : undefined} aria-hidden="true" />
        </span>
        <IconButton
          label={unread ? `Notifications, ${unread} unread` : "Notifications"}
          badge={unread}
          aria-expanded={open}
          data-notif-trigger=""
          onClick={() => setOpen(!open)}
        >
          <Bell size={18} />
        </IconButton>
      </div>
      {win && (
        <div ref={buttons} className="winctl">
          {/* Stellar's own icons, bare, like Stellar Setup's window buttons. */}
          <button aria-label="Minimise" onClick={() => win.minimize()}>
            <Minus size={17} />
          </button>
          <button aria-label={maximized ? "Restore" : "Maximise"} onClick={() => win.toggleMaximize()}>
            {maximized ? <WindowRestore size={15} /> : <WindowMaximise size={14} />}
          </button>
          <button className="close" aria-label="Close" onClick={() => win.close()}>
            <X size={17} />
          </button>
        </div>
      )}
    </header>
  );
}

/** When each running game was first seen running, so the timer survives page changes. */
const since = new Map<number, number>();

function clock(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** While a game runs, a pill up top shows it and this session's time; one click opens its page, and it fades in place. */
function NowPlaying() {
  const running = useRunning().data ?? [];
  const { games } = useVisibleGames();
  const nav = useNavigate();
  const [now, setNow] = useState(() => Date.now());
  const game = games.find((g) => running.includes(g.id) && !isBackgroundApp(g));
  // When each sitting started, from Stellar itself so the timer survives a restart mid-game.
  const started = useQuery({ queryKey: ["running-since", running.join(",")], queryFn: api.runningSince, enabled: isDesktop && running.length > 0, staleTime: 60_000 });
  for (const [id, at] of started.data ?? []) since.set(id, at);
  for (const id of running) if (!since.has(id)) since.set(id, Date.now());
  for (const id of [...since.keys()]) if (!running.includes(id)) since.delete(id);
  useEffect(() => {
    if (!game) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [game?.id]);
  // A GTA VI build reports its frame rate: it rides along in the pill.
  const isGta = game?.launchUri === "stellar://gta6/play";
  const gtaRun = useQuery({ queryKey: ["gta", "running", "pill"], queryFn: api.gtaRunning, enabled: isDesktop && isGta, refetchInterval: isGta ? 5000 : false });
  const run = isGta ? gtaRun.data?.[0] : undefined;
  const build = run?.id;
  const perf = useLivePerf(build ? `gta:${build}` : null, !!build);
  const last = perf.data?.running ? perf.data.samples[perf.data.samples.length - 1] : undefined;
  if (!game) return null;
  // GTA VI's time starts once it's playable; until then the pill says what it's doing.
  const time = run ? (run.played ?? 0) * 1000 + (run.playing ? Math.max(0, now - gtaRun.dataUpdatedAt) : 0) : now - (since.get(game.id) ?? now);
  const waits = run && !run.playing ? run.status ?? "Starting" : null;
  return (
    <button className="now-playing" data-tip={`Open ${game.title}`} aria-label={`Playing ${game.title}, open its page`} onClick={() => nav(`/game/${game.id}`)}>
      <span className="now-playing__art">
        <CachedImage url={game.coverUrl ?? game.heroUrl} alt="" />
      </span>
      <span className="now-playing__title">{game.title}</span>
      {waits ? <span className="now-playing__time">{waits}</span> : <RollingNumber className="now-playing__time" value={clock(time)} />}
      {last?.fps != null && <span className="now-playing__fps">{Math.round(last.fps)} fps</span>}
    </button>
  );
}
