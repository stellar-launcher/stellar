import { useEffect, useRef, useState } from "react";
import { Pause, Play, SpeakerHigh, SpeakerSlash } from "@/components/icons";
import { CachedImage } from "@/components/game/CachedImage";

/** idle: nothing loaded. warm: loading on hover. playing: on screen. ended: played once, artwork back. */
type Phase = "idle" | "warm" | "playing" | "ended";

/** A trailer from the store's CDN (HLS), preloaded on hover; calls `onUnavailable` if it can't play. */
export function Trailer({
  src,
  className,
  onUnavailable,
  onPlayingChange,
  poster,
}: {
  src: string;
  /** The trailer's own still, shown until frames are playing and faded back in when it ends. */
  poster?: string | null;
  className?: string;
  onUnavailable?: () => void;
  onPlayingChange?: (playing: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(true);
  /** True once frames are actually showing; the artwork stays up until then. */
  const [showing, setShowing] = useState(false);
  /** Set once the stream is attached to the <video>; until then a play request waits. */
  const attached = useRef(false);
  const wantPlay = useRef(false);
  const playing = phase === "playing";

  useEffect(() => {
    onPlayingChange?.(playing && !paused);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, paused]);

  const playNow = () => {
    const el = video.current;
    if (!el) return;
    el.play().catch(() => {
      // Sound can be refused without a recent gesture; play muted instead of not at all.
      el.muted = true;
      setMuted(true);
      el.play().catch(() => setPaused(true));
    });
  };

  // Load the stream once the banner is hovered or clicked; keep it loaded for replays.
  const loading = phase !== "idle";
  useEffect(() => {
    if (!loading) return;
    const el = video.current;
    if (!el) return;
    let destroyed = false;
    let hls: import("hls.js").default | null = null;
    const fail = () => !destroyed && onUnavailable?.();
    const onAttached = () => {
      attached.current = true;
      if (wantPlay.current) playNow();
    };
    (async () => {
      const Hls = (await import("hls.js")).default;
      if (destroyed) return;
      if (!Hls.isSupported()) {
        // No Media Source support at all: fall back to the browser's own HLS player if it has one.
        if (!el.canPlayType("application/vnd.apple.mpegurl")) return fail();
        el.src = src;
        return onAttached();
      }
      hls = new Hls({
        capLevelToPlayerSize: false,
        capLevelOnFPSDrop: false,
        testBandwidth: false,
        maxBufferLength: 30,
      });
      const h = hls;
      h.on(Hls.Events.MANIFEST_PARSED, () => {
        // Highest resolution, and the highest bitrate at that resolution.
        let best = 0;
        h.levels.forEach((l, n) => {
          const b = h.levels[best];
          if ((l.height || 0) > (b.height || 0) || ((l.height || 0) === (b.height || 0) && l.bitrate >= b.bitrate)) best = n;
        });
        h.startLevel = best;
        h.loadLevel = best; // fixed: never drops to a blurrier rung
        onAttached();
      });
      h.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError();
        else fail();
      });
      h.loadSource(src);
      h.attachMedia(el);
    })();
    return () => {
      destroyed = true;
      attached.current = false;
      hls?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, loading]);

  const warm = () => setPhase((p) => (p === "idle" ? "warm" : p));

  // Resting the pointer anywhere on the banner or viewer for 3 seconds starts the trailer by itself.
  const root = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    const host = root.current?.parentElement;
    if (!host) return;
    if (document.documentElement.dataset.motion === "reduced") return;
    let timer = 0;
    const enter = () => {
      warm();
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (phaseRef.current === "idle" || phaseRef.current === "warm") start();
      }, 3000);
    };
    const leave = () => clearTimeout(timer);
    host.addEventListener("pointerenter", enter);
    host.addEventListener("pointerleave", leave);
    return () => {
      clearTimeout(timer);
      host.removeEventListener("pointerenter", enter);
      host.removeEventListener("pointerleave", leave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = () => {
    const el = video.current;
    if (el && phase === "ended") el.currentTime = 0;
    setPhase("playing");
    wantPlay.current = true;
    if (attached.current) playNow();
  };

  const toggle = () => {
    if (!playing) return start();
    const el = video.current;
    if (!el) return;
    if (el.paused) playNow();
    else el.pause();
  };

  const onEnded = () => {
    wantPlay.current = false;
    setShowing(false);
    setPaused(true);
    setPhase("ended");
  };

  const waiting = playing && !showing;

  return (
    <div ref={root} className={`trailer ${showing ? "trailer--ready" : ""} ${playing && !paused ? "is-playing" : ""} ${className ?? ""}`}>
      {loading && (
        <video
          ref={video}
          muted={muted}
          playsInline
          preload="auto"
          onPlaying={() => setShowing(true)}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onEnded={onEnded}
          aria-label="Game trailer"
        />
      )}
      {poster && <CachedImage url={poster} alt="" className={`trailer__poster ${showing ? "is-hidden" : ""}`} />}
      {/* The whole banner is the play/pause surface. */}
      <button
        type="button"
        className="trailer__surface"
        onPointerEnter={warm}
        onPointerDown={warm}
        onFocus={warm}
        onClick={toggle}
        aria-label={!playing ? "Play trailer" : paused ? "Resume trailer" : "Pause trailer"}
        tabIndex={-1}
      />
      <div className="trailer__controls" data-mode={playing ? "playing" : "idle"}>
        {!playing ? (
          <button key="watch" className="trailer__btn trailer__btn--wide" onPointerEnter={warm} onFocus={warm} onClick={start}>
            <Play size={15} weight="fill" /> {phase === "ended" ? "Watch again" : "Watch trailer"}
          </button>
        ) : (
          <>
            <button key="play" className="trailer__btn trailer__btn--in" onClick={toggle} aria-label={paused ? "Play trailer" : "Pause trailer"}>
              {/* The three states sit on top of each other and morph: fade, blur and scale. */}
              <span className="iswap" data-show={waiting ? "a" : paused ? "b" : "c"}>
                <span className="iswap__i" data-i="a"><span className="trailer__spinner" /></span>
                <span className="iswap__i" data-i="b"><Play size={16} weight="fill" /></span>
                <span className="iswap__i" data-i="c"><Pause size={16} weight="fill" /></span>
              </span>
            </button>
            <button key="mute" className="trailer__btn trailer__btn--in" onClick={() => setMuted((m) => !m)} aria-label={muted ? "Turn trailer sound on" : "Mute trailer"} aria-pressed={!muted}>
              <span className="iswap" data-show={muted ? "a" : "b"}>
                <span className="iswap__i" data-i="a"><SpeakerSlash size={16} weight="fill" /></span>
                <span className="iswap__i" data-i="b"><SpeakerHigh size={16} weight="fill" /></span>
              </span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
