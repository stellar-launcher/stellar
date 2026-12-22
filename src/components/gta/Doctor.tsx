// GTA VI hub: health check, crash fixes, session history and shader cache. All read locally.
import { Fold } from "@/components/ui/Fold";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CheckCircle, Copy, ScrollText, Warning, X } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { useAway } from "@/components/ui/useAway";
import { formatBytes, formatHours, relativeTime } from "@/utils/format";
import type { GtaDiagnosis, GtaHealthItem, GtaHub, GtaProjectView, GtaSession } from "@/types";
import { GPU_NAMES, gk, hasUpdate, useGtaActions, useLatest, useLogWindow, useSaveSettings, useSkips, during } from "./shared";
import { healthKey, useHidden } from "./hidden";
import { usePcSetup } from "./PcSetup";
import { upscaleName } from "./recommend";

export const hk = {
  health: (id: string | null | undefined) => ["gta", "health", id ?? ""] as const,
  config: (id: string | null | undefined) => ["gta", "config", id] as const,
  advice: (id: string | null | undefined) => ["gta", "advice", id ?? ""] as const,
};

const DRIVER_PAGES: Record<string, string> = {
  nvidia: "https://www.nvidia.com/en-us/drivers/",
  amd: "https://www.amd.com/en/support/download/drivers.html",
  intel: "https://www.intel.com/content/www/us/en/download-center/home.html",
};

export async function pickGameFolder(hub: GtaHub, save: ReturnType<typeof useSaveSettings>, toast: ReturnType<typeof useUi.getState>["toast"]) {
  const dir = await openDialog({ directory: true, title: "Choose your game folder", defaultPath: hub.settings.gameDir ?? undefined });
  if (typeof dir !== "string") return;
  const check = await save({ gameDir: dir });
  if (check) toast(check.found ? { title: "Game found", body: check.exe ?? undefined, tone: "ok" } : { title: "Game not found in that folder", body: check.message, tone: "warn" });
}

// ------------------------------------------------------------------ shader cache

/** A build's shader cache folders and how much they hold. */
export function useCache(p: GtaProjectView | undefined) {
  const folders = useQuery({ queryKey: gk.folders, queryFn: api.gtaFolders, enabled: isDesktop && !!p?.installed, staleTime: 60_000 });
  const dirs = useMemo(() => (folders.data ?? []).filter((f) => f.kind === "cache" && f.project === p?.id && f.exists).map((f) => f.path), [folders.data, p?.id]);
  const sizes = useQueries({ queries: dirs.map((d) => ({ queryKey: ["gta", "size", d], queryFn: () => api.gtaFolderSize(d), staleTime: 60_000 })) });
  const bytes = sizes.every((s) => s.isSuccess) ? sizes.reduce((n, s) => n + (s.data ?? 0), 0) : null;
  return { dirs, bytes };
}

/** Clears a build's shader cache after asking, since the next start builds it all again. */
export function useClearCache() {
  const [target, setTarget] = useState<{ p: GtaProjectView; dirs: string[] } | null>(null);
  const toast = useUi((s) => s.toast);
  const qc = useQueryClient();
  const dialog = (
    <ConfirmDialog
      open={!!target}
      title={target ? `Clear ${target.p.name}'s shader cache?` : ""}
      description="The next start rebuilds shaders and can take up to half an hour"
      confirmLabel="Clear cache"
      onCancel={() => setTarget(null)}
      onConfirm={() => {
        const t = target!;
        setTarget(null);
        void during(`clear:${t.p.id}`, "Clearing", () => Promise.all(t.dirs.map((d) => api.gtaClearCache(d)))
          .then(() => toast({ title: `${t.p.name}'s shader cache is cleared`, body: "The next start builds it again", tone: "ok" }))
          .catch((e) => toast({ title: "Couldn't clear it", body: String((e as Error)?.message ?? e), tone: "danger" }))
          .finally(() => {
            qc.invalidateQueries({ queryKey: ["gta", "health"] });
            return qc.invalidateQueries({ queryKey: ["gta", "size"] });
          }));
      }}
    />
  );
  return { ask: (p: GtaProjectView, dirs: string[]) => setTarget({ p, dirs }), dialog };
}

// ------------------------------------------------------------------ fixes

export interface Fix {
  id: string;
  title: string;
  desc: string;
  run: () => void;
}

const CONSOLE = { "series-s": "Series S", "series-x": "Series X" } as const;

/** The streaming budget one step lower, for builds that have one. */
function lowerStream(p: GtaProjectView, config: Record<string, Record<string, string>> | undefined) {
  if (!["larpcity", "larp-amd", "cnf"].includes(p.id)) return null;
  const raw = config?.options?.stream_budget;
  const now = raw && /^\d+$/.test(raw.trim()) ? Number(raw) : 6236;
  const to = Math.max(1500, Math.round((now - 2000) / 250) * 250);
  return to < now ? { now, to } : null;
}

/** Every fix the hub can run for a build, by id; some only exist when they would do something. */
export function useFixes(hub: GtaHub, p: GtaProjectView | null | undefined) {
  const a = useGtaActions();
  const nav = useNavigate();
  const toast = useUi((s) => s.toast);
  const save = useSaveSettings(hub);
  const qc = useQueryClient();
  const latest = useLatest();
  const config = useQuery({ queryKey: hk.config(p?.id), queryFn: () => api.gtaBuildConfig(p!.id), enabled: isDesktop && !!p?.installed }).data;
  const cache = useCache(p ?? undefined);
  const clear = useClearCache();
  const other = hub.settings.console === "series-s" ? "series-x" : "series-s";
  const setConsole = (c: "series-s" | "series-x") => save({ console: c }).then(() => toast({ title: `Console profile set to ${CONSOLE[c]}`, body: p ? `Start ${p.name} again` : undefined, tone: "ok" }));
  const after = () => qc.invalidateQueries({ queryKey: ["gta", "health"] });
  const rollback = (b: GtaProjectView) => {
    const v = b.installed?.previous?.version;
    return api
      .gtaRollback(b.id)
      .then((to) => {
        // Automatic updates leave the newest alone until the user picks it, or a newer one is out.
        const newest = latest[b.id]?.tag;
        if (newest && newest !== to) useSkips.getState().skip(b.id, newest);
        toast({ title: `${b.name} is back on ${to}`, body: "The newer version is kept so you can switch back", tone: "ok" });
      })
      .catch((e) => toast({ title: `Couldn't go back to ${v}`, body: String((e as Error)?.message ?? e), tone: "danger" }))
      .finally(() => a.refresh());
  };
  const stream = p ? lowerStream(p, config) : null;
  const up = p ? hasUpdate(p, latest[p.id]) : false;
  const prev = p?.installed?.previous;
  const all: Record<string, Fix | null> = {
    "series-s": hub.settings.console === "series-s" ? null : { id: "series-s", title: "Switch to Series S", desc: "It needs less graphics memory and runs smoother on every card", run: () => setConsole("series-s").then(after) },
    "other-console": { id: "other-console", title: `Try ${CONSOLE[other]}`, desc: "A black screen or an early crash often goes away with the other profile", run: () => setConsole(other).then(after) },
    "stream-budget":
      p && stream
        ? {
            id: "stream-budget",
            title: "Lower the streaming budget",
            desc: `From ${stream.now} to ${stream.to} MB so the game keeps less in graphics memory`,
            run: () =>
              api
                .gtaBuildConfigSet(p.id, "options", "stream_budget", String(stream.to))
                .then(() => toast({ title: `Streaming budget set to ${stream.to} MB`, body: `${p.name} uses it from its next start`, tone: "ok" }))
                .catch((e) => toast({ title: "Couldn't change it", body: String((e as Error)?.message ?? e), tone: "danger" }))
                .finally(() => qc.invalidateQueries({ queryKey: hk.config(p.id) })),
          }
        : null,
    "clear-cache": p && cache.dirs.length ? { id: "clear-cache", title: "Clear this build's shader cache", desc: `A damaged cache crashes the game${cache.bytes ? ` and this one holds ${formatBytes(cache.bytes)}` : ""}`, run: () => clear.ask(p, cache.dirs) } : null,
    update: p && up ? { id: "update", title: `Update to ${latest[p.id]?.tag}`, desc: "A newer version may already fix it", run: () => a.install(p) } : null,
    rollback: p && prev ? { id: "rollback", title: `Go back to ${prev.version}`, desc: "The version you had before the last update", run: () => rollback(p) } : null,
    "pc-setup": { id: "pc-setup", title: "Check what this PC is missing", desc: "Runtimes, the shader heap and drivers set up for you", run: () => usePcSetup.getState().set(true) },
    repair: p?.installed && !p.custom ? { id: "repair", title: `Repair ${p.name}`, desc: "Downloads its files again and keeps saves and shaders", run: () => a.install(p, p.installed!.version) } : null,
    "game-folder": { id: "game-folder", title: "Choose your game folder", desc: "Builds run your own copy of the game", run: () => pickGameFolder(hub, save, toast).then(after) },
    driver: { id: "driver", title: "Update your graphics driver", desc: `Get the newest one from ${GPU_NAMES[hub.effectiveGpu] ?? "its maker"}`, run: () => api.openExternal(DRIVER_PAGES[hub.effectiveGpu] ?? DRIVER_PAGES.nvidia) },
    antivirus: p?.installed ? { id: "antivirus", title: "Allow it in your antivirus", desc: "Add its folder as an exception and repair the build", run: () => a.open(p.installed!.dir) } : null,
    storage: { id: "storage", title: "Free some space", desc: "See what each build keeps or move one to a bigger drive", run: () => nav("/gta6/settings#storage") },
    "frame-gen-off": { id: "frame-gen-off", title: "Turn frame generation off", desc: "Under 30 fps it adds more delay than smoothness", run: () => save({ frameGen: "off" }).then(after) },
    builds: { id: "builds", title: "Browse builds", desc: "Find one that runs on your card", run: () => nav("/gta6/builds") },
  };
  return { get: (id: string) => all[id] ?? null, dialog: clear.dialog, rollback };
}

// ------------------------------------------------------------------ health check

export function useHealth(id: string | null | undefined) {
  return useQuery({ queryKey: hk.health(id), queryFn: () => api.gtaHealth(id), enabled: isDesktop, staleTime: 30_000 });
}

function StatusMark({ status }: { status: GtaHealthItem["status"] }) {
  if (status === "ok") return <CheckCircle size={18} weight="fill" className="ghealth__mark is-ok" aria-label="Fine" />;
  return <Warning size={18} weight="fill" className={`ghealth__mark is-${status}`} aria-label={status === "bad" ? "Needs fixing" : "Worth fixing"} />;
}

/** One check in the list, with its fix and a cross. Put away, it folds shut in its place. */
function HealthRow({ h, shown, fix, onHide }: { h: GtaHealthItem; shown: boolean; fix: (() => void) | null; onHide: () => void }) {
  const { ref, drawn } = useAway<HTMLLIElement>(shown);
  if (!drawn) return null;
  return (
    <li ref={ref} className="ghealth__item" data-status={h.status}>
      <StatusMark status={h.status} />
      <span className="ghealth__text">
        <span className="ghealth__title">{h.title}</span>
        <span className="ghealth__detail">{h.detail}</span>
      </span>
      {fix && (
        <button className={`btn btn--sm ${h.status === "bad" ? "btn--primary" : ""}`} onClick={fix}>
          {h.fixLabel}
        </button>
      )}
      <button className="grecline__x" aria-label={`Hide ${h.title}`} data-tip="Hide" onClick={onHide}>
        <X size={14} />
      </button>
    </li>
  );
}

/** Before a serious warning goes away: what it's about, and that it's the player's call. */
function UnderstandDialog({ items, onClose, onConfirm }: { items: GtaHealthItem[]; onClose: () => void; onConfirm: () => void }) {
  const one = items.length === 1 ? items[0] : null;
  return (
    <Dialog
      open={items.length > 0}
      onClose={onClose}
      role="alertdialog"
      title={one ? one.title : "Your game may not run"}
      description={one?.detail}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose} data-autofocus>
            Keep the warning
          </button>
          <button className="btn btn--alert" onClick={onConfirm}>
            I understand
          </button>
        </>
      }
    >
      {!one && (
        <ul className="gunder">
          {items.map((h) => (
            <li key={h.id}>
              <StatusMark status={h.status} />
              <span className="ghealth__text">
                <span className="ghealth__title">{h.title}</span>
                <span className="ghealth__detail">{h.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="gunder__note">You can still play and Stellar won't warn you about {one ? "this" : "these"} again</p>
    </Dialog>
  );
}

const READY = "health:ready";

/** The line before Play: ready, or how many things to fix. Its cross hides it until something new comes up. */
export function HealthLine({ hub, p }: { hub: GtaHub; p: GtaProjectView | undefined }) {
  const q = useHealth(p?.id);
  const fixes = useFixes(hub, p);
  const hidden = useHidden();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<GtaHealthItem[]>([]);
  const items = q.data ?? [];
  // Still setting up: a missing folder or build is not a problem, only another issue speaks up.
  const fresh = !hub.projects.some((x) => x.installed);
  const settingUp = fresh || !hub.game.found;
  const troubles = items.filter((h) => h.status !== "ok" && !(h.id === "game" || (fresh && h.id === "build") || (settingUp && h.id === "runtimes")));
  const issues = troubles.filter((h) => !hidden.has(healthKey(h)));
  // Everything is hidden: hide the line too, keeping its place only while checks load and it was never closed.
  const shown = q.data ? issues.length > 0 || (!settingUp && !troubles.length && !hidden.has(READY)) : !settingUp && !hidden.list.some((k) => k.startsWith("health:"));
  const { ref, drawn } = useAway<HTMLDivElement>(shown);
  // Folding away it still says what it said.
  const said = useRef(issues);
  if (shown) said.current = issues;
  const list = said.current;
  const bad = list.some((h) => h.status === "bad");
  const passed = items.filter((h) => h.status === "ok");
  const run = (h: GtaHealthItem) => {
    if (h.url) return api.openExternal(h.url);
    fixes.get(h.fix ?? "")?.run();
  };
  const putAway = (what: GtaHealthItem[]) => hidden.hide(what.map(healthKey), what.length > 1 ? "Warnings hidden" : "Warning hidden");
  const hide = (what: GtaHealthItem[]) => {
    if (!what.length) return hidden.hide([READY], "Checks hidden until something needs you");
    if (what.some((h) => h.status === "bad")) return setAsking(what);
    putAway(what);
  };
  return (
    <>
      {drawn && !q.data && <div ref={ref} className="ghealth" aria-busy="true" />}
      {drawn && q.data && (
        <div ref={ref} className="ghealth" data-open={open || undefined}>
          <div className="ghealth__bar">
            <button className="ghealth__line" aria-expanded={open} onClick={() => setOpen(!open)}>
              {list.length ? <Warning size={18} weight="fill" className={`ghealth__mark is-${bad ? "bad" : "warn"}`} aria-hidden="true" /> : <CheckCircle size={18} weight="fill" className="ghealth__mark is-ok" aria-hidden="true" />}
              <span className="ghealth__say">{list.length ? `${list.length} ${list.length === 1 ? "thing" : "things"} to fix` : "Ready to play"}</span>
              <span className="ghealth__more">{list.length ? list.map((h) => h.title).join(", ") : `${items.length} checks passed`}</span>
              <span className="ghealth__toggle">{open ? "Hide details" : "Details"}</span>
            </button>
            <button className="grecline__x" aria-label={list.length ? "Hide these warnings" : "Hide the checks"} data-tip="Hide" onClick={() => hide(issues)}>
              <X size={14} />
            </button>
          </div>
          <Fold open={open}>
            <ul className="ghealth__list">
              {troubles.map((h) => (
                <HealthRow key={h.id} h={h} shown={list.includes(h)} fix={h.fixLabel && (h.url || fixes.get(h.fix ?? "")) ? () => run(h) : null} onHide={() => hide([h])} />
              ))}
              {!troubles.length &&
                passed.map((h) => (
                  <li key={h.id} className="ghealth__item" data-status="ok">
                    <StatusMark status="ok" />
                    <span className="ghealth__text">
                      <span className="ghealth__title">{h.title}</span>
                      <span className="ghealth__detail">{h.detail}</span>
                    </span>
                  </li>
                ))}
              {troubles.length > 0 && passed.length > 0 && (
                <li className="ghealth__item ghealth__item--passed" data-status="ok">
                  <CheckCircle size={18} weight="fill" className="ghealth__mark is-ok" aria-hidden="true" />
                  <span className="ghealth__text">
                    <span className="ghealth__detail">{passed.map((h) => h.title).join(", ")}</span>
                  </span>
                </li>
              )}
            </ul>
          </Fold>
        </div>
      )}
      <UnderstandDialog
        items={asking}
        onClose={() => setAsking([])}
        onConfirm={() => {
          putAway(asking);
          setAsking([]);
        }}
      />
      {fixes.dialog}
    </>
  );
}

// ------------------------------------------------------------------ crash doctor

const SEEN_KEY = "stellar.gta.crashSeen";
function seen(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    return {};
  }
}

/** The session of the build Play starts that ended badly and hasn't been put away yet. */
export function useUnseenCrash(p: GtaProjectView | undefined) {
  const [tick, setTick] = useState(0);
  const s = p?.installed?.sessions?.[0];
  const show = !!p && !!s && (s.outcome === "crashed" || s.outcome === "failed") && !!s.diagnosis && (seen()[p.id] ?? 0) < s.at && Date.now() - s.at < 7 * 86_400_000;
  void tick;
  return {
    session: show ? s! : null,
    dismiss: () => {
      if (!p || !s) return;
      localStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen(), [p.id]: s.at }));
      setTick((t) => t + 1);
    },
  };
}

/** What happened, its likely cause, and fixes as buttons, likeliest first. */
export function DoctorBody({ hub, p, d, onFix }: { hub: GtaHub; p: GtaProjectView; d: GtaDiagnosis; onFix?: () => void }) {
  const fixes = useFixes(hub, p);
  const a = useGtaActions();
  const openLog = useLogWindow((s) => s.open);
  const list = d.fixes.map((f) => fixes.get(f)).filter((f): f is Fix => !!f).slice(0, 4);
  return (
    <div className="gdoc__body">
      <p className="gdoc__cause">{d.cause}</p>
      {d.evidence && <p className="gdoc__evidence mono" data-selectable>{d.evidence}</p>}
      {list.length > 0 && (
        <div className="gdoc__fixes">
          {list.map((f, i) => (
            <button
              key={f.id}
              className="gdoc__fix"
              data-first={i === 0 || undefined}
              onClick={() => {
                f.run();
                // Clearing asks first, in here, so this window stays open for it.
                if (f.id !== "clear-cache") onFix?.();
              }}
            >
              <span className="gdoc__fixtitle">{f.title}</span>
              <span className="gdoc__fixdesc">{f.desc}</span>
            </button>
          ))}
        </div>
      )}
      <div className="gline gdoc__tools">
        <button className="btn btn--ghost btn--sm" onClick={() => a.helpReport(p)}>
          <Copy size={14} /> Copy a report
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => openLog(p.id)}>
          <ScrollText size={14} /> View log
        </button>
      </div>
      {fixes.dialog}
    </div>
  );
}

/** On Play after a session ended badly: what happened and what to do, until it's put away. */
export function CrashCard({ hub, p }: { hub: GtaHub; p: GtaProjectView | undefined }) {
  const { session: now, dismiss } = useUnseenCrash(p);
  const { ref, drawn } = useAway<HTMLElement>(!!now?.diagnosis);
  // Put away, it folds shut still showing what it said.
  const last = useRef(now);
  if (now) last.current = now;
  const session = last.current;
  if (!drawn || !p || !session?.diagnosis) return null;
  const d = session.diagnosis;
  const when = session.outcome === "failed" ? `${p.name} stopped as it started` : `${p.name} crashed after ${Math.max(1, Math.round(session.secs / 60))} min`;
  return (
    <section ref={ref} className="gdoc gfade" aria-labelledby="gdoc-h" role="status">
      <div className="gdoc__head">
        <Warning size={20} weight="fill" className="gdoc__mark" aria-hidden="true" />
        <div className="gdoc__heading">
          <span className="gdoc__when">{when}, {relativeTime(session.at + session.secs * 1000)}</span>
          <h2 id="gdoc-h" className="gdoc__title">{d.title}</h2>
        </div>
        <button className="gdoc__x" onClick={dismiss} aria-label="Put away" data-tip="Put away">
          <X size={15} weight="bold" />
        </button>
      </div>
      <DoctorBody hub={hub} p={p} d={d} />
    </section>
  );
}

// ------------------------------------------------------------------ sessions

const OUTCOME: Record<GtaSession["outcome"], string> = { played: "Played", stopped: "Stopped from Stellar", failed: "Didn't start", crashed: "Crashed" };

export function sessionSettings(s: GtaSession) {
  return [CONSOLE[s.console as keyof typeof CONSOLE] ?? null, s.resolution ? s.resolution.replace("x", " × ") : null, s.upscale ? `${upscaleName(s.upscale)} upscaling` : null, s.frameGen === "2x" ? "Frame generation" : null].filter(Boolean).join(", ");
}

/** "Today 16:32", "Yesterday 21:05", "12 Dec 18:40". */
export function shortWhen(at: number) {
  const d = new Date(at);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 86_400_000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/** How long a session was played: without the start and the shaders, where Stellar knows. */
function playedFor(s: GtaSession) {
  return s.played === 0 ? "None" : hours(s.played ?? s.secs);
}

function hours(secs: number) {
  return secs < 3600 ? `${Math.max(1, Math.round(secs / 60))} min` : formatHours(secs);
}

/** How the last session ran, with the sessions before it as bars. */
export function LastSession({ p }: { p: GtaProjectView }) {
  const list = (p.installed?.sessions ?? []).filter((s) => s.secs >= 20);
  const s = list[0];
  if (!s) return null;
  const before = list.slice(1).find((x) => x.avgFps != null);
  const delta = s.avgFps != null && before?.avgFps != null ? Math.round(s.avgFps - before.avgFps) : null;
  return (
    <section className="gsec" aria-labelledby="ls-h">
      <div className="gsec__head">
        <h2 id="ls-h" className="section-title">Last session</h2>
        <span className="faint">{relativeTime(s.at)}, {s.version}</span>
      </div>
      <div className="card gsess">
        <dl className="gsess__nums">
          <div>
            <dt>Average</dt>
            <dd>{s.avgFps != null ? <>{Math.round(s.avgFps)}<span className="gsess__unit">fps</span></> : "None logged"}</dd>
          </div>
          <div>
            <dt>1% low</dt>
            <dd>{s.lowFps != null ? <>{Math.round(s.lowFps)}<span className="gsess__unit">fps</span></> : "None"}</dd>
          </div>
          <div>
            <dt>Played</dt>
            <dd>{playedFor(s)}</dd>
          </div>
          {(s.outcome === "crashed" || s.outcome === "failed") && (
            <div>
              <dt>Ended</dt>
              <dd className="is-warn">{OUTCOME[s.outcome]}</dd>
            </div>
          )}
        </dl>
        <div className="gsess__bottom">
        <p className="gsess__foot">
          {sessionSettings(s) || "The build's own settings"}
          {delta != null && delta !== 0 && <span className="gsess__delta">{delta > 0 ? `${delta} fps more than the time before` : `${-delta} fps less than the time before`}</span>}
        </p>
        </div>
      </div>
    </section>
  );
}

/** Every kept session of a build, newest first. */
export function SessionTable({ p }: { p: GtaProjectView }) {
  const list = p.installed?.sessions ?? [];
  if (!list.length) return null;
  return (
    <section className="gsec" aria-labelledby="st-h">
      <h2 id="st-h" className="section-title">Sessions on this PC</h2>
      <div className="card card--flush">
        <table className="table gsesstab">
          <thead>
            <tr>
              <th>When</th>
              <th>Version</th>
              <th className="num">Average</th>
              <th className="num">1% low</th>
              <th className="num">Played</th>
              <th>Ended</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.at}>
                <td>{shortWhen(s.at)}</td>
                <td className="gmono">{s.version}</td>
                <td className="num">{s.avgFps != null ? `${Math.round(s.avgFps)} fps` : "None"}</td>
                <td className="num">{s.lowFps != null ? `${Math.round(s.lowFps)} fps` : "None"}</td>
                <td className="num">{playedFor(s)}</td>
                <td className={s.outcome === "crashed" || s.outcome === "failed" ? "is-warn" : undefined}>{s.diagnosis?.title ?? OUTCOME[s.outcome]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A label and value pair for side cards. */
export function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="gpair">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
