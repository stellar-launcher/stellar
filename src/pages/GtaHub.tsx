// GTA VI hub: the game page. Play is home; Builds, Saves, Mods and Settings hold the rest.
import { GpuLogo, GpuMaker } from "@/components/game/PlatformLogo";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Fold } from "@/components/ui/Fold";
import { useAway } from "@/components/ui/useAway";
import { useHidden } from "@/components/gta/hidden";
import { useSetting, useSettings } from "@/stores/settings";
import { calmMotion } from "@/utils/motion";
import { Select } from "@/components/ui/Select";
import { Link, NavLink, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTabIndicator } from "@/components/ui/PageTabs";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowCounterClockwise,
  CaretRight,
  Check,
  CheckCircle,
  Copy,
  DownloadSimple,
  FolderOpen,
  GearSix,
  HardDrive,
  Lifebuoy,
  Plus,
  Play,
  ScrollText,
  Terminal,
  Warning,
  Wrench,
  Update,
  X,
} from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import { CachedImage } from "@/components/game/CachedImage";
import { PlatformLogo, RockstarLogo } from "@/components/game/PlatformLogo";
import { GameLogo } from "@/components/game/GameLogo";
import { EmptyState, IconButton, Segmented, Switch } from "@/components/ui/Controls";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { SettingRow } from "@/components/ui/SettingRow";
import { formatBytes, formatDate, formatHours, relativeTime } from "@/utils/format";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { useGtaInfo } from "@/pages/StoreDiscover";
import { PegiBadge } from "@/components/store/Pegi";
import type { GtaHub, GtaProjectView, GtaSettings, StoreMedia } from "@/types";
import { GPU_NAMES, ProjectArt, currentProject, hasUpdate, useGtaProgress, shortGpu, useGtaActions, useGtaListenersOnce, useHelp, USUAL_FIXES, useHub, useLatest, useLogWindow, usePort, useSaveSettings, useUpdates } from "@/components/gta/shared";
import { LaunchGate, ProjectAction, ProjectPage, ProjectRow, ProjectsTab, verdictFor } from "@/components/gta/Projects";
import { SetupFacts } from "@/components/gta/Setup";
import { PegiMark } from "@/components/store/Pegi";
import { MediaViewer } from "@/components/media/MediaViewer";
import { BuildSettings, FitHint, RecommendLine, RecommendRow } from "@/components/gta/BuildSettings";
import { fitLabels, hubValues, recommend, thisPc, upscaleName } from "@/components/gta/recommend";
import { FoldersTab, LauncherIcon, ModsTab } from "@/components/gta/Library";
import { MultiplayerTab } from "@/components/gta/Multiplayer";
import { ModPage } from "@/components/gta/ModMarket";
import { SavesTab } from "@/components/gta/Saves";
import { PcSetupDialog, useMissing, usePcChecks, usePcSetup } from "@/components/gta/PcSetup";
import { LivePerf } from "@/components/game/LivePerf";
import { CrashCard, HealthLine, LastSession, pickGameFolder, useCache, useClearCache, useFixes } from "@/components/gta/Doctor";
import { move } from "@/app/nav";
import { slideIn } from "@/utils/viewTransition";
import "@/styles/gta.css";
import { SkelDetail } from "@/components/ui/Skeleton";

const TABS = [
  { id: "", label: "Play" },
  { id: "builds", label: "Builds" },
  { id: "saves", label: "Saves" },
  { id: "mods", label: "Mods" },
  { id: "multiplayer", label: "Multiplayer" },
  { id: "settings", label: "Settings" },
];

/** Where the hub's older tabs live now, so links and notifications to them keep working. */
const MOVED: Record<string, string> = {
  projects: "/gta6/builds",
  status: "/gta6/builds?view=community",
  activity: "/gta6#activity",
  folders: "/gta6/settings#storage",
  logs: "/gta6/settings#help",
};

// ------------------------------------------------------------------ banner and launch bar

function HubHero({ compact }: { compact: boolean }) {
  const info = useGtaInfo().data;
  return (
    <div className={`hero ghero ${compact ? "ghero--compact" : ""}`}>
      {info?.hero && <CachedImage url={info.hero} alt="" />}
      <div className="hero__shade" />
      <PegiMark rating={info?.pegi} size="lg" />
      <div className="hero__content">
        <GameLogo url={info?.logo} title="Grand Theft Auto VI" as="h1" id="gta-title" className="hero__logo-wrap ghero__logo" textClassName="hero__title" minRatio={1} />
      </div>
    </div>
  );
}

function LaunchBar({ hub }: { hub: GtaHub }) {
  const latest = useLatest();
  const toast = useUi((s) => s.toast);
  const a = useGtaActions();
  const nav = useNavigate();
  const save = useSaveSettings(hub);
  const { current } = currentProject(hub);
  const qc = useQueryClient();
  const openLog = useLogWindow((s) => s.open);
  const libId = useQuery({ queryKey: ["gta", "library-id"], queryFn: api.gtaLibraryId, enabled: isDesktop }).data ?? null;
  const addToLibrary = () =>
    api
      .gtaAddToLibrary()
      .then((id) => {
        qc.invalidateQueries({ queryKey: ["gta", "library-id"] });
        qc.invalidateQueries({ queryKey: ["games"] });
        toast({ title: "GTA VI is in your Library", body: "Playing it from Home starts your current build", tone: "ok", action: { label: "Open", run: () => nav(`/game/${id}`) } });
      })
      .catch((e) => toast({ title: "Couldn't add it", body: String((e as Error)?.message ?? e), tone: "danger" }));
  const options: MenuEntry[] = [
    { label: "Series S profile", icon: hub.settings.console === "series-s" ? <Check size={15} weight="bold" /> : <span style={{ width: 15 }} />, onSelect: () => save({ console: "series-s" }) },
    { label: "Series X profile", icon: hub.settings.console === "series-x" ? <Check size={15} weight="bold" /> : <span style={{ width: 15 }} />, onSelect: () => save({ console: "series-x" }) },
    "separator",
  ];
  if (current?.setup) options.push({ label: current.setup.label ?? "Run setup", icon: <Wrench size={15} />, onSelect: () => a.setup(current) });
  if (current?.companion) options.push({ label: current.companion.label ?? "Open tool", icon: <Terminal size={15} />, onSelect: () => a.companion(current) });
  if (current) {
    options.push({ label: "Log", icon: <ScrollText size={15} />, onSelect: () => openLog(current.id) });
    options.push({ label: "Fix a problem", icon: <Lifebuoy size={15} />, onSelect: () => useHelp.getState().open({ id: current.id, reason: null, fixes: USUAL_FIXES }) });
    options.push({ label: "Open install folder", icon: <FolderOpen size={15} />, onSelect: () => a.open(current.installed!.dir) });
    options.push({ label: `${current.name} details`, icon: <CaretRight size={15} />, onSelect: () => nav(`/gta6/builds/${current.id}`) });
  }
  options.push({ label: "Hub settings", icon: <GearSix size={15} />, onSelect: () => nav("/gta6/settings") });
  return (
    <>
      <div className="detail-actions glaunch">
        {current && !hub.game.found && !current.running ? (
          <button className="btn btn--primary btn--lg gaction" onClick={() => pickGameFolder(hub, save, toast)}>
            <FolderOpen size={17} weight="bold" /> Choose game folder
          </button>
        ) : current ? (
          <ProjectAction p={current} latest={latest[current.id]} hub={hub} size="lg" />
        ) : (
          <Link to="/gta6/builds" className="btn btn--primary btn--lg gaction">
            <DownloadSimple size={17} weight="bold" /> Get a build
          </Link>
        )}
        <Menu
          label="Launch options"
          align="start"
          items={options}
          trigger={(t) => (
            <IconButton outline label="Launch options" {...t}>
              <GearSix size={18} />
            </IconButton>
          )}
        />
        {/* Adds GTA VI to the Library (and so to Home). Once there, the same spot opens it. */}
        <IconButton className="gbare" label={libId ? "In your Library" : "Add to Library"} onClick={() => (libId ? nav(`/game/${libId}`) : addToLibrary())}>
          <span className="iswap" data-show={libId ? "b" : "a"} style={{ fontSize: 18 }}>
            <span className="iswap__i" data-i="a"><Plus size={18} /></span>
            <span className="iswap__i" data-i="b"><Check size={18} weight="bold" /></span>
          </span>
        </IconButton>
        <SetupFacts hub={hub} current={current} />
      </div>
    </>
  );
}

// ------------------------------------------------------------------ overview

function GetStarted({ hub }: { hub: GtaHub }) {
  const toast = useUi((s) => s.toast);
  const save = useSaveSettings(hub);
  const installed = hub.projects.filter((p) => p.installed);
  // A build's own setup runs by itself before its first start, so it isn't a step here.
  const played = installed.some((p) => (p.installed!.launches ?? 0) > 0);
  const pc = usePcChecks();
  const missing = useMissing();
  const openPc = usePcSetup((s) => s.set);
  const hidden = useHidden();
  const steps = [
    {
      // Unknown until checked: it doesn't hold up the other steps.
      done: !pc.data || missing.length === 0,
      warn: missing.length > 0,
      title: "Get your PC ready",
      text: missing.length ? `Install ${missing.length === 1 ? missing[0].title : `${missing.length} things builds need`}` : "Everything builds need is installed",
      action: <button className="btn btn--sm gstep__warnbtn" onClick={() => openPc(true)}>Install</button>,
    },
    {
      done: hub.game.found,
      title: "Choose your game folder",
      text: "Where your copy of the game lives",
      action: <button className="btn btn--sm btn--primary" onClick={() => pickGameFolder(hub, save, toast)}>Choose folder</button>,
    },
    {
      done: installed.length > 0,
      title: "Install a build",
      text: `Pick one that runs on ${shortGpu(hub.gpu.names[0]) || GPU_NAMES[hub.effectiveGpu] || "your PC"}`,
      action: <Link className="btn btn--sm btn--primary" to="/gta6/builds">Browse builds</Link>,
    },
    {
      done: played,
      title: "Play",
      text: "Stellar sets it up for you and the first start can take a while",
      action: null,
    },
  ];
  // Set up and played already: at most the PC is left, which the health check under Play covers.
  const { ref, drawn } = useAway<HTMLElement>(!steps.slice(1).every((s) => s.done) && !hidden.has("started"));
  if (!drawn) return null;
  const next = steps.findIndex((s) => !s.done);
  const done = steps.filter((s) => s.done).length;
  return (
    <section ref={ref} className="gsec" aria-labelledby="gs-h">
      <div className="gsec__head">
        <h2 id="gs-h" className="section-title">Get started</h2>
        <span className="gline gclose">
          <span className="faint">{done} of {steps.length} done</span>
          <button className="grecline__x" aria-label="Hide Get started" data-tip="Hide" onClick={() => hidden.hide(["started"], "Get started hidden")}>
            <X size={14} />
          </button>
        </span>
      </div>
      <ol className="gsteps" style={{ "--n": steps.length } as CSSProperties}>
        {steps.map((s, i) => (
          <li key={s.title} className={`gstep ${s.done ? "is-done" : ""} ${i === next ? "is-next" : ""} ${"warn" in s && s.warn ? "is-warn" : ""}`}>
            <span className="gstep__n" aria-hidden="true">{s.done ? <Check size={20} weight="bold" /> : "warn" in s && s.warn ? <Warning size={22} weight="fill" /> : i + 1}</span>
            <div className="gstep__title">{s.title}<span className="sr-only">{s.done ? " (done)" : ""}</span></div>
            <p className="gstep__text">{s.text}</p>
            {(i === next || ("warn" in s && s.warn)) && s.action && <div className="gstep__action">{s.action}</div>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Shelf({ id, title, link, extra, children }: { id: string; title: ReactNode; link?: { to: string; label: string }; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="gsec" aria-labelledby={id}>
      <div className="gsec__head">
        <h2 id={id} className="section-title">{title}</h2>
        <span className="gline">
          {extra}
          {link && <Link to={link.to} className="btn btn--ghost btn--sm">{link.label} <CaretRight size={12} /></Link>}
        </span>
      </div>
      {children}
    </section>
  );
}

function Recommended({ hub }: { hub: GtaHub }) {
  const port = usePort().data;
  const latest = useLatest();
  const recs = useMemo(() => {
    const build = (p: GtaProjectView) => port?.builds.find((b) => b.key === p.portwatch);
    // What suits this card first, then the community's score.
    const rank = { good: 0, unknown: 1, fair: 2, bad: 3 };
    const fit = (p: GtaProjectView) => rank[verdictFor(p, hub, build(p)).tone];
    return hub.projects
      .filter((p) => p.supported && !p.installed && !p.tags.includes("Legacy"))
      .sort((a, b) => fit(a) - fit(b) || (build(b)?.score ?? 0) - (build(a)?.score ?? 0))
      .slice(0, 3);
  }, [hub, port]);
  if (!recs.length) return null;
  return (
    <Shelf
      id="rec-h"
      title={
        <span className="gpu-mark">
          Best on {shortGpu(hub.gpu.names[0]) ?? GPU_NAMES[hub.effectiveGpu] ?? "your PC"}
          <GpuLogo vendor={hub.effectiveGpu} size={18} />
        </span>
      }
      link={{ to: "/gta6/builds", label: "All builds" }}>
      <ul className="grows">
        {recs.map((p) => (
          <ProjectRow key={p.id} p={p} hub={hub} latest={latest[p.id]} build={port?.builds.find((b) => b.key === p.portwatch)} />
        ))}
      </ul>
    </Shelf>
  );
}

function Media() {
  const info = useGtaInfo().data;
  if (!info || (!info.screenshots.length && !info.trailers?.length)) return null;
  const media: StoreMedia[] = [
    ...(info.trailers ?? []).map((t) => ({ kind: "video" as const, url: t.hls, thumb: t.poster ?? info.hero ?? "", poster: t.poster })),
    ...info.screenshots.map((u) => ({ kind: "image" as const, url: u, thumb: u.replace(/\?w=\d+$/, "?w=480") })),
  ];
  return (
    <section className="gsec" aria-labelledby="media-h">
      <h2 id="media-h" className="section-title">Trailers and screenshots</h2>
      <MediaViewer media={media} hero={info.hero} />
    </section>
  );
}

/** About the game: its description beside the facts, in one full-width band. */
function AboutGame() {
  const info = useGtaInfo().data;
  if (!info) return null;
  const facts: [string, ReactNode][] = [
    ["Developer", "Rockstar Games"],
    ...(info.releaseTs ? [["Release date", formatDate(info.releaseTs * 1000, "long")] as [string, ReactNode]] : []),
    ["Out on", "PlayStation 5, Xbox Series S and X"],
    ...(info.price ? [["Price", info.price] as [string, ReactNode]] : []),
  ];
  return (
    <section className="gsec" aria-labelledby="game-h">
      <h2 id="game-h" className="section-title">About the game</h2>
      <div className="card gabout">
        <div className="gabout__text">
          {info.description && <p className="gprose" data-selectable>{info.description}</p>}
          <div className="gline">
            <button className="btn btn--sm" onClick={() => api.openExternal(info.storeUrl)}><PlatformLogo platform="xbox" size={14} /> Xbox Store</button>
            <button className="btn btn--ghost btn--sm" onClick={() => api.openExternal("https://www.rockstargames.com/VI")}><RockstarLogo size={14} /> Official site</button>
          </div>
        </div>
        <dl className="gabout__facts">
          {info.pegi && (
            <div className="gabout__rating">
              <PegiBadge rating={info.pegi} size={36} />
            </div>
          )}
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** What the hub did lately, newest first, by day. */
function Recent({ hub }: { hub: GtaHub }) {
  const [all, setAll] = useState(false);
  const [only, setOnly] = useState<"all" | "problems">("all");
  const openLog = useLogWindow((s) => s.open);
  const find = (id: string) => hub.projects.find((p) => p.id === id);
  const problems = hub.history.filter((h) => h.kind === "error");
  const list = (only === "problems" ? problems : hub.history).slice(0, all ? undefined : 5);
  const days: { label: string; items: typeof list }[] = [];
  for (const h of list) {
    const label = dayLabel(h.at);
    const last = days[days.length - 1];
    if (last?.label === label) last.items.push(h);
    else days.push({ label, items: [h] });
  }
  if (!hub.history.length) return null;
  return (
    <section className="gsec" id="activity" aria-labelledby="act-h">
      <div className="gsec__head">
        <h2 id="act-h" className="section-title">Recent</h2>
        {problems.length > 0 && (
          <Segmented<"all" | "problems"> label="Show" value={only} onChange={setOnly} options={[{ value: "all", label: "Everything" }, { value: "problems", label: `Problems ${problems.length}` }]} />
        )}
      </div>
      <div className="gact gswap" key={only + String(all)}>
        {days.map((d) => (
          <div key={d.label} className="gact__day">
            <h3 className="gact__date">{d.label}</h3>
            <ul className="gact__list">
              {d.items.map((h, i) => {
                const p = find(h.project);
                const bad = h.kind === "error";
                return (
                  <li className="gact__item" key={`${h.at}-${i}`}>
                    {p ? <ProjectArt p={p} name={false} className="gact__art" /> : <span className="gact__art gact__art--none" aria-hidden="true"><Play size={14} /></span>}
                    <span className="gact__body">
                      <span className="gact__who">{p?.name ?? "GTA VI hub"}</span>
                      <span className={`gact__what ${bad ? "is-error" : ""}`}>{h.text}</span>
                    </span>
                    <span className="gact__time">{new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    {bad && p?.installed && (
                      <button className="btn btn--sm btn--ghost" onClick={() => openLog(p.id)}>
                        Log
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {(only === "problems" ? problems : hub.history).length > 5 && (
        <button className="btn btn--ghost btn--sm gact__more" onClick={() => setAll((x) => !x)}>
          {all ? "Show less" : `Show all ${(only === "problems" ? problems : hub.history).length}`}
        </button>
      )}
    </section>
  );
}

function dayLabel(at: number) {
  const d = new Date(at);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** The build Play starts, at a glance: version, fit for this PC, and update or going back. */
function CurrentBuild({ p, hub }: { p: GtaProjectView; hub: GtaHub }) {
  const latest = useLatest()[p.id];
  const build = usePort().data?.builds.find((b) => b.key === p.portwatch);
  const a = useGtaActions();
  const fixes = useFixes(hub, p);
  const update = hasUpdate(p, latest);
  const prev = p.installed!.previous;
  const v = verdictFor(p, hub, build);
  const notes = (latest?.notes ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s>]*/, "").replace(/^([-*+]|\d+\.)\s+/, "").replace(/[#*_`>]/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim())
    .filter((l) => l.length > 12)
    .slice(0, 3);
  return (
    <section className="gsec" aria-labelledby="cur-h">
      <h2 id="cur-h" className="section-title">Your build</h2>
      <div className="card gcur">
        <Link to={`/gta6/builds/${p.id}`} className="gcur__head">
          <ProjectArt p={p} name={false} className="gcur__icon" />
          <span className="gcur__text">
            <span className="gcur__name">{p.name}</span>
            <span className={`gcur__ver ${update ? "is-update" : ""}`}>{update ? `${p.installed!.version}, ${latest!.tag} is out` : latest?.tag ? `${p.installed!.version}, up to date` : p.installed!.version}</span>
          </span>
          <CaretRight size={14} className="gcur__go" />
        </Link>
        <div className="gcur__fit">
          <span className={`gfit__label is-${v.tone}`}>{v.label}</span>
          {v.reasons[0] && <span className="gfit__why">{v.reasons[0]}</span>}
        </div>
        <dl className="gcur__facts">
          <div><dt>Played</dt><dd>{p.installed!.playSec ? <RollingNumber value={formatHours(p.installed!.playSec)} /> : "Not yet"}</dd></div>
          <div><dt>Last played</dt><dd>{p.installed!.lastPlayed ? relativeTime(p.installed!.lastPlayed) : "Never"}</dd></div>
        </dl>
        {update && notes.length > 0 && (
          <div className="gcur__notes">
            <div className="gcur__label">New in {latest!.tag}</div>
            <ul>
              {notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          </div>
        )}
        {(prev || (update && !p.running && !p.busy)) && (
          <div className="gline">
            {update && !p.running && !p.busy && (
              <button className="btn btn--sm btn--primary" onClick={() => a.install(p)}>
                <Update size={14} /> Update to {latest!.tag}
              </button>
            )}
            {prev && p.present && (
              <button className="btn btn--sm btn--ghost" disabled={p.running || p.busy} onClick={() => fixes.rollback(p)} data-tip={`${p.installed!.version} is kept, so you can switch again`}>
                <ArrowCounterClockwise size={14} /> Go back to {prev.version}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Other GTA VI launchers on this PC: one press brings their game folder and saves here, and theirs stays as it is. */
function OtherLaunchers() {
  const q = useQuery({ queryKey: ["gta", "launchers"], queryFn: api.gtaLaunchers, enabled: isDesktop, staleTime: 5 * 60_000 });
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const hidden = useHidden();
  const [busy, setBusy] = useState<string | null>(null);
  const key = (id: string) => `launcher:${id}`;
  const now = (q.data ?? []).filter((l) => (l.game || l.saves > 0) && !hidden.has(key(l.id)));
  const { ref, drawn } = useAway<HTMLElement>(now.length > 0);
  // Folding away it still shows what it offered.
  const last = useRef(now);
  if (now.length) last.current = now;
  const offers = last.current;
  if (!drawn || !offers.length) return null;
  const count = (n: number) => `${n} save${n === 1 ? "" : "s"}`;
  const bring = async (l: (typeof offers)[number]) => {
    setBusy(l.id);
    try {
      const r = await api.gtaBringOver(l.id);
      const got = [r.game && "your game folder", r.saves > 0 && count(r.saves)].filter(Boolean).join(" and ");
      toast({
        title: got ? `${got[0].toUpperCase()}${got.slice(1)} came over from ${l.name}` : `${l.name} has nothing new`,
        body: r.failed ? `${count(r.failed)} couldn't be read` : "Everything there stays as it is",
        tone: r.failed ? "danger" : "ok",
      });
    } catch (e) {
      toast({ title: "Couldn't bring it over", body: String((e as Error)?.message ?? e), tone: "danger" });
    }
    await qc.invalidateQueries({ queryKey: ["gta"] });
    setBusy(null);
  };
  return (
    <section ref={ref} className="gsec" aria-labelledby="sw-h">
      <div className="gsec__head">
        <h2 id="sw-h" className="section-title">Coming from another launcher</h2>
        <button className="grecline__x" aria-label="Hide other launchers" data-tip="Hide" onClick={() => hidden.hide(now.map((l) => key(l.id)), "Other launchers hidden")}>
          <X size={14} />
        </button>
      </div>
      <ul className="llist">
        {offers.map((l) => (
          <li key={l.id} className="litem">
            <span className="litem__icon" aria-hidden="true"><LauncherIcon id={l.id} size={40} other={<FolderOpen size={20} />} /></span>
            <span className="litem__text">
              <span className="litem__title">{l.name}</span>
              <span className="litem__meta">{[l.game && "Your game folder", l.saves > 0 && count(l.saves)].filter(Boolean).join(" and ")} can come to Stellar</span>
            </span>
            <span className="litem__actions">
              <button className="btn btn--sm btn--primary" disabled={!!busy} onClick={() => bring(l)}>{busy === l.id ? "Bringing over" : "Bring over"}</button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Builds played in other launchers, to install here too; shaders from American's Launcher come along. Nothing of theirs runs. */
function ForeignBuilds({ hub }: { hub: GtaHub }) {
  const q = useQuery({ queryKey: ["gta", "foreign-builds"], queryFn: api.gtaForeignBuilds, enabled: isDesktop, staleTime: 5 * 60_000 });
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const progress = useGtaProgress((s) => s.map);
  const hidden = useHidden();
  const key = (b: { launcher: string; project: string }) => `${b.launcher}:${b.project}`;
  const now = (q.data ?? [])
    .filter((b) => !hidden.has(key(b)))
    .map((b) => ({ b, p: hub.projects.find((x) => x.id === b.project) }))
    .filter(({ b, p }) => p && (!p.installed || (b.cacheBytes > 200 * 1048576 && (b.oursBytes ?? 0) < b.cacheBytes * 0.6)));
  const { ref, drawn } = useAway<HTMLElement>(now.length > 0);
  // Folding away it still shows what it offered.
  const last = useRef(now);
  if (now.length) last.current = now;
  const offers = last.current;
  if (!drawn || !offers.length) return null;
  const bring = (id: string, name: string) =>
    api
      .gtaImportCache(id)
      .then(() => {
        toast({ title: `${name}'s shaders are copied`, body: "The next start takes minutes instead of half an hour", tone: "ok" });
        qc.invalidateQueries({ queryKey: ["gta", "foreign-builds"] });
      })
      .catch((e) => toast({ title: "Couldn't bring them over", body: String((e as Error)?.message ?? e), tone: "danger" }));
  const says = (b: (typeof offers)[number]["b"], here: boolean) => {
    if (b.cacheBytes < 200 * 1048576) return `You have it in ${b.launcherName}`;
    const gb = (b.cacheBytes / 1073741824).toFixed(1);
    return here ? `${gb} GB of shaders are built in ${b.launcherName} so copy them for a quick first start` : `${gb} GB of shaders are built in ${b.launcherName} and come along when you install it`;
  };
  return (
    <section ref={ref} className="gsec" aria-labelledby="al-o-h">
      <div className="gsec__head">
        <h2 id="al-o-h" className="section-title">Builds from your other launchers</h2>
        <button className="grecline__x" aria-label="Hide builds from other launchers" data-tip="Hide" onClick={() => hidden.hide(now.map(({ b }) => key(b)), "Builds from other launchers hidden")}>
          <X size={14} />
        </button>
      </div>
      <ul className="llist">
        {offers.map(({ b, p }) => {
          const prog = progress[p!.id];
          return (
            <li key={b.project} className="litem">
              <span className="litem__icon" aria-hidden="true"><ProjectArt p={p!} name={false} className="litem__art" /></span>
              <span className="litem__text">
                <span className="litem__title">{p!.name}{b.version && <span className="litem__note">{b.version}</span>}</span>
                <span className="litem__meta">{says(b, !!p!.installed)}</span>
              </span>
              <span className="litem__actions">
                {p!.installed ? (
                  <button className="btn btn--sm btn--primary gsteady" disabled={!!prog || p!.busy || p!.running} data-tip={p!.running ? "Close the game first" : undefined} onClick={() => bring(p!.id, p!.name)}>
                    {prog?.stage === "copy" ? (prog.total ? `Copying ${Math.floor((prog.received / prog.total) * 100)}%` : "Getting ready") : "Copy shaders"}
                  </button>
                ) : (
                  <ProjectAction p={p!} hub={hub} size="sm" />
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Play: setup, last problem, last session, the build in use and recent activity. */
function PlayHome({ hub }: { hub: GtaHub }) {
  const { current } = currentProject(hub);
  const played = !!current?.installed?.sessions?.some((s) => s.secs >= 20);
  // The build being played right now, for the live graphs at the top.
  const live = hub.projects.find((p) => p.running);
  return (
    <div className="gstack">
      {live && <LivePerf perfKey={`gta:${live.id}`} running />}
      <GetStarted hub={hub} />
      <CrashCard hub={hub} p={current} />
      {/* Coming from another launcher: what can come along goes first. */}
      <OtherLaunchers />
      {!current && <ForeignBuilds hub={hub} />}
      {!current && <Recommended hub={hub} />}
      <div className="gplay">
        <div className="gplay__main">
          {current && (played ? <LastSession p={current} /> : <FirstSession p={current} />)}
          <Recent hub={hub} />
        </div>
        <aside className="gplay__side">
          {current && <CurrentBuild p={current} hub={hub} />}
          {current && <ForeignBuilds hub={hub} />}
        </aside>
      </div>
      <Media />
      <AboutGame />
    </div>
  );
}

/** Before the first session: what the hub will show once the build has been played. */
function FirstSession({ p }: { p: GtaProjectView }) {
  return (
    <section className="gsec" aria-labelledby="ls-h">
      <h2 id="ls-h" className="section-title">Last session</h2>
      <div className="card gsess gsess--empty">
        <p className="gsess__hint">After you play {p.name} its frame rate and how the session went show up here</p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ settings

/** Each build's shader cache and kept earlier version, with what they take on the drive. */
function StorageRow({ p }: { p: GtaProjectView }) {
  const cache = useCache(p);
  const clear = useClearCache();
  const a = useGtaActions();
  const toast = useUi((s) => s.toast);
  const [forget, setForget] = useState(false);
  const prev = p.installed?.previous;
  const facts = [
    cache.dirs.length ? (cache.bytes == null ? "Shader cache measuring" : cache.bytes < 1048576 ? "No shaders built yet" : `Shaders ${formatBytes(cache.bytes)}`) : null,
    prev ? `${prev.version} kept${prev.bytes ? `, ${formatBytes(prev.bytes)}` : ""}` : null,
  ].filter(Boolean);
  return (
    <div className="gstore__row">
      <ProjectArt p={p} name={false} className="gstore__art" />
      <span className="gstore__text">
        <span className="gstore__name">{p.name}</span>
        <span className="gstore__meta">{facts.length ? facts.join(", ") : "Nothing kept besides the build"}</span>
      </span>
      <span className="gline gline--tight">
        {!!cache.bytes && cache.bytes > 1048576 && <button className="btn btn--ghost btn--sm" disabled={p.running} onClick={() => clear.ask(p, cache.dirs)}>Clear shaders</button>}
        {prev && <button className="btn btn--ghost btn--sm" disabled={p.busy} onClick={() => setForget(true)}>Remove {prev.version}</button>}
        {p.place === "own" && !p.custom && (
          <button
            className="btn btn--sm"
            disabled={p.running || p.busy}
            onClick={async () => {
              const to = await openDialog({ directory: true, title: `Where should ${p.name} go?` });
              if (typeof to === "string") a.move(p, to);
            }}
          >
            <HardDrive size={14} /> Move
          </button>
        )}
        <button className="btn btn--sm" onClick={() => a.open(p.installed!.dir)}>Open</button>
      </span>
      {clear.dialog}
      <ConfirmDialog
        open={forget}
        title={`Remove ${prev?.version ?? "the earlier version"}?`}
        description="Frees its space and you can still install it again from Versions"
        confirmLabel="Remove"
        onCancel={() => setForget(false)}
        onConfirm={() => {
          setForget(false);
          api.gtaForgetPrevious(p.id).then(a.refresh).catch((e) => toast({ title: "Couldn't remove it", body: String((e as Error)?.message ?? e), tone: "danger" }));
        }}
      />
    </div>
  );
}

function HubSettings({ hub }: { hub: GtaHub }) {
  const toast = useUi((s) => s.toast);
  const s = hub.settings;
  const save = useSaveSettings(hub);
  const a = useGtaActions();
  const openLog = useLogWindow((x) => x.open);
  const { current } = currentProject(hub);
  const installed = hub.projects.filter((p) => p.installed);
  const [folders, setFolders] = useState(false);
  const loc = useLocation();
  const pickGame = () => pickGameFolder(hub, save, toast);
  const pickProjects = async () => {
    const dir = await openDialog({ directory: true, title: "Where should builds be installed?" });
    if (typeof dir === "string") save({ projectsDir: dir });
  };
  // What fits this PC, for the hints on the rows below: only where a setting differs.
  const fitRec = useMemo(() => recommend(thisPc(hub)), [hub]);
  const fitVals = fitRec ? hubValues(fitRec) : null;
  const fitText = fitRec ? fitLabels(fitRec) : null;
  const fit = (key: keyof ReturnType<typeof fitLabels>, own?: ReactNode): ReactNode => {
    const v = fitVals?.[key];
    const label = fitText?.[key];
    if (v === undefined || !label || (s[key] ?? "") === v) return own;
    return <FitHint value={label} onUse={() => save({ [key]: v } as Partial<GtaSettings>)} />;
  };
  const sw = (k: keyof GtaSettings, label: string, desc?: string) => (
    <SettingRow label={label} desc={desc}>
      <Switch checked={!!s[k]} label={label} onChange={(v) => save({ [k]: v } as Partial<GtaSettings>)} />
    </SettingRow>
  );
  // Opened at a section (#storage, #help, #recommended): it's in view once the tab has settled.
  useEffect(() => {
    const id = loc.hash.slice(1);
    if (!id) return;
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" }), 420);
    return () => clearTimeout(t);
  }, [loc.hash]);
  return (
    <div className="gsettings">
      <PcSettingsRow hub={hub} current={current} />

      <section className="gsec" aria-labelledby="set-game">
        <h2 id="set-game" className="section-title">Game</h2>
        <div className="card">
          <SettingRow label="Game folder" desc={hub.game.found ? <span className="mono gbreak">{hub.game.dir}</span> : undefined}>
            {hub.game.found ? (
              <span className="gstate is-ok"><CheckCircle size={15} weight="fill" /> Found</span>
            ) : (
              <span className="gstate is-warn"><Warning size={15} weight="fill" /> Not set</span>
            )}
            <button className="btn btn--sm" onClick={pickGame}><FolderOpen size={14} /> {hub.game.found ? "Change" : "Choose"}</button>
          </SettingRow>
          <SettingRow label="Game file">
            <input className="input mono" defaultValue={s.gameExe} aria-label="Game file" onBlur={(e) => e.target.value.trim() && e.target.value !== s.gameExe && save({ gameExe: e.target.value.trim() })} />
          </SettingRow>
        </div>
        <p className="gnote">Stellar never shares or changes game files</p>
      </section>


      <section className="gsec" aria-labelledby="set-play">
        <h2 id="set-play" className="section-title">Graphics and play</h2>
        <div className="card">
          <SettingRow label="Graphics card" desc={hub.gpu.names[0] ? `Found ${hub.gpu.names.join(", ")}` : undefined}>
            <Segmented<GtaSettings["gpu"]>
              label="Graphics card"
              value={s.gpu}
              onChange={(v) => save({ gpu: v })}
              options={[
                { value: "auto", label: "Automatic" },
                { value: "nvidia", label: "NVIDIA", icon: <GpuMaker vendor="nvidia" size={14} />, iconOnly: true },
                { value: "amd", label: "AMD", icon: <GpuMaker vendor="amd" size={14} />, iconOnly: true },
                { value: "intel", label: "Intel Arc", icon: <GpuMaker vendor="intel" size={14} />, iconOnly: true },
              ]}
            />
          </SettingRow>
          <SettingRow label="Console profile" desc={fit("console", "Series S runs smoother on every card")}>
            <Segmented<GtaSettings["console"]> label="Console profile" value={s.console} onChange={(v) => save({ console: v })} options={[{ value: "series-s", label: "Series S" }, { value: "series-x", label: "Series X" }]} />
          </SettingRow>
          <SettingRow label="Window" desc={fit("windowMode", "Full screen fills the screen without a border")}>
            <Segmented<GtaSettings["windowMode"]>
              label="Window"
              value={s.windowMode ?? "fullscreen"}
              onChange={(v) => save({ windowMode: v })}
              options={[{ value: "fullscreen", label: "Full screen" }, { value: "windowed", label: "Window" }, { value: "", label: "Build's own" }]}
            />
          </SettingRow>
          <SettingRow label="Resolution" desc={fit("resolution", "What the game draws at")}>
            <Select className="input" value={s.resolution} onChange={(e) => save({ resolution: e.target.value })} aria-label="Resolution">
              <option value="">Build's own</option>
              {["3840x2160", "3440x1440", "2560x1440", "2560x1080", "1920x1080", "1664x936", "1280x720"].map((r) => (
                <option key={r} value={r}>{r.replace("x", " × ")}</option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Frame rate cap" desc={fit("frameRate", "The most frames it draws each second")}>
            <Select className="input" value={s.frameRate ?? ""} onChange={(e) => save({ frameRate: e.target.value as GtaSettings["frameRate"] })} aria-label="Frame rate cap">
              <option value="">Build's own</option>
              <option value="30">30 fps</option>
              <option value="40">40 fps</option>
              <option value="60">60 fps</option>
            </Select>
          </SettingRow>
          <SettingRow label="Frame generation" desc={fit("frameGen", "2x shows twice the frames the game makes")}>
            <Segmented<GtaSettings["frameGen"]>
              label="Frame generation"
              value={s.frameGen ?? ""}
              onChange={(v) => save({ frameGen: v })}
              options={[{ value: "2x", label: "2x" }, { value: "off", label: "Off" }, { value: "", label: "Build's own" }]}
            />
          </SettingRow>
          <SettingRow label="Upscaling" desc={fit("upscale", "Lower renders fewer pixels and runs faster")}>
            <Select className="input" value={s.upscale ?? ""} onChange={(e) => save({ upscale: e.target.value as GtaSettings["upscale"] })} aria-label="Upscaling">
              <option value="">Build's own</option>
              {(["native", "quality", "balanced", "performance", "ultra performance"] as const).map((v) => (
                <option key={v} value={v}>{upscaleName(v)}</option>
              ))}
            </Select>
          </SettingRow>
          {sw("showConsole", "Show the console window")}
          {sw("minimizeOnLaunch", "Minimise Stellar while playing")}
          {sw("notifyReady", "Tell me when the game is ready", "A Windows notification after a long first start")}
          {sw("keepAwake", "Keep the PC awake while playing")}
          {sw("gameIcon", "Give the game window the GTA VI icon", "In the taskbar and Alt+Tab")}
        </div>
        <p className="gnote">Stellar sets these in every build and Build's own leaves one to the game's menu</p>
      </section>

      <section className="gsec" aria-labelledby="set-build">
        <h2 id="set-build" className="section-title">Build settings</h2>
        <BuildSettings hub={hub} />
      </section>

      <section className="gsec" aria-labelledby="set-upd">
        <h2 id="set-upd" className="section-title">Updates</h2>
        <div className="card">
          {sw("checkUpdates", "Check for updates")}
          {sw("autoUpdate", "Update automatically", "The version it replaces is kept so going back is one click")}
          {sw("prereleases", "Include test builds", "Newer but less stable")}
        </div>
      </section>

      <section className="gsec" id="storage" aria-labelledby="set-sto">
        <h2 id="set-sto" className="section-title">Storage</h2>
        {installed.length > 0 && <div className="card gstore">{installed.map((p) => <StorageRow key={p.id} p={p} />)}</div>}
        <div className="card">
          <SettingRow label="Builds folder" desc={<span className="mono gbreak">{s.projectsDir ?? hub.projectsDir}</span>}>
            {s.projectsDir && <button className="btn btn--ghost btn--sm" onClick={() => save({ projectsDir: null })}>Reset</button>}
            <button className="btn btn--sm" onClick={pickProjects}>Change</button>
          </SettingRow>
          {sw("keepDownloads", "Keep downloaded files")}
          {sw("autoBackup", "Keep a version of a save each time you play", "The last eight are under Earlier versions")}
          {sw("backupBeforeRestore", "Keep a version before a save is replaced")}
          <SettingRow label="Every folder the hub uses" desc="Saves, mods, shader caches, logs and downloads">
            <button className="btn btn--sm" aria-expanded={folders} onClick={() => setFolders((x) => !x)}>{folders ? "Hide" : "Show"}</button>
          </SettingRow>
        </div>
        <Fold open={folders}><FoldersTab /></Fold>
      </section>

      <section className="gsec" id="help" aria-labelledby="set-help">
        <h2 id="set-help" className="section-title">Help</h2>
        <div className="card">
          {installed.map((p) => (
            <SettingRow key={p.id} label={p.name} desc={p.running ? "Running now" : p.installed?.lastPlayed ? `Last played ${relativeTime(p.installed.lastPlayed)}` : "Not played yet"}>
              <button className="btn btn--ghost btn--sm" onClick={() => useHelp.getState().open({ id: p.id, reason: null, fixes: USUAL_FIXES })}>Fix a problem</button>
              <button className="btn btn--ghost btn--sm" onClick={() => a.helpReport(p)}><Copy size={14} /> Copy a report</button>
              <button className="btn btn--sm" onClick={() => openLog(p.id)}><ScrollText size={14} /> Log</button>
            </SettingRow>
          ))}
          {installed.length === 0 && <SettingRow label="Logs" desc="Each build's log shows here once it's installed"><span /></SettingRow>}
        </div>
        <p className="gnote">A report has the build, your PC, settings and the end of the log but never your user name or folders</p>
      </section>

      <section className="gsec" aria-labelledby="set-about">
        <h2 id="set-about" className="section-title">About</h2>
        <div className="card">
          <p className="gprose">
            Builds are unofficial and made by the community. Rockstar Games and Take-Two don't make or support them. Grand Theft Auto VI is a trademark of Take-Two Interactive.
          </p>
          <div className="gline gspace">
            <span className="faint">Build list from {formatDate(Date.parse(hub.catalogUpdated))}</span>
            <span className="gbar__spacer" />
            <button className="btn btn--ghost btn--sm" onClick={() => api.gtaOpen(hub.dataDir)}><FolderOpen size={14} /> Open hub data</button>
          </div>
        </div>
      </section>
    </div>
  );
}


// ------------------------------------------------------------------ banner move

/** Where the banner and what follows it sit, in layout terms (transforms don't count). */
type Layout = {
  hero: number;
  img: string;
  logo: { x: number; y: number; w: number; h: number } | null;
  below: Record<string, number>;
  /** The recommended settings line on Play only, and a copy of it so it can fade away with the health line. */
  line: { x: number; y: number; w: number; opacity: number; copy: HTMLElement } | null;
};
const BELOW = [".glaunch", ".ghealth", ".ghub__tabbar"];
/** The recommended settings line under the health line (Play only). */
const LINE = ".grecline";
/** The game's wordmark, or its name while there's no wordmark. */
const LOGO = ".ghero__logo, .hero__content > .hero__title";
const MOVE_MS = 480;
const MOVE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/** Where everything is right now, halfway through a move if one is running, so a new tab carries on from there. */
function layoutOf(page: HTMLElement): Layout | null {
  const hero = page.querySelector<HTMLElement>(".ghero");
  if (!hero) return null;
  const hr = hero.getBoundingClientRect();
  const logoEl = hero.querySelector<HTMLElement>(LOGO);
  const lr = logoEl?.getBoundingClientRect();
  const below: Record<string, number> = {};
  for (const sel of BELOW) {
    const el = page.querySelector<HTMLElement>(sel);
    if (el) below[sel] = el.getBoundingClientRect().top - hr.top;
  }
  const img = hero.querySelector<HTMLElement>(":scope > img");
  const lineEl = page.querySelector<HTMLElement>(LINE);
  const lnr = lineEl?.getBoundingClientRect();
  const line = lineEl && lnr && lnr.height > 0 ? { x: lnr.left - hr.left, y: lnr.top - hr.top, w: lnr.width, opacity: Number(getComputedStyle(lineEl).opacity), copy: lineEl.cloneNode(true) as HTMLElement } : null;
  // The banner's edge as it shows: its box less what a move has clipped off the bottom of it.
  const inset = /^inset\(([^)]*?)(?: round .*)?\)$/.exec(getComputedStyle(hero).clipPath)?.[1].trim().split(/\s+/).map(parseFloat) ?? [];
  const cut = inset[2] ?? inset[0] ?? 0;
  return { hero: hero.offsetHeight - cut, img: img ? getComputedStyle(img).transform : "none", logo: lr ? { x: lr.left - hr.left, y: lr.top - hr.top, w: lr.width, h: lr.height } : null, below, line };
}

/** The banner from its old size to its new one, on transforms and a clip only. */
/** The banner move under way: only it may put the banner's own clipping back when it ends. */
let lastClip: Animation | null = null;
function bannerMove(page: HTMLElement, a: Layout, b: Layout, scrolled = 0): Animation[] {
  const hero = page.querySelector<HTMLElement>(".ghero");
  if (!hero || (Math.abs(a.hero - b.hero) < 1 && scrolled < 1)) return [];
  const opts: KeyframeAnimationOptions = { duration: MOVE_MS, easing: MOVE_EASE };
  const out: Animation[] = [];
  // Left scrolled down a little: start the page that much higher on the same curve, so the moves add up to one.
  if (scrolled > 0) out.push(page.animate([{ transform: `translateY(${-scrolled}px)` }, { transform: "none" }], opts));
  // The picture keeps its full size (gta.css); the banner's edge moves over it.
  const radius = getComputedStyle(hero).borderRadius;
  const round = radius && radius !== "0px" ? ` round ${radius}` : "";
  hero.style.overflow = "visible";
  const clip = hero.animate([{ clipPath: `inset(0 0 ${b.hero - a.hero}px 0${round})` }, { clipPath: `inset(0 0 0 0${round})` }], opts);
  lastClip = clip;
  const open = () => {
    if (lastClip === clip) hero.style.removeProperty("overflow");
  };
  clip.finished.then(open, open);
  out.push(clip);
  // The picture shrinks or grows and slides to its new framing (gta.css), on a transform only.
  const pic = hero.querySelector<HTMLElement>(":scope > img");
  if (pic && a.img !== b.img) out.push(pic.animate([{ transform: a.img }, { transform: b.img }], opts));
  // The shade follows the banner's edge and is resized, not stretched, so the fade stays soft.
  const shade = hero.querySelector<HTMLElement>(":scope > .hero__shade");
  if (shade) out.push(shade.animate([{ bottom: "auto", height: `${a.hero}px` }, { bottom: "auto", height: `${b.hero}px` }], opts));
  // The logo from its old place and size to its new ones.
  const logo = hero.querySelector<HTMLElement>(LOGO);
  if (logo && a.logo && b.logo && b.logo.h > 0) {
    const k = a.logo.h / b.logo.h;
    out.push(logo.animate([{ transform: `translate(${a.logo.x - b.logo.x}px, ${a.logo.y - b.logo.y}px) scale(${k})`, transformOrigin: "0 0" }, { transform: "none", transformOrigin: "0 0" }], opts));
  }
  // The Play bar, health line and tabs glide from where they were; the tab's content rides with the tabs.
  const tabsShift = (a.below[".ghub__tabbar"] ?? a.hero) - (b.below[".ghub__tabbar"] ?? b.hero);
  for (const sel of BELOW) {
    const el = page.querySelector<HTMLElement>(sel);
    const d = (a.below[sel] ?? 0) - (b.below[sel] ?? 0);
    if (el && Math.abs(d) >= 1) out.push(el.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], opts));
  }
  const body = page.querySelector<HTMLElement>(".ghub__body");
  if (body && Math.abs(tabsShift) >= 1) out.push(body.animate([{ transform: `translateY(${tabsShift}px)` }, { transform: "none" }], opts));
  // The recommended settings line moves exactly like the health line above it.
  const health = (a.below[".ghealth"] ?? 0) - (b.below[".ghealth"] ?? 0);
  const lineNow = page.querySelector<HTMLElement>(LINE);
  if (lineNow && !a.line) {
    out.push(lineNow.animate([{ transform: `translateY(${health}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], opts));
  } else if (lineNow && a.line && b.line && (Math.abs(a.line.y - b.line.y) >= 1 || a.line.opacity < 1)) {
    out.push(lineNow.animate([{ transform: `translateY(${a.line.y - b.line.y}px)`, opacity: a.line.opacity }, { transform: "none", opacity: 1 }], opts));
  } else if (!lineNow && a.line) {
    // Placed within the page, not the window, so it moves with the page when that moves too.
    const r = hero.getBoundingClientRect();
    const p = page.getBoundingClientRect();
    const ghost = a.line.copy;
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.assign(ghost.style, { position: "absolute", top: `${r.top - p.top + a.line.y}px`, left: `${r.left - p.left + a.line.x}px`, width: `${a.line.w}px`, margin: "0", zIndex: "2", pointerEvents: "none" });
    page.appendChild(ghost);
    const fade = ghost.animate(
      [
        { transform: "none", opacity: a.line.opacity },
        // Gone before halfway; its place isn't set here, so it keeps its distance to the line above
        { opacity: 0, offset: 0.45 },
        { transform: `translateY(${-health}px)`, opacity: 0 },
      ],
      opts,
    );
    const gone = () => ghost.remove();
    fade.finished.then(gone, gone);
    out.push(fade);
  }
  return out;
}

// ------------------------------------------------------------------ page

/** Updates automatic updates tried this session: a failed one isn't retried until Stellar reopens. */
const autoTried = new Set<string>();

/** Keeps installed projects current when the user has turned on automatic updates. */
function useAutoUpdate(hub: GtaHub | undefined) {
  const latest = useLatest();
  const a = useGtaActions();
  useEffect(() => {
    if (!hub?.settings.autoUpdate || hub.projects.some((p) => p.running || p.busy)) return;
    const next = hub.projects.find((p) => p.present && hasUpdate(p, latest[p.id]) && !autoTried.has(`${p.id}@${latest[p.id]?.tag}`));
    if (!next) return;
    autoTried.add(`${next.id}@${latest[next.id]?.tag}`);
    a.install(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hub, latest]);
}

/** An old tab's link: where it lives now. A log link opens that build's log. */
function Moved({ tab, id }: { tab: string; id?: string }) {
  const [params] = useSearchParams();
  const openLog = useLogWindow((s) => s.open);
  const build = params.get("build");
  useEffect(() => {
    if (tab === "logs" && build) openLog(build);
  }, [tab, build, openLog]);
  return <Navigate replace to={tab === "projects" && id ? `/gta6/builds/${id}` : MOVED[tab]} />;
}

export function GtaHubPage() {
  const { tab = "", id } = useParams();
  const nav = useNavigate();
  const q = useHub();
  // Keeps the update check running in the background while the hub is open.
  useUpdates();
  const tabsRef = useTabIndicator("gta6");
  // Changing tabs: the banner resizes and everything glides, with only transforms and one clip moving (bannerMove).
  const pageRef = useRef<HTMLDivElement>(null);
  const prevTab = useRef(tab);
  const anims = useRef<Animation[]>([]);
  const laid = useRef<Layout | null>(null);
  // Another tab picked: read where everything is on screen now, counting any move still going.
  useEffect(() => {
    const note = () => {
      const page = pageRef.current;
      const now = page && layoutOf(page);
      if (!now) return;
      laid.current = now;
      const t = getComputedStyle(page).transform;
      if (t !== "none") move.from -= new DOMMatrix(t).m42;
    };
    move.before = note;
    return () => {
      if (move.before === note) move.before = undefined;
    };
  }, []);
  // Where everything was, kept current while nothing moves (a window resize, a logo loading).
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const keep = () => {
      if (anims.current.every((a) => a.playState !== "running")) laid.current = layoutOf(page);
    };
    keep();
    const ro = new ResizeObserver(keep);
    const hero = page.querySelector(".ghero");
    if (hero) ro.observe(hero);
    const logo = page.querySelector(LOGO);
    if (logo) ro.observe(logo);
    return () => ro.disconnect();
  });
  useLayoutEffect(() => {
    if (prevTab.current === tab) return;
    const from = prevTab.current;
    prevTab.current = tab;
    const page = pageRef.current;
    if (!page) return;
    anims.current.forEach((x) => x.cancel());
    anims.current = [];
    page.querySelectorAll(`:scope > ${LINE}`).forEach((x) => x.remove());
    // End any picture drift now so its new place is read as at rest.
    page.querySelector(".ghero > img")?.getAnimations().forEach((x) => x.finish());
    const before = laid.current;
    const after = layoutOf(page);
    laid.current = after;
    const body = page.querySelector<HTMLElement>(".ghub__body");
    const calm = calmMotion();
    if (move.kind !== "live" || calm || !body) return;
    const x = TABS.findIndex((t) => t.id === tab) > TABS.findIndex((t) => t.id === from) ? 24 : -24;
    anims.current.push(body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" }));
    const slide = slideIn(body, { x, y: 0 }, { duration: 420, prop: "offset" });
    if (slide) anims.current.push(slide);
    // Past the banner the scroll carries the move (App.tsx); otherwise jump to the top and glide from there.
    let glide = move.glide;
    let scrolled = glide ? 0 : move.from;
    const main = document.getElementById("main");
    if (glide && before && after && main) {
      const shift = (after.below[".ghub__tabbar"] ?? 0) - (before.below[".ghub__tabbar"] ?? 0);
      const shows = Math.max(before.hero, before.below[".ghub__tabbar"] ?? 0);
      if (Math.abs(shift) >= 1 && move.from < shows) {
        glide = false;
        move.carried = true;
        scrolled = move.from;
        main.scrollTop = 0;
      }
    }
    if (before && after && !glide) anims.current.push(...bannerMove(page, before, after, scrolled));
  }, [tab]);
  useGtaListenersOnce();
  useAutoUpdate(q.data);
  const hub = q.data;

  if (tab in MOVED) return <Moved tab={tab} id={id} />;
  if (!isDesktop) return <div className="page"><EmptyState title="Open the Stellar app">The GTA VI hub runs in the desktop app</EmptyState></div>;
  if (q.isError) return <div className="page"><EmptyState title="Couldn't open the hub" action={<button className="btn" onClick={() => q.refetch()}>Try again</button>}>{(q.error as Error).message}</EmptyState></div>;
  if (q.isLoading || !hub) return <div className="page page--detail ghub"><SkelDetail label="Loading the GTA VI hub" /></div>;

  if (tab === "builds" && id) {
    return (
      <div className="page page--detail ghub" ref={pageRef}>
        <ProjectPage key={id} hub={hub} id={id} />
        <PcSetupDialog />
        <LaunchGate />
      </div>
    );
  }

  // A mod from the market: its own plain page, like a build's.
  if (tab === "mods" && id) {
    return (
      <div className="page ghub gmodpage" ref={pageRef}>
        <ModPage key={id} hub={hub} id={id} />
      </div>
    );
  }

  const known = TABS.some((t) => t.id === tab);
  const { current } = currentProject(hub);
  return (
    <div className="page page--detail ghub" ref={pageRef}>
      <article aria-labelledby="gta-title">
        <HubHero compact={tab !== ""} />
        <LaunchBar hub={hub} />
        <HealthLine hub={hub} p={current} />
        <RecommendLine hub={hub} active={tab === ""} />
        <div className="ghub__tabbar">
          <nav className="page-tabs" aria-label="GTA VI hub" ref={tabsRef}>
            {TABS.map((t) => (
              <NavLink key={t.id} to={t.id ? `/gta6/${t.id}` : "/gta6"} end={!t.id} className="page-tabs__tab">
                {t.label}
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="ghub__body" key={tab}>
          {!known ? (
            <EmptyState title="Nothing here" action={<button className="btn" onClick={() => nav("/gta6")}>Back to the hub</button>} />
          ) : tab === "" ? (
            <PlayHome hub={hub} />
          ) : tab === "builds" ? (
            <ProjectsTab hub={hub} />
          ) : tab === "saves" ? (
            <SavesTab hub={hub} />
          ) : tab === "mods" ? (
            <ModsTab hub={hub} />
          ) : tab === "multiplayer" ? (
            <MultiplayerTab hub={hub} />
          ) : (
            <HubSettings hub={hub} />
          )}
        </div>
      </article>
      <PcSetupDialog />
      <LaunchGate />
    </div>
  );
}

/** Hub settings: PC setup, with what's missing at a glance. */
/** This PC: the settings that fit it, then what the builds need on it. */
function PcSettingsRow({ hub, current }: { hub: GtaHub; current: GtaProjectView | undefined }) {
  const q = usePcChecks();
  const missing = useMissing();
  const open = usePcSetup((s) => s.set);
  const warn = (q.data ?? []).filter((c) => c.status === "warn").length;
  const put = useSetting("gtaHidden").length + (useSetting("gtaRecHidden") ? 1 : 0);
  const set = useSettings((s) => s.set);
  return (
    <section className="gsec" aria-labelledby="set-pc">
      <h2 id="set-pc" className="section-title">This PC</h2>
      <div className="card">
        {current && <RecommendRow hub={hub} p={current} />}
        <SettingRow label="PC setup" desc="Runtimes, driver and Windows settings the builds need">
          {missing.length ? (
            <span className="gstate is-warn"><Warning size={15} weight="fill" /> {missing.length} missing</span>
          ) : warn ? (
            <span className="gstate is-warn"><Warning size={15} weight="fill" /> {warn} to look at</span>
          ) : q.data ? (
            <span className="gstate is-ok"><CheckCircle size={15} weight="fill" /> Ready</span>
          ) : null}
          <button className="btn btn--sm" onClick={() => open(true)}>Open</button>
        </SettingRow>
        {put > 0 && (
          <SettingRow label="Hidden messages" desc="Warnings and tips you closed with their cross">
            <span className="faint">{put} hidden</span>
            <button
              className="btn btn--sm"
              onClick={() => {
                set("gtaHidden", []);
                set("gtaRecHidden", false);
                useUi.getState().toast({ title: "Everything is back", tone: "ok" });
              }}
            >
              Show again
            </button>
          </SettingRow>
        )}
      </div>
    </section>
  );
}
