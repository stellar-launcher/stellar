// Activity: what happened on this PC, newest first, a day at a time.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Activity as ActivityGlyph } from "@/components/icons";
import { useActivity, useGames, useRunning } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { EmptyState, Segmented } from "@/components/ui/Controls";
import { PageTabs, STATS_TABS } from "@/components/ui/PageTabs";
import { ActivityIcon, activityText } from "@/pages/GameDetail";
import { CachedImage } from "@/components/game/CachedImage";
import { fmtDur } from "@/components/stats/shared";
import { DAY, localDay, mondayIndex, slices } from "@/components/stats/period";
import type { ActivityEvent, Game } from "@/types";
import { useNow } from "@/hooks/useNow";
import { SkelRows, useSettle } from "@/components/ui/Skeleton";

type Filter = "all" | "play" | "library" | "problems";
const MATCH: Record<Filter, (k: ActivityEvent["kind"]) => boolean> = {
  all: () => true,
  play: (k) => k === "played" || k === "launched",
  library: (k) => k === "installed" || k === "detected" || k === "removed" || k === "updated" || k === "favorited" || k === "scan",
  problems: (k) => k === "launch_failed",
};
const NONE: Record<Filter, string> = {
  all: "Launches, installs and scans show up here as they happen",
  play: "Games you play from Stellar show up here",
  library: "Installs, updates and scans show up here",
  problems: "Nothing has gone wrong so far",
};

interface Row {
  key: number;
  at: number;
  game?: Game;
  event: ActivityEvent;
  /** Seconds played, for a play session. */
  played?: number;
  live?: boolean;
}

export function ActivityPage() {
  const [limit, setLimit] = useState(100);
  const [filter, setFilter] = useState<Filter>("all");
  const q = useActivity(limit);
  const settle = useSettle(q.isLoading);
  const games = useGames().data;
  const running = useRunning().data;
  const byId = useMemo(() => new Map((games ?? []).map((g) => [g.id, g])), [games]);

  const groups = useMemo(() => {
    const events = (q.data ?? []).filter((e) => MATCH[filter](e.kind));
    const live = new Set(running ?? []);
    // Pair each play session with the launch that started it, shown as one row.
    const used = new Set<number>();
    const rows: Row[] = [];
    for (const e of events) {
      if (e.kind !== "played") continue;
      const sec = Math.max(0, Number(e.detail) || 0) * 60;
      const start = e.createdAt - sec * 1000;
      let launch: ActivityEvent | undefined;
      for (const l of events) {
        if (l.kind !== "launched" || used.has(l.id) || l.gameId !== e.gameId || l.createdAt > e.createdAt || l.createdAt < start - 10 * 60_000) continue;
        if (!launch || Math.abs(l.createdAt - start) < Math.abs(launch.createdAt - start)) launch = l;
      }
      if (launch) used.add(launch.id);
      rows.push({
        key: e.id,
        at: launch?.createdAt ?? start,
        game: e.gameId != null ? byId.get(e.gameId) : undefined,
        event: e,
        played: sec,
      });
    }
    const liveShown = new Set<number>();
    for (const e of events) {
      if (e.kind === "played" || used.has(e.id)) continue;
      // The newest launch of a game that's running now is the session in progress.
      const isLive = e.kind === "launched" && e.gameId != null && live.has(e.gameId) && !liveShown.has(e.gameId);
      if (isLive) liveShown.add(e.gameId!);
      rows.push({
        key: e.id,
        at: e.createdAt,
        game: e.gameId != null ? byId.get(e.gameId) : undefined,
        event: e,
        live: isLive,
      });
    }
    rows.sort((a, b) => b.at - a.at);
    const m = new Map<string, Row[]>();
    for (const r of rows) {
      const key = new Date(r.at).toDateString();
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(r);
    }
    return [...m.entries()];
  }, [q.data, filter, byId, running]);

  const dayLabel = (key: string) => {
    const d = new Date(key);
    if (key === new Date().toDateString()) return "Today";
    if (key === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday";
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: sameYear ? undefined : "numeric",
    });
  };

  const older = (q.data?.length ?? 0) >= limit && (
    <button type="button" className="btn st-older" disabled={q.isPlaceholderData} onClick={() => setLimit(limit + 100)}>
      Show older activity
    </button>
  );

  let body;
  if (!isDesktop) body = <EmptyState icon={<ActivityGlyph size={24} />} title="Activity is recorded by the desktop app" />;
  else if (q.isLoading) body = <SkelRows count={8} thumb="cover" label="Loading your activity" />;
  else
    body = (
      <>
        {(q.data?.length ?? 0) > 0 && (
          <div className="st-toolbar">
            <Segmented
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "play", label: "Play" },
                { value: "library", label: "Library" },
                { value: "problems", label: "Problems" },
              ]}
            />
          </div>
        )}
        {groups.length === 0 ? (
          <EmptyState icon={<ActivityGlyph size={24} />} title={filter === "problems" ? "No problems" : "No activity yet"} action={older}>
            {NONE[filter]}
          </EmptyState>
        ) : (
          <div className="act-layout">
          <div className="st-timeline" key={filter}>
            {groups.map(([key, rows]) => {
              const played = rows.reduce((a, r) => a + (r.played ?? 0), 0);
              return (
                <section key={key} className="st-day" aria-label={dayLabel(key)}>
                  <header className="st-day__head">
                    <h2>{dayLabel(key)}</h2>
                    {played > 0 && <span>{fmtDur(played)} played</span>}
                  </header>
                  <ul className="st-day__list">
                    {rows.map((r) => (
                      <li key={r.key}>
                        <ActivityRow row={r} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {older}
          </div>
          <ActivitySide byId={byId} />
          </div>
        )}
      </>
    );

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
    </div>
  );
}

function ActivityRow({ row }: { row: Row }) {
  const { game, event: e } = row;
  const time = new Date(row.at);
  const what = row.played != null ? "Played" : row.live ? "Playing now" : e.kind === "scan" && e.detail ? e.detail : e.kind === "launched" ? "Launched" : activityText(e);
  const inner = (
    <>
      <time className="st-act__time" dateTime={time.toISOString()} data-tip={time.toLocaleString()}>
        {time.toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
        })}
      </time>
      <Art game={game} kind={e.kind} />
      <span className="st-act__main">
        <span className="st-act__title">{game ? game.title : e.kind === "scan" ? "Library scan" : "Stellar"}</span>
        <span className={`st-act__what ${e.kind === "launch_failed" ? "is-problem" : ""}`}>{what}</span>
      </span>
      {row.played != null ? <span className="st-act__val">{fmtDur(row.played)}</span> : row.live ? <span className="st-act__val st-act__val--live">Now</span> : null}
    </>
  );
  return game ? (
    <Link to={`/game/${game.id}`} className="st-act" data-ctx="game" data-ctx-id={game.id}>
      {inner}
    </Link>
  ) : (
    <div className="st-act st-act--static">{inner}</div>
  );
}

/** The game's artwork, or the event's icon when there's no game or no art. */
function Art({ game, kind }: { game?: Game; kind: ActivityEvent["kind"] }) {
  const [failed, setFailed] = useState(false);
  const art = game?.coverUrl ?? game?.heroUrl;
  if (!game || !art || failed) {
    return (
      <span className="st-act__icon" aria-hidden="true">
        <ActivityIcon kind={kind} />
      </span>
    );
  }
  return (
    <span className="st-act__art" aria-hidden="true">
      <CachedImage url={art} alt="" onFail={() => setFailed(true)} />
    </span>
  );
}

// ------------------------------------------------------------------ the month at a glance

const WINDOW_DAYS = 30;

/** Beside the feed: the last 30 days in numbers, a month calendar, and the most played games. */
function ActivitySide({ byId }: { byId: Map<number, Game> }) {
  const q = useQuery({ queryKey: ["sessions", "all", "stats"], queryFn: () => api.listSessions(), enabled: isDesktop, staleTime: 60_000 });
  const now = useNow();
  const sum = useMemo(() => {
    const from = now - WINDOW_DAYS * DAY;
    const byDay = new Map<string, number>();
    const byGame = new Map<number, number>();
    let total = 0;
    let count = 0;
    let longest = 0;
    for (const s of q.data ?? []) {
      if (!byId.has(s.gameId)) continue;
      for (const x of slices(s, now)) {
        const k = localDay(new Date(x.t));
        byDay.set(k, (byDay.get(k) ?? 0) + x.sec);
        if (x.t >= from) {
          total += x.sec;
          byGame.set(s.gameId, (byGame.get(s.gameId) ?? 0) + x.sec);
        }
      }
      if (s.startedAt >= from) {
        count += 1;
        longest = Math.max(longest, s.durationSec);
      }
    }
    let days = 0;
    for (let i = 0; i < WINDOW_DAYS; i++) if ((byDay.get(localDay(new Date(now - i * DAY))) ?? 0) >= 60) days += 1;
    const top = [...byGame.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, sec]) => ({ game: byId.get(id)!, sec }));
    return { byDay, total, count, longest, days, top };
  }, [q.data, byId, now]);

  if (!q.data?.length) return null;
  const today = new Date(now);
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const length = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const cells: ({ day: number; sec: number; key: string } | null)[] = [...Array(mondayIndex(first)).fill(null)];
  for (let d = 1; d <= length; d++) {
    const key = localDay(new Date(today.getFullYear(), today.getMonth(), d));
    cells.push({ day: d, sec: sum.byDay.get(key) ?? 0, key });
  }
  const maxDay = Math.max(1, ...cells.map((c) => c?.sec ?? 0));
  const level = (sec: number) => (sec < 60 ? 0 : Math.min(4, Math.ceil((sec / maxDay) * 4)));
  const todayKey = localDay(today);
  const topSec = sum.top[0]?.sec ?? 1;

  return (
    <aside className="act-side" aria-label="The last 30 days">
      <section className="st-panel act-glance">
        <h2 className="st-panel__title">Last 30 days</h2>
        <dl className="act-glance__nums">
          <div>
            <dt className="st-label">Time played</dt>
            <dd>{sum.total >= 60 ? fmtDur(sum.total) : "None"}</dd>
          </div>
          <div>
            <dt className="st-label">Days played</dt>
            <dd>{sum.days}</dd>
          </div>
          <div>
            <dt className="st-label">Sessions</dt>
            <dd>{sum.count}</dd>
          </div>
          <div>
            <dt className="st-label">Longest</dt>
            <dd>{sum.longest >= 60 ? fmtDur(sum.longest) : "None"}</dd>
          </div>
        </dl>
      </section>
      <section className="st-panel">
        <h2 className="st-panel__title">{today.toLocaleDateString(undefined, { month: "long" })}</h2>
        <div className="act-cal" role="grid" aria-label={`Play in ${today.toLocaleDateString(undefined, { month: "long" })}`}>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <span key={`h${i}`} className="act-cal__head" aria-hidden="true">
              {new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: "narrow" })}
            </span>
          ))}
          {cells.map((c, i) =>
            c ? (
              <span key={c.key} className={`act-cal__day st-heat st-heat--${level(c.sec)}`} data-today={c.key === todayKey || undefined} data-future={c.key > todayKey || undefined} role="gridcell" aria-label={`${c.day}: ${c.sec >= 60 ? fmtDur(c.sec) : "no play"}`} data-tip={c.sec >= 60 ? fmtDur(c.sec) : undefined}>
                {c.day}
              </span>
            ) : (
              <span key={`e${i}`} aria-hidden="true" />
            ),
          )}
        </div>
      </section>
      {sum.top.length > 0 && (
        <section className="st-panel">
          <h2 className="st-panel__title">Played most</h2>
          <ul className="st-rank">
            {sum.top.map((r) => (
              <li key={r.game.id}>
                <Link to={`/game/${r.game.id}`} className="st-rank__row" data-ctx="game" data-ctx-id={r.game.id}>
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
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
