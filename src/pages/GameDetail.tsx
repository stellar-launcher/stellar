import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import {
  Play,
  Heart,
  FolderPlus,
  MoreHorizontal,
  FolderOpen,
  Gamepad2,
  Download,
  RotateCcw,
  Clock,
  Trash2,
  Update,
} from "@/components/icons";
import { useActivity, useCollections, useGame, useGames, useLaunch, useRunning, useUpdateGame, qk } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { useSetting, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { Trailer } from "@/components/media/Trailer";
import { MediaViewer } from "@/components/media/MediaViewer";
import { PegiBox, PegiMark } from "@/components/store/Pegi";
import { GameLogo, squareLogo } from "@/components/game/GameLogo";
import { PlayButton } from "@/components/game/PlayButton";
import { Fold } from "@/components/ui/Fold";
import { Select } from "@/components/ui/Select";
import { worldsFor } from "@/pages/Worlds";
import { Globe, CaretRight } from "@/components/icons";
import { GameExtrasSections, HeroRating } from "@/components/game/GameExtras";
import { CachedImage } from "@/components/game/CachedImage";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { PlatformBadge } from "@/components/game/PlatformBadge";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { useGameMenu, type GameDialog } from "@/components/game/gameMenu";
import { Dialog, ConfirmDialog, useFresh } from "@/components/ui/Dialog";
import { EmptyState, IconButton } from "@/components/ui/Controls";
import { BarChart } from "@/components/charts/Charts";
import { formatBytes, formatDuration, relativeTime, totalPlaySec } from "@/utils/format";
import { PLATFORMS, platformName } from "@/utils/platforms";
import type { ActivityEvent, Game, GamePatch, StoreMedia } from "@/types";
import { SkelDetail, useSettle } from "@/components/ui/Skeleton";
import { LivePerf } from "@/components/game/LivePerf";
import { attempt } from "@/utils/attempt";

export function GameDetailPage() {
  const { id } = useParams();
  return (
    <div className="page page--detail">
      <GameDetailPanel key={id} id={Number(id)} />
    </div>
  );
}

const ACTIVITY_LABEL: Record<ActivityEvent["kind"], string> = {
  installed: "Installed",
  detected: "Added to library",
  removed: "Uninstalled",
  played: "Played",
  launched: "Launched",
  launch_failed: "Launch failed",
  updated: "Updated",
  favorited: "Added to favourites",
  scan: "Scanned",
};

export function activityText(e: ActivityEvent): string {
  if (e.kind === "played" && e.detail) return `Played for ${formatDuration(Number(e.detail) * 60)}`;
  if (e.kind === "detected" && e.detail) return `Found via ${platformName(e.detail as Game["source"])}`;
  if (e.kind === "launch_failed") return "Launch failed";
  return ACTIVITY_LABEL[e.kind] ?? e.kind;
}

export function ActivityIcon({ kind }: { kind: ActivityEvent["kind"] }) {
  const Icon = kind === "played" || kind === "launched" ? Gamepad2 : kind === "installed" || kind === "detected" ? Download : kind === "favorited" ? Heart : kind === "removed" ? Trash2 : RotateCcw;
  return <Icon size={17} aria-hidden="true" />;
}

export function GameDetailPanel({ id, embedded }: { id: number; embedded?: boolean }) {
  const nav = useNavigate();
  const { game, isLoading } = useGame(id);
  const settle = useSettle(isLoading);
  const all = useGames().data ?? [];
  const running = new Set(useRunning().data ?? []);
  const launchState = useUi((s) => s.launch[id]);
  const toast = useUi((s) => s.toast);
  const s = useSettings((st) => st.s);
  const update = useUpdateGame();
  const launch = useLaunch();
  const collections = useCollections().data ?? [];
  const activity = useActivity(20, id).data ?? [];
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [artOpen, setArtOpen] = useState(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const gm = useGameMenu();
  const [heroFailed, setHeroFailed] = useState(false);
  const [trailerFailed, setTrailerFailed] = useState(false);

  if (!isDesktop) return <EmptyState title="Desktop runtime required">Open the Stellar app to see game details</EmptyState>;
  if (isLoading) return <SkelDetail label="Loading the game" />;
  if (!game)
    return (
      <EmptyState title="Game not found" action={<button className="btn" onClick={() => nav("/library")}>Back to library</button>}>
        It may have been removed from your library
      </EmptyState>
    );

  const isRunning = running.has(game.id);
  const merged = all.filter((g) => g.mergedInto === game.id);
  const primary = game.mergedInto ? all.find((g) => g.id === game.mergedInto) : null;
  const playSec = totalPlaySec(game, s.showImportedPlaytime);
  const cinematic = s.cinematic && !embedded;
  const run = (p: Promise<unknown>, ok?: string) =>
    p.then(
      () => ok && toast({ title: ok, tone: "ok" }),
      (e) => toast({ title: (e as Error).message, tone: "danger" }),
    );

  const openDialog = (d: GameDialog) => ({ edit: setEditOpen, art: setArtOpen, launch: setLaunchOpen, session: setSessionOpen, remove: setRemoveOpen })[d](true);
  const moreItems: MenuEntry[] = [...gm.editEntries(openDialog), "separator", ...gm.openEntries(game), "separator", ...gm.manageEntries(game, openDialog)];

  const actions = (
      <div className="detail-actions">
        {game.installed && game.updateState === "updateRequired" && !isRunning ? (
          <button
            className="btn btn--primary btn--lg"
            onClick={() => gm.updateNow(game)}
            data-tip={`Updates through ${PLATFORMS[game.source].client}`}
          >
            <Update size={18} /> Update
          </button>
        ) : game.installed ? (
          <PlayButton game={game} describedBy={launchState?.state === "failed" ? "launch-error" : undefined} />
        ) : (
          <button
            className="btn btn--primary btn--lg"
            data-tip={`Installs through ${PLATFORMS[game.source].client}`}
            onClick={() => gm.install(game)}
          >
            <Download size={18} /> Install
          </button>
        )}
        {cinematic ? (
          <button
            className="btn btn--lg cine-pill"
            data-morph
            aria-pressed={game.favorite}
            onClick={() => update.mutate({ id: game.id, patch: { favorite: !game.favorite } })}
          >
            <Heart size={16} fill={game.favorite ? "currentColor" : "none"} /> {game.favorite ? "Favourited" : "Favourite"}
          </button>
        ) : (
          <IconButton
            outline
            label={game.favorite ? "Remove from favourites" : "Add to favourites"}
            aria-pressed={game.favorite}
            onClick={() => update.mutate({ id: game.id, patch: { favorite: !game.favorite } })}
          >
            <Heart size={18} fill={game.favorite ? "currentColor" : "none"} />
          </IconButton>
        )}
        <Menu
          label="Add to collection"
          align="start"
          items={gm.collectionEntries(game)}
          trigger={(p) => (
            <IconButton outline label="Add to collection" {...p}>
              <FolderPlus size={18} />
            </IconButton>
          )}
        />
        <Menu
          label="More actions"
          align="start"
          items={moreItems}
          trigger={(p) => (
            <IconButton outline label="More actions" {...p}>
              <MoreHorizontal size={18} />
            </IconButton>
          )}
        />
        <div className="detail-facts">
          <Fact label="Playtime" value={playSec ? <RollingNumber value={formatDuration(playSec, { short: true })} /> : "None yet"} />
          <Fact label="Last played" value={relativeTime(game.lastPlayedAt)} />
          <Fact label={game.installed ? "Size on disk" : "Platform"} value={game.installed ? formatBytes(game.installSize) : platformName(game.source)} />
        </div>
      </div>
  );

  return (
    <article aria-labelledby="game-title" className={settle || undefined}>
      {primary && (
        <div className="callout" style={{ marginBottom: 16 }}>
          This entry is merged into{" "}
          <button className="btn btn--sm btn--ghost" onClick={() => nav(`/game/${primary.id}`)}>
            {primary.title}
          </button>
        </div>
      )}
      <div className={`hero hero--game ${!game.heroUrl || heroFailed ? "hero--fallback" : ""}`} data-ctx="game" data-ctx-id={game.id}>
        {game.heroUrl && !heroFailed && <CachedImage url={game.heroUrl} alt="" sweep onFail={() => setHeroFailed(true)} />}
        {game.trailerUrl && !trailerFailed && (
          <Trailer key={game.trailerUrl} src={game.trailerUrl} className="hero__trailer" onUnavailable={() => setTrailerFailed(true)} />
        )}
        <div className="hero__shade" />
        <PegiMark rating={game.pegiRating} size="lg" />
        <div className="hero__content">
          <GameLogo key={game.logoUrl ?? game.id} url={game.logoUrl} title={game.title} as={embedded ? "h2" : "h1"} id="game-title" className="hero__logo-wrap" textClassName="hero__title" minRatio={squareLogo(game) ? 1 : undefined} />
          <div className="hero__sub" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <HeroRating game={game} />
            {game.updateState === "downloading" && <span className="badge badge--info">Downloading</span>}
            {!game.installed && <span className="badge">Not installed</span>}
          </div>
          {cinematic && (
            <>
              <dl className="cine-figs">
                {playSec > 0 && (
                  <div>
                    <dt>Played</dt>
                    <dd><RollingNumber value={formatDuration(playSec, { short: true })} /></dd>
                  </div>
                )}
                {game.lastPlayedAt && (
                  <div>
                    <dt>Last played</dt>
                    <dd>{relativeTime(game.lastPlayedAt)}</dd>
                  </div>
                )}
                {game.installed && game.installSize ? (
                  <div>
                    <dt>On disk</dt>
                    <dd>{formatBytes(game.installSize)}</dd>
                  </div>
                ) : (
                  <div>
                    <dt>Platform</dt>
                    <dd>{platformName(game.source)}</dd>
                  </div>
                )}
              </dl>
              {actions}
            </>
          )}
        </div>
      </div>

      {!cinematic && actions}
      {/* While it runs (and after, until Stellar closes): how hard it works the PC. */}
      <LivePerf perfKey={`game:${game.id}`} running={isRunning} />
      {launchState?.state === "failed" && launchState.message && (
        <div id="launch-error" role="alert" className="callout callout--warn" style={{ marginTop: 12 }}>
          {launchState.message}
        </div>
      )}

      {worldsFor(game) && (
        <button className="worlds-promo" onClick={() => nav(`/worlds/${worldsFor(game)}`)}>
          <span className="worlds-promo__icon" aria-hidden="true"><Globe size={22} /></span>
          <span>
            <strong>{worldsFor(game) === "fortnite" ? "Browse islands" : "Browse experiences"}</strong>
            <span className="faint">{worldsFor(game) === "fortnite" ? "Epic's modes and creator islands with live player stats" : "Popular experiences, stats and live servers you can join"}</span>
          </span>
          <CaretRight size={18} aria-hidden="true" style={{ marginLeft: "auto" }} />
        </button>
      )}

      {game.description && (
        <section style={{ marginTop: 28 }} aria-labelledby="about-h">
          <h2 id="about-h" className="section-title" style={{ marginBottom: 12 }}>About</h2>
          <p className="muted" style={{ maxWidth: 860, lineHeight: 1.65 }} data-selectable>{game.description}</p>
        </section>
      )}


      <GameMedia game={game} />

      <div className="detail-split" style={{ marginTop: 32 }}>
        <div className="detail-split__main">
          <GameStats game={game} part="summary" />
          <section aria-labelledby="activity-h" style={{ marginTop: 32 }}>
            <h2 id="activity-h" className="section-title" style={{ marginBottom: 12 }}>Activity</h2>
            <div className="card">
              {activity.length === 0 ? (
                <p className="muted" style={{ textAlign: "center", padding: 16 }}>
                  Playtime, launches and installs show up here
                </p>
              ) : (
                <div className="feed">
                  {activity.slice(0, 6).map((e) => (
                    <div className="feed__item" key={e.id}>
                      <span className="feed__icon"><ActivityIcon kind={e.kind} /></span>
                      <div>
                        <div className="feed__title">{activityText(e)}</div>
                        <div className="feed__meta"><Clock size={13} aria-hidden="true" /> {relativeTime(e.createdAt)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
        <section aria-labelledby="details-h">
          <h2 id="details-h" className="section-title" style={{ marginBottom: 12 }}>Details</h2>
          {game.pegiRating && (
            <div style={{ marginBottom: 12 }}>
              <PegiBox rating={game.pegiRating} descriptors={game.pegiDescriptors} />
            </div>
          )}
          <div className="card">
            <dl className="rows" style={{ margin: 0 }}>
              <DetailRow label="Platform" value={<PlatformBadge platform={game.source} />} />
              <DetailRow label="Developer" value={game.developer} />
              <DetailRow label="Publisher" value={game.publisher} />
              <DetailRow label="Release date" value={game.releaseDate} />
              <DetailRow label="Genres" value={game.genres.length ? game.genres.join(", ") : null} />
              <DetailRow label="Install location" value={game.installPath ? <span className="mono" data-selectable>{game.installPath}</span> : null} />
              <DetailRow
                label="Update status"
                value={
                  game.updateState === "updateRequired"
                    ? "Update it in " + PLATFORMS[game.source].client
                    : game.updateState === "downloading"
                      ? "Downloading in " + PLATFORMS[game.source].client
                      : game.updateState === "incomplete"
                        ? "Install incomplete"
                        : game.source === "steam" || game.source === "epic"
                          ? "Up to date"
                          : "Not reported by this platform"
                }
              />
              <DetailRow label="Collections" value={collections.filter((c) => game.collections.includes(c.id)).map((c) => c.name).join(", ") || null} />
              {s.developerMode && <DetailRow label="Source ID" value={<span className="mono" data-selectable>{game.source}:{game.sourceId} (#{game.id})</span>} />}
              {s.developerMode && <DetailRow label="Launch" value={<span className="mono" data-selectable>{game.launchUri ?? `${game.exePath ?? "—"} ${game.launchArgs ?? ""}`}</span>} />}
            </dl>
          </div>
        </section>
      </div>


      {merged.length > 0 && (
        <section style={{ marginTop: 32 }} aria-labelledby="other-h">
          <h2 id="other-h" className="section-title" style={{ marginBottom: 12 }}>Also installed through</h2>
          <div className="card">
            <div className="rows">
              {merged.map((m) => (
                <div className="row" key={m.id}>
                  <span style={{ flex: 1 }}><PlatformBadge platform={m.source} /></span>
                  <span className="muted">{m.installed ? formatBytes(m.installSize) : "Not installed"}</span>
                  {m.installed && (
                    <button className="btn btn--sm" onClick={() => launch(m)}>
                      <Play size={14} /> Play via {PLATFORMS[m.source].name}
                    </button>
                  )}
                  <button className="btn btn--sm btn--ghost" onClick={() => run(api.mergeGames(m.id, [game.id, ...merged.map((x) => x.id)]), "Preferred launcher changed").then(() => nav(`/game/${m.id}`))}>
                    Make preferred
                  </button>
                  <button className="btn btn--sm btn--ghost" onClick={() => run(api.unmergeGame(m.id), "Entry separated")}>
                    Separate
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <GameExtrasSections game={game} />

      <GameStats game={game} part="history" />

      <EditDialog game={game} open={editOpen} onClose={() => setEditOpen(false)} />
      <ArtworkDialog game={game} open={artOpen} onClose={() => setArtOpen(false)} />
      <LaunchDialog game={game} open={launchOpen} onClose={() => setLaunchOpen(false)} />
      <SessionDialog game={game} open={sessionOpen} onClose={() => setSessionOpen(false)} />
      <ConfirmDialog
        open={removeOpen}
        title={`Remove ${game.title} from Stellar?`}
        description="Its playtime and collections go too but no files on your PC are touched"
        confirmLabel="Remove"
        danger
        onCancel={() => setRemoveOpen(false)}
        onConfirm={() => {
          setRemoveOpen(false);
          api.removeGame(game.id).then(
            () => {
              qc.invalidateQueries({ queryKey: qk.games });
              nav("/library");
            },
            (e) => toast({ title: (e as Error).message, tone: "danger" }),
          );
        }}
      />
    </article>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="detail-fact">
      <div className="detail-fact__label">{label}</div>
      <div className="detail-fact__value">{value}</div>
    </div>
  );
}

/** A detail that isn't known is left out, rather than shown as a row saying so. */
function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="row">
      <dt className="row__label">{label}</dt>
      <dd className="row__value" style={{ margin: 0 }}>{value}</dd>
    </div>
  );
}

function GameStats({ game, part }: { game: Game; part: "summary" | "history" }) {
  const sessions = useQuery({ queryKey: qk.sessions(game.id), queryFn: () => api.listSessions(game.id), enabled: isDesktop }).data ?? [];
  const qc = useQueryClient();
  // The latest few sessions, the rest one click away.
  const [allSessions, setAllSessions] = useState(false);
  const FEW = 6;
  const weeks = useMemo(() => {
    const out: { label: string; value: number; hint: string }[] = [];
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    for (let i = 11; i >= 0; i--) {
      const from = new Date(startOfWeek);
      from.setDate(from.getDate() - i * 7);
      const to = new Date(from);
      to.setDate(to.getDate() + 7);
      const sec = sessions.filter((s) => s.startedAt >= from.getTime() && s.startedAt < to.getTime()).reduce((a, s) => a + s.durationSec, 0);
      out.push({ label: from.toLocaleDateString(undefined, { day: "numeric", month: "short" }), value: sec, hint: `Week of ${from.toLocaleDateString()}` });
    }
    return out;
  }, [sessions]);
  const tracked = sessions.reduce((a, s) => a + s.durationSec, 0);
  // Weeks start on Monday, as in the chart above and in Stats.
  const monday = new Date();
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekAgo = monday.getTime();
  const monthAgo = Date.now() - 30 * 86_400_000;
  const thisWeek = sessions.filter((s) => s.startedAt >= weekAgo).reduce((a, s) => a + s.durationSec, 0);
  const thisMonth = sessions.filter((s) => s.startedAt >= monthAgo).reduce((a, s) => a + s.durationSec, 0);
  const first = sessions.length ? Math.min(...sessions.map((s) => s.startedAt)) : null;

  if (part === "summary") {
    return (
      <section aria-labelledby="stats-h" id="stats">
        <h2 id="stats-h" className="section-title" style={{ marginBottom: 12 }}>
          Statistics
        </h2>
        {/* Only numbers there are: before the first tracked session, no rows of zeros and dashes. */}
        <div className="stat-list">
        {sessions.length > 0 && <Stat2 label="Tracked by Stellar" value={formatDuration(tracked, { short: true })} />}
        {game.importedPlaytimeMin != null && <Stat2 label={`From ${platformName(game.source)}`} value={formatDuration(game.importedPlaytimeMin * 60, { short: true })} />}
        {sessions.length > 0 && (
          <>
            <Stat2 label="Average session" value={formatDuration(tracked / sessions.length, { short: true })} />
            <Stat2 label="This week" value={formatDuration(thisWeek, { short: true })} />
            <Stat2 label="This month" value={formatDuration(thisMonth, { short: true })} />
            {first && <Stat2 label="First tracked" value={shortDate(first)} />}
          </>
        )}
        </div>
        {sessions.length === 0 && (
          <p className="muted" style={{ marginTop: 12 }}>
            {game.excludeTracking
              ? "Tracking is off for this game"
              : "Play it once and your sessions show up here"}
          </p>
        )}
      </section>
    );
  }

  if (sessions.length === 0) return null;
  return (
    <section style={{ marginTop: 32 }} aria-label="Playtime history">
        {/* Each card its own height: the chart doesn't stretch to the sessions beside it */}
        <div className="split" style={{ alignItems: "start" }}>
          <div className="card">
            <div className="card__title">Weekly playtime</div>
            <BarChart data={weeks} caption={`Weekly tracked playtime for ${game.title}`} format={(v) => formatDuration(v, { short: true })} highlightLast />
          </div>
          <div className="card">
            <div className="card__title">Recent sessions</div>
            <div data-morph="height">
            <table className="table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th className="num">Duration</th>
                  <th>Source</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {sessions.slice(0, allSessions ? 50 : FEW).map((s) => (
                  <tr key={s.id}>
                    <td>{new Date(s.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
                    <td className="num">{s.endedAt ? formatDuration(s.durationSec, { short: true }) : "In progress"}</td>
                    <td className="muted">{s.kind === "manual" ? "Manual" : "Tracked"}</td>
                    <td style={{ textAlign: "right" }}>
                      {s.endedAt && (
                        <button
                          className="icon-btn icon-btn--sm"
                          aria-label={`Delete session from ${new Date(s.startedAt).toLocaleString()}`}
                          onClick={() =>
                            attempt(api.deleteSession(s.id)).then(() => {
                              void qc.invalidateQueries({ queryKey: ["sessions"] });
                              void qc.invalidateQueries({ queryKey: qk.games });
                            })
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            {sessions.length > FEW && (
              <button className="btn btn--ghost btn--sm sessions-more" onClick={() => setAllSessions(!allSessions)}>
                {allSessions ? "Show fewer" : `Show all ${Math.min(sessions.length, 50)}`}
              </button>
            )}
          </div>
        </div>
    </section>
  );
}

/** A date short enough for a tile: the day and month this year, the month and year before. */
function shortDate(ms: number) {
  const d = new Date(ms);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, thisYear ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" });
}

function Stat2({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat-list__row">
      <div>
        <div className="stat-list__label">{label}</div>
        {hint && <div className="stat-list__hint">{hint}</div>}
      </div>
      <div className="stat-list__value">{value}</div>
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

export function EditDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const update = useUpdateGame();
  const now = {
    title: game.title,
    developer: game.developer ?? "",
    publisher: game.publisher ?? "",
    releaseDate: game.releaseDate ?? "",
    genres: game.genres.join(", "),
    description: game.description ?? "",
  };
  const [f, setF] = useState(now);
  // What was there when the dialog opened: only what's changed is saved as an edit.
  const [was, setWas] = useState(now);
  const [err, setErr] = useState<string | null>(null);
  useFresh(open, () => {
    setF(now);
    setWas(now);
    setErr(null);
  });
  const save = () => {
    if (!f.title.trim()) {
      setErr("The title can't be empty");
      return;
    }
    const changed = (Object.keys(f) as (keyof typeof f)[]).filter((k) => f[k] !== was[k]);
    if (!changed.length) return onClose();
    const patch: GamePatch = Object.fromEntries(changed.map((k) => [k, k === "genres" ? f.genres.split(",").map((x) => x.trim()).filter(Boolean) : f[k]]));
    update.mutate({ id: game.id, patch }, { onSuccess: onClose });
  };
  const field = (k: keyof typeof f, label: string, multiline = false) => (
    <div className="field">
      <label htmlFor={`edit-${k}`}>{label}</label>
      {multiline ? (
        <textarea id={`edit-${k}`} className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      ) : (
        <input
          id={`edit-${k}`}
          className="input"
          value={f[k]}
          aria-invalid={k === "title" && !!err}
          aria-describedby={k === "title" && err ? "edit-err" : undefined}
          onChange={(e) => {
            setF({ ...f, [k]: e.target.value });
            setErr(null);
          }}
        />
      )}
      {k === "title" && err && <div id="edit-err" className="field__error" role="alert">{err}</div>}
    </div>
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit game details"
      description="Your changes stay after a rescan and clearing a field undoes it"
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={save}>Save</button>
        </>
      }
    >
      {field("title", "Title")}
      <div className="split">
        {field("developer", "Developer")}
        {field("publisher", "Publisher")}
      </div>
      <div className="split">
        {field("releaseDate", "Release date")}
        {field("genres", "Genres (comma separated)")}
      </div>
      {field("description", "Description", true)}
    </Dialog>
  );
}

export function ArtworkDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const update = useUpdateGame();
  const [cover, setCover] = useState(game.coverUrl ?? "");
  const [hero, setHero] = useState(game.heroUrl ?? "");
  const [was, setWas] = useState({ cover, hero });
  useFresh(open, () => {
    setCover(game.coverUrl ?? "");
    setHero(game.heroUrl ?? "");
    setWas({ cover: game.coverUrl ?? "", hero: game.heroUrl ?? "" });
  });
  const save = () => {
    const patch: GamePatch = { ...(cover !== was.cover && { coverUrl: cover || null }), ...(hero !== was.hero && { heroUrl: hero || null }) };
    if (!Object.keys(patch).length) return onClose();
    update.mutate({ id: game.id, patch }, { onSuccess: onClose });
  };
  const pick = async (set: (v: string) => void) => {
    const p = await openFile({ multiple: false, filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }] });
    if (typeof p === "string") set(p);
  };
  const valid = (v: string) => !v || /^https:\/\//.test(v) || /^[a-zA-Z]:[\\/]/.test(v);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Change artwork"
      description="Use an image on this PC or a web link and leave a field empty for the usual artwork"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn btn--primary"
            disabled={!valid(cover) || !valid(hero)}
            onClick={save}
          >
            Save
          </button>
        </>
      }
    >
      {(
        [
          ["Cover (600×900 portrait)", cover, setCover, "art-cover"],
          ["Background (1920×620 wide)", hero, setHero, "art-hero"],
        ] as const
      ).map(([label, val, set, id]) => (
        <div className="field" key={id}>
          <label htmlFor={id}>{label}</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input id={id} className="input" value={val} aria-invalid={!valid(val)} onChange={(e) => set(e.target.value)} placeholder="https://… or C:\…" />
            <button className="btn" onClick={() => pick(set)}>
              <FolderOpen size={15} /> Browse
            </button>
          </div>
          {!valid(val) && <div className="field__error">Use a web link or a file on this PC</div>}
        </div>
      ))}
    </Dialog>
  );
}

export function LaunchDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const update = useUpdateGame();
  // Only what the player set themselves; what Stellar found shows as the hint in an empty field.
  const [exe, setExe] = useState(game.ownExe ?? "");
  const [wd, setWd] = useState(game.ownDir ?? "");
  const [args, setArgs] = useState(game.ownArgs ?? "");
  useFresh(open, () => {
    setExe(game.ownExe ?? "");
    setWd(game.ownDir ?? "");
    setArgs(game.ownArgs ?? "");
  });
  const usesPlatform = !!game.launchUri;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Launch options"
      wide
      description={
        usesPlatform
          ? `Stellar starts it through ${PLATFORMS[game.source].client} and some games won't start any other way`
          : "Choose which program starts this game and how"
      }
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn btn--primary"
            onClick={() => update.mutate({ id: game.id, patch: { exePath: exe || null, workingDir: wd || null, launchArgs: args || null } }, { onSuccess: onClose })}
          >
            Save
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="lo-exe">Executable {usesPlatform && "(optional override)"}</label>
        <div style={{ display: "flex", gap: 8 }}>
          <input id="lo-exe" className="input" value={exe} onChange={(e) => setExe(e.target.value)} placeholder={usesPlatform ? `Starts through ${PLATFORMS[game.source].client}` : game.exePath ?? "C:\\Games\\…\\game.exe"} />
          <button
            className="btn"
            onClick={async () => {
              const p = await openFile({ multiple: false, defaultPath: game.installPath ?? undefined, filters: [{ name: "Programs", extensions: ["exe", "bat", "cmd", "lnk"] }] });
              if (typeof p === "string") setExe(p);
            }}
          >
            <FolderOpen size={15} /> Browse
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor="lo-wd">Working directory</label>
        <input id="lo-wd" className="input" value={wd} onChange={(e) => setWd(e.target.value)} placeholder={(!exe && !usesPlatform && game.workingDir) || "The program's own folder"} />
      </div>
      <div className="field">
        <label htmlFor="lo-args">Launch arguments</label>
        <input id="lo-args" className="input mono" value={args} onChange={(e) => setArgs(e.target.value)} placeholder={(!exe && !usesPlatform && game.launchArgs) || "-windowed -fps 144"} />
        <div className="field__hint">Only used when Stellar starts the program itself</div>
      </div>
    </Dialog>
  );
}

export function SessionDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  // An hour ago, to the last five minutes: days back from today, and the time that day.
  const hourAgo = () => {
    const d = new Date(Date.now() - 3600_000);
    return { back: d.getDate() === new Date().getDate() ? 0 : 1, h: d.getHours(), m: Math.floor(d.getMinutes() / 5) * 5 };
  };
  const [when, setWhen] = useState(hourAgo);
  const [saving, setSaving] = useState(false);
  const dayOf = (back: number) => {
    const d = new Date();
    d.setDate(d.getDate() - back);
    return d;
  };
  const [minutes, setMinutes] = useState(60);
  const [err, setErr] = useState<string | null>(null);
  useFresh(open, () => {
    setWhen(hourAgo());
    setMinutes(60);
    setErr(null);
  });
  const save = async () => {
    if (saving) return;
    if (!(minutes >= 1 && minutes <= 1440)) return setErr("Choose between 1 and 1440 minutes");
    const start = dayOf(when.back);
    start.setHours(when.h, when.m, 0, 0);
    if (start.getTime() > Date.now()) return setErr("That's still to come so choose an earlier time");
    setSaving(true);
    try {
      await api.addManualSession(game.id, start.getTime(), minutes * 60);
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      await qc.invalidateQueries({ queryKey: qk.games });
      toast({ title: "Session added", tone: "ok" });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a play session"
      description="For playtime Stellar couldn't see and it's marked as manual in Stats"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={saving} onClick={save}>Add session</button>
        </>
      }
    >
      <div className="split">
        <div className="field">
          <label htmlFor="ms-day">Started</label>
          <div className="when">
            <Select id="ms-day" value={String(when.back)} onChange={(e) => setWhen({ ...when, back: Number(e.target.value) })} aria-label="Day">
              {Array.from({ length: 60 }, (_, i) => (
                <option key={i} value={String(i)}>
                  {i === 0 ? "Today" : i === 1 ? "Yesterday" : dayOf(i).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
                </option>
              ))}
            </Select>
            <Select value={String(when.h)} onChange={(e) => setWhen({ ...when, h: Number(e.target.value) })} aria-label="Hour">
              {Array.from({ length: 24 }, (_, i) => <option key={i} value={String(i)}>{String(i).padStart(2, "0")}</option>)}
            </Select>
            <Select value={String(when.m)} onChange={(e) => setWhen({ ...when, m: Number(e.target.value) })} aria-label="Minute">
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={String(i * 5)}>{String(i * 5).padStart(2, "0")}</option>)}
            </Select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ms-min">Duration (minutes)</label>
          <input id="ms-min" type="number" min={1} max={1440} className="input" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </div>
      </div>
      {err && <div className="field__error" role="alert">{err}</div>}
    </Dialog>
  );
}

/** Trailers and screenshots: the game's own trailer, plus Steam's media for Steam games. */
function GameMedia({ game }: { game: Game }) {
  const storeEnabled = useSetting("storeEnabled");
  const appid = game.source === "steam" && /^\d+$/.test(game.sourceId) ? Number(game.sourceId) : null;
  const steam = useQuery({ queryKey: ["store", "app", appid], queryFn: () => api.storeApp(appid!), enabled: isDesktop && !!appid && storeEnabled, staleTime: 6 * 3600_000, retry: false });
  const media: StoreMedia[] = steam.data?.media.length
    ? steam.data.media
    : game.trailerUrl
      ? [{ kind: "video", url: game.trailerUrl, thumb: game.trailerPoster ?? game.heroUrl ?? "", poster: game.trailerPoster }]
      : [];
  // Its room is held while Steam answers, so the rest of the page doesn't get pushed down.
  const waiting = steam.isLoading;
  return (
    <Fold open={waiting || media.length >= 2}>
      <section style={{ paddingTop: 32 }} aria-labelledby="media-h">
        <h2 id="media-h" className="section-title" style={{ marginBottom: 12 }}>Trailers and screenshots</h2>
        {media.length >= 2 ? (
          <MediaViewer media={media} hero={game.heroUrl} />
        ) : (
          waiting && (
            <div className="skel-media" role="status" aria-busy="true" aria-label="Loading trailers and screenshots">
              <span className="skel skel-media__stage" />
              <span className="skel skel-media__strip" />
            </div>
          )
        )}
      </section>
    </Fold>
  );
}
