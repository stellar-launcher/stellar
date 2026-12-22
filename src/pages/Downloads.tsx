import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, Gamepad2, HardDrive, MoreHorizontal, RefreshCw } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { EmptyState } from "@/components/ui/Controls";
import { Menu } from "@/components/ui/Menu";
import { CachedImage } from "@/components/game/CachedImage";
import { installAsked, useGames } from "@/hooks/useData";
import { Fold } from "@/components/ui/Fold";
import { useListMoves } from "@/utils/listMoves";
import { formatBytes } from "@/utils/format";
import { platformName } from "@/utils/platforms";
import type { DownloadItem, Game } from "@/types";
import { SkelCards, SkelRows } from "@/components/ui/Skeleton";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { attempt } from "@/utils/attempt";

const STATE_LABEL: Record<DownloadItem["state"], string> = {
  downloading: "Downloading",
  updateRequired: "Update required",
  paused: "Paused",
  incomplete: "Installing",
  queued: "Queued",
};

const keyOf = (d: DownloadItem) => `${d.source}-${d.gameId ?? d.title}`;

/** Speed samples kept for the graphs (one per refresh: about 3 minutes while active). */
const HISTORY = 60;

/** Network/disk rates read best in bits for download and bytes for disk, as launchers show them. */
const mbps = (bytesPerSec: number) => (bytesPerSec > 0 ? `${((bytesPerSec * 8) / 1_000_000).toFixed(1)} Mbps` : "0 Mbps");
const diskRate = (bytesPerSec: number) => (bytesPerSec > 0 ? `${formatBytes(bytesPerSec)}/s` : "0 B/s");

function timeLeft(seconds: number) {
  if (!isFinite(seconds) || seconds <= 0) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  // Written like play time elsewhere: "1 h 5 min", "4 min", "47 s".
  return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
}

/** "940 of 1,010 MB": both numbers in the unit of the larger one. */
function pair(done: number, total: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let t = total;
  while (t >= 1024 && i < units.length - 1) {
    t /= 1024;
    i++;
  }
  const d = done / 1024 ** i;
  const f = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v >= 100 ? 0 : 1 });
  return `${f(d)} of ${f(t)} ${units[i]}`;
}

type Rates = { down: number; write: number };

export function DownloadsPage() {
  // Polls local launcher files only (no network). Faster while something is active.
  const q = useQuery({
    queryKey: ["downloads"],
    queryFn: api.listDownloads,
    enabled: isDesktop,
    refetchInterval: (query) => ((query.state.data ?? []).some((d) => d.state === "downloading" || d.state === "incomplete") || Date.now() - installAsked.at < 180_000 ? 2000 : 8000),
  });
  const drives = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, enabled: isDesktop, refetchInterval: 30_000 });
  const games = useGames().data ?? [];
  const byId = useMemo(() => new Map(games.map((g) => [g.id, g])), [games]);
  const items = q.data ?? [];

  // Speeds are measured here, from how much each download grew between two refreshes.
  const last = useRef(new Map<string, { down: number | null; write: number | null; at: number }>());
  const [rates, setRates] = useState<Record<string, Rates>>({});
  const [downHist, setDownHist] = useState<number[]>([]);
  const [writeHist, setWriteHist] = useState<number[]>([]);
  useEffect(() => {
    if (!q.data) return;
    const now = q.dataUpdatedAt;
    const next: Record<string, Rates> = {};
    let down = 0;
    let write = 0;
    let active = false;
    for (const d of q.data) {
      const k = keyOf(d);
      const prev = last.current.get(k);
      const dt = prev ? (now - prev.at) / 1000 : 0;
      const r: Rates = { down: 0, write: 0 };
      if (prev && dt > 0) {
        if (d.bytesDone != null && prev.down != null && d.bytesDone >= prev.down) r.down = (d.bytesDone - prev.down) / dt;
        if (d.bytesWritten != null && prev.write != null && d.bytesWritten >= prev.write) r.write = (d.bytesWritten - prev.write) / dt;
      }
      // Prefer the launcher's own measured rate (Steam logs it) over our estimate.
      if (d.netRate != null) r.down = d.netRate;
      if (d.state === "downloading" || d.state === "incomplete") active = true;
      next[k] = r;
      down += r.down;
      write += r.write;
      last.current.set(k, { down: d.bytesDone, write: d.bytesWritten, at: now });
    }
    setRates(next);
    if (active) {
      setDownHist((h) => [...h, down].slice(-HISTORY));
      setWriteHist((h) => [...h, write].slice(-HISTORY));
    }
  }, [q.data, q.dataUpdatedAt]);

  const nowDown = downHist.at(-1) ?? 0;
  const nowWrite = writeHist.at(-1) ?? 0;
  const peak = Math.max(0, ...downHist);
  const list = useRef<HTMLUListElement>(null);
  useListMoves(list, [items.map(keyOf).join(" ")]);
  const active = items.filter((d) => d.state === "downloading" || d.state === "incomplete").length;

  return (
    <div className="page dl-page">
      <div className="page-header">
        <h1 className="page-title">Downloads</h1>
        <div className="toolbar">
          <button className="icon-btn" aria-label="Refresh" data-tip="Refresh" onClick={() => q.refetch()} disabled={!isDesktop || q.isFetching}>
            <RefreshCw size={18} className={q.isFetching ? "spin-slow" : undefined} />
          </button>
        </div>
      </div>

      {!isDesktop ? (
        <EmptyState icon={<Download size={26} />} title="Downloads are read in the desktop app" />
      ) : (
        <>
          {/* The speeds only while something downloads (or just did): idle, the page is the queue. */}
          <Fold open={active > 0 || peak > 0}>
          <section className="dl-monitor" aria-label="Download speed">
            <div className="dl-monitor__stats">
              <div className="dl-stat">
                <span className="dl-stat__label dl-stat__label--down">Download</span>
                <span className="dl-stat__value">{mbps(nowDown)}</span>
              </div>
              <div className="dl-stat">
                <span className="dl-stat__label dl-stat__label--write">Disk write</span>
                <span className="dl-stat__value">{diskRate(nowWrite)}</span>
              </div>
              <div className="dl-stat">
                <span className="dl-stat__label">Peak</span>
                <span className="dl-stat__value">{mbps(peak)}</span>
              </div>
              <div className="dl-stat">
                <span className="dl-stat__label">Active</span>
                <span className="dl-stat__value">{active}</span>
              </div>
            </div>
            <SpeedChart down={downHist} write={writeHist} />
          </section>
          </Fold>

          <section className="section" aria-labelledby="dl-queue">
            <div className="section-header">
              <h2 className="section-title" id="dl-queue">
                Queue
              </h2>
            </div>
            {q.isLoading ? (
              <SkelRows count={2} thumb="wide" card label="Loading downloads" />
            ) : q.isError ? (
              <EmptyState title="Couldn't read launcher downloads">{(q.error as Error).message}</EmptyState>
            ) : items.length === 0 ? (
              <div className="dl-empty">
                <span className="dl-empty__icon" aria-hidden="true">
                  <Download size={22} />
                </span>
                <div className="dl-empty__text">
                  <div className="dl-empty__title">Nothing downloading</div>
                  <div className="dl-empty__sub">Installs from Steam and Epic show up here</div>
                </div>
                <Link to="/store" className="btn btn--ghost btn--sm">
                  Browse the store
                </Link>
              </div>
            ) : (
              <ul ref={list} className="dl-list" aria-live="polite">
                {items.map((d) => (
                  <DownloadCard key={keyOf(d)} d={d} game={d.gameId != null ? byId.get(d.gameId) : undefined} rate={rates[keyOf(d)]} />
                ))}
              </ul>
            )}
          </section>

          <section className="section" aria-labelledby="dl-storage">
            <div className="section-header">
              <h2 className="section-title" id="dl-storage">
                Storage
              </h2>
            </div>
            {drives.isLoading ? (
              <SkelCards count={2} />
            ) : (drives.data ?? []).length === 0 ? (
              <EmptyState icon={<HardDrive size={24} />} title="No drives found" />
            ) : (
              <div className="dl-drives">
                {(drives.data ?? []).map((v) => {
                  const used = v.totalBytes ? (v.totalBytes - v.freeBytes) / v.totalBytes : 0;
                  const root = v.root.replace(/\\$/, "");
                  return (
                    <div key={v.root} className={`dl-drive ${used > 0.9 ? "is-low" : ""}`}>
                      <div className="dl-drive__top">
                        <span className="dl-drive__icon" aria-hidden="true">
                          <HardDrive size={18} />
                        </span>
                        <div className="dl-drive__name">
                          <strong>{v.label || "Local Disk"}</strong>
                          <span>{root}</span>
                        </div>
                        <span className="dl-drive__pct">{Math.round(used * 100)}%</span>
                      </div>
                      <div
                        className="dl-drive__bar"
                        role="meter"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(used * 100)}
                        aria-label={`${root} ${Math.round(used * 100)}% used`}
                      >
                        <span style={{ transform: `scaleX(${used})` }} />
                      </div>
                      <div className="dl-drive__foot">
                        <span>
                          <strong>{formatBytes(v.freeBytes)}</strong> free of {formatBytes(v.totalBytes)}
                        </span>
                        <span>{v.games ? `${v.games} game${v.games === 1 ? "" : "s"}` : "No games"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function DownloadCard({ d, game, rate }: { d: DownloadItem; game?: Game; rate?: Rates }) {
  // Progress follows what's on disk; the launcher's total is saved only when a download stops, so it's the fallback.
  const useWritten = d.bytesWritten != null && !!d.bytesToWrite;
  const done = useWritten ? d.bytesWritten : d.bytesDone;
  const total = useWritten ? d.bytesToWrite : d.bytesTotal;
  const pct = total && done != null ? Math.min(100, (done / total) * 100) : undefined;
  const speed = useWritten ? rate?.write : rate?.down;
  const left = speed && total && done != null ? timeLeft((total - done) / speed) : null;
  const active = d.state === "downloading" || d.state === "incomplete";
  // Never the same picture twice: with the wide picture behind it, the cover goes in front.
  const lit = active && !!game?.heroUrl;
  const art = lit ? (game?.coverUrl ?? null) : (game?.heroUrl ?? game?.coverUrl);
  const navigate = useNavigate();
  const launcher = platformName(d.source);
  // Nothing moved yet (queued, or waiting on an update): no 0% and no empty bar to stare at.
  const started = active || (pct !== undefined && pct > 0);
  return (
    <li className={`dl-item ${active ? "is-active" : ""}`} data-move-key={keyOf(d)}>
      {/* The download in progress sits in its game's light, so it stands out from the queue. */}
      {lit && (
        <div className="dl-item__bg" aria-hidden="true">
          <CachedImage url={game.heroUrl} alt="" />
        </div>
      )}
      <div className={`dl-item__art ${lit ? "dl-item__art--cover" : ""}`} aria-hidden="true">
        {art ? <CachedImage url={art} alt="" /> : <Download size={28} />}
      </div>
      <div className="dl-item__main">
        <div className="dl-item__top">
          <div className="dl-item__heading">
            <div className="dl-item__title">{d.gameId ? <Link to={`/game/${d.gameId}`}>{d.title}</Link> : d.title}</div>
            <div className="dl-item__meta">
              <span className={`dl-pill dl-pill--${d.state}`}>{STATE_LABEL[d.state]}</span>
              <span>{launcher}</span>
              {left && <span>{left} left</span>}
              {speed ? <span>{useWritten ? diskRate(speed) : mbps(speed)}</span> : null}
            </div>
          </div>
          {pct !== undefined && started && <RollingNumber className="dl-item__pct" value={`${pct.toFixed(pct < 10 ? 1 : 0)}%`} />}
          <div className="dl-item__actions">
            <button className="icon-btn" data-tip={`Open in ${launcher}`} aria-label={`Open ${d.title} in ${launcher}`} onClick={() => attempt(api.openLauncherDownloads(d.source))}>
              <ExternalLink size={16} />
            </button>
            <Menu
              label={`More for ${d.title}`}
              align="end"
              trigger={(p) => (
                <button className="icon-btn" aria-label={`More for ${d.title}`} {...p}>
                  <MoreHorizontal size={18} />
                </button>
              )}
              items={[
                { label: `Pause or cancel in ${launcher}`, icon: <ExternalLink size={14} />, onSelect: () => attempt(api.openLauncherDownloads(d.source)) },
                ...(d.gameId ? [{ label: "View game", icon: <Gamepad2 size={14} />, onSelect: () => navigate(`/game/${d.gameId}`) }] : []),
              ]}
            />
          </div>
        </div>
        {started && (
        <div
          className="dl-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct !== undefined ? Math.round(pct) : undefined}
          aria-label={`${d.title} ${STATE_LABEL[d.state].toLowerCase()} progress`}
        >
          <span style={{ transform: `scaleX(${(pct ?? 0) / 100})` }} />
        </div>
        )}
        <div className="dl-item__foot">
          {d.bytesDone != null && d.bytesTotal && d.bytesDone > 0 ? (
            <span>
              <Download size={14} aria-hidden="true" /> {pair(d.bytesDone, d.bytesTotal)} downloaded
            </span>
          ) : d.bytesTotal ? (
            <span>
              <Download size={14} aria-hidden="true" /> {formatBytes(d.bytesTotal)} to download
            </span>
          ) : null}
          {d.bytesWritten != null && d.bytesToWrite ? (
            <span>
              <HardDrive size={14} aria-hidden="true" /> {pair(d.bytesWritten, d.bytesToWrite)} written
            </span>
          ) : null}
          {d.bytesDone == null && d.bytesWritten == null && <span>This launcher doesn't report progress</span>}
        </div>
      </div>
    </li>
  );
}

/** Both rates on one chart, each scaled to its own peak; a flat baseline until there are two samples. */
function SpeedChart({ down, write }: { down: number[]; write: number[] }) {
  const W = 1000;
  const H = 120;
  const step = W / (HISTORY - 1);
  const path = (values: number[]) => {
    const max = Math.max(...values, 1);
    const pts = values.map((v, i) => [W - (values.length - 1 - i) * step, H - 4 - (v / max) * (H - 16)] as const);
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    return { line, area: `${line} L${W},${H} L${pts[0][0].toFixed(1)},${H} Z` };
  };
  const live = down.length >= 2;
  const d = live ? path(down) : null;
  const w = write.length >= 2 ? path(write) : null;
  return (
    <div className="dl-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Download and disk write speed over the last few minutes">
        <defs>
          <linearGradient id="dl-chart-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {d ? (
          <g className="dl-chart__down">
            <path d={d.area} fill="url(#dl-chart-fill)" />
            <path d={d.line} className="dl-chart__line" />
          </g>
        ) : (
          <path d={`M0,${H - 4} L${W},${H - 4}`} className="dl-chart__line dl-chart__idle" />
        )}
        {w && <path d={w.line} className="dl-chart__line dl-chart__write" />}
      </svg>
      {!live && <span className="dl-chart__hint">Speeds show here while a game downloads</span>}
    </div>
  );
}
