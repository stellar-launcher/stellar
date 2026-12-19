// Fortnite island analytics from Epic's Ecosystem API: the last hour, 24 hours and 7 days, no longer history.
import { useMemo, useState } from "react";
import { ArrowsClockwise, Clock, Heart, Lightning, Moon, ThumbsUp, TrendDown, TrendUp, Trophy, Users, type Icon } from "@/components/icons";
import { Delta, Ring, Spark, StatCard } from "@/pages/Analytics";

type Raw = Record<string, { value?: number | null; d1?: number | null; d7?: number | null; timestamp: string }[]> | null | undefined;
export interface IslandMetrics {
  days: Raw;
  hours: Raw;
  minutes: Raw;
}
type Pt = { t: number; v: number };

const compact = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(v));
const whole = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : Math.round(v).toLocaleString());
const pct = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${Math.round(v * 100)}%`);

function pts(m: Raw, key: string): Pt[] {
  return (m?.[key] ?? []).filter((p) => typeof p?.value === "number").map((p) => ({ t: Date.parse(p.timestamp), v: p.value as number }));
}
const sum = (a: Pt[]) => (a.length ? a.reduce((s, p) => s + p.v, 0) : null);
const change = (now: number | null | undefined, before: number | null | undefined) => (now == null || !before ? null : Math.round(((now - before) / before) * 100));

interface Metric {
  key: string;
  label: string;
  fmt: (v: number) => string;
  scale?: number;
}
const METRICS: Metric[] = [
  { key: "peakCCU", label: "Players", fmt: compact },
  { key: "uniquePlayers", label: "Unique players", fmt: compact },
  { key: "plays", label: "Plays", fmt: compact },
  { key: "minutesPlayed", label: "Hours played", fmt: compact, scale: 1 / 60 },
  { key: "averageMinutesPerPlayer", label: "Minutes per player", fmt: (v) => v.toFixed(1) },
  { key: "favorites", label: "Favourites", fmt: compact },
  { key: "recommendations", label: "Recommends", fmt: compact },
];

type Range = "hour" | "day" | "week";
const RANGES: { id: Range; label: string }[] = [
  { id: "hour", label: "Last hour" },
  { id: "day", label: "24 hours" },
  { id: "week", label: "7 days" },
];

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** Area chart with a hover readout. */
function AreaChart({ data, fmt, label }: { data: Pt[]; fmt: (v: number) => string; label: (t: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 240;
  const max = niceMax(Math.max(...data.map((d) => d.v)));
  const n = data.length;
  const x = (i: number) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / max) * H;
  const line = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.v).toFixed(1)}`).join(" ");
  const ticks = n <= 8 ? data.map((_, i) => i) : [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round((3 * (n - 1)) / 4), n - 1];
  const h = hover != null ? data[hover] : null;
  return (
    <div className="ichart" onMouseLeave={() => setHover(null)}>
      <div className="ichart__plot">
        {[1, 0.5, 0].map((f) => (
          <div key={f} className="ichart__grid" style={{ top: `${(1 - f) * 100}%` }}>
            <span>{fmt(max * f)}</span>
          </div>
        ))}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="ichart-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--accent, #fff)" stopOpacity="0.32" />
              <stop offset="100%" stopColor="var(--accent, #fff)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line} L${x(n - 1)},${H} L${x(0)},${H} Z`} fill="url(#ichart-fill)" className="ichart__fill" />
          <path d={line} className="ichart__line" pathLength={1} />
        </svg>
        {h && hover != null && (
          <>
            <div className="ichart__cross" style={{ left: `${(x(hover) / W) * 100}%` }} />
            <div className="ichart__dot" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(h.v) / H) * 100}%` }} />
            <div className={`ichart__tip ${hover > n * 0.7 ? "is-left" : ""}`} style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(h.v) / H) * 100}%` }}>
              <strong>{fmt(h.v)}</strong>
              <span>{label(h.t)}</span>
            </div>
          </>
        )}
        <div className="ichart__hits">
          {data.map((d, i) => (
            <i key={d.t} onMouseEnter={() => setHover(i)} />
          ))}
        </div>
      </div>
      <div className="ichart__x">
        {ticks.map((i) => (
          <span key={i} style={{ left: `${(x(i) / W) * 100}%` }}>
            {label(data[i].t)}
          </span>
        ))}
      </div>
    </div>
  );
}

const hourLabel = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const dayLabel = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" });

function Insight({ icon: I, children }: { icon: Icon; children: React.ReactNode }) {
  return (
    <li className="insight">
      <span className="insight__icon">
        <I size={16} weight="bold" />
      </span>
      <span>{children}</span>
    </li>
  );
}

export function IslandStats({ data, likePercent, rows }: { data: IslandMetrics; likePercent?: number | null; rows?: string[] }) {
  const [range, setRange] = useState<Range>("day");
  const [metric, setMetric] = useState("peakCCU");

  const s = useMemo(() => {
    const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
    const full = (key: string) => pts(data.days, key).filter((p) => p.t < today);
    const hourly = (key: string) => pts(data.hours, key);
    const last = (a: Pt[]) => (a.length ? a[a.length - 1].v : null);
    const prev = (a: Pt[]) => (a.length > 1 ? a[a.length - 2].v : null);
    const live = pts(data.minutes, "peakCCU");
    const peakH = hourly("peakCCU");
    const peakD = full("peakCCU");
    const retention = (data.days?.retention ?? []).filter((r) => r.d1 != null || r.d7 != null).map((r) => ({ t: Date.parse(r.timestamp), d1: r.d1 ?? null, d7: r.d7 ?? null }));
    // Local-time hour of day with the most and fewest players, from the last 24 hours.
    const byHour = peakH.length >= 12 ? [...peakH].sort((a, b) => b.v - a.v) : [];
    const unique = full("uniquePlayers");
    const plays = full("plays");
    const best = unique.length ? unique.reduce((a, b) => (b.v > a.v ? b : a)) : null;
    return {
      now: last(live) ?? last(peakH),
      liveAt: live.length ? live[live.length - 1].t : null,
      liveSpark: (live.length > 1 ? live : peakH).map((p) => p.v),
      dayAgo: peakH.length ? peakH[0].v : null,
      peak24: peakH.length ? Math.max(...peakH.map((p) => p.v)) : null,
      peakYesterday: last(peakD),
      peakSpark: peakD.map((p) => p.v),
      plays24: sum(hourly("plays")),
      playsYesterday: last(plays),
      hours24: sum(hourly("minutesPlayed")),
      minutesYesterday: last(full("minutesPlayed")),
      favs24: sum(hourly("favorites")),
      favsYesterday: last(full("favorites")),
      recs24: sum(hourly("recommendations")),
      recsYesterday: last(full("recommendations")),
      uniqueYesterday: last(unique),
      uniqueBefore: prev(unique),
      uniqueSpark: unique.map((p) => p.v),
      avgYesterday: last(full("averageMinutesPerPlayer")),
      avgBefore: prev(full("averageMinutesPerPlayer")),
      retention: retention.length ? retention[retention.length - 1] : null,
      busiest: byHour[0] ?? null,
      quietest: byHour.length ? byHour[byHour.length - 1] : null,
      weekTrend: peakD.length >= 3 ? change(peakD[peakD.length - 1].v, peakD[0].v) : null,
      weekDays: peakD.length,
      bestDay: best,
      playsPerPlayer: last(plays) != null && last(unique) ? (last(plays) as number) / (last(unique) as number) : null,
      table: full("peakCCU")
        .map((p) => p.t)
        .reverse()
        .map((t) => {
          const at = (key: string) => full(key).find((p) => p.t === t)?.v ?? null;
          const r = retention.find((x) => x.t === t);
          return { t, peak: at("peakCCU"), unique: at("uniquePlayers"), plays: at("plays"), avg: at("averageMinutesPerPlayer"), favs: at("favorites"), recs: at("recommendations"), d1: r?.d1 ?? null, d7: r?.d7 ?? null };
        }),
      series: (key: string, r: Range) => (r === "hour" ? pts(data.minutes, key) : r === "day" ? hourly(key) : full(key)),
    };
  }, [data]);

  const available = METRICS.filter((m) => s.series(m.key, range).length > 1);
  const m = available.find((x) => x.key === metric) ?? available[0];
  const chart = m ? s.series(m.key, range).map((p) => ({ t: p.t, v: p.v * (m.scale ?? 1) })) : [];
  const maxUnique = Math.max(1, ...s.table.map((r) => r.unique ?? 0));

  if (s.now == null && !s.table.length) {
    return <div className="panel panel__empty">Epic only publishes numbers once an island has enough players</div>;
  }

  return (
    <div className="stats-page island-stats">
      <div className="scards">
        <StatCard title="Playing now" value={compact(s.now)} aside={s.liveSpark.length > 1 ? <Spark values={s.liveSpark} /> : undefined}>
          <span className="chip chip--live">Live{s.liveAt ? ` · ${hourLabel(s.liveAt)}` : ""}</span>
          {change(s.now, s.dayAgo) != null && <span style={{ marginLeft: 6 }}><Delta value={change(s.now, s.dayAgo)} label="vs 24h ago" /></span>}
        </StatCard>
        <StatCard title="Peak, last 24 hours" value={compact(s.peak24)} aside={s.peakSpark.length > 1 ? <Spark values={s.peakSpark} /> : undefined}>
          <Delta value={change(s.peak24, s.peakYesterday)} label="vs yesterday's peak" />
        </StatCard>
        <StatCard title="Players yesterday" value={compact(s.uniqueYesterday)} aside={s.uniqueSpark.length > 1 ? <Spark values={s.uniqueSpark} /> : undefined}>
          <Delta value={change(s.uniqueYesterday, s.uniqueBefore)} label="vs the day before" />
        </StatCard>
        <StatCard title="Time per player" value={s.avgYesterday != null ? `${s.avgYesterday.toFixed(1)} min` : "—"}>
          <Delta value={change(s.avgYesterday, s.avgBefore)} label="vs the day before" />
        </StatCard>
        <StatCard title="Plays, last 24 hours" value={compact(s.plays24)}>
          <Delta value={change(s.plays24, s.playsYesterday)} label="vs yesterday" />
        </StatCard>
        <StatCard title="Hours played, last 24 hours" value={compact(s.hours24 != null ? s.hours24 / 60 : null)}>
          <Delta value={change(s.hours24, s.minutesYesterday)} label="vs yesterday" />
        </StatCard>
        <StatCard title="Favourites, last 24 hours" value={compact(s.favs24)} aside={likePercent != null ? <Ring frac={likePercent <= 1 ? likePercent : likePercent / 100} label={`${Math.round(likePercent <= 1 ? likePercent * 100 : likePercent)}%`} /> : undefined}>
          {likePercent != null ? <span className="scard__note"><strong>{Math.round(likePercent <= 1 ? likePercent * 100 : likePercent)}%</strong> of players like it</span> : <Delta value={change(s.favs24, s.favsYesterday)} label="vs yesterday" />}
        </StatCard>
        <StatCard title="Retention" value={s.retention?.d1 != null ? pct(s.retention.d1) : "—"} aside={s.retention?.d7 != null ? <Ring frac={s.retention.d7} label={pct(s.retention.d7)} /> : undefined}>
          <span className="scard__note">{s.retention ? <>Came back next day · <strong>{pct(s.retention.d7)}</strong> after a week</> : "Not published for this island"}</span>
        </StatCard>
      </div>

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel__head">
          <div>
            <h2>Activity</h2>
            <span className="panel__sub">{range === "hour" ? "10-minute steps" : range === "day" ? "Hour by hour, your time" : "Day by day (UTC)"}</span>
          </div>
          <div className="seg" role="tablist" aria-label="Time range">
            {RANGES.map((r) => (
              <button key={r.id} role="tab" aria-selected={range === r.id} className={range === r.id ? "is-on" : ""} onClick={() => setRange(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <div className="ichart-metrics" role="tablist" aria-label="Measure">
          {available.map((x) => (
            <button key={x.key} role="tab" aria-selected={m?.key === x.key} className={`chip ${m?.key === x.key ? "is-on" : ""}`} onClick={() => setMetric(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
        {m && chart.length > 1 ? <AreaChart key={`${range}-${m.key}`} data={chart} fmt={m.fmt} label={range === "week" ? dayLabel : hourLabel} /> : <div className="panel__empty">No numbers for this range yet</div>}
      </section>

      <div className="stats-grid" style={{ marginTop: 16 }}>
        <section className="panel">
          <div className="panel__head">
            <div>
              <h2>Insights</h2>
              <span className="panel__sub">Worked out from Epic's numbers</span>
            </div>
          </div>
          <ul className="insights">
            {s.busiest && (
              <Insight icon={Lightning}>
                Busiest around <strong>{hourLabel(s.busiest.t)}</strong> your time with {whole(s.busiest.v)} players at once
              </Insight>
            )}
            {s.quietest && (
              <Insight icon={Moon}>
                Quietest around <strong>{hourLabel(s.quietest.t)}</strong> with {whole(s.quietest.v)} so expect longer matchmaking then
              </Insight>
            )}
            {s.weekTrend != null && (
              <Insight icon={s.weekTrend >= 0 ? TrendUp : TrendDown}>
                Daily peak is <strong>{s.weekTrend >= 0 ? "up" : "down"} {Math.abs(s.weekTrend)}%</strong> over the last {s.weekDays} days
              </Insight>
            )}
            {s.bestDay && (
              <Insight icon={Trophy}>
                Biggest day this week was <strong>{dayLabel(s.bestDay.t)}</strong> with {whole(s.bestDay.v)} players
              </Insight>
            )}
            {s.playsPerPlayer != null && (
              <Insight icon={ArrowsClockwise}>
                Players start <strong>{s.playsPerPlayer.toFixed(1)} matches</strong> each on average
              </Insight>
            )}
            {s.avgYesterday != null && (
              <Insight icon={Clock}>
                A typical visit lasts <strong>{s.avgYesterday.toFixed(0)} minutes</strong>
              </Insight>
            )}
            {s.favsYesterday != null && s.uniqueYesterday ? (
              <Insight icon={Heart}>
                <strong>{whole((s.favsYesterday / s.uniqueYesterday) * 1000)}</strong> of every 1,000 players favourited it yesterday
              </Insight>
            ) : null}
            {s.recsYesterday != null && s.uniqueYesterday ? (
              <Insight icon={ThumbsUp}>
                <strong>{whole((s.recsYesterday / s.uniqueYesterday) * 1000)}</strong> of every 1,000 players recommended it
              </Insight>
            ) : null}
            {rows && rows.length > 0 && (
              <Insight icon={Users}>
                Listed in Fortnite's Discover under <strong>{rows.slice(0, 4).join(", ")}</strong>
              </Insight>
            )}
          </ul>
        </section>

        <section className="panel">
          <div className="panel__head">
            <div>
              <h2>Last 7 days</h2>
              <span className="panel__sub">Full days, UTC</span>
            </div>
          </div>
          <div className="itable" role="table">
            <div className="itable__row itable__row--head" role="row">
              <span role="columnheader">Day</span>
              <span role="columnheader">Players</span>
              <span role="columnheader">Peak</span>
              <span role="columnheader">Plays</span>
              <span role="columnheader">Min/player</span>
              <span role="columnheader" data-tip="Came back the next day">Day 1</span>
            </div>
            {s.table.map((r) => (
              <div key={r.t} className="itable__row" role="row">
                <span role="cell">{dayLabel(r.t)}</span>
                <span role="cell" className="itable__bar">
                  <i style={{ width: `${((r.unique ?? 0) / maxUnique) * 60}%` }} />
                  <b>{compact(r.unique)}</b>
                </span>
                <span role="cell">{compact(r.peak)}</span>
                <span role="cell">{compact(r.plays)}</span>
                <span role="cell">{r.avg != null ? r.avg.toFixed(1) : "—"}</span>
                <span role="cell">{pct(r.d1)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
