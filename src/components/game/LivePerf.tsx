import { useId, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, isDesktop } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { ChevronDown, ChevronUp, Cpu, Desktop, Memory, Speedometer, VideoMemory } from "@/components/icons";
import { Fold } from "@/components/ui/Fold";
import type { PerfLive, PerfSample } from "@/types";

/** How much of the session the graphs show: the last three minutes. */
const WINDOW = 180;

const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const pct = (v: number) => `${Math.round(v)}%`;

/** A running game's live performance, polled once a second while it runs. */
export function useLivePerf(key: string | null, running: boolean) {
  return useQuery({
    queryKey: ["perf", key],
    queryFn: () => api.perfLive(key!),
    enabled: isDesktop && !!key,
    refetchInterval: running ? 1000 : false,
  });
}

/** How the game runs, with graphs of the last few minutes; it stays after the game closes. */
export function LivePerf({ perfKey, running, title }: { perfKey: string; running: boolean; title?: string }) {
  const q = useLivePerf(perfKey, running);
  const graphs = useSettings((s) => s.s.perfGraphs);
  const set = useSettings((s) => s.set);
  const d = q.data;
  if (!d || d.samples.length < 2) return null;
  const recent = d.samples.slice(-WINDOW);
  const now = recent[recent.length - 1];
  const live = d.running;
  // Right now while it runs; the session's average once it's over.
  const cpu = live ? now.cpu : (d.cpu?.avg ?? 0);
  const ram = live ? now.ramMb : (d.ram?.avg ?? 0);
  const gpu = live && now.gpu != null ? now.gpu : d.gpu?.avg;
  const vram = live && now.vramMb != null ? now.vramMb : d.vram?.avg;
  const fps = d.fps ? (live && now.fps != null ? now.fps : d.fps.avg) : null;
  return (
    <section className="lperf" aria-labelledby="lperf-h">
      <div className="lperf__head">
        <h2 id="lperf-h" className="section-title">
          {title ?? (live ? "Right now" : "How it ran")}
        </h2>
        <button className="btn btn--sm btn--ghost lperf__toggle" aria-expanded={graphs} onClick={() => set("perfGraphs", !graphs)}>
          {graphs ? "Hide graphs" : "Show graphs"} {graphs ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>
      <dl className="lperf__figs">
        {fps != null && <Fig icon={<Speedometer size={16} />} label="Frame rate" value={String(Math.round(fps))} unit="fps" lead />}
        <Fig icon={<Cpu size={16} />} label="Processor" value={pct(cpu)} />
        <Fig icon={<Memory size={16} />} label="Memory" value={gb(ram)} />
        {gpu != null && <Fig icon={<Desktop size={16} />} label="Graphics" value={pct(gpu)} />}
        {vram != null && <Fig icon={<VideoMemory size={16} />} label="Video memory" value={gb(vram)} />}
      </dl>
      <Fold open={graphs}>
        <div className="lperf__graphs">
          {d.fps && <FpsPanel d={d} recent={recent} />}
          <div className="lperf__grid">
            <Metric label="Processor" note={d.cpu ? `Peak ${pct(d.cpu.max)}` : undefined} values={recent.map((s) => s.cpu)} max={100} />
            <Metric label="Memory" note={d.totalRamMb ? `of ${gb(d.totalRamMb)}` : undefined} values={recent.map((s) => s.ramMb)} max={Math.max(d.ram?.max ?? 0, 1) * 1.15} />
            {d.gpu && gpu != null && <Metric label="Graphics" note={`Peak ${pct(d.gpu.max)}`} values={recent.map((s) => s.gpu)} max={100} />}
            {d.vram && vram != null && <Metric label="Video memory" note={`Peak ${gb(d.vram.max)}`} values={recent.map((s) => s.vramMb)} max={Math.max(d.vram.max, 1) * 1.15} />}
          </div>
        </div>
      </Fold>
    </section>
  );
}

/** A figure with its icon, like the stats on a game's page. */
function Fig({ icon, label, value, unit, lead }: { icon: ReactNode; label: string; value: string; unit?: string; lead?: boolean }) {
  return (
    <div className={lead ? "lperf__fig lperf__fig--lead" : "lperf__fig"}>
      <dt>
        {icon}
        {label}
      </dt>
      <dd>
        {value}
        {unit && <span className="lperf__unit">{unit}</span>}
      </dd>
    </div>
  );
}

/** The frame rate over the last minutes, with its average, 1% low and best. */
function FpsPanel({ d, recent }: { d: PerfLive; recent: PerfSample[] }) {
  const f = d.fps!;
  const top = Math.max(60, f.max * 1.1);
  return (
    <div className="lperf__fps">
      <div className="lperf__fps-num">
        <dl className="lperf__fps-facts">
          <div>
            <dt>Average</dt>
            <dd>{Math.round(f.avg)}</dd>
          </div>
          <div>
            <dt>1% low</dt>
            <dd>{Math.round(f.low)}</dd>
          </div>
          <div>
            <dt>Best</dt>
            <dd>{Math.round(f.max)}</dd>
          </div>
        </dl>
      </div>
      <Chart values={recent.map((s) => s.fps)} max={top} className="lperf__fps-chart" guides={[30, 60, 120].filter((g) => g < top)} label={`Frame rate over the last ${Math.round(recent.length / 60) || 1} minutes`} />
    </div>
  );
}

function Metric({ label, note, values, max }: { label: string; note?: string; values: (number | null)[]; max: number }) {
  return (
    <div className="lperf__metric">
      <div className="lperf__metric-top">
        <span className="lperf__metric-label">{label}</span>
        {note && <span className="lperf__metric-note">{note}</span>}
      </div>
      <Chart values={values} max={max} className="lperf__spark" label={`${label} over the last few minutes`} />
    </div>
  );
}

/** A line with a soft fill, newest on the right; gaps break the line, and guides sit at round numbers. */
function Chart({ values, max, className, guides = [], label }: { values: (number | null)[]; max: number; className?: string; guides?: number[]; label: string }) {
  const id = useId();
  const W = 600;
  const H = 120;
  const n = Math.max(values.length, 2);
  const x = (i: number) => (i / (n - 1)) * W;
  const y = (v: number) => H - 2 - (Math.min(v, max) / max) * (H - 8);
  // Runs of readings, split where one is missing.
  const runs: [number, number][][] = [];
  let cur: [number, number][] = [];
  values.forEach((v, i) => {
    if (v == null) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push([x(i), y(v)]);
  });
  if (cur.length) runs.push(cur);
  const line = (pts: [number, number][]) => pts.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
  return (
    <svg className={`lperf__chart ${className ?? ""}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.16" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {guides.map((g) => (
        <line key={g} className="lperf__guide" x1="0" x2={W} y1={y(g)} y2={y(g)} vectorEffect="non-scaling-stroke" />
      ))}
      {runs.map((pts, i) =>
        pts.length > 1 ? (
          <g key={i}>
            <path d={`${line(pts)} L${pts[pts.length - 1][0].toFixed(1)},${H} L${pts[0][0].toFixed(1)},${H} Z`} fill={`url(#${id})`} />
            <path d={line(pts)} className="lperf__line" vectorEffect="non-scaling-stroke" />
          </g>
        ) : null,
      )}
    </svg>
  );
}
