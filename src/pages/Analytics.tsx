// Stats: your play history on this PC, one period at a time, computed from Stellar's tracked sessions.
import { useNow } from "@/hooks/useNow";
import { useMemo, useState } from "react";
import { Fold } from "@/components/ui/Fold";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CaretDown, CaretLeft, CaretRight, ChartColumn } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useVisibleGames } from "@/hooks/useData";
import { EmptyState, IconButton, Segmented, Switch } from "@/components/ui/Controls";
import { Select } from "@/components/ui/Select";
import { PageTabs, STATS_TABS } from "@/components/ui/PageTabs";
import { CachedImage } from "@/components/game/CachedImage";
import { useSetting } from "@/stores/settings";
import { platformName } from "@/utils/platforms";
import { isBackgroundApp } from "@/utils/library";
import { fmtDur, useTip } from "@/components/stats/shared";
import { PlayChart } from "@/components/stats/PlayChart";
import { BLOCKS, Storage, WhenYouPlay, YearCalendar } from "@/components/stats/Details";
import { DAY, dayName, localDay, mondayIndex, rangeFor, slices, type Period, type Range } from "@/components/stats/period";
import type { Game, Session } from "@/types";
import { SkelStats, useSettle } from "@/components/ui/Skeleton";

// The island stats (Worlds) reuse the stat card parts.
export { Delta, Ring, Spark, StatCard } from "@/components/stats/shared";

const PERIODS: { value: Period; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All time" },
];
const UNIT: Record<Period, string> = {
  week: "week",
  month: "month",
  year: "year",
  all: "",
};
const NOTHING: Record<Period, string> = {
  week: "No play this week",
  month: "No play this month",
  year: "No play this year",
  all: "No play recorded",
};

type Slice = { t: number; sec: number; gameId: number };

/** Index of the bucket holding `t`, or -1. Buckets are in order and touch. */
function bucketAt(r: Range, t: number) {
  if (t < r.start || t >= r.end) return -1;
  let lo = 0;
  let hi = r.buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = r.buckets[mid];
    if (t < b.start) hi = mid - 1;
    else if (t >= b.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

// Kept while Stellar is open, so coming back to Stats finds it as it was left.
let keep = { period: "week" as Period, more: false };

export function AnalyticsPage() {
  const [platform, setPlatform] = useState("all");
  const [gameId, setGameId] = useState("all");
  const [includeApps, setIncludeApps] = useState(false);
  const [period, setPeriodState] = useState<Period>(keep.period);
  const [offset, setOffset] = useState(0);
  const [more, setMoreState] = useState(keep.more);
  const [allGames, setAllGames] = useState(false);
  const setPeriod = (p: Period) => {
    keep = { ...keep, period: p };
    setPeriodState(p);
    setOffset(0);
    setAllGames(false);
  };
  const setMore = (v: boolean) => {
    keep = { ...keep, more: v };
    setMoreState(v);
  };
  const tracking = useSetting("trackPlaytime");
  const showImported = useSetting("showImportedPlaytime");
  const nav = useNavigate();
  const tip = useTip();
  const { all } = useVisibleGames();
  const sessionsQ = useQuery({
    queryKey: ["sessions", "all", "stats"],
    queryFn: () => api.listSessions(),
    enabled: isDesktop,
    staleTime: 60_000,
  });
  const settle = useSettle(sessionsQ.isLoading);
  const games = useMemo(() => new Map(all.map((g) => [g.id, g])), [all]);
  const now = useNow();

  const base = useMemo(
    () =>
      (sessionsQ.data ?? []).filter((s) => {
        const g = games.get(s.gameId);
        if (!g) return false;
        if (!includeApps && isBackgroundApp(g)) return false;
        if (platform !== "all" && g.source !== platform) return false;
        return gameId === "all" || String(g.id) === gameId;
      }),
    [sessionsQ.data, games, platform, gameId, includeApps],
  );

  // Everything that doesn't depend on the period: hour slices, days, streaks.
  const life = useMemo(() => {
    const sl: Slice[] = [];
    const byDay = new Map<string, number>();
    for (const s of base)
      for (const x of slices(s, now)) {
        sl.push({ ...x, gameId: s.gameId });
        const k = localDay(new Date(x.t));
        byDay.set(k, (byDay.get(k) ?? 0) + x.sec);
      }
    const keys = [...byDay.keys()].sort();
    let best = 0;
    let run = 0;
    let prev: number | null = null;
    for (const k of keys) {
      const t = new Date(k + "T12:00").getTime();
      run = prev != null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
      best = Math.max(best, run);
      prev = t;
    }
    // Today without play yet doesn't break the streak; yesterday without play does.
    let current = 0;
    for (let i = 0; i < 4000; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      if ((byDay.get(localDay(d)) ?? 0) > 0) current++;
      else if (i > 0) break;
    }
    const oldest = base.length ? Math.min(...base.map((s) => s.startedAt)) : now;
    return { sl, byDay, best, current, oldest };
  }, [base, now]);

  const range = useMemo(() => rangeFor(period, offset, now, life.oldest), [period, offset, now, life.oldest]);

  const p = useMemo(() => {
    const values = range.buckets.map(() => 0);
    const perGame = new Map<number, number>();
    const perDay = new Map<string, { sec: number; date: Date }>();
    const habits = Array.from({ length: 7 }, () => [0, 0, 0, 0]);
    const prev = period === "all" ? null : rangeFor(period, offset + 1, now, life.oldest);
    let prevTotal = 0;
    for (const x of life.sl) {
      if (prev && x.t >= prev.start && x.t < prev.end) prevTotal += x.sec;
      const i = bucketAt(range, x.t);
      if (i < 0) continue;
      values[i] += x.sec;
      perGame.set(x.gameId, (perGame.get(x.gameId) ?? 0) + x.sec);
      const d = new Date(x.t);
      const k = localDay(d);
      perDay.set(k, { sec: (perDay.get(k)?.sec ?? 0) + x.sec, date: d });
      habits[mondayIndex(d)][Math.floor(d.getHours() / 6)] += x.sec;
    }
    const total = values.reduce((a, b) => a + b, 0);
    const inRange = base.filter((s) => s.startedAt >= range.start && s.startedAt < range.end);
    const longest = inRange.reduce<Session | null>((a, s) => (!a || s.durationSec > a.durationSec ? s : a), null);
    const bestDay = [...perDay.values()].reduce<{
      sec: number;
      date: Date;
    } | null>((a, d) => (!a || d.sec > a.sec ? d : a), null);
    let peak: { day: number; block: number; sec: number } | null = null;
    habits.forEach((row, di) =>
      row.forEach((v, bi) => {
        if (v > 0 && (!peak || v > peak.sec)) peak = { day: di, block: bi, sec: v };
      }),
    );
    const avg = total / range.days;
    // Compare with the part of the period that has records, so a young library isn't measured against empty months.
    const firstDay = new Date(life.oldest).setHours(0, 0, 0, 0);
    const prevDays = prev && prev.end > firstDay ? Math.max(1, Math.round((prev.end - Math.max(prev.start, firstDay)) / DAY)) : 0;
    const prevAvg = prevDays ? prevTotal / prevDays : 0;
    const change = prev && prevAvg > 0 && total > 0 ? Math.round(((avg - prevAvg) / prevAvg) * 100) : null;
    const rows = [...perGame.entries()]
      .map(([id, sec]) => ({ game: games.get(id) as Game, sec }))
      .filter((r) => r.game)
      .sort((a, b) => b.sec - a.sec);
    return {
      values,
      total,
      avg,
      change,
      sessions: inRange.length,
      activeDays: [...perDay.values()].filter((d) => d.sec >= 60).length,
      rows,
      longest,
      bestDay,
      peak: peak as { day: number; block: number; sec: number } | null,
      habits,
    };
  }, [life, range, period, offset, now, base, games]);

  const playedGames = useMemo(() => {
    const ids = new Set((sessionsQ.data ?? []).map((s) => s.gameId));
    return all.filter((g) => ids.has(g.id) && (includeApps || !isBackgroundApp(g))).sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
  }, [sessionsQ.data, all, includeApps]);
  const sourcesPresent = [...new Set(playedGames.map((g) => g.source))];
  const storageGames = useMemo(() => all.filter((g) => platform === "all" || g.source === platform), [all, platform]);
  const hasAny = (sessionsQ.data ?? []).some((s) => games.has(s.gameId));

  const open = (g: Game) => nav(`/game/${g.id}`);
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const shownRows = allGames ? p.rows.slice(0, 20) : p.rows.slice(0, 5);
  const topSec = p.rows[0]?.sec ?? 1;
  const canBack = period !== "all" && range.start > life.oldest;

  let body;
  if (!isDesktop) {
    body = (
      <EmptyState icon={<ChartColumn size={24} />} title="Stats run in the desktop app">
        Open Stellar to see your play history
      </EmptyState>
    );
  } else if (sessionsQ.isLoading) {
    body = <SkelStats />;
  } else if (!hasAny) {
    body = (
      <EmptyState
        title="No play time yet"
        icon={<ChartColumn size={24} />}
        action={
          !tracking ? (
            <Link className="btn btn--sm" to="/settings/analytics">
              Turn on tracking
            </Link>
          ) : undefined
        }
      >
        {tracking ? "Play a game from Stellar and your time shows up here" : "Playtime tracking is off so nothing is recorded"}
      </EmptyState>
    );
  } else {
    body = (
      <>
        <div className="st-toolbar">
          <Segmented label="Period" value={period} onChange={setPeriod} options={PERIODS} />
          {period !== "all" && (
            <div className="st-step">
              <IconButton label={`Previous ${UNIT[period]}`} size="sm" disabled={!canBack} onClick={() => setOffset((o) => o + 1)}>
                <CaretLeft size={16} />
              </IconButton>
              <span className="st-step__label" aria-live="polite">
                {range.label}
              </span>
              <IconButton label={`Next ${UNIT[period]}`} size="sm" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - 1))}>
                <CaretRight size={16} />
              </IconButton>
            </div>
          )}
          <div className="st-filters" role="group" aria-label="Filters">
            {sourcesPresent.length > 1 && (
              <Select className="input st-select" aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="all">All platforms</option>
                {sourcesPresent.map((s) => (
                  <option key={s} value={s}>
                    {platformName(s)}
                  </option>
                ))}
              </Select>
            )}
            <Select className="input st-select" aria-label="Game" value={gameId} onChange={(e) => setGameId(e.target.value)}>
              <option value="all">All games</option>
              {playedGames.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </Select>
            <label className="st-apps">
              <Switch checked={includeApps} onChange={setIncludeApps} label="Include apps" />
              <span>Include apps</span>
            </label>
          </div>
        </div>

        {/* One page whatever is picked: numbers change in place, keying it would flash. */}
        <div className="st-sections">
          <section className="st-panel st-summary" aria-label={`Time played, ${range.label.toLowerCase()}`}>
            <div className="st-summary__head">
              <div className="st-hero">
                <span className="st-label">Time played</span>
                <span className="st-hero__value">{fmtDur(p.total)}</span>
                <span className="st-hero__note">
                  {p.change == null
                    ? period === "all"
                      ? `Since ${new Date(life.oldest).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`
                      : range.label
                    : Math.abs(p.change) < 3
                      ? `About the same each day as ${range.prevName}`
                      : `${Math.abs(p.change)}% ${p.change > 0 ? "more" : "less"} each day than ${range.prevName}`}
                </span>
              </div>
              <dl className="st-figures">
                <div>
                  <dt className="st-label">Daily average</dt>
                  <dd>{fmtDur(p.avg)}</dd>
                </div>
                <div>
                  <dt className="st-label">Sessions</dt>
                  <dd>{p.sessions}</dd>
                </div>
                <div>
                  <dt className="st-label">Days played</dt>
                  <dd>
                    {p.activeDays}
                    {period !== "all" && <span className="st-figures__of"> of {range.days}</span>}
                  </dd>
                </div>
              </dl>
            </div>
            <div className="st-summary__chart">
              {/* New days: columns rise into place. Same days with other filters: columns resize. */}
              <PlayChart key={range.buckets.map((b) => b.start).join()} buckets={range.buckets} values={p.values} now={now} tip={tip} label={`Time played, ${range.label.toLowerCase()}`} />
              {p.total === 0 && <p className="st-chart__empty">{NOTHING[period]}</p>}
            </div>
          </section>

          <div className="st-row">
            <section className="st-panel" aria-labelledby="st-top">
              <h2 id="st-top" className="st-panel__title">
                Most played
              </h2>
              {p.rows.length === 0 ? (
                <p className="st-empty">{NOTHING[period]}</p>
              ) : (
                <>
                  <ul className="st-rank" data-morph="height">
                    {shownRows.map((r) => (
                      <li key={r.game.id}>
                        <button type="button" className="st-rank__row" onClick={() => open(r.game)} data-ctx="game" data-ctx-id={r.game.id} data-tip={`${Math.round((r.sec / Math.max(1, p.total)) * 100)}% of your time`}>
                          <span className="st-rank__art">
                            <CachedImage url={r.game.coverUrl ?? r.game.heroUrl} alt="" />
                          </span>
                          <span className="st-rank__main">
                            <span className="st-rank__name">{r.game.title}</span>
                            <span className="st-rank__track" aria-hidden="true">
                              <i style={{ width: `${(r.sec / topSec) * 100}%` }} />
                            </span>
                          </span>
                          <span className="st-rank__val">{fmtDur(r.sec)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {p.rows.length > 5 && (
                    <button type="button" className="btn btn--ghost btn--sm st-panel__more" onClick={() => setAllGames((v) => !v)}>
                      {allGames ? "Show fewer" : `Show all ${Math.min(20, p.rows.length)}`}
                    </button>
                  )}
                </>
              )}
            </section>

            <section className="st-panel" aria-labelledby="st-high">
              <h2 id="st-high" className="st-panel__title">
                Highlights
              </h2>
              <dl className="st-highs">
                <div>
                  <dt className="st-label">Longest session</dt>
                  <dd>{p.longest ? fmtDur(p.longest.durationSec) : "None yet"}</dd>
                  {p.longest && <dd className="st-highs__sub">{games.get(p.longest.gameId)?.title}</dd>}
                </div>
                <div>
                  <dt className="st-label">Best day</dt>
                  <dd>{p.bestDay ? fmtDur(p.bestDay.sec) : "None yet"}</dd>
                  {p.bestDay && (
                    <dd className="st-highs__sub">
                      {p.bestDay.date.toLocaleDateString(undefined, {
                        weekday: "long",
                        day: "numeric",
                        month: "long",
                      })}
                    </dd>
                  )}
                </div>
                <div>
                  <dt className="st-label">You play most</dt>
                  <dd>{p.peak ? `${dayName(p.peak.day)} ${BLOCKS[p.peak.block].name.toLowerCase()}s` : "None yet"}</dd>
                </div>
                <div>
                  <dt className="st-label">Current streak</dt>
                  <dd>{days(life.current)}</dd>
                  <dd className="st-highs__sub">Best {days(life.best)}</dd>
                </div>
              </dl>
            </section>
          </div>
        </div>

        <button type="button" className="st-more-btn" aria-expanded={more} onClick={() => setMore(!more)}>
          More stats
          <CaretDown size={16} aria-hidden="true" />
        </button>

        {/* Opens in place: the panels below glide down instead of appearing at once. */}
        <Fold open={more}>
          <div className="st-more">
            <div className="st-row">
              <section className="st-panel" aria-labelledby="st-when">
                <h2 id="st-when" className="st-panel__title">
                  When you play
                </h2>
                <WhenYouPlay grid={p.habits} tip={tip} />
              </section>
              <section className="st-panel" aria-labelledby="st-disk">
                <h2 id="st-disk" className="st-panel__title">
                  Storage
                </h2>
                <Storage games={storageGames} onOpen={open} />
              </section>
            </div>
            <section className="st-panel" aria-labelledby="st-year">
              <h2 id="st-year" className="st-panel__title">
                Past year
              </h2>
              <YearCalendar byDay={life.byDay} tip={tip} />
            </section>
          </div>
        </Fold>

        <p className="st-note">
          {tracking ? "Stellar counts time while a game runs" : "Playtime tracking is off right now"}
          {showImported && " and imported Steam time shows on each game's page"} <Link to="/settings/analytics">Playtime settings</Link>
        </p>
      </>
    );
  }

  return (
    <div className="page stats-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Stats</h1>
        </div>
      </div>
      <PageTabs tabs={STATS_TABS} label="Stats sections" />
      {/* What changes from tab to tab: it slides (motion.css). */}
      <div className={`vt-body st-body ${settle}`}>{body}</div>
      {tip.node}
    </div>
  );
}
