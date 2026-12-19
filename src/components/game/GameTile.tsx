import { PegiMark } from "@/components/store/Pegi";
import { memo, type CSSProperties, type ReactNode } from "react";
import { lean, unlean } from "@/utils/lean";
import { useNavigate } from "react-router-dom";
import { Heart, Play, Stop, Download } from "@/components/icons";
import type { Game } from "@/types";
import { GameCover } from "./GameCover";
import { PlatformLogo } from "./PlatformLogo";
import { useLaunch, useStopGame } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { platformName } from "@/utils/platforms";

interface Props {
  game: Game;
  running?: boolean;
  /** The name and platform under the cover; without them the cover's own art carries the name. */
  names?: boolean;
  /** Names the cover for view transitions, so it glides when the Library's view changes. */
  morph?: boolean;
  /** A button over the cover's corner, in place of Play (Hidden's Unhide). */
  action?: { label: string; icon: ReactNode; run: (g: Game) => void };
}

export const GameTile = memo(function GameTile({ game, running, names = true, morph, action }: Props) {
  const nav = useNavigate();
  const launch = useLaunch();
  const stop = useStopGame();
  const closing = useUi((s) => s.closing.includes(game.id));
  const ls = useUi((s) => s.launch[game.id]);
  const busy = !!ls && (ls.state === "preparing" || ls.state === "launching");
  const status = running ? "running" : game.installed ? "installed" : "not installed";
  return (
    <div className={names ? "tile-wrap" : "tile-wrap tile-wrap--bare"} data-running={running || undefined} data-ctx="game" data-ctx-id={game.id} onPointerMove={lean} onPointerLeave={unlean}>
      <button
        className="tile"
        onClick={() => nav(`/game/${game.id}`)}
        aria-label={`${game.title} on ${platformName(game.source)}, ${status}${game.favorite ? ", favourite" : ""}`}
      >
        <div data-lean="" className={morph ? "tile__art vt-cover" : "tile__art"} style={morph ? ({ "--vtn": `cover-${game.id}` } as CSSProperties) : undefined}>
          <GameCover game={game} />
          <div className="tile__flags" aria-hidden="true">
            {game.favorite && (
              <span className="tile__flag">
                <Heart size={13} fill="currentColor" />
              </span>
            )}
            {!game.installed && (
              <span className="tile__flag">
                <Download size={13} />
              </span>
            )}
          </div>
          <PegiMark rating={game.pegiRating} />
          <div className="tile__overlay" aria-hidden="true" />
        </div>
        {names && (
          <span className="tile__meta" aria-hidden="true">
            <span className="tile__title">{game.title}</span>
            <span className="tile__sub">
              <PlatformLogo platform={game.source} size={12} />
              {running ? "Running" : platformName(game.source)}
            </span>
          </span>
        )}
      </button>
      {action ? (
        <div className="tile__play-layer">
          <button className="btn btn--sm tile__action" onClick={() => action.run(game)} aria-label={`${action.label} ${game.title}`}>
            {action.icon} {action.label}
          </button>
        </div>
      ) : (
        game.installed &&
        (running ? (
          // Playing: always there, not only under the pointer, so it also says the game is on
          <div className="tile__play-layer">
            <button className="tile__stop" onClick={() => void stop(game)} aria-label={`Close ${game.title}`} data-tip={closing ? "Closing" : "Close game"} disabled={closing}>
              <span className="iswap tile__swap" data-show={closing ? "b" : "a"}>
                <span className="iswap__i" data-i="a">
                  <Stop size={20} />
                </span>
                <span className="iswap__i" data-i="b">
                  <span className="spinner tile__spin" />
                </span>
              </span>
            </button>
          </div>
        ) : (
          <div className="tile__play-layer">
            <button className="tile__play" onClick={() => launch(game)} aria-label={`Play ${game.title}`} disabled={busy}>
              {/* Play and the spinner swap in place: one shrinks and blurs away as the other comes in */}
              <span className="iswap tile__swap" data-show={busy ? "b" : "a"}>
                <span className="iswap__i" data-i="a">
                  <Play size={20} fill="currentColor" />
                </span>
                <span className="iswap__i" data-i="b">
                  <span className="spinner tile__spin" />
                </span>
              </span>
            </button>
          </div>
        ))
      )}
    </div>
  );
});
