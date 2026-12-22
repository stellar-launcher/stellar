import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useCachedImage } from "@/components/game/CachedImage";
import { PlatformLogo } from "@/components/game/PlatformLogo";
import { useSetting } from "@/stores/settings";
import type { Game } from "@/types";
import mark from "@/assets/stellar-mark.svg";

interface Slot {
  x: number;
  y: number;
  /** final tilt, degrees */
  r: number;
  ring: number;
}

interface Layout {
  cx: number;
  cy: number;
  mark: number;
  cw: number;
  ch: number;
  slots: Slot[];
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Places for the covers: two gently arched rows above the mark, the front row filled from its middle outward. */
function layout(w: number, h: number): Layout {
  const mark = clamp(h * 0.2, 60, 108);
  const cx = w / 2;
  const cy = h - mark / 2 - 2;
  const gap = clamp(w * 0.012, 10, 22);
  const room = cy - mark / 2 - 22; // height above the mark
  const ch = Math.round(clamp(Math.min((room - gap - 8) / 1.9, w * 0.13), 84, 230));
  // The library's cover shape (3:4), so at the end each cover can fly to its tile by scaling evenly.
  const cw = Math.round((ch * 3) / 4);
  const slots: Slot[] = [];
  const rows = [
    { s: 1, n: 7, y: cy - mark / 2 - 22 - ch / 2 },
    { s: 0.86, n: 8, y: cy - mark / 2 - 22 - ch - gap - (ch * 0.86) / 2 },
  ];
  rows.forEach((row, ring) => {
    if (row.y - (ch * row.s) / 2 < 4) return;
    const step = cw * row.s + gap;
    // As many as fit, keeping clear of the window's sides.
    const fit = Math.floor((w - 48 - cw * row.s) / step) + 1;
    let n = Math.min(row.n, fit);
    if (ring === 0 && n % 2 === 0) n -= 1;
    if (ring === 1 && n % 2 === 1) n -= 1;
    const half = ((n - 1) / 2) * step || 1;
    const placed: Slot[] = [];
    for (let i = 0; i < n; i++) {
      const x = -half + i * step;
      const k = x / half; // -1..1 across the row
      // The arch: the ends come down toward the mark and lean outward.
      placed.push({ x, y: row.y - cy + k * k * ch * 0.3, r: k * 9, ring });
    }
    placed.sort((p, q) => Math.abs(p.x) - Math.abs(q.x) || p.x - q.x);
    slots.push(...placed);
  });
  return { cx, cy, mark, cw, ch, slots };
}

interface Shown {
  game: Game;
  src: string | null;
  slot: number;
  entering: boolean;
}

interface Queued {
  game: Game;
  since: number;
  ready: boolean;
  src: string | null;
}

/** Fetches a cover and decodes it off screen, so it is whole before it starts to move. */
function Probe({ game, onReady }: { game: Game; onReady: (id: number, src: string | null) => void }) {
  const src = useCachedImage(game.coverUrl);
  // A game without a cover yet waits a moment for it, as they're being looked up right now.
  const coming = useSetting("fetchArtwork") && !game.coverUrl;
  useEffect(() => {
    if (src === undefined || coming) return;
    if (src === null) return onReady(game.id, null);
    let alive = true;
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    img.decode().then(
      () => alive && onReady(game.id, src),
      () => alive && onReady(game.id, null),
    );
    return () => {
      alive = false;
    };
  }, [src, coming, game.id, onReady]);
  return null;
}

/** A card's picture kept live: a late cover fades in over the plain card, falling back to the banner. */
function CardArt({ game, first, size }: { game: Game; first: string | null; size: number }) {
  const [failed, setFailed] = useState<string[]>([]);
  const urls = [game.coverUrl, game.heroUrl].filter((u): u is string => !!u && !failed.includes(u));
  const url = urls[0] ?? null;
  const live = useCachedImage(url);
  const src = first ?? live ?? null;
  useEffect(() => {
    if (live === null && url) setFailed((f) => (f.includes(url) ? f : [...f, url]));
  }, [live, url]);
  return (
    <>
      {/* Stays underneath, so a late cover fades in over it rather than over an empty card */}
      <div className="ob-card__plain">
        <PlatformLogo platform={game.source} size={size} />
        <span>{game.title}</span>
      </div>
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          draggable={false}
          // A cover ready before the card set off is there from the start; a late one fades in
          data-late={first ? undefined : ""}
          onError={() => url && setFailed((f) => (f.includes(url) ? f : [...f, url]))}
        />
      )}
    </>
  );
}

/** The games as they're found: each cover rises from behind the mark and settles into the fan. */
export function Discovery({
  games,
  active,
  finished,
}: {
  games: Game[];
  active: boolean;
  finished: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [lay, setLay] = useState<Layout | null>(null);
  const [shown, setShown] = useState<Shown[]>([]);
  const [probing, setProbing] = useState<Game[]>([]);
  const queue = useRef<Queued[]>([]);
  const seen = useRef(new Set<number>());
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLay(layout(el.clientWidth, el.clientHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const capacity = lay?.slots.length ?? 0;

  // New games join the queue: ones with a cover first, as they make the better entrance.
  useEffect(() => {
    if (!active || !capacity) return;
    const fresh = games.filter((g) => !seen.current.has(g.id));
    if (!fresh.length) return;
    fresh.sort((a, b) => Number(!a.coverUrl) - Number(!b.coverUrl));
    const room = capacity - seen.current.size;
    const take = fresh.slice(0, Math.max(0, room));
    const now = performance.now();
    for (const g of take) {
      seen.current.add(g.id);
      queue.current.push({ game: g, since: now, ready: false, src: null });
    }
    if (take.length) setProbing((p) => [...p, ...take]);
  }, [games, active, capacity]);

  const onReady = useRef((id: number, src: string | null) => {
    const q = queue.current.find((x) => x.game.id === id);
    if (q && !q.ready) {
      q.ready = true;
      q.src = src;
    }
  }).current;

  // One cover sets off at a time, a beat apart.
  useEffect(() => {
    if (!active || !lay) return;
    const tick = window.setInterval(() => {
      const now = performance.now();
      const i = queue.current.findIndex((q) => q.ready || now - q.since > 3000);
      if (i < 0) return;
      const [q] = queue.current.splice(i, 1);
      setProbing((p) => p.filter((g) => g !== q.game));
      const slot = shownRef.current.length;
      if (slot >= lay.slots.length) return;
      setShown((s) => [...s, { game: q.game, src: q.ready ? q.src : null, slot, entering: true }]);
    }, 70);
    return () => clearInterval(tick);
  }, [active, lay]);

  const filled = new Set(shown.map((s) => s.slot));
  // The latest copy of each game, so a cover found later in the scan reaches its card
  const byId = new Map(games.map((g) => [g.id, g]));
  const skeletons = active && !finished;

  return (
    <div ref={ref} className="ob-fan" data-settled={(finished && shown.length > 0 && !shown.some((c) => c.entering)) || undefined} aria-hidden="true">
      {lay && (
        <>
          {lay.slots.map((s, i) => (
            <div
              key={`k${i}`}
              className="ob-skel"
              data-on={(skeletons && !filled.has(i)) || undefined}
              style={
                {
                  left: lay.cx,
                  top: lay.cy,
                  width: lay.cw,
                  height: lay.ch,
                  "--x": `${s.x}px`,
                  "--y": `${s.y}px`,
                  "--r": `${s.r}deg`,
                  "--s": 1 - s.ring * 0.14,
                  "--i": i,
                } as CSSProperties
              }
            />
          ))}
          {shown.map((c) => {
            const s = lay.slots[c.slot];
            if (!s) return null;
            const side = s.x < -1 ? -1 : s.x > 1 ? 1 : c.slot % 2 ? 1 : -1;
            return (
              <div
                key={c.game.id}
                className={`ob-card ${c.entering ? "is-in" : ""}`}
                data-ring={s.ring}
                data-id={c.game.id}
                onAnimationEnd={(e) => {
                  if (e.target === e.currentTarget && e.animationName === "ob-card-turn")
                    setShown((all) => all.map((x) => (x.game.id === c.game.id ? { ...x, entering: false } : x)));
                }}
                style={
                  {
                    left: lay.cx,
                    top: lay.cy,
                    width: lay.cw,
                    height: lay.ch,
                    zIndex: 40 - s.ring * 20 - Math.round(Math.abs(s.x) / 80),
                    "--x": `${s.x}px`,
                    "--y": `${s.y}px`,
                    "--r": `${s.r}deg`,
                    "--s": 1 - s.ring * 0.14,
                    "--o": 1 - s.ring * 0.3,
                    "--ry": `${side * 70}deg`,
                  } as CSSProperties
                }
              >
                <div className="ob-card__in">
                  <CardArt game={byId.get(c.game.id) ?? c.game} first={c.src} size={Math.round(lay.cw * 0.22)} />
                </div>
              </div>
            );
          })}
          <img
            className="ob-fan__mark"
            src={mark}
            alt=""
            draggable={false}
            style={{ left: lay.cx - lay.mark / 2, top: lay.cy - lay.mark / 2, width: lay.mark, height: lay.mark }}
          />
        </>
      )}
      {probing.map((g) => (
        <Probe key={g.id} game={byId.get(g.id) ?? g} onReady={onReady} />
      ))}
    </div>
  );
}
