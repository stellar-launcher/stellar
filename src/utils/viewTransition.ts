import { flushSync } from "react-dom";
import { calmMotion } from "@/utils/motion";

let token = 0;

/** Whether motion is wanted and the browser can animate between two states of the page. */
export function canTransition() {
  const doc = document as Document & { startViewTransition?: unknown };
  const calm = calmMotion();
  return typeof doc.startViewTransition === "function" && !calm;
}

/** Runs `update` as a view transition of the given kind (data-vt, data-vt-dir on <html>); plain without support. */
export function withTransition(
  kind: string,
  update: () => void,
  opts: { dir?: "next" | "prev"; before?: () => void; applied?: () => void; after?: () => void } = {},
) {
  if (!canTransition()) return update();
  const html = document.documentElement;
  const mine = ++token;
  html.dataset.vt = kind;
  if (opts.dir) html.dataset.vtDir = opts.dir;
  else delete html.dataset.vtDir;
  opts.before?.();
  const doc = document as Document & {
    startViewTransition: (cb: () => void) => { finished: Promise<void>; ready: Promise<void>; updateCallbackDone: Promise<void>; skipTransition?: () => void };
  };
  // If the browser's next frame doesn't come soon (an unpainted window), update now without animation.
  let ran = false;
  const run = () => {
    if (ran) return;
    ran = true;
    flushSync(update);
    // The new page is in place and not yet pictured: the moment to compare it with the old one.
    opts.applied?.();
  };
  const t = doc.startViewTransition(run);
  // A skipped transition rejects these; that's expected, not an error.
  t.ready.catch(() => {});
  t.updateCallbackDone.catch(() => {});
  window.setTimeout(() => {
    if (ran) return;
    t.skipTransition?.();
    run();
  }, 350);
  t.finished
    .catch(() => {})
    .finally(() => {
      // A newer transition may have started meanwhile; it cleans up after itself.
      if (mine !== token) return;
      delete html.dataset.vt;
      delete html.dataset.vtDir;
      opts.after?.();
    });
}

/** An easing curve, cubic-bezier(x1, y1, x2, y2), as a function of time (0 to 1). */
export function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // The curve's time for this x, by halving: plenty precise for a few hundred milliseconds.
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 24; i++) {
      if (at(x1, x2, t) < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return at(y1, y2, t);
  };
}

/** The drawer curve (--ease-drawer). */
export const DRAWER: [number, number, number, number] = [0.32, 0.72, 0, 1];

/** How a move is applied; "offset" uses left and top so text keeps its resting smoothing on Windows. */
export type MoveProp = "transform" | "translate" | "offset";

/** Keyframes carrying something from `from` back to its place along `curve`, in whole screen pixels. */
export function pixelSteps(from: { x: number; y: number }, curve = DRAWER, prop: MoveProp = "transform"): Keyframe[] {
  const dot = 1 / (window.devicePixelRatio || 1);
  const snap = (v: number) => Math.round(v / dot) * dot || 0;
  const ease = bezier(...curve);
  const value = (x: number, y: number): Keyframe =>
    prop === "transform" ? { transform: `translate(${x}px, ${y}px)` } : prop === "translate" ? { translate: `${x}px ${y}px` } : { left: `${x}px`, top: `${y}px` };
  const frames: Keyframe[] = [];
  let last = "";
  const n = 120;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const left = 1 - ease(t);
    const x = snap(from.x * left);
    const y = snap(from.y * left);
    const key = `${x} ${y}`;
    if (key === last && i < n) continue;
    last = key;
    // Each position holds until the next one: no in-between values.
    frames.push({ offset: t, ...value(x, y), easing: "step-end" });
  }
  return frames;
}

/** Slides an element or a view transition picture (`pseudo`) in from an offset by whole screen pixels. */
export function slideIn(
  target: HTMLElement | Element,
  from: { x: number; y: number },
  opts: { duration: number; delay?: number; pseudo?: string; curve?: [number, number, number, number]; prop?: MoveProp },
) {
  if (!from.x && !from.y) return null;
  const prop = opts.prop ?? "transform";
  // left and top need a relatively placed element: made so for the move only.
  const el = target as HTMLElement;
  const place = prop === "offset" && !opts.pseudo && getComputedStyle(el).position === "static";
  if (place) el.style.position = "relative";
  const a = target.animate(pixelSteps(from, opts.curve, prop), {
    duration: opts.duration,
    delay: opts.delay ?? 0,
    fill: "backwards",
    pseudoElement: opts.pseudo,
  });
  if (place) {
    const done = () => el.style.removeProperty("position");
    a.finished.then(done, done);
  }
  return a;
}

