import type { CSSProperties, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Heart, Play, Stop } from "@/components/icons";
import type { Game } from "@/types";
import { CachedImage } from "./CachedImage";
import { PlatformLogo } from "./PlatformLogo";
import { formatBytes, formatDuration, relativeTime, totalPlaySec } from "@/utils/format";
import { useLaunch, useStopGame } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { useSetting } from "@/stores/settings";
import { platformName } from "@/utils/platforms";
import { IconButton } from "@/components/ui/Controls";

/** The Library's list: one calm row per game with what you'd sort by, and Play at the end. */
export function GameList({ games, running, morph, action }: { games: Game[]; running?: Set<number>; morph?: boolean; action?: { label: string; icon: ReactNode; run: (g: Game) => void } }) {
  const nav = useNavigate();
  const launch = useLaunch();
  const stop = useStopGame();
  const closing = useUi((s) => s.closing);
  const launches = useUi((s) => s.launch);
  const starting = (id: number) => launches[id]?.state === "launching" || launches[id]?.state === "preparing";
  const includeImported = useSetting("showImportedPlaytime");
  return (
    <div className="lib-list">
      <div className="lib-row lib-row--head" aria-hidden="true">
        <span />
        <span>Name</span>
        <span className="lib-row__platform">Platform</span>
        <span>Last played</span>
        <span>Playtime</span>
        <span className="lib-row__size">Size</span>
        <span />
      </div>
      <ul className="lib-list__rows" aria-label="Games">
        {games.map((g) => {
          const isRunning = running?.has(g.id);
          const played = totalPlaySec(g, includeImported);
          return (
            <li key={g.id} className="lib-row-wrap" data-ctx="game" data-ctx-id={g.id}>
              <button
                className="lib-row"
                onClick={() => nav(`/game/${g.id}`)}
                aria-label={`${g.title} on ${platformName(g.source)}, ${isRunning ? "running" : g.installed ? "installed" : "not installed"}${g.favorite ? ", favourite" : ""}`}
              >
                <span className={morph ? "lib-row__thumb vt-cover" : "lib-row__thumb"} style={morph ? ({ "--vtn": `cover-${g.id}` } as CSSProperties) : undefined}>
                  <CachedImage url={g.coverUrl} alt="" />
                </span>
                <span className="lib-row__title">
                  <span className="lib-row__name">{g.title}</span>
                  {g.favorite && <Heart size={12} fill="currentColor" className="lib-row__fav" />}
                </span>
                <span className="lib-row__cell lib-row__platform">
                  <PlatformLogo platform={g.source} size={13} />
                  {platformName(g.source)}
                </span>
                <span className="lib-row__cell">{isRunning ? "Running now" : capital(relativeTime(g.lastPlayedAt))}</span>
                <span className="lib-row__cell">{played > 0 ? formatDuration(played, { short: true }) : "None"}</span>
                <span className={`lib-row__cell lib-row__size ${g.installed ? "" : "is-faint"}`}>{g.installed ? (g.installSize ? formatBytes(g.installSize) : "Installed") : "Not installed"}</span>
                <span />
              </button>
              {action ? (
                <IconButton size="sm" className="lib-row__act is-on" label={`${action.label} ${g.title}`} onClick={() => action.run(g)}>
                  {action.icon}
                </IconButton>
              ) : (
                g.installed &&
                (isRunning ? (
                  <IconButton size="sm" className="lib-row__act lib-row__stop is-on" label={`Close ${g.title}`} disabled={closing.includes(g.id)} onClick={() => void stop(g)}>
                    {closing.includes(g.id) ? <span className="spinner" /> : <Stop size={16} />}
                  </IconButton>
                ) : (
                  <IconButton size="sm" className={starting(g.id) ? "lib-row__act is-on" : "lib-row__act"} label={`Play ${g.title}`} disabled={starting(g.id)} onClick={() => launch(g)}>
                    {starting(g.id) ? <span className="spinner" /> : <Play size={14} fill="currentColor" />}
                  </IconButton>
                ))
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
