import type { ReactNode } from "react";
import { Play, Stop } from "@/components/icons";
import { useLaunch, useRunning, useStopGame } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import type { Game } from "@/types";

/** The big Play button: says when the game is starting, and closes it while it runs. */
export function PlayButton({ game, className = "btn btn--primary btn--lg", label = "Play", describedBy, icon }: { game: Game; className?: string; label?: string; describedBy?: string; icon?: ReactNode }) {
  const launch = useLaunch();
  const stop = useStopGame();
  const running = (useRunning().data ?? []).includes(game.id);
  const state = useUi((s) => s.launch[game.id])?.state;
  const starting = state === "launching" || state === "preparing";
  const closing = useUi((s) => s.closing.includes(game.id));
  const busy = running ? closing : starting;
  return (
    <button className={className} data-morph data-pad-start={running ? undefined : ""} disabled={busy} aria-busy={busy || undefined} aria-describedby={describedBy} onClick={() => (running ? void stop(game) : launch(game))}>
      {busy ? <span className="spinner" aria-hidden="true" /> : running ? <Stop size={18} /> : (icon ?? <Play size={18} fill="currentColor" />)}
      {running ? (closing ? "Closing" : "Close game") : starting ? "Launching" : label}
    </button>
  );
}
