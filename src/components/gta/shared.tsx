// Shared state, queries and actions for the GTA VI hub.
import { GpuMaker } from "@/components/game/PlatformLogo";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { move } from "@/app/nav";
import { ChevronLeft } from "@/components/icons";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api, events, isDesktop, on } from "@/services/api";
import { useUi } from "@/stores/ui";
import { CachedImage } from "@/components/game/CachedImage";
import { useGtaInfo } from "@/pages/StoreDiscover";
import { useSettings } from "@/stores/settings";
import { formatBytes } from "@/utils/format";
import type { OnlineNews, GtaDiagnosis, GtaHub, GtaLatest, GtaModFolder, GtaProgress, GtaProjectView, GtaSettings, PwInstall, PwInstalled } from "@/types";

export const gk = {
  hub: ["gta", "hub"] as const,
  updates: ["gta", "updates"] as const,
  saves: ["gta", "saves"] as const,
  mods: ["gta", "mods"] as const,
  mp: ["gta", "mp"] as const,
  mpServers: (id: string) => ["gta", "mp-servers", id] as const,
  modStatus: ["gta", "mod-status"] as const,
  community: ["gta", "community"] as const,
  communityInstalled: ["gta", "community-installed"] as const,
  communityLatest: ["gta", "community-latest"] as const,
  folders: ["gta", "folders"] as const,
  port: ["gta", "port"] as const,
  releases: (id: string) => ["gta", "releases", id] as const,
  running: ["gta", "running"] as const,
  foreign: ["gta", "foreign-builds"] as const,
};

export function useHub() {
  return useQuery({ queryKey: gk.hub, queryFn: api.gtaHub, enabled: isDesktop, staleTime: 10_000 });
}

export function useUpdates() {
  const hub = useHub().data;
  return useQuery({ queryKey: gk.updates, queryFn: () => api.gtaCheckUpdates(false), enabled: isDesktop && !!hub && hub.settings.checkUpdates, staleTime: 15 * 60_000 });
}

export function useLatest(): Record<string, GtaLatest> {
  const data = useUpdates().data;
  // A skipped version changes what counts as an update, so whoever asks for the newest hears about that too.
  useSkips((s) => s.map);
  return useMemo(() => Object.fromEntries((data ?? []).map((l) => [l.id, l])), [data]);
}

/** Versions the user chose to skip, per project. A newer release shows as an update again. */
interface SkipState {
  map: Record<string, string>;
  skip: (id: string, tag: string) => void;
}
const SKIP_KEY = "stellar.gta.skipped";
export const useSkips = create<SkipState>((set, get) => ({
  map: (() => {
    try {
      return JSON.parse(localStorage.getItem(SKIP_KEY) ?? "{}");
    } catch {
      return {};
    }
  })(),
  skip: (id, tag) => {
    const map = { ...get().map, [id]: tag };
    localStorage.setItem(SKIP_KEY, JSON.stringify(map));
    set({ map });
  },
}));

/** An update is available when the newest release differs from the installed one and wasn't skipped. */
export function hasUpdate(p: GtaProjectView, latest?: GtaLatest) {
  return !!(p.installed && latest?.tag && latest.tag !== p.installed.version && latest.behind !== false && useSkips.getState().map[p.id] !== latest.tag);
}

/** A build's version in words: up to date only when it really is the newest. */
export function versionNote(p: GtaProjectView, latest?: GtaLatest) {
  const v = p.installed!.version;
  if (hasUpdate(p, latest)) return `${v}, ${latest!.tag} is out`;
  if (!latest?.tag) return v;
  if (latest.tag === v || latest.behind === false) return `${v}, up to date`;
  return `${v}, ${latest.tag} skipped`;
}

// ------------------------------------------------------------------ what's being done right now

/** Everything a button in the hub is doing, by what it's about. It outlives the page, so leaving and coming back still shows it. */
export const useWorking = create<{ map: Record<string, string> }>(() => ({ map: {} }));

/** Does one thing at a time for a key: pressed again meanwhile, nothing happens. */
export async function during<T>(key: string, what: string, run: () => Promise<T>): Promise<T | undefined> {
  if (useWorking.getState().map[key]) return undefined;
  useWorking.setState((s) => ({ map: { ...s.map, [key]: what } }));
  try {
    return await run();
  } finally {
    useWorking.setState((s) => {
      const map = { ...s.map };
      delete map[key];
      return { map };
    });
  }
}

// ------------------------------------------------------------------ live install progress

/** A progress report, with how fast the download is going (bytes a second, smoothed). */
export type LiveProgress = GtaProgress & { at: number; rate: number; /** What had arrived at `at`. */ mark: number };
interface ProgressState {
  map: Record<string, LiveProgress>;
  put: (p: GtaProgress) => void;
  clear: (id: string) => void;
}
export const useGtaProgress = create<ProgressState>((set) => ({
  map: {},
  put: (p) =>
    set((s) => {
      const before = s.map[p.id];
      const at = performance.now();
      let rate = 0;
      if (before && before.stage === "download" && p.stage === "download" && p.received >= before.received) {
        const dt = at - before.at;
        // Reports closer together than this say little about speed: keep the earlier mark.
        if (dt < 400) return { map: { ...s.map, [p.id]: { ...p, at: before.at, mark: before.mark, rate: before.rate } } };
        const now = (Math.max(0, p.received - before.mark) / dt) * 1000;
        rate = before.rate ? before.rate * 0.7 + now * 0.3 : now;
      }
      return { map: { ...s.map, [p.id]: { ...p, at, rate, mark: p.received } } };
    }),
  clear: (id) =>
    set((s) => {
      const m = { ...s.map };
      delete m[id];
      return { map: m };
    }),
}));

/** "3 min left", from what's left and how fast it's going. Nothing while the speed isn't known. */
export function timeLeft(p: LiveProgress) {
  if (p.stage !== "download" || !p.rate || p.total <= p.received) return null;
  const sec = (p.total - p.received) / p.rate;
  if (sec < 50) return "under a minute left";
  if (sec < 3600) return `${Math.round(sec / 60)} min left`;
  return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min left`;
}

/** The build waiting to start while a window asks about something this PC is missing. */
/** In the hidden messages: the window that asks before playing on a PC that lacks something. */
export const GATE = "gate";
export const useLaunchGate = create<{ p: GtaProjectView | null; set: (p: GtaProjectView | null) => void }>((set) => ({ p: null, set: (p) => set({ p }) }));

/** The "what went wrong" window: which build it's about, and what the build said when it stopped. */
export interface HelpCase {
  id: string;
  reason: string | null;
  fixes: string[];
  diagnosis?: GtaDiagnosis | null;
}
export const useHelp = create<{ now: HelpCase | null; open: (c: HelpCase | null) => void }>((set) => ({ now: null, open: (now) => set({ now }) }));
/** What to try when nothing says what went wrong, likeliest first. */
export const USUAL_FIXES = ["other-console", "pc-setup", "repair", "driver"];

/** Which build's log is open in the log window, if any. */
export const useLogWindow = create<{ id: string | null; open: (id: string | null) => void }>((set) => ({ id: null, open: (id) => set({ id }) }));

/** Running builds with what they're doing. Polled every second while one runs. */
export function useRunning(active: boolean) {
  return useQuery({ queryKey: gk.running, queryFn: api.gtaRunning, enabled: isDesktop && active, refetchInterval: active ? 1000 : false });
}

interface LaunchEvent {
  id: string;
  stage: "exited" | "failed" | "crashed";
  code: number | null;
  secs: number;
  reason: string | null;
  fixes?: string[];
  diagnosis?: GtaDiagnosis | null;
}

let listening = false;
/** Installs keep running when the user leaves the hub, so the listeners live for the whole app. */
export function ensureGtaListeners(qc: QueryClient) {
  if (listening || !isDesktop) return;
  listening = true;
  on<GtaProgress>(events.gtaProgress, (p) => {
    const st = useGtaProgress.getState();
    if (p.stage === "done" || p.stage === "cancelled" || p.stage === "error") {
      st.clear(p.id);
      return;
    }
    st.put(p);
  });
  on<LaunchEvent>(events.gtaLaunch, (e) => {
    // A session's end changes its frame rate, the health check and the crash card.
    qc.invalidateQueries({ queryKey: ["gta", "health"] });
    if (e.stage === "exited") return;
    const name = (qc.getQueryData(gk.hub) as { projects?: GtaProjectView[] } | undefined)?.projects?.find((p) => p.id === e.id)?.name ?? "The build";
    useUi.getState().toast({
      title: e.stage === "crashed" ? `${name} crashed` : `${name} stopped`,
      body: e.diagnosis?.title ?? e.reason ?? undefined,
      tone: "danger",
      sticky: true,
      action: { label: "See fixes", run: () => useHelp.getState().open({ id: e.id, reason: e.reason, fixes: e.fixes?.length ? e.fixes : USUAL_FIXES, diagnosis: e.diagnosis }) },
    });
  });
  on<OnlineNews>(events.gtaOnline, (n) => useUi.getState().toast({ ...n, tone: "warn", sticky: true }));
  on<string>(events.gtaChanged, () => {
    qc.invalidateQueries({ queryKey: gk.hub });
    // An install or update changes what counts as new.
    qc.invalidateQueries({ queryKey: gk.updates });
    qc.invalidateQueries({ queryKey: gk.saves });
    qc.invalidateQueries({ queryKey: gk.mods });
    qc.invalidateQueries({ queryKey: gk.modStatus });
    qc.invalidateQueries({ queryKey: gk.folders });
    qc.invalidateQueries({ queryKey: ["gta", "health"] });
  });
}

// ------------------------------------------------------------------ actions

/** Whether another launcher has built enough more of a build's shaders to be worth copying. */
export const shadersToCopy = (b: { cacheBytes: number; oursBytes: number | null }) => b.cacheBytes > 200 * 1048576 && (b.oursBytes ?? 0) < b.cacheBytes * 0.6;

export function useGtaActions() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const fail = (title: string) => (e: unknown) => toast({ title, body: String((e as Error)?.message ?? e), tone: "danger" });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: gk.saves });
    qc.invalidateQueries({ queryKey: gk.mods });
    qc.invalidateQueries({ queryKey: gk.folders });
    return qc.invalidateQueries({ queryKey: gk.hub });
  };
  /** Why a change to a build's files failed; offers to close a program still running behind the scenes. */
  const blocked = async (p: GtaProjectView, title: string, e: unknown, carryOn: string, again: () => unknown) => {
    const exe = await api.gtaLeftover(p.id).catch(() => null);
    if (!exe) return fail(title)(e);
    const close = async (force: boolean) => {
      useGtaProgress.getState().put({ id: p.id, stage: "setup", received: 0, total: 0, message: `Closing ${exe}` });
      try {
        const closed = await api.gtaCloseLeftover(p.id, force);
        useGtaProgress.getState().clear(p.id);
        if (closed) return void again();
        toast({
          title: `${exe} is still open`,
          body: "It may be asking you something and anything unsaved is lost if you force it",
          tone: "warn",
          action: { label: `Force close and ${carryOn}`, run: () => void close(true) },
        });
      } catch (err) {
        useGtaProgress.getState().clear(p.id);
        fail(`Couldn't close ${p.name}`)(err);
      }
    };
    toast({ title, body: `${exe} is still running in the background`, tone: "warn", action: { label: `Close it and ${carryOn}`, run: () => void close(false) } });
  };
  /** After a first install: shaders another launcher already built can be copied, if the player wants that. */
  const offerShaders = async (p: GtaProjectView) => {
    const all = await qc.fetchQuery({ queryKey: gk.foreign, queryFn: api.gtaForeignBuilds, staleTime: 0 }).catch(() => []);
    const from = all.find((b) => b.project === p.id && shadersToCopy(b));
    if (from)
      toast({
        title: `Copy ${p.name}'s shaders?`,
        body: `${from.launcherName} already built ${formatBytes(from.cacheBytes)} of them so the first start would be much quicker`,
        tone: "info",
        sticky: true,
        action: { label: "Copy shaders", run: () => void actions.copyShaders(p) },
      });
  };
  const actions = {
    refresh,
    install: (p: GtaProjectView, tag?: string): Promise<{ version: string; verified: boolean; needsSetup: boolean } | null> => {
      const update = !!p.installed;
      const repair = !!tag && tag === p.installed?.version;
      useGtaProgress.getState().put({ id: p.id, stage: "download", received: 0, total: 0, message: "Starting…" });
      return api
        .gtaInstall(p.id, tag)
        .then((r) => {
          // A version picked by hand that isn't the newest stays, or automatic updates would undo it.
          const newest = qc.getQueryData<GtaLatest[]>(gk.updates)?.find((l) => l.id === p.id)?.tag;
          if (tag && newest && r.version !== newest) useSkips.getState().skip(p.id, newest);
          toast({
            title: repair ? `${p.name} ${r.version} repaired` : tag && update ? `${p.name} switched to ${r.version}` : update ? `${p.name} updated to ${r.version}` : `${p.name} ${r.version} installed`,
            body: r.verified ? "Checked against its authors' checksum" : undefined,
            tone: "ok",
          });
          refresh();
          if (!update) void offerShaders(p);
          return r;
        })
        .catch((e) => {
          useGtaProgress.getState().clear(p.id);
          if (!String((e as Error)?.message).includes("cancelled"))
            void blocked(p, update ? `Couldn't update ${p.name}` : `Couldn't install ${p.name}`, e, update ? "update" : "install", () => actions.install(p, tag));
          refresh();
          return null;
        });
    },
    cancel: (p: GtaProjectView) => api.gtaCancel(p.id),
    /** Copies the shaders American's Launcher already built for this build. Only ever because the player asked. */
    copyShaders: (p: GtaProjectView) =>
      api
        .gtaImportCache(p.id)
        .then(() => toast({ title: `${p.name}'s shaders are copied`, body: "The next start takes minutes instead of half an hour", tone: "ok" }))
        .catch((e) => {
          if (!String((e as Error)?.message ?? e).startsWith("Stopped")) fail("Couldn't copy the shaders")(e);
        })
        .finally(() => {
          useGtaProgress.getState().clear(p.id);
          qc.invalidateQueries({ queryKey: gk.foreign });
        }),
    /** Starts a build; warns first when the PC lacks something required, unless `anyway` is set. */
    launch: (p: GtaProjectView, anyway = false) => {
      const checks = qc.getQueryData<{ id: string; group: string; status: string }[]>(["gta", "pc"]) ?? [];
      if (!anyway && !useSettings.getState().s.gtaHidden.includes(GATE) && checks.some((c) => c.group === "needed" && c.status === "missing" && !c.id.startsWith("setup:"))) {
        useLaunchGate.getState().set(p);
        return Promise.resolve();
      }
      const firstTime = !p.installed?.launches;
      // "Starting" from the press until the hub says it runs: saves and settings are put in place first.
      return during(`run:${p.id}`, "Starting", () =>
        api
          .gtaLaunch(p.id)
          .then(() => {
            // Only the first start needs the warning; after that it's a couple of minutes at most.
            if (firstTime) toast({ title: `Starting ${p.name}`, body: "The first start builds shaders and can take up to half an hour", tone: "info" });
            return refresh();
          })
          .catch(fail(`Couldn't start ${p.name}`)),
      );
    },
    // Already closed: nothing to stop, so just bring the Play button back.
    stop: (p: GtaProjectView) =>
      during(`run:${p.id}`, "Stopping", () =>
        api
          .gtaStop(p.id)
          .then(refresh)
          .catch((e) => (String((e as Error)?.message ?? e).includes("isn't running") ? refresh() : fail("Couldn't stop it")(e))),
      ),
    setup: (p: GtaProjectView) =>
      api
        .gtaSetup(p.id)
        .then(() => toast({ title: `${p.name} setup opened`, body: "Answer its questions in the console window", tone: "info" }))
        .catch(fail("Couldn't run setup")),
    companion: (p: GtaProjectView) => api.gtaCompanion(p.id).catch(fail("Couldn't open it")),
    uninstall: (p: GtaProjectView): Promise<void> => {
      useGtaProgress.getState().put({ id: p.id, stage: "remove", received: 0, total: 0, message: null });
      return api
        .gtaUninstall(p.id)
        .then(() => {
          if (p.custom || p.theirs) toast({ title: `${p.name} removed`, body: "Its files are still on your PC", tone: "ok" });
          else toast({ title: `${p.name} uninstalled`, body: p.place === "own" ? "Its saves are backed up under Saves" : undefined, tone: "ok" });
        })
        .catch((e) => blocked(p, p.custom || p.theirs ? `Couldn't remove ${p.name}` : `Couldn't uninstall ${p.name}`, e, p.custom || p.theirs ? "remove" : "uninstall", () => actions.uninstall(p)))
        .finally(() => {
          useGtaProgress.getState().clear(p.id);
          refresh();
        });
    },
    /** Moves a build into another folder, usually on a drive with more room. */
    move: (p: GtaProjectView, to: string): Promise<void> => {
      useGtaProgress.getState().put({ id: p.id, stage: "move", received: 0, total: 0, message: null });
      return api
        .gtaMove(p.id, to)
        .then((dir) => toast({ title: `${p.name} moved`, body: dir, tone: "ok" }))
        .catch((e) => {
          if (!String((e as Error)?.message).includes("cancelled")) void blocked(p, `Couldn't move ${p.name}`, e, "move", () => actions.move(p, to));
        })
        .finally(() => {
          useGtaProgress.getState().clear(p.id);
          refresh();
        });
    },
    shortcut: (p: GtaProjectView) =>
      api
        .gtaShortcut(p.id)
        .then(() => toast({ title: "Shortcut added to your desktop", body: `It opens Stellar and starts ${p.name}`, tone: "ok" }))
        .catch(fail("Couldn't add the shortcut")),
    /** Copies what a build's helpers ask for first: versions, graphics card, settings and the log. */
    helpReport: (p: GtaProjectView) =>
      api
        .gtaHelpReport(p.id)
        .then((text) => navigator.clipboard.writeText(text))
        .then(() => toast({ title: "Report copied", body: "Your user name and folders are left out", tone: "ok" }))
        .catch(fail("Couldn't copy the report")),
    favorite: (p: GtaProjectView, on: boolean) => api.gtaSetFavorite(p.id, on).then(refresh),
    open: (path: string) => api.gtaOpen(path).catch(fail("Couldn't open the folder")),
  };
  return actions;
}

/** Saves hub settings and refreshes whatever they affect. Returns the game folder check. */
/** Says what didn't work, with the reason underneath. */
export function useFail() {
  const toast = useUi((s) => s.toast);
  return (title: string) => (e: unknown) => toast({ title, body: String((e as Error)?.message ?? e), tone: "danger" });
}

export function useSaveSettings(hub: GtaHub) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  return (patch: Partial<GtaSettings>) => {
    // Shown at once; the hub is read again once the change is saved.
    qc.setQueryData(gk.hub, (old: GtaHub | undefined) => (old ? { ...old, settings: { ...old.settings, ...patch } } : old));
    return api
      .gtaSetSettings({ ...hub.settings, ...patch })
      .then((check) => {
        qc.invalidateQueries({ queryKey: gk.hub });
        // The console profile, the game folder and frame generation are all part of the health check.
        qc.invalidateQueries({ queryKey: ["gta", "health"] });
        if ("prereleases" in patch || "gpu" in patch) qc.invalidateQueries({ queryKey: gk.updates });
        return check;
      })
      .catch((e) => {
        qc.invalidateQueries({ queryKey: gk.hub });
        toast({ title: "Couldn't save", body: (e as Error).message, tone: "danger" });
        return null;
      });
  };
}

/** The build Play starts: the one picked, else the one played last. */
export function currentProject(hub: GtaHub) {
  const installed = hub.projects.filter((p) => p.installed && p.present);
  const last = [...installed].sort((a, b) => (b.installed!.lastPlayed ?? b.installed!.installedAt) - (a.installed!.lastPlayed ?? a.installed!.installedAt))[0];
  return { installed, current: installed.find((p) => p.id === hub.settings.defaultProject) ?? last };
}

export function useGtaListenersOnce() {
  const qc = useQueryClient();
  ensureGtaListeners(qc);
}

// ------------------------------------------------------------------ visuals

/** Each project gets one of the game's official images as art, handed out in catalog order. */
export function useProjectArt(id: string): string | null {
  const info = useGtaInfo().data;
  const projects = useHub().data?.projects;
  const pool = [...(info?.screenshots ?? []), ...(info?.hero ? [info.hero] : [])];
  if (!pool.length) return null;
  let i = projects?.findIndex((p) => p.id === id) ?? -1;
  if (i < 0) {
    i = 0;
    for (const c of id) i = (i * 31 + c.charCodeAt(0)) >>> 0;
  }
  return pool[i % pool.length];
}

/** A project's own icon, as its authors publish it. Projects without one show their initial. */
export function projectIcon(p: GtaProjectView) {
  return p.icon ?? null;
}

/** Each build without an icon gets one muted colour, the same everywhere; others get one picked from their name. */
const BUILD_HUES: Record<string, number> = {
  larpcity: 268,
  "larp-amd": 38,
  "kestrel-next": 172,
  gimzzy: 336,
  foxhound: 18,
  cnf: 214,
  vodka: 24,
  minixs: 222,
  justcity: 150,
  revictory: 290,
  darner: 196,
};
export function buildHue(id: string) {
  if (id in BUILD_HUES) return BUILD_HUES[id];
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** A project's icon. With a name it becomes a card: the icon over a soft blur of itself. */
export function ProjectArt({ p, children, className = "", name = true }: { p: GtaProjectView; children?: ReactNode; className?: string; name?: boolean }) {
  const icon = projectIcon(p);
  // Without its own icon: a colour bead in the build's colour.
  const mark = icon ? (
    <span className="gicon" aria-hidden="true">
      <span className="gicon__letter">{p.name.charAt(0)}</span>
      <CachedImage url={icon} alt="" />
    </span>
  ) : (
    <span className="gicon gicon--gen" style={{ "--h": buildHue(p.id) } as CSSProperties} aria-hidden="true" />
  );
  if (!name) return <div className={`gart gart--icon ${className}`}>{mark}</div>;
  return (
    <div className={`gart gart--card ${className}`}>
      {icon && <span className="gart__wash" aria-hidden="true"><CachedImage url={icon} alt="" /></span>}
      <span className="gart__id">
        {mark}
        <span className="gart__name">{p.name}</span>
      </span>
      {children}
    </div>
  );
}

export const GPU_NAMES: Record<string, string> = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel Arc", unknown: "your graphics card" };

/** "NVIDIA GeForce RTX 4060 Ti" becomes "RTX 4060 Ti". */
export function shortGpu(name: string | undefined) {
  if (!name) return null;
  return name.replace(/^(NVIDIA|AMD|Intel\(R\)|Intel)\s+/i, "").replace(/^(GeForce|Radeon\(TM\)|Radeon|Arc\(TM\)|Arc)\s+/i, "").trim() || name;
}

export function GpuChips({ gpus, mine }: { gpus: string[]; mine?: string }) {
  return (
    <span className="gtags" aria-label={`Built for ${gpus.map((g) => GPU_NAMES[g] ?? g).join(", ")}`}>
      {gpus.map((g) => (
        <span key={g} className={`gtag ${g === mine ? "is-mine" : ""}`} data-tip={g === mine ? "Your graphics card" : undefined}>
          {GPU_NAMES[g] ? <GpuMaker vendor={g} size={11} /> : g}
        </span>
      ))}
    </span>
  );
}

/** PortWatch community score as a number with a short bar under it. */
export function Score({ score, label = "Community score" }: { score: number | null | undefined; label?: string }) {
  const s = typeof score === "number" ? Math.max(0, Math.min(100, score)) : null;
  const tone = s == null ? "none" : s >= 80 ? "good" : s >= 50 ? "fair" : "low";
  return (
    <span className={`gscore is-${tone}`} data-tip={label} aria-label={s == null ? `${label}: none yet` : `${label}: ${Math.round(s)} out of 100`}>
      <span className="gscore__num" aria-hidden="true">{s == null ? "–" : Math.round(s)}</span>
      <span className="gscore__bar" aria-hidden="true"><span style={{ width: `${s ?? 0}%` }} /></span>
    </span>
  );
}

// ------------------------------------------------------------------ PortWatch

export interface PortBuild {
  key: string;
  name: string;
  repo: string | null;
  status: string;
  score: number | null;
  reached: string | null;
  fps: number | null;
  fpsRange: [number, number] | null;
  render: number | null;
  vramGb: number | null;
  ramGb: number | null;
  rt: boolean | null;
  testers: number;
  reports: number;
  withEvidence: number;
  vendors: string[];
  crashesPerHour: number | null;
  worksShare: number | null;
}

export interface PortData {
  updated: string | null;
  note: string | null;
  reference: string | null;
  testers: number;
  reports: number;
  builds: PortBuild[];
}

export function parsePort(v: any): PortData {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const builds: PortBuild[] = Object.entries<any>(v?.builds ?? {}).map(([key, b]) => ({
    key,
    name: String(b?.name ?? key),
    repo: typeof b?.repo === "string" ? b.repo : null,
    status: String(b?.status ?? "unknown"),
    score: num(b?.lab?.score),
    reached: typeof b?.lab?.reached === "string" ? b.lab.reached : null,
    fps: num(b?.gta?.fps),
    fpsRange: Array.isArray(b?.fpsRange) && b.fpsRange.length === 2 ? [Number(b.fpsRange[0]), Number(b.fpsRange[1])] : null,
    render: num(b?.lab?.tracks?.render ?? b?.gta?.render),
    vramGb: num(b?.gta?.vramGb),
    ramGb: num(b?.gta?.ramGb),
    rt: typeof b?.gta?.rt === "boolean" ? b.gta.rt : typeof b?.rt === "boolean" ? b.rt : null,
    testers: num(b?.testers) ?? 0,
    reports: num(b?.reports) ?? 0,
    withEvidence: num(b?.withEvidence) ?? 0,
    vendors: Object.keys(b?.byVendor ?? {}),
    crashesPerHour: num(b?.crashesPerHour),
    worksShare: num(b?.worksShare),
  }));
  return {
    updated: v?.updated ?? null,
    note: v?.note ?? null,
    reference: v?.reference ?? null,
    testers: num(v?.totals?.testers) ?? 0,
    reports: num(v?.totals?.reports) ?? 0,
    builds,
  };
}

export function usePort() {
  const q = useQuery({ queryKey: gk.port, queryFn: () => api.gtaPortStatus(false).then(parsePort), enabled: isDesktop, staleTime: 10 * 60_000 });
  return q;
}

export const STAGES: Record<string, string> = {
  loads: "Starts",
  boots: "First frame",
  menu: "Main menu",
  world: "In world",
  playable: "Playable",
  complete: "Complete",
  groundwork: "Groundwork",
};

/** The newest version of each installed market mod, straight from its creator's releases. */
export function usePwLatest(enabled = true) {
  return useQuery({ queryKey: gk.communityLatest, queryFn: () => api.gtaPortwatchLatest(false), enabled, staleTime: 15 * 60_000 }).data;
}

/** The version a mod can be updated to, or null when it has the newest ("v1.2" equals "1.2"). */
export function pwUpdate(x: PwInstalled | undefined, latest: Record<string, string> | undefined): string | null {
  const plain = (v: string) => v.trim().toLowerCase().replace(/^v(?=\d)/, "");
  const tag = x && latest?.[x.id];
  return tag && plain(tag) !== plain(x.version) ? tag : null;
}

/** What was just installed is the newest there is, so nothing offers an update until a later check finds one. */
export function gotVersion(qc: QueryClient, id: string, r: PwInstall) {
  if (r.version && r.kind !== "none" && r.kind !== "vise") qc.setQueryData<Record<string, string>>(gk.communityLatest, (old) => ({ ...old, [id]: r.version }));
}

/** The way back from a mod's or build's own page: to where you came from, or to its tab if you came another way. */
export function HubBack({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate();
  const back = () => (move.last === to && window.history.state?.idx > 0 ? navigate(-1) : navigate(to));
  return (
    <button className="btn btn--ghost hub-back" onClick={back}>
      <ChevronLeft size={18} /> {label}
    </button>
  );
}

/** Turns a market mod on or off: its switch moves at once, before the files do. The caller reads the lists again. */
export function flipMod(qc: QueryClient, x: PwInstalled, on: boolean) {
  qc.setQueryData(gk.communityInstalled, (old: PwInstalled[] | undefined) => old?.map((m) => (m.id === x.id && m.dir === x.dir ? { ...m, enabled: on } : m)));
  return api.gtaPortwatchToggle(x.id, x.dir, on);
}

/** The same for a mod the player added. */
export function flipFile(qc: QueryClient, dir: string, name: string, on: boolean) {
  qc.setQueryData(gk.mods, (old: GtaModFolder[] | undefined) => old?.map((f) => (f.dir === dir ? { ...f, items: f.items.map((m) => (m.name === name ? { ...m, enabled: on } : m)) } : f)));
  return api.gtaModToggle(dir, name, on);
}
