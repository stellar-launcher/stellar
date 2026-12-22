// Player-made worlds: Fortnite islands and Roblox experiences, from the platforms' own public data.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useNavigationType, useParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowSquareOut, ChartLineUp, Confetti, Copy, Crosshair, Cube, CurrencyDollar, Eye, Flag, FlagCheckered, Ghost, MaskHappy, MusicNotes, PersonSimpleRun, Planet, Play, PuzzlePiece, MagnifyingGlass as Search, Skull, Sword, Target, ThumbsUp, Trophy, Users, type Icon, ChevronLeft } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import { SkelCovers, SkelDetail, SkelRows } from "@/components/ui/Skeleton";
import { CachedImage } from "@/components/game/CachedImage";
import { GameLogo } from "@/components/game/GameLogo";
import { useVisibleGames } from "@/hooks/useData";
import { PlayButton } from "@/components/game/PlayButton";
import { useSettings } from "@/stores/settings";
import type { Datum } from "@/components/charts/Charts";
import { EmptyState } from "@/components/ui/Controls";
import { IslandStats } from "@/components/worlds/IslandStats";
import type { Game } from "@/types";

export type WorldsKind = "fortnite" | "roblox";

/** Games whose player-made worlds Stellar can browse. */
export function worldsFor(game: Pick<Game, "title">): WorldsKind | null {
  const t = game.title.toLowerCase();
  if (t.startsWith("fortnite")) return "fortnite";
  if (t === "roblox" || t.startsWith("roblox ")) return "roblox";
  return null;
}

const num = (v: unknown) => (typeof v === "number" ? v : null);
const compact = (v: unknown) => {
  const n = num(v);
  return n == null ? "—" : Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
};

function ErrorNote({ error }: { error: unknown }) {
  return <div className="callout callout--warn" role="alert">{String((error as Error)?.message ?? error)}</div>;
}


// -------------------------------------------------------------------------------- shared layout

/** Placeholder for an island's thumbnail (Epic publishes none): a skeleton with its main tag. */
/** Map types, matched against an island's tags (and title), each with its own icon and flat tint. */
const ISLAND_KINDS: { name: string; match: RegExp; Icon: Icon; hue: number }[] = [
  { name: "Zone Wars", match: /zone ?wars?|\bzw\b/, Icon: Target, hue: 200 },
  { name: "Box Fight", match: /box ?(fight|pvp)/, Icon: Cube, hue: 28 },
  { name: "Edit & Aim", match: /\b(edit|aim|practice|warm ?up|training)/, Icon: Crosshair, hue: 170 },
  { name: "1v1", match: /\b\dv\d\b|pvp|duel|build ?fight|realistic/, Icon: Sword, hue: 0 },
  { name: "Red vs Blue", match: /red ?vs ?blue|team ?deathmatch|\btdm\b/, Icon: Flag, hue: 350 },
  { name: "Gun Game", match: /gun ?game|one ?shot|sniper/, Icon: Crosshair, hue: 12 },
  { name: "Tycoon", match: /tycoon|simulator|idle|clicker/, Icon: CurrencyDollar, hue: 140 },
  { name: "Horror", match: /horror|scary|survival ?horror/, Icon: Ghost, hue: 270 },
  { name: "Deathrun", match: /death ?run|parkour|obby|only ?up/, Icon: PersonSimpleRun, hue: 50 },
  { name: "Racing", match: /rac(e|ing)|drift|cars?\b|driving/, Icon: FlagCheckered, hue: 215 },
  { name: "Prop Hunt", match: /prop ?hunt|hide ?(and|&|n) ?seek/, Icon: Eye, hue: 300 },
  { name: "Escape", match: /escape|puzzle|prison/, Icon: PuzzlePiece, hue: 185 },
  { name: "Roleplay", match: /role ?play|\brp\b|life ?sim/, Icon: MaskHappy, hue: 325 },
  { name: "Party", match: /party|minigame|mini ?game|chill|hangout|social/, Icon: Confetti, hue: 285 },
  { name: "Music", match: /music|rhythm|jam/, Icon: MusicNotes, hue: 255 },
  { name: "Battle Royale", match: /battle ?royale|\bbr\b|reload|zero ?build|ranked/, Icon: Trophy, hue: 42 },
  { name: "Survival", match: /survival|zombie|tower ?defen[cs]e|pve/, Icon: Skull, hue: 95 },
];

export function islandKind(tags: string[] = [], title = "") {
  // The title is the most specific clue ("Weird Fish Tycoon"), so it wins over loose tags.
  const t = title.toLowerCase();
  const tagText = tags.join(" ").toLowerCase();
  return ISLAND_KINDS.find((k) => k.match.test(t)) ?? ISLAND_KINDS.find((k) => k.match.test(tagText)) ?? null;
}

export function IslandArt({ tags, title, tag, big }: { code?: string; title?: string; tag?: string; tags?: string[]; big?: boolean }) {
  const kind = islandKind(tags ?? (tag ? [tag] : []), title);
  const Glyph = kind?.Icon ?? Planet;
  const style = kind ? ({ "--island-hue": kind.hue } as CSSProperties) : undefined;
  return (
    <div className={`island-art ${kind ? "island-art--kind" : ""} ${big ? "island-art--big" : ""}`} style={style} aria-hidden="true">
      <Glyph size={big ? 120 : 34} weight="duotone" className="island-art__icon" />
      {(kind || tag) && <span className="island-art__tag">{kind?.name ?? tag}</span>}
    </div>
  );
}

/** The Fortnite game in the library, for its official artwork and logo. */
function useFortniteGame() {
  return useVisibleGames().all.find((g) => g.title.toLowerCase().startsWith("fortnite"));
}

interface Fact {
  label: string;
  value: string;
}

/** Same layout as a game page: banner with title, then the action row and quick facts. */
function WorldHero({ art, artNode, logo, title, eyebrow, badges, actions, facts }: { art?: string | null; artNode?: ReactNode; logo?: string | null; title: string; eyebrow?: ReactNode; badges?: ReactNode; actions: ReactNode; facts: Fact[] }) {
  const cinematic = useSettings((st) => st.s.cinematic);
  return (
    <>
      <div className={`hero ${!art && !artNode ? "hero--fallback" : ""}`}>
        {art ? <CachedImage url={art} alt="" sweep /> : artNode}
        <div className="hero__shade" />
        <div className="hero__content">
          {eyebrow && <div className="hero__eyebrow">{eyebrow}</div>}
          {logo ? (
            <GameLogo url={logo} title={title} as="h1" className="hero__logo-wrap" textClassName="hero__title" />
          ) : (
            <h1 className="hero__title">{title}</h1>
          )}
          {badges && <div className="hero__sub wtags">{badges}</div>}
          {cinematic && (
            <>
              <dl className="cine-figs">
                {facts.slice(0, 3).map((f) => (
                  <div key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="detail-actions">{actions}</div>
            </>
          )}
        </div>
      </div>
      {!cinematic && (
        <div className="detail-actions">
          {actions}
          <div className="detail-facts">
            {facts.map((f) => (
              <div key={f.label} className="detail-fact">
                <div className="detail-fact__label">{f.label}</div>
                <div className="detail-fact__value">{f.value}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// -------------------------------------------------------------------------------- Fortnite

/** The island's own artwork (via FN Api), with the map-type placeholder underneath until it loads or if there is none. */
function IslandThumb({ url, i, big }: { url?: string | null; i: { code?: string; title?: string; tags?: string[] }; big?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = !!url && failed !== url;
  return (
    <>
      <IslandArt code={i.code} title={i.title} tags={i.tags} tag={i.tags?.[0]} big={big} />
      {show && <CachedImage url={url} alt="" className="island-thumb" onFail={() => setFailed(url ?? null)} />}
    </>
  );
}

/** Each card asks for its own artwork after the list has shown, so the page never waits on it. */
function IslandCardArt({ i }: { i: any }) {
  const q = useQuery({
    queryKey: ["fortnite", "island-art", i.code],
    queryFn: () => api.fortniteIslandArt(i.code),
    enabled: isDesktop && /^\d{4}-\d{4}-\d{4}$/.test(i.code ?? ""),
    staleTime: 24 * 60 * 60_000,
    retry: false,
  });
  return <IslandThumb url={q.data?.landscape} i={i} />;
}

function IslandCard({ i, onOpen, art }: { i: any; onOpen: () => void; art?: string | null }) {
  return (
    <button className="wcard wcard--island" onClick={onOpen}>
      <div className="wcard__art wcard__art--island">
        {art ? <CachedImage url={art} alt="" /> : i.art !== undefined ? <IslandThumb url={i.art?.landscape} i={i} /> : <IslandCardArt i={i} />}
        {typeof i.players === "number" && (
          <span className="wcard__live">{compact(i.players)} playing</span>
        )}
      </div>
      <div className="wcard__body">
        <div className="wcard__title">{i.title ?? i.code}</div>
        <div className="wcard__meta">{i.creator ? `by ${i.creator}` : i.code}</div>
        {typeof i.players === "number" ? (
          <div className="wcard__stats">
            <span data-tip="Playing right now"><Users size={13} /> {compact(i.players)} playing</span>
            {typeof i.likePercent === "number" && <span data-tip="Players who liked it"><ThumbsUp size={12} /> {Math.round(i.likePercent * (i.likePercent <= 1 ? 100 : 1))}%</span>}
          </div>
        ) : i.peakPlayers == null && i.plays == null ? (
          <div className="wcard__stats faint" data-tip="Epic only publishes numbers for islands with enough players">Not enough players for stats</div>
        ) : (
          <div className="wcard__stats">
            <span data-tip="Peak players today"><Users size={13} /> {compact(i.peakPlayers)}</span>
            <span data-tip="Plays today"><Play size={12} weight="fill" /> {compact(i.plays)}</span>
          </div>
        )}
      </div>
    </button>
  );
}

interface StageItem {
  key: string;
  title: string;
  img?: string | null;
  logo?: string | null;
  tag?: string | null;
  /** Small line above the title, e.g. "by Team Hive". */
  by?: string | null;
  players?: number | null;
  facts: { label: string; value: string }[];
  actions: ReactNode;
  fallback?: ReactNode;
}

const ROTATE_MS = 9000;

/** Drops the update tags and emoji creators put in names ("[UPD3] Anime Pixel Legends 🔥"). */
export function cleanTitle(name: string) {
  const t = name
    .replace(/^\s*(?:[[(【][^\])】]*[\])】]\s*)+/u, "")
    .replace(/\s*(?:[[(【][^\])】]*[\])】]\s*)+$/u, "")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return t || name;
}

/** The top three as a banner like the Store's, over a blurred copy of the art, with a numbered strip. */
function WorldStage({ items, label, onOpen }: { items: StageItem[]; label: string; onOpen: (key: string) => void }) {
  const [i, setI] = useState(0);
  const [hover, setHover] = useState(false);
  const m = items[Math.min(i, items.length - 1)];
  const reduced = typeof document !== "undefined" && document.documentElement.dataset.motion === "reduced";
  useEffect(() => {
    if (hover || reduced || items.length < 2) return;
    const t = setTimeout(() => setI((x) => (x + 1) % items.length), ROTATE_MS);
    return () => clearTimeout(t);
  }, [i, hover, reduced, items.length]);
  return (
    <section className="wstage" aria-label={label} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="wstage__stage">
        {m.img ? (
          <div key={m.img} className="wstage__art">
            <CachedImage url={m.img} alt="" className="wstage__img" />
          </div>
        ) : (
          m.fallback
        )}
        <div className="wstage__shade" />
        <div className="wstage__body" key={m.key}>
          <div className="wstage__rank">
            <b>#{Math.min(i, items.length - 1) + 1}</b> {label}
            {m.by && <span className="wstage__by">{m.by}</span>}
          </div>
          {m.logo ? (
            <GameLogo url={m.logo} title={m.title} as="h2" className="wstage__logo" textClassName="wstage__title" />
          ) : (
            <h2 className="wstage__title" data-tip={m.title}>
              {cleanTitle(m.title)}
            </h2>
          )}
          {m.tag && <p className="wstage__tag">{m.tag}</p>}
          {m.facts.length > 0 && (
            <dl className="wstage__facts">
              {m.facts.map((f) => (
                <div key={f.label}>
                  <dd>{f.value}</dd>
                  <dt>{f.label}</dt>
                </div>
              ))}
            </dl>
          )}
          <div className="wstage__actions">{m.actions}</div>
        </div>
      </div>
      <ol className="wstage__picks" aria-label={label}>
        {items.map((x, n) => {
          const on = x.key === m.key;
          return (
            <li key={x.key}>
              <button className={`wstage__pick ${on ? "is-active" : ""}`} aria-current={on} onClick={() => (on ? onOpen(x.key) : setI(n))} data-tip={on ? `Open ${x.title}` : `Show ${x.title}`}>
                <span className="wstage__thumb">
                  {x.img && <CachedImage url={x.img} alt="" />}
                  {x.logo && <CachedImage url={x.logo} alt="" className="wstage__thumb-logo" />}
                </span>
                <span className="wstage__meta">
                  <span className="wstage__num">{String(n + 1).padStart(2, "0")}</span>
                  <span className="wstage__text">
                    <span className="wstage__name">{cleanTitle(x.title)}</span>
                    {typeof x.players === "number" && <span className="wstage__players">{compact(x.players)} playing</span>}
                  </span>
                </span>
                {on && !hover && !reduced && items.length > 1 && <span className="wstage__progress" key={`${x.key}-${i}`} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const firstPara = (t: unknown, max = 200) => (typeof t === "string" && t.trim() ? t.split(/\n\s*\n/)[0].replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+([,.!?;:])/g, "$1").replace(/\s{2,}/g, " ").trim().slice(0, max) : null);

/** The stage's room while its games are asked for. */
const StageSkel = ({ label }: { label: string }) => <div className="skel wstage__stage" role="status" aria-busy="true" aria-label={label} />;

/** Epic's own modes on the stage; Battle Royale (the most played) is first. */
function ModeStage({ modes, onOpen }: { modes: any[]; onOpen: (code: string) => void }) {
  const fortnite = useFortniteGame();
  const items: StageItem[] = modes.map((m) => {
    const a = m.art ?? {};
    return {
      key: m.code,
      title: m.title,
      // Text-free art (newest season) so the logo can sit on top; the Discover tile has the name painted on.
      img: a.hero ?? a.full ?? a.landscape,
      logo: a.logo,
      tag: firstPara(m.tagline),
      by: "Fortnite",
      players: m.players,
      fallback: <IslandArt title={m.title} tags={m.tags} big />,
      facts: [
        ...(typeof m.players === "number" ? [{ label: "Playing now", value: compact(m.players) }] : []),
        { label: "Peak today", value: compact(m.peakPlayers) },
        { label: "Plays today", value: compact(m.plays) },
      ],
      actions: (
        <>
          {fortnite?.installed && (
            <PlayButton game={fortnite} className="btn btn--light btn--lg" label="Play Fortnite" />
          )}
          <button className="btn btn--lg wstage__ghost" onClick={() => onOpen(m.code)}>
            <ChartLineUp size={18} /> See the numbers
          </button>
        </>
      ),
    };
  });
  return <WorldStage items={items} label="Most played Epic mode" onOpen={onOpen} />;
}

/** The three most played Roblox experiences right now on the stage. */
function RobloxStage({ games, onOpen }: { games: any[]; onOpen: (g: any) => void }) {
  const toast = useUi((s) => s.toast);
  const items: StageItem[] = games.map((g) => {
    const up = num(g.up) ?? 0;
    const down = num(g.down) ?? 0;
    return {
      key: String(g.universeId),
      title: g.name,
      img: g.banner ?? g.icon,
      tag: firstPara(g.description, 180),
      by: g.creator ? `by ${g.creator}` : null,
      players: g.playing,
      facts: [
        { label: "Playing now", value: compact(g.playing) },
        ...(up + down > 0 ? [{ label: "Liked", value: `${Math.round((up / (up + down)) * 100)}%` }] : []),
        ...(typeof g.visits === "number" ? [{ label: "Visits", value: compact(g.visits) }] : []),
      ],
      actions: (
        <>
          {g.placeId && (
            <button className="btn btn--light btn--lg" onClick={() => api.robloxJoin(g.placeId).catch((e) => toast({ title: "Couldn't open Roblox", body: String(e?.message ?? e), tone: "danger" }))}>
              <Play size={18} weight="fill" /> Play
            </button>
          )}
          <button className="btn btn--lg wstage__ghost" onClick={() => onOpen(g)}>
            <ChartLineUp size={18} /> See details
          </button>
        </>
      ),
    };
  });
  return <WorldStage items={items} label="Most played on Roblox" onOpen={(k) => onOpen(games.find((g) => String(g.universeId) === k))} />;
}

function FortniteBrowse() {
  const nav = useNavigate();
  const [code, setCode] = useState("");
  const q = useInfiniteQuery({
    queryKey: ["fortnite-islands"],
    queryFn: ({ pageParam }) => api.fortniteIslands(pageParam || undefined),
    initialPageParam: "",
    getNextPageParam: (last: any) => last?.next ?? undefined,
    enabled: isDesktop,
    staleTime: 5 * 60_000,
  });
  const first = q.data?.pages[0];
  const islands = (q.data?.pages ?? []).flatMap((p: any) => p?.islands ?? []);
  const disc = useQuery({ queryKey: ["fortnite-discover"], queryFn: api.fortniteDiscover, enabled: isDesktop, staleTime: 10 * 60_000, retry: 1 });
  const [allPopular, setAllPopular] = useState(false);
  const popular: any[] = disc.data?.popular ?? [];
  const go = (c: string) => nav(`/worlds/fortnite/${encodeURIComponent(c.trim().toLowerCase())}`);

  return (
    <>
      {first?.modes?.length > 0 ? (
        <ModeStage modes={first.modes.slice(0, 3)} onOpen={go} />
      ) : q.isLoading ? (
        <StageSkel label="Loading Fortnite" />
      ) : (
        <div className="page-header">
          <div>
            <h1 className="page-title">{TITLES.fortnite.title}</h1>
            <p className="page-subtitle">{TITLES.fortnite.sub}</p>
          </div>
        </div>
      )}
      <form
        className="wsearch"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) go(code);
        }}
      >
        <Search size={16} aria-hidden="true" />
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Island code like 1865-4829-7018" aria-label="Island code" />
        <button className="btn btn--sm btn--primary" disabled={!code.trim()}>Open</button>
      </form>
      {q.isLoading && <SkelCovers count={8} min={260} wide label="Loading islands" />}
      {q.error && <ErrorNote error={q.error} />}
      {/* Asked for on its own: its room is held, or it would push what's below it down. */}
      {disc.isLoading && !q.isLoading && !q.error && <SkelCovers count={8} min={260} wide label="Loading popular islands" />}
      {popular.length > 0 && (
        <section className="section" aria-labelledby="popular-h">
          <h2 id="popular-h" className="section-title">Popular right now</h2>
          <div className="wgrid">
            {(allPopular ? popular : popular.slice(0, 15)).map((i: any) => <IslandCard key={i.code} i={i} onOpen={() => go(i.code)} />)}
          </div>
          {popular.length > 15 && (
            <div style={{ textAlign: "center", marginTop: 16 }}>
              <button className="btn" onClick={() => setAllPopular((v) => !v)}>{allPopular ? "Show fewer" : `Show all ${popular.length}`}</button>
            </div>
          )}
        </section>
      )}
      {(disc.data?.rows ?? []).slice(0, 10).map((r: any) => (
        <section key={r.title} className="section" aria-label={r.title}>
          <h2 className="section-title">{r.title}</h2>
          <div className="wrow wrow--islands">
            {(r.islands ?? []).slice(0, 16).map((i: any) => <IslandCard key={i.code} i={i} onOpen={() => go(i.code)} />)}
          </div>
        </section>
      ))}
      {islands.length > 0 && (
        <section className="section" aria-labelledby="islands-h">
          <h2 id="islands-h" className="section-title">Newest listings</h2>
          <div className="wgrid">
            {islands.map((i: any) => <IslandCard key={i.code} i={i} onOpen={() => go(i.code)} />)}
          </div>
          <p className="worlds-credit">Island data from FN Api which isn't linked to Epic Games</p>
          {q.hasNextPage && (
            <div style={{ textAlign: "center", marginTop: 20 }}>
              <button className="btn" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage ? "Loading…" : "Show more"}</button>
            </div>
          )}
        </section>
      )}
    </>
  );
}

function series(m: any, key: string, hourly = false): Datum[] {
  const arr: any[] = m?.[key] ?? [];
  return arr
    .filter((p) => typeof p?.value === "number")
    .map((p) => {
      const d = new Date(p.timestamp);
      return { label: hourly ? d.toLocaleTimeString(undefined, { hour: "numeric" }) : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" }), value: p.value };
    });
}
const lastOf = (d: Datum[]) => (d.length ? d[d.length - 1].value : null);

function FortniteIsland({ code }: { code: string }) {
  const toast = useUi((s) => s.toast);
  const fortnite = useFortniteGame();
  const q = useQuery({ queryKey: ["fortnite-island", code], queryFn: () => api.fortniteIsland(code), enabled: isDesktop, staleTime: 5 * 60_000 });
  const disc = useQuery({ queryKey: ["fortnite-discover"], queryFn: api.fortniteDiscover, enabled: isDesktop, staleTime: 10 * 60_000, retry: 1 });
  if (q.isLoading) return <SkelDetail label="Loading the island" />;
  if (q.error) return <ErrorNote error={q.error} />;
  const { info, days, hours, minutes, art: islandArt, tagline } = q.data ?? {};
  const peakHourly = series(hours, "peakCCU", true);
  const peakDaily = series(days, "peakCCU");
  const live = series(minutes, "peakCCU", true);
  const inDiscover = [...(disc.data?.popular ?? []), ...(disc.data?.rows ?? []).flatMap((r: any) => r?.islands ?? [])].find((i: any) => i.code === code);
  const discoverRows: string[] = (disc.data?.rows ?? []).filter((r: any) => (r?.islands ?? []).some((i: any) => i.code === code)).map((r: any) => r.title);
  const isCode = /^\d{4}-\d{4}-\d{4}$/.test(code);
  const epicMode = info?.creatorCode === "epic";

  return (
    <>
      <WorldHero
        art={epicMode ? (islandArt?.hero ?? islandArt?.full ?? fortnite?.heroUrl) : null}
        logo={epicMode ? islandArt?.logo : null}
        artNode={epicMode ? undefined : <IslandThumb url={islandArt?.full ?? islandArt?.landscape} i={{ code, title: info?.title, tags: info?.tags }} big />}
        title={info?.title ?? code}
        eyebrow={<>{info?.creatorCode ? `By ${info.creatorCode}` : "Fortnite island"}{info?.createdIn ? ` · Made in ${info.createdIn}` : ""}</>}
        badges={(info?.tags ?? []).map((t: string) => <span key={t} className="badge">{t}</span>)}
        actions={
          <>
            {fortnite?.installed && (
              <PlayButton game={fortnite} label="Play Fortnite" />
            )}
            {isCode && (
              <button
                className={`btn btn--lg ${fortnite?.installed ? "cine-pill" : "btn--primary"}`}
                onClick={() => navigator.clipboard.writeText(code).then(() => toast({ title: "Island code copied", body: "Paste it in Search under Discover in Fortnite" }))}
              >
                <Copy size={16} /> Copy code {code}
              </button>
            )}
            {isCode && (
              <button
                className="btn btn--lg cine-pill"
                onClick={() => api.openExternal(`https://fortnite.gg/island?code=${encodeURIComponent(code)}`)}
                data-tip="Opens this map's fortnite.gg page in your browser"
              >
                <ArrowSquareOut size={16} /> Open on fortnite.gg
              </button>
            )}
          </>
        }
        facts={[
          { label: "Players now", value: compact(lastOf(live) ?? lastOf(peakHourly)) },
          { label: "Peak today", value: compact(lastOf(peakDaily)) },
          ...(typeof inDiscover?.likePercent === "number" ? [{ label: "Like it", value: `${Math.round(inDiscover.likePercent * (inDiscover.likePercent <= 1 ? 100 : 1))}%` }] : []),
        ]}
      />
      {tagline && <p className="island-tagline">{String(tagline).split(/\n\s*\n/)[0]}</p>}

      <IslandStats data={{ days, hours, minutes }} likePercent={inDiscover?.likePercent ?? null} rows={discoverRows} />
      <p className="faint" style={{ marginTop: 16, fontSize: "var(--text-xs)" }}>Numbers from Epic's public Fortnite Ecosystem API for islands with enough players</p>
    </>
  );
}

// -------------------------------------------------------------------------------- Roblox

function ExperienceCard({ g, onOpen }: { g: any; onOpen: () => void }) {
  const up = num(g.up) ?? 0;
  const down = num(g.down) ?? 0;
  const pct = up + down > 0 ? Math.round((up / (up + down)) * 100) : null;
  return (
    <button className="wcard" onClick={onOpen}>
      <div className="wcard__art"><CachedImage url={g.icon} alt="" /></div>
      <div className="wcard__body">
        <div className="wcard__title">{g.name}</div>
        {g.creator && (
          <div className="wcard__meta by-line">{g.creator}{g.verified && <VerifiedBadge size={13} />}</div>
        )}
        <div className="wcard__stats">
          {pct != null && <span data-tip="Rating"><ThumbsUp size={13} /> {pct}%</span>}
          <span data-tip="Playing now"><Users size={13} /> {compact(g.playing)}</span>
        </div>
      </div>
    </button>
  );
}

/** The last Roblox search, for coming back to it from an experience. */
let lastRoblox = "";

function RobloxBrowse() {
  const nav = useNavigate();
  const back = useNavigationType() === "POP";
  const [query, setQuery] = useState(() => (back ? lastRoblox : ""));
  const [text, setText] = useState(query);
  lastRoblox = query;
  const sorts = useQuery({ queryKey: ["roblox-sorts"], queryFn: api.robloxSorts, enabled: isDesktop && !query, staleTime: 5 * 60_000 });
  const search = useQuery({ queryKey: ["roblox-search", query], queryFn: () => api.robloxSearch(query), enabled: isDesktop && !!query, staleTime: 5 * 60_000 });
  const open = (g: any) => nav(`/worlds/roblox/${g.universeId}`);
  const top: any[] = ((sorts.data ?? []).find((x: any) => x.id === "top-playing-now")?.games ?? []).filter((g: any) => g.banner).slice(0, 3);

  return (
    <>
      {top.length > 0 ? (
        <RobloxStage games={top} onOpen={open} />
      ) : sorts.isLoading ? (
        <StageSkel label="Loading Roblox" />
      ) : (
        <div className="page-header">
          <div>
            <h1 className="page-title">{TITLES.roblox.title}</h1>
            <p className="page-subtitle">{TITLES.roblox.sub}</p>
          </div>
        </div>
      )}
      <form
        className="wsearch"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(text.trim());
        }}
      >
        <Search size={16} aria-hidden="true" />
        <input value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setQuery(""); }} placeholder="Search experiences" aria-label="Search Roblox experiences" />
        <button className="btn btn--sm btn--primary" disabled={!text.trim()}>Search</button>
      </form>
      {query ? (
        <section className="section">
          <h2 className="section-title">Results for “{query}”</h2>
          {search.isLoading && <SkelCovers count={8} min={260} wide label="Searching" />}
          {search.error && <ErrorNote error={search.error} />}
          {search.data && (search.data.length ? <div className="wgrid">{search.data.map((g: any) => <ExperienceCard key={g.universeId} g={g} onOpen={() => open(g)} />)}</div> : <p className="muted">No experiences found</p>)}
        </section>
      ) : (
        <>
          {sorts.isLoading && <SkelCovers count={8} min={260} wide label="Loading experiences" />}
          {sorts.error && <ErrorNote error={sorts.error} />}
          {(sorts.data ?? []).map((s: any) => (
            <section key={s.id} className="section">
              <h2 className="section-title">{s.name}</h2>
              <div className="wrow">
                {s.games.map((g: any) => <ExperienceCard key={g.universeId} g={g} onOpen={() => open(g)} />)}
              </div>
            </section>
          ))}
        </>
      )}
    </>
  );
}

/** Roblox's verified badge: a tilted blue square with a white tick. */
export function VerifiedBadge({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" role="img" aria-label="Verified" className="verified-badge">
      <rect x="4.5" y="4.5" width="19" height="19" rx="1.2" transform="rotate(14 14 14)" fill="#0066ff" />
      <path d="M9.4 14.6l3.3 3.2 6.1-6.9" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

type ServerSort = "most" | "fewest" | "ping" | "fps";
const SERVER_SORTS: { id: ServerSort; label: string }[] = [
  { id: "most", label: "Most players" },
  { id: "fewest", label: "Fewest players" },
  { id: "ping", label: "Best ping" },
  { id: "fps", label: "Best FPS" },
];

function RobloxExperience({ id }: { id: number }) {
  const toast = useUi((s) => s.toast);
  const q = useQuery({ queryKey: ["roblox-exp", id], queryFn: () => api.robloxExperience(id), enabled: isDesktop, staleTime: 5 * 60_000 });
  const g = q.data?.game;
  const placeId: number | undefined = g?.rootPlaceId;
  const [sort, setSort] = useState<ServerSort>("most");
  const [hideFull, setHideFull] = useState(true);
  const servers = useInfiniteQuery({
    queryKey: ["roblox-servers", placeId, sort === "fewest", hideFull],
    queryFn: ({ pageParam }) => api.robloxServers(placeId!, pageParam || undefined, sort === "fewest", hideFull),
    initialPageParam: "",
    getNextPageParam: (last: any) => last?.next ?? undefined,
    enabled: isDesktop && !!placeId,
    refetchInterval: 30_000,
    // Another order keeps the list on screen until it's here, so the page doesn't jump up.
    placeholderData: keepPreviousData,
  });
  const [shot, setShot] = useState(0);
  const [moreAbout, setMoreAbout] = useState(false);
  if (q.isLoading) return <SkelDetail label="Loading the experience" />;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!g) return null;
  const votes = q.data.votes;
  const up = num(votes?.upVotes) ?? 0;
  const down = num(votes?.downVotes) ?? 0;
  const pct = up + down > 0 ? Math.round((up / (up + down)) * 100) : null;
  const shots: string[] = q.data.screenshots ?? [];
  let list: any[] = (servers.data?.pages ?? []).flatMap((p: any) => p.servers ?? []);
  if (hideFull) list = list.filter((s) => (s.playing ?? 0) < (s.maxPlayers ?? 1));
  if (sort === "ping") list = [...list].sort((a, b) => (a.ping ?? 9999) - (b.ping ?? 9999));
  if (sort === "fps") list = [...list].sort((a, b) => (b.fps ?? 0) - (a.fps ?? 0));
  const join = (serverId?: string) =>
    api.robloxJoin(g.rootPlaceId, serverId).catch((e) => toast({ title: "Couldn't open Roblox", body: String(e?.message ?? e), tone: "danger" }));
  const verified = !!g.creator?.hasVerifiedBadge;
  const longAbout = (g.description ?? "").length > 420;

  return (
    <>
      <WorldHero
        art={shots[shot]}
        title={g.name}
        eyebrow={
          <span className="by-line">
            By {g.creator?.name}
            {verified && <VerifiedBadge size={16} />}
          </span>
        }
        badges={
          <>
            {pct != null && <span className="badge"><ThumbsUp size={13} /> {pct}%</span>}
            {g.genre_l1 && <span className="badge">{g.genre_l1}</span>}
            {g.genre && g.genre !== "All" && !g.genre_l1 && <span className="badge">{g.genre}</span>}
          </>
        }
        actions={
          <button className="btn btn--primary btn--lg" onClick={() => join()}>
            <Play size={18} weight="fill" /> Play
          </button>
        }
        facts={[
          { label: "Playing now", value: compact(g.playing) },
          { label: "Visits", value: compact(g.visits) },
          { label: "Rating", value: pct != null ? `${pct}%` : "—" },
        ]}
      />

      <div className="xp-top">
        {shots.length > 0 && (
          <section className="xp-gallery" aria-label="Screenshots">
            <div className="xp-gallery__main">
              <CachedImage key={shots[shot]} url={shots[shot]} alt={`${g.name} screenshot ${shot + 1}`} />
            </div>
            {shots.length > 1 && (
              <div className="xp-gallery__thumbs">
                {shots.map((s, i) => (
                  <button key={s} className={`xp-gallery__thumb ${i === shot ? "is-active" : ""}`} onClick={() => setShot(i)} aria-label={`Screenshot ${i + 1}`} aria-pressed={i === shot}>
                    <CachedImage url={s} alt="" />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        <aside className="xp-facts" aria-label="Statistics">
          <div className="xp-facts__big">
            <div>
              <div className="xp-facts__num">{compact(g.playing)}</div>
              <div className="xp-facts__lbl is-live">Playing now</div>
            </div>
            <div>
              <div className="xp-facts__num">{compact(g.visits)}</div>
              <div className="xp-facts__lbl">Visits</div>
            </div>
          </div>
          {pct != null && (
            <div className="xp-votes">
              <div className="xp-votes__head">
                <span><ThumbsUp size={15} weight="fill" /> {pct}% liked</span>
                <span className="faint">{compact(up)} likes · {compact(down)} dislikes</span>
              </div>
              <div className="xp-votes__bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            </div>
          )}
          <dl className="xp-list">
            <div><dt>Favourites</dt><dd>{compact(g.favoritedCount)}</dd></div>
            <div><dt>Server size</dt><dd>{g.maxPlayers ?? "—"} players</dd></div>
            <div><dt>Genre</dt><dd>{g.genre_l1 ?? g.genre ?? "—"}</dd></div>
            <div><dt>Created</dt><dd>{g.created ? new Date(g.created).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—"}</dd></div>
            <div><dt>Updated</dt><dd>{g.updated ? new Date(g.updated).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—"}</dd></div>
            <div>
              <dt>Creator</dt>
              <dd className="by-line">{g.creator?.name}{verified && <VerifiedBadge size={14} />}</dd>
            </div>
          </dl>
        </aside>
      </div>

      {g.description && (
        <section className="section xp-about">
          <h2 className="section-title">About</h2>
          <p className={`xp-about__text ${longAbout && !moreAbout ? "is-clamped" : ""}`} data-morph="height" data-selectable>{g.description}</p>
          {longAbout && (
            <button className="xlink" onClick={() => setMoreAbout(!moreAbout)}>{moreAbout ? "Show less" : "Read more"}</button>
          )}
        </section>
      )}

      <section className="section" aria-labelledby="servers-h">
        <div className="xp-servers-head">
          <h2 id="servers-h" className="section-title">Servers</h2>
          <div className="xp-servers-tools">
            <div className="seg" role="group" aria-label="Sort servers">
              {SERVER_SORTS.map((o) => (
                <button key={o.id} aria-pressed={sort === o.id} onClick={() => setSort(o.id)}>{o.label}</button>
              ))}
            </div>
            <label className="check">
              <input type="checkbox" checked={hideFull} onChange={(e) => setHideFull(e.target.checked)} /> Hide full servers
            </label>
          </div>
        </div>
        {(sort === "ping" || sort === "fps") && <p className="faint" style={{ marginTop: -4, marginBottom: 10, fontSize: "var(--text-sm)" }}>Sorted across the servers loaded so far</p>}
        {servers.isLoading && <SkelRows count={4} thumb="none" label="Loading servers" />}
        {servers.error && <ErrorNote error={servers.error} />}
        {servers.data && list.length === 0 && <p className="muted">No matching public servers right now</p>}
        {list.length > 0 && (
          <div className="wservers">
            {list.map((s: any) => {
              const full = s.playing >= s.maxPlayers;
              const fill = Math.min(100, ((s.playing ?? 0) / Math.max(1, s.maxPlayers)) * 100);
              const pingTone = s.ping == null ? "" : s.ping < 80 ? "good" : s.ping < 160 ? "ok" : "bad";
              return (
                <div key={s.id} className="wserver">
                  <div className="wserver__slots" aria-label={`${s.playing ?? 0} of ${s.maxPlayers} players`}>
                    <div className="wserver__count"><Users size={15} /> {s.playing ?? 0}<span className="faint">/{s.maxPlayers}</span></div>
                    <div className="wserver__bar" aria-hidden="true"><span style={{ width: `${fill}%` }} /></div>
                  </div>
                  <span className={`wserver__ping wserver__ping--${pingTone}`}>{s.ping != null ? `${s.ping} ms` : "—"}</span>
                  <span className="wserver__meta">{s.fps != null ? `${Math.round(s.fps)} FPS` : "—"}</span>
                  <button className="btn btn--sm btn--primary" disabled={full} onClick={() => join(s.id)}>{full ? "Full" : "Join"}</button>
                </div>
              );
            })}
          </div>
        )}
        {servers.hasNextPage && (
          <div style={{ textAlign: "center", marginTop: 16 }}>
            <button className="btn" onClick={() => servers.fetchNextPage()} disabled={servers.isFetchingNextPage}>{servers.isFetchingNextPage ? "Loading…" : "More servers"}</button>
          </div>
        )}
      </section>
      <p className="faint" style={{ marginTop: 16, fontSize: "var(--text-xs)" }}>
        Data from Roblox
      </p>
    </>
  );
}

// -------------------------------------------------------------------------------- page

const TITLES: Record<WorldsKind, { title: string; sub: string }> = {
  fortnite: { title: "Fortnite islands", sub: "Epic's modes and creator islands with live player numbers" },
  roblox: { title: "Roblox experiences", sub: "Popular experiences, stats and live servers" },
};

export function WorldsPage() {
  const { kind, id } = useParams<{ kind: string; id?: string }>();
  const nav = useNavigate();
  if (kind !== "fortnite" && kind !== "roblox") {
    return (
      <div className="page">
        <EmptyState title="Nothing here">Unknown page</EmptyState>
      </div>
    );
  }
  const t = TITLES[kind];
  return (
    <div className={`page ${id ? "page--detail" : ""}`}>
      {id ? (
        <button className="btn btn--ghost btn--sm worlds-back" style={{ marginBottom: 12 }} onClick={() => nav(`/worlds/${kind}`)}>
          <ChevronLeft size={14} /> {t.title}
        </button>
      ) : null}
      {id ? (
        <article>{kind === "fortnite" ? <FortniteIsland code={id} /> : <RobloxExperience id={Number(id)} />}</article>
      ) : kind === "fortnite" ? (
        <FortniteBrowse />
      ) : (
        <RobloxBrowse />
      )}
    </div>
  );
}
