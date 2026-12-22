// GTA VI hub: the projects catalog and a project's own page.
import { Fold } from "@/components/ui/Fold";
import { GpuMaker } from "@/components/game/PlatformLogo";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ArrowCounterClockwise, ArrowSquareOut, ArrowsClockwise, CaretRight, Check, CheckCircle, Copy, Desktop, DotsThree, DownloadSimple, Flag, FolderOpen, HardDrive, Lifebuoy, MagnifyingGlass, Heart, Play, Plus, ShieldCheck, Stop, Terminal, Trash, Warning, Wrench, X, ChevronDown, Update } from "@/components/icons";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { EmptyState, IconButton, Segmented, Switch } from "@/components/ui/Controls";
import { Chips } from "@/components/ui/Chips";
import { useListMoves } from "@/utils/listMoves";
import { CachedImage } from "@/components/game/CachedImage";
import { formatBytes, formatDate, formatHours, relativeTime } from "@/utils/format";
import { RollingNumber } from "@/components/ui/RollingNumber";
import type { GtaHub, GtaLatest, GtaProjectView } from "@/types";
import { HubBack, GATE, GPU_NAMES, GpuChips, ProjectArt, Score, gk, hasUpdate, timeLeft, useGtaActions, useWorking, useGtaProgress, useHub, useLatest, useHelp, USUAL_FIXES, useLaunchGate, useLogWindow, usePort, useProjectArt, useRunning, useSkips, type PortBuild } from "./shared";
import { useMissing, usePcSetup } from "./PcSetup";
import { useSettings } from "@/stores/settings";
import { CustomDialog } from "./Extras";
import { PortStatusTab } from "./PortStatus";
import { buildVerdict, type Verdict } from "./recommend";
import { SessionTable, useCache, useClearCache, useFixes } from "./Doctor";
import { SkelRows } from "@/components/ui/Skeleton";
import { Swap } from "@/components/ui/Swap";

// ------------------------------------------------------------------ main action button

/** A build's main button in a slot that glides to each new button's width (utils/morph). */
export function ProjectAction(props: { p: GtaProjectView; latest?: GtaLatest; size?: "sm" | "md" | "lg"; hub: GtaHub }) {
  return (
    <span className="gaction-slot" data-morph>
      <ProjectButton {...props} />
    </span>
  );
}

function ProjectButton({ p, latest, size = "md", hub }: { p: GtaProjectView; latest?: GtaLatest; size?: "sm" | "md" | "lg"; hub: GtaHub }) {
  const a = useGtaActions();
  const prog = useGtaProgress((s) => s.map[p.id]);
  // Subscribing re-renders the button the moment a version is skipped.
  useSkips((s) => s.map[p.id]);
  const skip = useSkips((s) => s.skip);
  const cls = `btn gaction ${size === "lg" ? "btn--lg" : size === "sm" ? "btn--sm" : ""}`;
  const icon = size === "sm" ? 14 : 17;
  // Settle into the new button instead of snapping, except on first show.
  const first = useRef(true);
  useEffect(() => {
    first.current = false;
  }, []);
  const swap = first.current ? undefined : "";
  const doing = useWorking((s) => s.map[`run:${p.id}`]);
  if (prog || p.busy) {
    // Downloading, installing or setting up: the button fills up, with a cancel button while it can be stopped.
    const pct = prog && (prog.stage === "download" || prog.stage === "copy" || prog.stage === "extract" || prog.stage === "move") && prog.total > 0 ? Math.min(100, (prog.received / prog.total) * 100) : null;
    // What's happening, and whether the percentage goes after it (it rolls as it climbs)
    const [verb, counted] = !prog
      ? ["Working", false]
      : prog.stage === "copy"
        ? ["Bringing over shaders", true]
        : prog.stage === "setup"
          ? ["Setting up", false]
          : prog.stage === "remove"
            ? ["Removing", false]
            : prog.stage === "move"
              ? ["Moving", true]
              : prog.stage === "download"
              ? prog.message?.startsWith("Connection")
                ? ["Reconnecting", true]
                : ["Downloading", true]
              : prog.stage === "verify"
                ? ["Checking", false]
                : ["Installing", true];
    const shown = counted && pct !== null ? `${Math.floor(pct)}%` : null;
    const text = shown ? `${verb} ${shown}` : verb;
    // Stopping is safe until the new version is being put in place.
    const canCancel = !!prog && (prog.stage === "download" || ((prog.stage === "extract" || prog.stage === "move") && pct !== null && pct < 97));
    return (
      <span key="busy" data-swap={swap} className={`${cls} gprogbtn`} role="progressbar" aria-label={`${p.name}: ${text}`} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100} data-indeterminate={pct === null || undefined}>
        <span className="gprogbtn__fill" style={pct !== null ? { translate: `${pct - 100}% 0` } : undefined} aria-hidden="true" />
        <span className="gprogbtn__text">
          {verb}
          {shown && ` ${shown}`}
        </span>
        {canCancel && (
          <button className="gprogbtn__x" onClick={() => a.cancel(p)} aria-label={`Cancel ${p.name}`} data-tip="Cancel">
            <X size={13} weight="bold" />
          </button>
        )}
      </span>
    );
  }
  if (doing) {
    return (
      <span key="doing" className={size === "lg" ? "btn btn--lg gaction grun" : cls} role="status" aria-live="polite" aria-disabled="true" data-swap={swap}>
        <span className={size === "lg" ? "grun__spin" : "spinner"} aria-hidden="true" />
        <span className={size === "lg" ? "grun__text" : undefined}>{doing}</span>
      </span>
    );
  }
  if (p.running) {
    const stop = (
      <button key="stop" data-swap={swap} className={`${cls} gaction--stop`} onClick={() => a.stop(p)}>
        <Stop size={icon} weight="fill" /> Stop
      </button>
    );
    return size === "lg" ? <RunningStatus key="run" swap={swap} p={p} onStop={() => a.stop(p)} /> : stop;
  }
  if (p.custom && !p.present) {
    // The player's own folder: Stellar can't bring it back, only they can.
    return (
      <button key="gone" data-swap={swap} className={cls} disabled data-tip={`${p.installed?.dir ?? "Its folder"} is missing`}>
        <Warning size={icon} weight="fill" /> Folder missing
      </button>
    );
  }
  if (!p.installed || !p.present) {
    const blocked = p.place === "game" && !hub.game.found;
    return (
      <button key="install" data-swap={swap} className={`${cls} btn--primary`} onClick={() => a.install(p)} disabled={blocked} data-tip={blocked ? "Choose your game folder in Settings first" : undefined}>
        <DownloadSimple size={icon} weight="bold" /> {p.installed ? "Reinstall" : "Install"}
      </button>
    );
  }
  if (hasUpdate(p, latest)) {
    const update = (
      <button key="update" data-swap={size === "lg" ? undefined : swap} className={`${cls} btn--primary`} onClick={() => a.install(p)} data-tip={`Update to ${latest!.tag}`}>
        <Update size={icon} /> {size === "lg" ? `Update to ${latest!.tag}` : "Update"}
      </button>
    );
    if (size !== "lg") return update;
    return (
      <span key="update" data-swap={swap} className="gupdate">
        {update}
        <button className="btn btn--lg gupdate__skip" onClick={() => skip(p.id, latest!.tag!)} data-tip={`Keep ${p.installed!.version} and play`}>
          Skip
        </button>
      </span>
    );
  }
  return (
    <button key="play" data-swap={swap} data-pad-start={size === "lg" ? "" : undefined} className={`${cls} btn--primary`} onClick={() => a.launch(p)} disabled={!hub.game.found} data-tip={!hub.game.found ? "Choose your game folder in Settings first" : undefined}>
      <Play size={icon} weight="fill" /> Play
    </button>
  );
}

/** While a build runs: what it's doing, read from its log, next to the Stop button. */
function RunningStatus({ p, onStop, swap }: { p: GtaProjectView; onStop: () => void; swap?: string }) {
  const q = useRunning(true);
  const qc = useQueryClient();
  const r = q.data?.find((x) => x.id === p.id);
  // The game closed but the hub hasn't heard yet: refresh it, so Play comes back by itself.
  useEffect(() => {
    if (q.isFetched && !q.isFetching && !r) qc.invalidateQueries({ queryKey: gk.hub });
  }, [q.isFetched, q.isFetching, r, qc]);
  // Stellar watches the build: what it logs as it starts, and the game's window coming and going.
  const playing = !!r?.playing && !r.status;
  const text = r?.status ?? (playing ? "Playing" : "Starting");
  const asking = r?.status === "Waiting for your answer";
  const openLog = useLogWindow((s) => s.open);
  // One button: what the game is doing, with a small stop square at its end.
  return (
    <span className="btn btn--lg gaction grun" role="status" aria-live="polite" data-playing={playing || undefined} data-swap={swap}>
      {playing ? <Play size={15} weight="fill" className="grun__live" aria-hidden="true" /> : <span className="grun__spin" aria-hidden="true" />}
      <span className="grun__text">{text}</span>
      {asking && (
        <button className="btn btn--sm grun__answer" onClick={() => openLog(p.id)}>
          Answer
        </button>
      )}
      <button className="grun__stop" onClick={onStop} aria-label={`Stop ${p.name}`} data-tip="Stop">
        <Stop size={13} weight="fill" />
      </button>
    </span>
  );
}

/** The log of one build, in a window that can open from anywhere (a failed launch, a menu). */
export function GtaLogWindow() {
  const id = useLogWindow((s) => s.id);
  const open = useLogWindow((s) => s.open);
  const hub = useHub().data;
  const p = hub?.projects.find((x) => x.id === id);
  return (
    <Dialog open={!!p} onClose={() => open(null)} wide title={p ? `${p.name} log` : "Log"}>
      {p && <LogBody p={p} />}
    </Dialog>
  );
}

/** A quiet line under a build while it downloads: size, speed and time left. */
export function InstallDetail({ id, className = "" }: { id: string; className?: string }) {
  const prog = useGtaProgress((s) => s.map[id]);
  const now = !!prog && prog.stage === "download" && prog.total > 0;
  const text = !now
    ? null
    : prog.message?.startsWith("Connection")
      ? "Reconnecting and picking up where it stopped"
      : [`${formatBytes(prog.received)} of ${formatBytes(prog.total)}`, prog.rate > 0 ? `${formatBytes(prog.rate)} a second` : null, timeLeft(prog)].filter(Boolean).join(", ");
  // It opens and closes its line, so nothing below jumps, and folds away still saying the last thing.
  const last = useRef(text);
  if (text) last.current = text;
  return (
    <Fold open={now} className={className}>
      <span className="gdetail" aria-live="off">{last.current}</span>
    </Fold>
  );
}

export function ProjectMenu({ p, hub, onUninstall, details = true }: { p: GtaProjectView; hub: GtaHub; onUninstall: () => void; details?: boolean }) {
  const a = useGtaActions();
  const goBack = useFixes(hub, p).rollback;
  const latestOne = useLatest()[p.id];
  const latestTag = latestOne?.tag ?? null;
  const nav = useNavigate();
  const fav = hub.favorites.includes(p.id);
  const items: MenuEntry[] = [];
  if (details) items.push({ label: "View details", icon: <CaretRight size={15} />, onSelect: () => nav(`/gta6/builds/${p.id}`) });
  items.push({ label: fav ? "Remove from favourites" : "Add to favourites", icon: <Heart size={15} weight={fav ? "fill" : "regular"} />, onSelect: () => a.favorite(p, !fav) });
  if (p.installed) {
    items.push("separator");
    if (p.setup) items.push({ label: p.setup.label ?? "Run setup", icon: <Wrench size={15} />, onSelect: () => a.setup(p) });
    if (p.companion) items.push({ label: p.companion.label ?? "Open tool", icon: <Terminal size={15} />, onSelect: () => a.companion(p) });
    items.push({ label: "Open install folder", icon: <FolderOpen size={15} />, onSelect: () => a.open(p.installed!.dir) });
    if (p.place === "own" && !p.custom) {
      items.push({
        label: "Move to another folder",
        icon: <HardDrive size={15} />,
        onSelect: async () => {
          const to = await openDialog({ directory: true, title: `Where should ${p.name} go?` });
          if (typeof to === "string") a.move(p, to);
        },
      });
    }
    items.push({ label: "Add a desktop shortcut", icon: <Desktop size={15} />, onSelect: () => a.shortcut(p) });
    if (!p.custom) items.push({ label: "Repair this version", icon: <ArrowsClockwise size={15} />, onSelect: () => a.install(p, p.installed!.version) });
    if (p.installed.previous && p.present) items.push({ label: `Go back to ${p.installed.previous.version}`, icon: <ArrowCounterClockwise size={15} />, onSelect: () => goBack(p) });
    items.push({ label: "Fix a problem", icon: <Lifebuoy size={15} />, onSelect: () => useHelp.getState().open({ id: p.id, reason: null, fixes: USUAL_FIXES }) });
    if (latestTag && hasUpdate(p, latestOne)) items.push({ label: `Skip ${latestTag}`, icon: <X size={15} />, onSelect: () => useSkips.getState().skip(p.id, latestTag) });
  }
  if (!p.custom) {
    items.push("separator", { label: "Project page", icon: <ArrowSquareOut size={15} />, onSelect: () => api.openExternal(p.page) });
    if (p.help) items.push({ label: "Fixes for common errors", icon: <Lifebuoy size={15} />, onSelect: () => api.openExternal(p.help!) });
    if (p.portwatch && p.installed) items.push({ label: "Report a test", icon: <Flag size={15} />, onSelect: () => api.openExternal("https://portwatch-vi.xyz/lab/") });
  }
  if (p.installed) items.push("separator", { label: p.custom || p.theirs ? "Remove from Stellar" : "Uninstall", icon: <Trash size={15} />, danger: true, onSelect: onUninstall });
  return (
    <Menu
      label={`${p.name} options`}
      items={items}
      trigger={(t) => (
        <IconButton outline label="More options" {...t}>
          <DotsThree size={20} weight="bold" />
        </IconButton>
      )}
    />
  );
}

export function UninstallConfirm({ p, open, onClose }: { p: GtaProjectView; open: boolean; onClose: () => void }) {
  const a = useGtaActions();
  const dir = p.place === "game" ? null : p.installed?.dir ?? null;
  const size = useQuery({ queryKey: ["gta", "size", dir], queryFn: () => api.gtaFolderSize(dir!), enabled: open && !!dir, staleTime: 30_000 }).data;
  const frees = size && size > 1048576 ? ` to free ${formatBytes(size)}` : "";
  if (p.custom || p.theirs) {
    return (
      <ConfirmDialog
        open={open}
        title={`Remove ${p.name} from Stellar?`}
        description={`Nothing in ${p.installed?.dir ?? "its folder"} is deleted and you can add it back any time`}
        confirmLabel="Remove"
        onConfirm={() => {
          onClose();
          a.uninstall(p);
        }}
        onCancel={onClose}
      />
    );
  }
  return (
    <ConfirmDialog
      open={open}
      danger
      title={`Uninstall ${p.name}?`}
      description={
        p.place === "game"
          ? `Removes ${p.installed?.files.map((f) => f.split("\\").pop()).join(", ")} from your game folder and leaves the rest alone`
          : `Stellar backs up its saves and deletes ${p.installed?.dir}${frees}`
      }
      confirmLabel="Uninstall"
      onConfirm={() => {
        onClose();
        a.uninstall(p);
      }}
      onCancel={onClose}
    />
  );
}

// ------------------------------------------------------------------ tiles

function statusOf(p: GtaProjectView, update: boolean) {
  if (p.running) return { text: "Running", tone: "live" };
  if (update) return { text: "Update available", tone: "update" };
  if (p.installed && !p.present) return { text: "Files missing", tone: "warn" };
  if (p.installed) return { text: "Installed", tone: "ok" };
  return null;
}

/** How a build suits this PC: its cards, community results, card memory and the last session. */
export function verdictFor(p: GtaProjectView, hub: GtaHub, build?: PortBuild): Verdict {
  const last = p.installed?.sessions?.[0];
  return buildVerdict({
    supported: p.supported,
    gpus: p.gpus,
    vendor: hub.effectiveGpu,
    vramMb: hub.gpu.vramMb ?? null,
    port: build ? { score: build.score, testers: build.testers, vramGb: build.vramGb, crashesPerHour: build.crashesPerHour } : null,
    last: last ? { avgFps: last.avgFps, outcome: last.outcome } : null,
  });
}

/** One build as a list row: icon, name and what it does, how it suits this PC, its score and actions. */
export function ProjectRow({ p, hub, latest, build }: { p: GtaProjectView; hub: GtaHub; latest?: GtaLatest; build?: PortBuild }) {
  const [confirm, setConfirm] = useState(false);
  const update = hasUpdate(p, latest);
  const fav = hub.favorites.includes(p.id);
  const status = statusOf(p, update);
  const v = verdictFor(p, hub, build);
  return (
    <li className={`grow ${p.running ? "is-running" : ""}`} data-move-key={p.id}>
      <Link to={`/gta6/builds/${p.id}`} className="grow__main" aria-label={`${p.name} details`}>
        <ProjectArt p={p} name={false} className="grow__icon" />
        <span className="grow__text">
          <span className="grow__title">
            <span className="grow__name">{p.name}</span>
            {fav && <Heart size={13} weight="fill" className="grow__fav" aria-label="Favourite" />}
            {status && <span className={`grow__status is-${status.tone}`}>{status.text}</span>}
            {p.installed && <span className="grow__ver gmono">{p.installed.version}</span>}
          </span>
          <span className="grow__desc">{p.tagline}</span>
        </span>
      </Link>
      {/* Rows only show when there is something to say. */}
      {v.tone === "unknown" ? (
        <span className="grow__verdict" />
      ) : (
        <span className="grow__verdict" data-tip={v.reasons.join(". ")}>
          <span className={`grow__vlabel is-${v.tone}`}>{v.label}</span>
          {v.reasons[0] && <span className="grow__vwhy">{v.reasons[0]}</span>}
        </span>
      )}
      <span className="grow__score">{build && <Score score={build.score} />}</span>
      <span className="grow__actions">
        <ProjectAction p={p} latest={latest} hub={hub} size="sm" />
        <ProjectMenu p={p} hub={hub} onUninstall={() => setConfirm(true)} />
      </span>
      <InstallDetail id={p.id} className="grow__prog" />
      <UninstallConfirm p={p} open={confirm} onClose={() => setConfirm(false)} />
    </li>
  );
}

type Filter = "all" | "mine" | "installed" | "favourites";

export function ProjectsTab({ hub }: { hub: GtaHub }) {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "community" ? "community" : "builds";
  const setView = (v: "builds" | "community") => setParams(v === "community" ? { view: v } : {}, { replace: true });
  return (
    <div className="gstack gstack--tight">
      <div className="gbar">
        <Segmented<"builds" | "community"> label="Show" value={view} onChange={setView} options={[{ value: "builds", label: "Builds" }, { value: "community", label: "Community results" }]} />
      </div>
      <Swap id={view}>
        {view === "community" ? <PortStatusTab hub={hub} /> : <BuildList hub={hub} />}
      </Swap>
    </div>
  );
}

function BuildList({ hub }: { hub: GtaHub }) {
  const latest = useLatest();
  const port = usePort().data;
  const [filter, setFilter] = useState<Filter>(() => (hub.projects.some((p) => !p.supported) ? "mine" : "all"));
  const [search, setSearch] = useState("");
  const [adopt, setAdopt] = useState(false);
  const [own, setOwn] = useState<{ open: boolean; folder: string | null }>({ open: false, folder: null });
  const rows = useRef<HTMLUListElement>(null);
  const byKey = useMemo(() => Object.fromEntries((port?.builds ?? []).map((b) => [b.key, b])), [port]);
  const counts = {
    all: hub.projects.length,
    mine: hub.projects.filter((p) => p.supported).length,
    installed: hub.projects.filter((p) => p.installed).length,
    favourites: hub.favorites.length,
  };
  const list = useMemo(() => {
    // Closest to 100 first; builds without a community score go last.
    const score = (p: GtaProjectView) => (p.portwatch ? byKey[p.portwatch]?.score ?? -1 : -1);
    const q = search.trim().toLowerCase();
    return hub.projects
      .filter((p) => filter === "all" || (filter === "mine" ? p.supported : filter === "installed" ? !!p.installed : hub.favorites.includes(p.id)))
      .filter((p) => !q || `${p.name} ${p.author} ${p.tagline} ${p.tags.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  }, [hub, filter, byKey, search]);
  // Another filter or search: what stays glides to its new place, the rest fades in or out.
  useListMoves(rows, [list.map((p) => p.id).join(" ")]);
  const chips: { value: Filter; label: ReactNode }[] = [
    { value: "all", label: "All" },
    {
      value: "mine",
      label: (
        <span className="gpu-mark">
          For {GPU_NAMES[hub.effectiveGpu] && hub.effectiveGpu !== "unknown" ? <GpuMaker vendor={hub.effectiveGpu} size={12} /> : "my card"}
        </span>
      ),
    },
    { value: "installed", label: "Installed" },
    { value: "favourites", label: "Favourites" },
  ];
  return (
    <>
      <div className="gbar">
        <Chips<Filter> label="Show" value={filter} onChange={setFilter} options={chips.map((c) => ({ ...c, n: counts[c.value] }))} />
        <span className="gbar__spacer" />
        <div className="search gsearch">
          <MagnifyingGlass size={15} aria-hidden="true" />
          <input className="input" type="search" placeholder="Search builds" aria-label="Search builds" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn btn--ghost" onClick={() => setAdopt(true)}>
          <Plus size={15} weight="bold" /> Add a folder
        </button>
      </div>
      {list.length === 0 ? (
        search ? (
          <div className="gnone gswap" key="search">No builds match “{search}”</div>
        ) : filter === "favourites" ? (
          <div className="gswap" key="favourites">
            <EmptyState icon={<Heart size={30} weight="fill" />} title="No favourites yet">
              Tap the heart on a build to keep it here
            </EmptyState>
          </div>
        ) : (
          <div className="gnone gswap" key="none">Nothing here yet</div>
        )
      ) : (
        <ul ref={rows} className="grows grows--moves">
          {list.map((p) => (
            <ProjectRow key={p.id} p={p} hub={hub} latest={latest[p.id]} build={p.portwatch ? byKey[p.portwatch] : undefined} />
          ))}
        </ul>
      )}
      <p className="gfoot">
        Community builds that run your own copy of the game straight from their authors' releases
      </p>
      <AdoptDialog hub={hub} open={adopt} onClose={() => setAdopt(false)} onOwn={(folder) => setOwn({ open: true, folder })} />
      <CustomDialog open={own.open} folder={own.folder} onClose={() => setOwn((o) => ({ ...o, open: false }))} />
    </>
  );
}

/** Adds a build the user already has: they pick its folder and Stellar works out which build it is. */
function AdoptDialog({ hub, open, onClose, onOwn }: { hub: GtaHub; open: boolean; onClose: () => void; onOwn: (folder: string | null) => void }) {
  const a = useGtaActions();
  const toast = useUi((s) => s.toast);
  const options = hub.projects.filter((p) => !p.installed && p.place !== "game" && !p.custom);
  const [dir, setDir] = useState<string | null>(null);
  const [fits, setFits] = useState<string[]>([]);
  const [id, setId] = useState("");
  const close = () => {
    setDir(null);
    setFits([]);
    onClose();
  };
  const add = async (project: string, folder: string) => {
    try {
      await api.gtaAdopt(project, folder);
      const name = hub.projects.find((p) => p.id === project)?.name ?? "The build";
      toast({ title: `${name} added`, body: "Stellar starts it and keeps it up to date", tone: "ok" });
      a.refresh();
      close();
    } catch (e) {
      toast({ title: "Couldn't add it", body: (e as Error).message, tone: "danger" });
    }
  };
  const pick = async () => {
    const chosen = await openDialog({ directory: true, title: "Choose the build's folder" });
    if (typeof chosen !== "string") return;
    const found = await api.gtaIdentifyFolder(chosen).catch(() => [] as string[]);
    // One build fits: nothing more to ask.
    if (found.length === 1) return add(found[0], chosen);
    setDir(chosen);
    setFits(found);
    setId(found[0] ?? options[0]?.id ?? "");
  };
  // Best guess first.
  const list = fits.length ? fits.flatMap((f) => options.filter((p) => p.id === f)) : options;
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Add a build you already have"
      description={!dir ? "Choose its folder and Stellar works out which build it is" : fits.length ? "More than one build fits this folder" : "Pick which build this is"}
      footer={
        <>
          <button
            className="btn btn--ghost gfoot-left"
            onClick={() => {
              const folder = dir;
              close();
              onOwn(folder);
            }}
          >
            It isn't in the list
          </button>
          <button className="btn btn--ghost" onClick={close}>Cancel</button>
          {dir ? (
            <>
              <button className="btn" onClick={pick}>Other folder</button>
              <button className="btn btn--primary" onClick={() => add(id, dir)} disabled={!id}>Add</button>
            </>
          ) : (
            <button className="btn btn--primary" onClick={pick} data-autofocus>
              <FolderOpen size={15} /> Choose folder
            </button>
          )}
        </>
      }
    >
      {dir && (
        <div className="gadopt">
          <p className="mono gbreak gadopt__dir">{dir}</p>
          <div className="gopts gadopt__list" role="radiogroup" aria-label="Build">
            {list.map((p) => (
              <div key={p.id} className="gopt" data-on={p.id === id || undefined}>
                <button type="button" className="gopt__pick" role="radio" aria-checked={p.id === id} onClick={() => setId(p.id)}>
                  <ProjectArt p={p} name={false} className="gopt__art" />
                  <span className="gopt__text">
                    <span className="gopt__title">{p.name}</span>
                    <span className="gopt__meta">by {p.author}</span>
                  </span>
                  <span className="gopt__check" aria-hidden="true"><Check size={16} /></span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Before a build starts on a PC that lacks something builds need: say so, and offer to install it. */
export function LaunchGate() {
  const p = useLaunchGate((s) => s.p);
  const set = useLaunchGate((s) => s.set);
  const a = useGtaActions();
  const openPc = usePcSetup((s) => s.set);
  // A build's own runtimes aren't listed: Stellar fetches those itself when the build starts.
  const missing = useMissing().filter((m) => m.group === "needed" && !m.id.startsWith("setup:"));
  const names = missing.map((m) => m.title);
  const hide = useSettings((s) => s.set);
  const [never, setNever] = useState(false);
  const what = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "something builds need";
  return (
    <Dialog
      open={!!p}
      onClose={() => set(null)}
      role="alertdialog"
      title="Your PC isn't ready yet"
      description={`Builds usually stop right away without ${what} and it takes a minute to install`}
      footer={
        <>
          <button
            className="btn btn--ghost"
            onClick={() => {
              const build = p;
              set(null);
              if (never) hide("gtaHidden", [...useSettings.getState().s.gtaHidden.filter((k) => k !== GATE), GATE]);
              if (build) a.launch(build, true);
            }}
          >
            Play anyway
          </button>
          <button
            className="btn btn--primary"
            data-autofocus
            onClick={() => {
              set(null);
              openPc(true);
            }}
          >
            <Wrench size={15} /> Install it
          </button>
        </>
      }
    >
      <div className="ggate">
        <span>Don't ask again</span>
        <Switch checked={never} label="Don't ask again" onChange={setNever} />
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ project page

/** Markdown to plain text: links keep their label, emphasis and code marks go, snake_case names stay. */
function plain(s: string) {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,:;!?)]|$)/g, "$1$2");
}

export function Notes({ text }: { text: string }) {
  // Release notes are markdown; show them as plain headings, paragraphs and lists without rendering HTML.
  const blocks = text
    .replace(/\r/g, "")
    .replace(/^(#{1,4}\s.*)$/gm, "\n$1\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, 40);
  return (
    <div className="gnotes" data-selectable>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*([-*+>]|\d+\.)\s/.test(l))) {
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{plain(l.replace(/^\s*([-*+>]|\d+\.)\s+/, ""))}</li>
              ))}
            </ul>
          );
        }
        const h = /^#{1,4}\s+(.*)/.exec(b);
        if (h) return <h4 key={i}>{plain(h[1])}</h4>;
        return <p key={i}>{plain(b.replace(/^>\s?/gm, ""))}</p>;
      })}
    </div>
  );
}

export function LaunchOptions({ p, bare }: { p: GtaProjectView; /** Already on a card. */ bare?: boolean }) {
  const toast = useUi((s) => s.toast);
  const a = useGtaActions();
  const [args, setArgs] = useState(p.installed?.extraArgs ?? "");
  const [rows, setRows] = useState<{ k: string; v: string }[]>(() => Object.entries(p.installed?.env ?? {}).map(([k, v]) => ({ k, v })));
  // Changed elsewhere (Build settings): show what's saved now so saving here doesn't undo it.
  const saved = JSON.stringify(p.installed?.env ?? {});
  // Another build in the same place only changes what's in the fields.
  const who = `${p.id} ${p.installed?.version ?? ""}`;
  const [of, setOf] = useState({ who, saved });
  if (of.who !== who || of.saved !== saved) {
    setOf({ who, saved });
    setRows(Object.entries(p.installed?.env ?? {}).map(([k, v]) => ({ k, v })));
    if (of.who !== who) setArgs(p.installed?.extraArgs ?? "");
  }
  const qc = useQueryClient();
  const save = async () => {
    const env = Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]));
    try {
      await api.gtaSetProjectOptions(p.id, args, env);
      toast({ title: "Launch options saved", tone: "ok" });
      a.refresh();
      qc.invalidateQueries({ queryKey: ["gta", "config", p.id] });
    } catch (e) {
      toast({ title: "Couldn't save", body: (e as Error).message, tone: "danger" });
    }
  };
  const paste = async () => {
    const text = await navigator.clipboard.readText().catch(() => "");
    const found = text
      .split(/\r?\n/)
      .map((l) => /^\s*(?:set\s+|\$env:)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*['"]?(.*?)['"]?\s*$/.exec(l))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ k: m[1], v: m[2] }));
    if (!found.length) return toast({ title: "Nothing to paste", body: "Copy lines like NAME=value first" });
    setRows((r) => [...r.filter((x) => !found.some((f) => f.k === x.k)), ...found]);
  };
  return (
    <div className={bare ? "gform" : "card gform"} data-morph="height">
      <div className="field">
        <label htmlFor="lo-args">Extra arguments</label>
        <input id="lo-args" className="input mono" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="--fullscreen" spellCheck={false} />
      </div>
      <div className="field">
        <span className="field__label">Environment variables</span>
        {rows.length > 0 && (
          <div className="genv">
            {rows.map((r, i) => (
              <div key={i} className="genv__row">
                <input className="input mono" aria-label="Name" value={r.k} placeholder="LARP_FRAME_RATE" spellCheck={false} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, k: e.target.value } : y)))} />
                <input className="input mono" aria-label="Value" value={r.v} placeholder="60" spellCheck={false} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} />
                <IconButton label="Remove variable" size="sm" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                  <X size={14} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
        <div className="gline">
          <button className="btn btn--sm" onClick={() => setRows((r) => [...r, { k: "", v: "" }])}><Plus size={13} weight="bold" /> Add variable</button>
          <button className="btn btn--ghost btn--sm" onClick={paste}>Paste from clipboard</button>
          {rows.some((r) => r.k) && (
            <button className="btn btn--ghost btn--sm" onClick={() => navigator.clipboard.writeText(rows.filter((r) => r.k).map((r) => `${r.k}=${r.v}`).join("\n")).then(() => toast({ title: "Copied", tone: "ok" }))}>
              <Copy size={13} /> Copy all
            </button>
          )}
        </div>
      </div>
      <div className="gline gline--end">
        <button className="btn btn--primary btn--sm" onClick={save}>Save</button>
      </div>
    </div>
  );
}

function LogBody({ p }: { p: GtaProjectView }) {
  const q = useQuery({ queryKey: ["gta", "log", p.id], queryFn: () => api.gtaLog(p.id, 1500), refetchInterval: p.running ? 1500 : 5000 });
  const ref = useRef<HTMLPreElement>(null);
  const toast = useUi((s) => s.toast);
  const a = useGtaActions();
  /** Follows the newest line unless you scrolled up to read; scrolling back down follows again. */
  const follow = useRef(true);
  const [scrolledUp, setScrolledUp] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [q.data]);
  const onScroll = () => {
    const el = ref.current!;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    follow.current = atEnd;
    setScrolledUp(!atEnd);
  };
  return (
    <div className="glogwrap">
      <div className="glogbox" data-scrolled={scrolledUp || undefined}>
        {scrolledUp && (
          <button
            className="btn btn--sm glog__latest"
            onClick={() => {
              const el = ref.current!;
              el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
              follow.current = true;
              setScrolledUp(false);
            }}
          >
            <ChevronDown size={14} /> Latest
          </button>
        )}
        <pre ref={ref} onScroll={onScroll} className="glog" tabIndex={0} aria-label={`${p.name} log`} data-selectable data-native-scroll>{q.data || "What the build prints when it starts shows up here"}</pre>
      </div>
      {p.running && <LogInput p={p} onSent={() => { follow.current = true; q.refetch(); }} />}
      <div className="gline">
        <button className="btn btn--ghost btn--sm" disabled={!q.data} onClick={() => navigator.clipboard.writeText(q.data ?? "").then(() => toast({ title: "Log copied", body: "Paste it when you ask the build's authors for help", tone: "ok" }))}>
          <Copy size={13} /> Copy log
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => a.helpReport(p)} data-tip="Versions, graphics card, settings and the end of the log">
          <Copy size={13} /> Copy help report
        </button>
        {p.help && (
          <button className="btn btn--ghost btn--sm" onClick={() => api.openExternal(p.help!)}>
            <Lifebuoy size={13} /> Fixes for common errors
          </button>
        )}
      </div>
    </div>
  );
}

/** Answers a running build, as typing in its console would: a first-run question, a menu choice. */
function LogInput({ p, onSent }: { p: GtaProjectView; onSent: () => void }) {
  const accepts = useQuery({ queryKey: ["gta", "accepts-input", p.id], queryFn: () => api.gtaAcceptsInput(p.id), refetchInterval: 2000 });
  const [text, setText] = useState("");
  const toast = useUi((s) => s.toast);
  if (!accepts.data) return null;
  const send = () => {
    api
      .gtaSendInput(p.id, text)
      .then(() => {
        setText("");
        onSent();
      })
      .catch((e) => toast({ title: "Couldn't send it", body: String((e as Error)?.message ?? e), tone: "warn" }));
  };
  return (
    <form
      className="glog-input"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input className="input mono" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Type to ${p.name}`} aria-label={`Type to ${p.name}`} autoComplete="off" spellCheck={false} />
      <button className="btn btn--sm" type="submit">Send</button>
    </form>
  );
}

function LogView({ p }: { p: GtaProjectView }) {
  return (
    <section aria-labelledby="log-h" className="gsec">
      <div className="gsec__head">
        <h2 id="log-h" className="section-title">Log {p.running && <span className="gflag is-live">Live</span>}</h2>
      </div>
      <LogBody p={p} />
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <dt className="row__label">{label}</dt>
      <dd className="row__value" style={{ margin: 0 }}>{children}</dd>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="detail-fact">
      <div className="detail-fact__label">{label}</div>
      <div className="detail-fact__value">{value}</div>
    </div>
  );
}

export function ProjectPage({ hub, id }: { hub: GtaHub; id: string }) {
  const p = hub.projects.find((x) => x.id === id);
  const latest = useLatest()[id];
  const port = usePort().data;
  const art = useProjectArt(id);
  const build = p?.portwatch ? port?.builds.find((b) => b.key === p.portwatch) : undefined;
  const rel = useQuery({ queryKey: gk.releases(id), queryFn: () => api.gtaReleases(id), enabled: !!p, staleTime: 15 * 60_000 });
  const a = useGtaActions();
  const [confirm, setConfirm] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const fixes = useFixes(hub, p);
  const cache = useCache(p);
  const clear = useClearCache();
  const [forget, setForget] = useState(false);
  const toast = useUi((s) => s.toast);
  if (!p) {
    return (
      <div className="gnone">
        That build isn't in the catalog any more <Link to="/gta6/builds">See all builds</Link>
      </div>
    );
  }
  const rels = rel.data ?? [];
  const fav = hub.favorites.includes(p.id);
  const host = p.source.host === "gitea" ? (p.source.base ?? "https://git.gtahub.st").replace(/^https:\/\/|\/$/g, "") : "GitHub";
  const v = verdictFor(p, hub, build);
  const prev = p.installed?.previous ?? null;
  const last = p.installed?.sessions?.find((x) => x.avgFps != null);
  return (
    <article aria-labelledby="gp-title">
      <div className="hero gphero">
        {art && <CachedImage url={art} alt="" />}
        <div className="hero__shade" />
        <div className="hero__content">
          <HubBack to="/gta6/builds" label="Back to builds" />
          <h1 className="hero__title" id="gp-title">{p.name}</h1>
          <p className="ghero__lede">{p.tagline}</p>
          <div className="ghero__meta">
            <span>by {p.author}</span>
            <span>{host}</span>
            {p.tags.slice(0, 2).map((t) => <span key={t}>{t}</span>)}
          </div>
        </div>
      </div>

      <div className="detail-actions glaunch">
        <ProjectAction p={p} latest={latest} hub={hub} size="lg" />
        {p.installed && p.setup && (
          <button className="btn btn--lg" onClick={() => a.setup(p)}>
            {p.installed.setupDone ? <CheckCircle size={17} weight="fill" className="gok" /> : <Wrench size={17} />} {p.setup.label ?? "Run setup"}
          </button>
        )}
        {p.installed && p.companion && (
          <button className="btn btn--lg" onClick={() => a.companion(p)}>
            <Terminal size={17} /> {p.companion.label ?? "Open tool"}
          </button>
        )}
        {prev && p.present && (
          <button className="btn btn--lg" disabled={p.running || p.busy} onClick={() => fixes.rollback(p)} data-tip={`The version you had before the last update. ${p.installed!.version} is kept, so you can switch again`}>
            <ArrowCounterClockwise size={17} /> Go back to {prev.version}
          </button>
        )}
        <IconButton outline label={fav ? "Remove from favourites" : "Add to favourites"} aria-pressed={fav} onClick={() => a.favorite(p, !fav)}>
          <Heart size={18} weight={fav ? "fill" : "regular"} />
        </IconButton>
        <ProjectMenu p={p} hub={hub} details={false} onUninstall={() => setConfirm(true)} />
        <div className="detail-facts">
          <Fact label={p.installed ? "Installed" : "Latest"} value={<span className="gmono">{p.installed?.version ?? latest?.tag ?? "–"}</span>} />
          <Fact label="Played" value={p.installed?.playSec ? <RollingNumber value={formatHours(p.installed.playSec)} /> : "Not yet"} />
          {last?.avgFps != null ? <Fact label="Last session" value={`${Math.round(last.avgFps)} fps`} /> : <Fact label="Community score" value={build?.score != null ? Math.round(build.score) : "–"} />}
        </div>
      </div>
      <InstallDetail id={p.id} className="gdetail--page" />
      {p.installed && !p.present && (
        <div className="callout callout--warn gspace" role="status"><Warning size={16} weight="fill" /> Its files are missing from {p.installed.dir} so reinstall it to play</div>
      )}
      {!hub.game.found && (
        <div className="callout callout--warn gspace" role="status">
          <Warning size={16} weight="fill" /> Choose your game folder before playing <Link to="/gta6/settings">Open settings</Link>
        </div>
      )}

      <div className="detail-split gsplit">
        <div className="detail-split__main">
          <section aria-labelledby="fit-h" className="gsec">
            <h2 id="fit-h" className="section-title">On your PC</h2>
            <div className="card gfit">
              <div className="gfit__verdict">
                <span className={`gfit__label is-${v.tone}`}>{v.label}</span>
                {v.reasons.map((r) => <span key={r} className="gfit__why">{r}</span>)}
              </div>
              <dl className="gfit__facts">
                <div>
                  <dt>Made for</dt>
                  <dd><GpuChips gpus={p.gpus} mine={hub.effectiveGpu} /></dd>
                </div>
                {!p.custom && (
                  <div>
                    <dt>Comes from</dt>
                    <dd>
                      <button className="glink" onClick={() => api.openExternal(p.page)}>{p.source.repo} on {host} <ArrowSquareOut size={12} /></button>
                    </dd>
                  </div>
                )}
                {!p.custom && (
                  <div>
                    <dt>Checksum</dt>
                    <dd>
                      {p.installed?.verified ? (
                        <span className="gverified"><ShieldCheck size={14} weight="fill" /> Matches what its authors published</span>
                      ) : p.checksums ? (
                        <span>Its authors publish one and it's checked on every install</span>
                      ) : (
                        <span className="faint">Its authors don't publish one</span>
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </section>

          <SessionTable p={p} />

          <section aria-labelledby="about-h" className="gsec">
            <h2 id="about-h" className="section-title">About</h2>
            <p className="gprose" data-selectable>{p.description}</p>
          </section>

          {latest?.tag && (
            <section aria-labelledby="rn-h" className="gsec">
              <div className="gsec__head">
                <h2 id="rn-h" className="section-title">What's new in {latest.tag}</h2>
                {latest.published && <span className="faint">{formatDate(latest.published)}</span>}
              </div>
              <div className="card">
                <Notes text={latest.notes || "No release notes for this version"} />
              </div>
            </section>
          )}

          {p.installed && (
            <section aria-labelledby="lo-h" className="gsec">
              <h2 id="lo-h" className="section-title">Launch options</h2>
              <LaunchOptions key={p.installed.version + p.id} p={p} />
            </section>
          )}
          {p.installed && <LogView p={p} />}
        </div>

        <aside className="gside">
          <section aria-labelledby="det-h" className="gsec">
            <h2 id="det-h" className="section-title">Details</h2>
            <div className="card">
              <dl className="rows" style={{ margin: 0 }}>
                <Row label="Installed">
                  {p.installed ? (
                    <span className="gline gline--tight">
                      <span className="gmono">{p.installed.version}</span>
                      {p.installed.verified && <span className="gverified"><ShieldCheck size={14} weight="fill" /> Verified</span>}
                    </span>
                  ) : (
                    <span className="faint">Not installed</span>
                  )}
                </Row>
                {!p.custom && <Row label="Latest">{latest?.tag ? <span className="gmono">{latest.tag}</span> : <span className="faint">{!hub.settings.checkUpdates ? "Update checks are off" : (latest?.error ?? "Checking…")}</span>}</Row>}
                {latest?.asset && <Row label="Download"><span className="gmono gsmall">{latest.asset}</span> <span className="faint gsmall">{formatBytes(latest.size)}</span></Row>}
                {p.installed && <Row label="Starts">{p.installed.launches}</Row>}
                {p.installed?.lastPlayed && <Row label="Last played">{relativeTime(p.installed.lastPlayed)}</Row>}
                {p.installed && <Row label="Location"><span className="gmono gsmall gbreak" data-selectable>{p.place === "game" ? p.installed.files.join(", ") : p.installed.dir}</span></Row>}
                {!p.custom && <Row label="Source"><button className="glink" onClick={() => api.openExternal(p.page)}>{p.source.repo} <ArrowSquareOut size={12} /></button></Row>}
                {p.website && <Row label="Website"><button className="glink" onClick={() => api.openExternal(p.website!)}>{p.website.replace(/^https?:\/\//, "").replace(/\/$/, "")} <ArrowSquareOut size={12} /></button></Row>}
              </dl>
            </div>
          </section>

          {p.installed && (cache.dirs.length > 0 || prev) && (
            <section aria-labelledby="sto-h" className="gsec">
              <h2 id="sto-h" className="section-title">Storage</h2>
              <div className="card">
                <dl className="rows" style={{ margin: 0 }}>
                  {cache.dirs.length > 0 && (
                    <Row label="Shader cache">
                      <span className="gline gline--tight">
                        <span>{cache.bytes == null ? "Measuring" : cache.bytes < 1048576 ? "Empty" : formatBytes(cache.bytes)}</span>
                        {!!cache.bytes && cache.bytes > 1048576 && (
                          <button className="glink" disabled={p.running} onClick={() => clear.ask(p, cache.dirs)}>Clear</button>
                        )}
                      </span>
                    </Row>
                  )}
                  {prev && (
                    <Row label="Earlier version">
                      <span className="gline gline--tight">
                        <span className="gmono">{prev.version}</span>
                        {prev.bytes > 0 && <span className="faint">{formatBytes(prev.bytes)}</span>}
                        <button className="glink" disabled={p.busy} onClick={() => setForget(true)}>Remove</button>
                      </span>
                    </Row>
                  )}
                </dl>
              </div>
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
            </section>
          )}

          {build && (
            <section aria-labelledby="cr-h" className="gsec">
              <div className="gsec__head">
                <h2 id="cr-h" className="section-title">Community results</h2>
                <Link to="/gta6/builds?view=community" className="btn btn--ghost btn--sm">Compare <CaretRight size={12} /></Link>
              </div>
              <div className="card">
                <dl className="rows" style={{ margin: 0 }}>
                  <Row label="Score"><Score score={build.score} /></Row>
                  {build.reached && <Row label="Gets as far as">{STAGE_TEXT[build.reached] ?? build.reached}</Row>}
                  {build.fps != null && <Row label="Average FPS">{build.fps.toFixed(1)}</Row>}
                  {build.vramGb != null && <Row label="VRAM and RAM">{build.vramGb} GB · {build.ramGb ?? "–"} GB</Row>}
                  {build.crashesPerHour != null && <Row label="Crashes">{build.crashesPerHour.toFixed(2)} an hour</Row>}
                  <Row label="Testers">{build.testers.toLocaleString()}</Row>
                </dl>
              </div>
            </section>
          )}

          <section aria-labelledby="ver-h" className="gsec">
            <h2 id="ver-h" className="section-title">Versions</h2>
            <div className="card card--flush">
              {rel.isLoading ? (
                <SkelRows count={3} thumb="none" label="Loading versions" />
              ) : rel.isError ? (
                <p className="faint gpad">{(rel.error as Error).message}</p>
              ) : rels.length === 0 ? (
                <p className="faint gpad">No releases yet</p>
              ) : (
                <ul className="gversions" data-morph="height">
                  {(showAll ? rels : rels.slice(0, 6)).map((r) => {
                    const current = p.installed?.version === r.tag;
                    return (
                      <li key={r.tag} className={current ? "is-current" : ""}>
                        <span className="gversions__tag gmono">{r.tag}</span>
                        <span className="gversions__meta">
                          {current ? "Installed" : r.prerelease ? "Pre-release" : ""}
                          {r.published && <span className="faint">{formatDate(r.published)}</span>}
                        </span>
                        {!current && !p.running && (
                          <button className="btn btn--ghost btn--sm" onClick={() => a.install(p, r.tag)} disabled={p.busy}>
                            {p.installed ? "Switch" : "Install"}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {rels.length > 6 && (
                <button className="gversions__more" onClick={() => setShowAll((x) => !x)}>{showAll ? "Show fewer" : `Show all ${rels.length} versions`}</button>
              )}
            </div>
          </section>
        </aside>
      </div>
      <UninstallConfirm p={p} open={confirm} onClose={() => setConfirm(false)} />
    </article>
  );
}

export const STAGE_TEXT: Record<string, string> = {
  loads: "Executable runs",
  boots: "First frame",
  menu: "Main menu",
  world: "In the world",
  playable: "Playable",
  complete: "Complete",
  groundwork: "Groundwork",
};
