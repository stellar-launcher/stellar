import { isBackgroundApp } from "@/utils/library";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { EyeOff, Eye, Columns2, Square, Settings2, RotateCcw, Gamepad2, Check, ChevronUp, ChevronDown } from "@/components/icons";
import { useActivity, useGames, useRunning, useVisibleGames } from "@/hooks/useData";
import { DEFAULT_WIDGETS, useSettings, type HomeWidget } from "@/stores/settings";
import { GameTile } from "@/components/game/GameTile";
import { PlayButton } from "@/components/game/PlayButton";
import { SkelCovers } from "@/components/ui/Skeleton";
import { rangeFor } from "@/components/stats/period";
import { FillRow } from "@/components/ui/FillRow";
import { GameLogo, squareLogo } from "@/components/game/GameLogo";
import { Swap } from "@/components/ui/Swap";
import { CachedImage, preloadLogo } from "@/components/game/CachedImage";
import { GlideImage } from "@/components/game/GlideImage";
import { EmptyState, IconButton, Stat } from "@/components/ui/Controls";
import { formatDuration, formatHours, greeting, relativeTime, totalPlaySec } from "@/utils/format";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { api, isDesktop } from "@/services/api";
import { ActivityIcon, activityText } from "./GameDetail";
import { DealCard } from "./Store";
import type { Game, StoreDeal } from "@/types";
import { becauseText, useForYou } from "@/utils/recommend";
import { PortraitCard } from "@/pages/StoreDiscover";
import { platformName } from "@/utils/platforms";

const WIDGET_NAMES: Record<HomeWidget["id"], string> = {
  welcome: "Jump back in",
  continue: "Continue playing",
  stats: "Gaming statistics",
  recentlyAdded: "Recently added",
  library: "Your library",
  mostPlayed: "Most played",
  activity: "Recent activity",
  discover: "Discover",
  forYou: "Picked for you",
};

export function HomePage() {
  const s = useSettings((st) => st.s);
  const set = useSettings((st) => st.set);
  const [params] = useSearchParams();
  const [editing, setEditing] = useState(() => params.get("customise") === "1");
  const widgets = s.homeWidgets;
  const showGreeting = s.showGreeting;

  const move = (i: number, d: -1 | 1) => {
    const next = [...widgets];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    set("homeWidgets", next);
  };
  const patch = (id: HomeWidget["id"], p: Partial<HomeWidget>) => set("homeWidgets", widgets.map((w) => (w.id === id ? { ...w, ...p } : w)));

  return (
    <div className="page">
      {s.cinematic && (
        <div className="cinematic-hero">
          <WelcomeWidget cinematic />
        </div>
      )}
      <div className="page-header">
        {showGreeting ? (
          <div>
            <h1 className="page-title">{greeting()}</h1>
            <p className="page-subtitle">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
          </div>
        ) : (
          <h1 className="sr-only">Home</h1>
        )}
        <div className="toolbar" style={{ marginLeft: "auto" }}>
          {editing && (
            <button className="btn btn--ghost" onClick={() => set("homeWidgets", DEFAULT_WIDGETS)}>
              <RotateCcw size={15} /> Restore default
            </button>
          )}
          <button className={`btn ${editing ? "btn--primary" : ""}`} onClick={() => setEditing(!editing)} aria-pressed={editing}>
            {editing ? <Check size={15} /> : <Settings2 size={15} />} {editing ? "Done" : "Customise"}
          </button>
        </div>
      </div>

      {!isDesktop && (
        <div className="callout" style={{ marginBottom: 24 }}>
          Your library shows up in the Stellar desktop app
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "40px 24px" }}>
        {widgets.map((w, i) => {
          if (!w.visible && !editing) return null;
          if (w.id === "welcome" && s.cinematic) return null;
          return (
            <section
              key={w.id}
              aria-labelledby={`w-${w.id}`}
              className="home-widget"
              style={{ gridColumn: w.wide ? "1 / -1" : "auto", opacity: w.visible ? 1 : 0.45, minWidth: 0 }}
            >
              <div className="section-header">
                <h2 id={`w-${w.id}`} className="section-title">{WIDGET_NAMES[w.id]}</h2>
                {editing ? (
                  <div className="widget-controls">
                    <IconButton size="sm" label={`Move ${WIDGET_NAMES[w.id]} up`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={16} /></IconButton>
                    <IconButton size="sm" label={`Move ${WIDGET_NAMES[w.id]} down`} disabled={i === widgets.length - 1} onClick={() => move(i, 1)}><ChevronDown size={16} /></IconButton>
                    <IconButton size="sm" label={w.wide ? `Make ${WIDGET_NAMES[w.id]} half width` : `Make ${WIDGET_NAMES[w.id]} full width`} onClick={() => patch(w.id, { wide: !w.wide })}>
                      {w.wide ? <Columns2 size={15} /> : <Square size={15} />}
                    </IconButton>
                    <IconButton size="sm" label={w.visible ? `Hide ${WIDGET_NAMES[w.id]}` : `Show ${WIDGET_NAMES[w.id]}`} aria-pressed={!w.visible} onClick={() => patch(w.id, { visible: !w.visible })}>
                      {w.visible ? <EyeOff size={15} /> : <Eye size={15} />}
                    </IconButton>
                  </div>
                ) : (
                  <WidgetLink id={w.id} />
                )}
              </div>
              {w.visible && <Widget id={w.id} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function WidgetLink({ id }: { id: HomeWidget["id"] }) {
  const map: Partial<Record<HomeWidget["id"], [string, string]>> = {
    continue: ["/recent", "See all"],
    recentlyAdded: ["/library", "Library"],
    library: ["/library", "Open library"],
    stats: ["/analytics", "Analytics"],
    mostPlayed: ["/analytics", "Analytics"],
    activity: ["/activity", "All activity"],
    discover: ["/store", "Store"],
    forYou: ["/store", "More in the Store"],
  };
  const m = map[id];
  return m ? <Link to={m[0]} className="btn btn--sm btn--ghost">{m[1]}</Link> : null;
}

function Widget({ id }: { id: HomeWidget["id"] }) {
  switch (id) {
    case "welcome":
      return <WelcomeWidget />;
    case "continue":
      return <ContinueWidget />;
    case "stats":
      return <StatsWidget />;
    case "recentlyAdded":
      return <RowWidget kind="added" />;
    case "library":
      return <RowWidget kind="library" />;
    case "mostPlayed":
      return <MostPlayedWidget />;
    case "activity":
      return <ActivityWidget />;
    case "discover":
      return <DiscoverWidget />;
    case "forYou":
      return <ForYouWidget />;
  }
}

function useRecent() {
  const { games } = useVisibleGames();
  const marks = useSettings((s) => s.s.appMarks);
  return useMemo(() => games.filter((g) => g.lastPlayedAt && !isBackgroundApp(g)).sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0)), [games, marks]);
}

/** Jump back in: the last played game, big, with Play and the next few recent games beside it. */
export function WelcomeWidget({ cinematic = false }: { cinematic?: boolean }) {
  const recent = useRecent();
  const { games, isLoading } = useVisibleGames();
  const nav = useNavigate();
  const includeImported = useSettings((s) => s.s.showImportedPlaytime);
  const ready = useMemo(() => {
    const own = recent.filter((g) => g.installed);
    return own.length ? own : games.filter((g) => g.installed && !isBackgroundApp(g));
  }, [recent, games]);
  const [pick, setPick] = useState<number | null>(null);
  // Picking another game swaps its logo in place, so the logos are here before the click.
  useEffect(() => {
    if (cinematic) ready.slice(0, 8).forEach((g) => g.logoUrl && preloadLogo(g.logoUrl));
  }, [cinematic, ready]);
  const game: Game | undefined = ready.find((g) => g.id === pick) ?? ready[0];
  // Still reading the library: its shape is held, instead of saying there's nothing.
  if (!game && isLoading) return cinematic ? <div className="spot" aria-busy="true" /> : <div className="jump" aria-busy="true"><span className="skel jump__art" /><span className="skel jump__panel" /></div>;
  if (!game) {
    return (
      <EmptyState icon={<Gamepad2 size={24} />} title="Your games will appear here" action={<button className="btn" onClick={() => nav("/library")}>Go to library</button>}>
        Once Stellar finds an installed game, you can jump back in from here
      </EmptyState>
    );
  }
  const when = game.lastPlayedAt ? `Played ${relativeTime(game.lastPlayedAt).toLowerCase()}` : "Ready to play";
  const played = totalPlaySec(game, includeImported);
  const play = <PlayButton game={game} className="btn btn--primary btn--lg jump__play" />;

  if (cinematic) {
    const shelf = ready.slice(0, 8);
    return (
      <div className="spot">
        <GlideImage id={game.id} url={game.heroUrl ?? game.coverUrl} className="spot__img" />
        <div className="spot__shade" />
        <div className="spot__body">
          <Swap id={String(game.id)}>
            <div className="spot__game" data-ctx="game" data-ctx-id={game.id}>
              <div className="jump__when">{when}</div>
              <Link to={`/game/${game.id}`} className="jump__logo" aria-label={`${game.title}, open its page`}>
                <GameLogo key={game.logoUrl ?? game.id} url={game.logoUrl} title={game.title} className="hero__logo-wrap hero__logo-wrap--sm" textClassName="hero__title" minRatio={squareLogo(game) ? 1 : undefined} />
              </Link>
              <div className="spot__actions">
                {play}
                <Link to={`/game/${game.id}`} className="btn btn--lg cine-pill">Game page</Link>
                {played > 0 && <span className="spot__fact"><RollingNumber value={formatDuration(played, { short: true })} /> played</span>}
              </div>
            </div>
          </Swap>
          {shelf.length > 1 && (
            <div className="spot__shelf" role="group" aria-label="Recently played">
              {shelf.map((g) => (
                <button
                  key={g.id}
                  className="spot__item"
                  aria-pressed={g.id === game.id}
                  aria-label={g.title}
                  data-tip={g.id === game.id ? undefined : g.title}
                  data-ctx="game"
                  data-ctx-id={g.id}
                  onClick={() => (g.id === game.id ? nav(`/game/${g.id}`) : setPick(g.id))}
                >
                  <CachedImage url={g.coverUrl ?? g.heroUrl} alt="" className="spot__cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const next = ready.filter((g) => g.id !== game.id).slice(0, 4);
  return (
    <div className="jump">
      {/* Another game picked beside it: the new picture fades in over the old one in place. */}
      <Link to={`/game/${game.id}`} className="jump__art" aria-label={`${game.title}, open its page`} data-ctx="game" data-ctx-id={game.id}>
        <GlideImage id={game.id} url={game.heroUrl ?? game.coverUrl} />
      </Link>
      <div className="jump__panel">
        {/* The game's own colours, blurred far back behind the panel. */}
        <span className="jump__tint" aria-hidden="true">
          <GlideImage id={game.id} url={game.coverUrl ?? game.heroUrl} />
        </span>
        <Swap id={String(game.id)}>
          <div className="jump__game" data-ctx="game" data-ctx-id={game.id}>
            <span className="jump__when">{when}</span>
            <Link to={`/game/${game.id}`} className="jump__title">{game.title}</Link>
            <span className="jump__facts">
              {played > 0 && <span><RollingNumber value={formatDuration(played, { short: true })} /> played</span>}
              <span>{platformName(game.source)}</span>
            </span>
          </div>
        </Swap>
        {play}
        {next.length > 0 && (
          <div className="jump__next" role="group" aria-label="Other games you played">
            {next.map((g) => (
              <button key={g.id} className="jump__thumb" onClick={() => setPick(g.id)} aria-label={`Show ${g.title}`} data-tip={g.title} data-ctx="game" data-ctx-id={g.id}>
                <CachedImage url={g.coverUrl} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CoverRow({ games, empty }: { games: Game[]; empty: ReactNode }) {
  const running = new Set(useRunning().data ?? []);
  const size = useSettings((s) => s.s.coverSize);
  const loading = useVisibleGames().isLoading;
  if (loading)
    return (
      <div className="cover-skel-row" aria-busy="true" style={{ ["--cover-min" as string]: `${Math.round(size * 0.85)}px` }}>
        {Array.from({ length: 6 }, (_, i) => <span key={i} className="skel cover-skel" />)}
      </div>
    );
  if (!games.length) return <p className="muted">{empty}</p>;
  return (
    <FillRow items={games} minItem={Math.round(size * 0.85)} render={(g) => <GameTile game={g} running={running.has(g.id)} />} />
  );
}

function ContinueWidget() {
  const recent = useRecent();
  return <CoverRow games={recent.slice(0, 12)} empty="Games you play show up here" />;
}

function RowWidget({ kind }: { kind: "added" | "library" }) {
  const { games } = useVisibleGames();
  const list = useMemo(
    () => (kind === "added" ? [...games].sort((a, b) => b.addedAt - a.addedAt) : [...games].sort((a, b) => a.sortTitle.localeCompare(b.sortTitle))).slice(0, 14),
    [games, kind],
  );
  return <CoverRow games={list} empty="No games yet" />;
}

function StatsWidget() {
  const includeImported = useSettings((s) => s.s.showImportedPlaytime);
  const { games, all, isLoading } = useVisibleGames();
  const analytics = useQuery({ queryKey: ["analytics", "home"], queryFn: () => api.analytics(null), enabled: isDesktop }).data;
  const totalSec = games.reduce((a, g) => a + totalPlaySec(g, includeImported), 0);
  // This week as Stats counts it: from Monday, without background apps.
  const marks = useSettings((s) => s.s.appMarks);
  const sessions = useQuery({ queryKey: ["sessions", "all", "stats"], queryFn: () => api.listSessions(), enabled: isDesktop, staleTime: 60_000 }).data;
  const week = useMemo(() => {
    if (!sessions) return null;
    const { start, end } = rangeFor("week", 0, Date.now(), Date.now());
    const apps = new Set(all.filter((g) => isBackgroundApp(g)).map((g) => g.id));
    const mine = sessions.filter((s) => s.startedAt >= start && s.startedAt < end && !apps.has(s.gameId));
    return { sec: mine.reduce((a, s) => a + s.durationSec, 0), games: new Set(mine.map((s) => s.gameId)).size };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, all, marks]);
  return (
    <div className="stats">
      <Stat label="Games" value={isLoading ? "—" : games.length} hint={isLoading ? undefined : `${games.filter((g) => g.installed).length} installed`} />
      <Stat label="Total playtime" value={isLoading ? "—" : <RollingNumber value={formatHours(totalSec)} />} />
      <Stat
        label="This week"
        value={!week ? "—" : week.sec ? formatDuration(week.sec, { short: true }) : "None yet"}
        hint={week?.games ? `${week.games} game${week.games === 1 ? "" : "s"}` : undefined}
      />
      <Stat label="Sessions tracked" value={analytics?.sessions ?? "—"} hint={analytics?.avgSessionSec ? `Avg ${formatDuration(analytics.avgSessionSec, { short: true })}` : undefined} />
    </div>
  );
}

/** Rows shown in the two half-width lists, so they stand side by side at the same height. */
const LIST_ROWS = 6;

function SkeletonRows() {
  return (
    <div className="card hlist" aria-busy="true">
      {Array.from({ length: LIST_ROWS }, (_, i) => (
        <div key={i} className="hrow hrow--skel">
          <span className="hrow__thumb skel" />
          <span className="hrow__text">
            <span className="skel skel--line" style={{ width: `${62 - (i % 3) * 12}%` }} />
            <span className="skel skel--line skel--thin" style={{ width: `${38 - (i % 2) * 10}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

function MostPlayedWidget() {
  const includeImported = useSettings((s) => s.s.showImportedPlaytime);
  const nav = useNavigate();
  const { games, isLoading } = useVisibleGames();
  const top = useMemo(
    () =>
      games
        .map((g) => ({ g, sec: totalPlaySec(g, includeImported) }))
        .filter((x) => x.sec > 0 && !isBackgroundApp(x.g))
        .sort((a, b) => b.sec - a.sec)
        .slice(0, LIST_ROWS),
    [games, includeImported],
  );
  if (isLoading) return <SkeletonRows />;
  if (!top.length) return <div className="card hlist hlist--empty"><p className="muted">Play a game and it shows up here</p></div>;
  const max = top[0].sec;
  return (
    <ol className="card hlist">
      {top.map(({ g, sec }) => (
        <li key={g.id}>
          <button className="hrow" onClick={() => nav(`/game/${g.id}`)} data-ctx="game" data-ctx-id={g.id}>
            <span className="hrow__thumb"><CachedImage url={g.coverUrl} alt="" /></span>
            <span className="hrow__text">
              <span className="hrow__title">{g.title}</span>
              <span className="hrow__bar" aria-hidden="true">
                <span style={{ width: `${Math.max(4, (sec / max) * 100)}%` }} />
              </span>
            </span>
            <span className="hrow__end">{formatDuration(sec, { short: true })}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function ActivityWidget() {
  const q = useActivity(LIST_ROWS);
  const events = q.data ?? [];
  const games = useGames().data ?? [];
  const nav = useNavigate();
  const byId = new Map(games.map((g) => [g.id, g]));
  if (q.isLoading) return <SkeletonRows />;
  if (!events.length) return <div className="card hlist hlist--empty"><p className="muted">Launches, installs and play sessions show up here</p></div>;
  return (
    <ol className="card hlist">
      {events.map((e) => {
        const g = e.gameId ? byId.get(e.gameId) : undefined;
        return (
          <li key={e.id}>
            <button className="hrow" onClick={() => (g ? nav(`/game/${g.id}`) : nav("/activity"))} data-ctx={g ? "game" : undefined} data-ctx-id={g?.id}>
              <span className="hrow__thumb">{g ? <CachedImage url={g.coverUrl} alt="" /> : <ActivityIcon kind={e.kind} />}</span>
              <span className="hrow__text">
                <span className="hrow__title">{g?.title ?? (e.gameId ? "Removed game" : "Stellar")}</span>
                <span className="hrow__meta">{activityText(e)}</span>
              </span>
              <span className="hrow__end">{relativeTime(e.createdAt)}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function ForYouWidget() {
  const storeEnabled = useSettings((s) => s.s.storeEnabled);
  const on = useSettings((s) => s.s.recommendations);
  const { tags, basis, q, enabled } = useForYou();
  if (!storeEnabled) return <p className="muted">Turn on Store and prices in Settings to see suggestions</p>;
  if (!on) return <p className="muted">Turn on Picked for you in Settings to see suggestions</p>;
  if (!enabled) return <p className="muted">Play a few games to get suggestions</p>;
  if (q.isError) return <p className="muted">Couldn't load suggestions</p>;
  if (!q.data) return <SkelCovers count={6} min={170} label="Finding games like yours" />;
  if (!q.data.length) return <p className="muted">No new suggestions right now</p>;
  return (
    <>
      <p className="foryou__why">
        {becauseText(basis)} · {tags.join(", ")}
      </p>
      <FillRow items={q.data} minItem={170} gap={16} render={(it) => <PortraitCard item={it} />} label="Picked for you" />
    </>
  );
}

/** CheapShark lists one deal per store, so the same game can show up several times: keep its best one. */
function uniqueDeals(deals: StoreDeal[]) {
  // Editions of one game ("… Deluxe Edition") count as the same game.
  const key = (d: StoreDeal) => d.title.toLowerCase().replace(/[:\-–].*$|\b(deluxe|ultimate|gold|complete|standard|digital)\b.*$/g, "").trim();
  const best = new Map<string, StoreDeal>();
  for (const d of deals) {
    const prev = best.get(key(d));
    if (!prev || Number(d.salePrice) < Number(prev.salePrice)) best.set(key(d), d);
  }
  return [...best.values()];
}

function DiscoverWidget() {
  const storeEnabled = useSettings((s) => s.s.storeEnabled);
  const q = useQuery({
    queryKey: ["store", "home-deals", 24],
    queryFn: () => api.storeDeals({ sortBy: "Deal Rating", pageSize: "24", AAA: "1" }),
    enabled: isDesktop && storeEnabled,
    staleTime: 10 * 60_000,
  });
  if (!storeEnabled) return <p className="muted">Turn on the store in Settings to see deals</p>;
  if (q.isError) return <p className="muted">Couldn't load deals</p>;
  if (!q.data) return <SkelCovers count={5} min={220} wide label="Loading deals" />;
  return (
    <FillRow items={uniqueDeals(q.data)} minItem={220} gap={16} render={(d) => <DealCard deal={d} />} label="Deals" />
  );
}
