import { useEffect, useRef } from "react";
import { calmMotion } from "@/utils/motion";
import { PixelLight } from "@/components/PixelLight";

interface Props {
  /** Busy: the dust rises a little faster. */
  busy?: boolean;
  /** Raise the horizon by this many CSS px (it glides there along a smooth curve). */
  raise?: number;
  /** Light made of pixels rising from the horizon, 0 to 1 (it grows as games are found). */
  light?: number;
  /** Where the planet's edge crosses the middle, as a part of the height. */
  horizon?: number;
  /** A flatter planet: its radius times this. */
  flat?: number;
  /** A rush of the stars between pages: a new `n` starts one, `dir` 1 rushes up (forward) and -1 down. */
  warp?: { n: number; dir: 1 | -1 };
  /** Open with the planet rising smoothly into place while its night side and the stars fade in. */
  intro?: boolean;
}

const CELL = 3; // css px per pixel of the art
const MAX = 240; // particle cap
const TONES = ["#ffffff", "#bcd3ff", "#5d88ff"];
// Brightness steps: fine enough that a star fading in or out never visibly jumps.
const LEVELS = 32;

/** 8x8 Bayer matrix, the classic ordered dither, as thresholds between 0 and 1. */
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21].map((v) => (v + 0.5) / 64);
const bayer = (x: number, y: number) => BAYER[(y & 7) * 8 + (x & 7)];

// The planet holds still, since a turned canvas is resampled and blurs its pixels; the sparkles and stars move.

// The night side turns this many cells a second, crossfading between positions so it flows on the pixel grid.
const SURF_CELLS_PER_S = 3;

/** Smooth value noise on a lattice, 0 to 1. */
function vnoise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  // Integer hash of a lattice point, 0 to 1 (cheap: the night side is redrawn a few times a second).
  const h = (a: number, b: number) => {
    let n = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = h(xi, yi) + (h(xi + 1, yi) - h(xi, yi)) * u;
  const b = h(xi, yi + 1) + (h(xi + 1, yi + 1) - h(xi, yi + 1)) * u;
  return a + (b - a) * v;
}
const fbm = (x: number, y: number) => vnoise(x, y) * 0.57 + vnoise(x * 2.03 + 5.2, y * 2.03 + 1.3) * 0.29 + vnoise(x * 4.1 + 9.7, y * 4.1 + 3.1) * 0.14;

const reducedMotion = () => calmMotion();

/** The welcome stage: a black sky and a planet's rim of light, with dust and sparkles on a second canvas. */
export function Stage({ busy = false, raise: wanted = 0, light = 0, horizon = 0.88, flat = 1, warp, intro = false }: Props) {
  // It rests on whole screen pixels where the art is crisp; snapping all the way made slow moves hop.
  const px1 = window.devicePixelRatio || 1;
  const raise = Math.round(wanted * px1) / px1;
  const introRef = useRef(intro);
  const rimRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ busy, raise, horizon, flat, wake: () => {}, rush: (_dir: 1 | -1) => {} });
  live.current.raise = raise;
  live.current.busy = busy;
  live.current.horizon = horizon;
  live.current.flat = flat;

  useEffect(() => {
    live.current.wake();
  }, [raise]);
  useEffect(() => {
    if (warp?.n) live.current.rush(warp.dir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warp?.n]);

  useEffect(() => {
    const rim0 = rimRef.current;
    const fx0 = fxRef.current;
    const root0 = fx0?.parentElement as HTMLElement | null;
    const ctx0 = fx0?.getContext("2d");
    const rctx0 = rim0?.getContext("2d");
    if (!rim0 || !fx0 || !root0 || !ctx0 || !rctx0) return;
    const rim: HTMLCanvasElement = rim0;
    const H0 = () => root0!.clientHeight;
    const fx: HTMLCanvasElement = fx0;
    const root: HTMLElement = root0;
    const ctx: CanvasRenderingContext2D = ctx0;
    const rctx: CanvasRenderingContext2D = rctx0;
    const still = reducedMotion();

    let W = 0; // css px
    let H = 0;
    let dpr = 1;
    let rimY = (x: number) => H * 0.85 + 0 * x; // css y of the planet's edge at x
    let sparks: { x: number; y: number; p: number; s: number }[] = [];
    // The planet's centre (css px, window space) and how far the rim canvas reaches past each side.
    let pcx = 0;
    let pcy = 0;
    let pad = 0;
    let turned = 0;

    // ---- Particles, as flat arrays ----
    const px = new Float32Array(MAX);
    const py = new Float32Array(MAX);
    const vx = new Float32Array(MAX);
    const vy = new Float32Array(MAX);
    const al = new Float32Array(MAX); // shown strength
    const ph = new Float32Array(MAX);
    const sp = new Float32Array(MAX);
    const lift = new Float32Array(MAX); // how fast it rises as dust
    const tone = new Uint8Array(MAX);
    const big = new Uint8Array(MAX); // a few dust pixels are two cells wide
    let raf = 0;
    let last = performance.now();
    let running = false;
    let rimTimer = 0;
    let dust = 160;
    let shift = 0; // how far the horizon is moved down (negative: up), css px: the glide plus the opening
    let gShift = 0; // the glide's part of it
    // Opening: the horizon starts this far down (a part of the height) and rises slowly into place.
    const INTRO_DROP = 0.1;
    const INTRO_MS = 2800;
    const introAt = introRef.current && !still ? performance.now() + 80 : -1e9;
    const easeOutExpo = (x: number) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
    const introLeft = (nowMs: number) => (introAt < 0 ? 0 : 1 - easeOutExpo(Math.max(0, (nowMs - introAt) / INTRO_MS)));
    if (introAt > 0) shift = H0() * INTRO_DROP;
    // The planet's night side: dithered clouds, cached near the current position, the next built a little each frame.
    const surfs = new Map<number, HTMLCanvasElement>();
    const spare: HTMLCanvasElement[] = [];
    let surfTop = 0; // device px where the band starts
    let surfFresh = false; // laid out for the current size
    // A small extra turn when moving between pages: it eases from where it is to a few cells on.
    const SPIN_CELLS = 7;
    const SPIN_S = 1.5;
    const spin = { from: 0, to: 0, at: -9 };
    const spinAt = (t: number) => spin.from + (spin.to - spin.from) * easeInOut(Math.min(1, Math.max(0, (t - spin.at) / SPIN_S)));
    let lastPos = 0;
    let planet = { cx: 0, cy: 0, R: 1, top: 0 };
    // A different sky of clouds every time it opens.
    const seed = Math.floor(Math.random() * 500) + Math.random();
    // It glides between heights along a smooth curve: starts gently, settles gently.
    const SHIFT_MS = 1000;
    const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const glide = { from: 0, to: 0, at: -1e9 };

    // The rush between pages: stars speed up, streak at full speed, then ease back; `boost` is 0 to 1.
    const RUSH_IN = 0.32;
    const RUSH_HOLD = 0.18;
    const RUSH_OUT = 0.85;
    const RUSH_SPEED = 0.95; // window heights a second at full speed
    let rushAt = -9;
    let rushDir: 1 | -1 = 1;
    const smooth = (x: number) => x * x * (3 - 2 * x);
    const boostAt = (t: number) => {
      const e = t - rushAt;
      if (e < 0 || e > RUSH_IN + RUSH_HOLD + RUSH_OUT) return 0;
      if (e < RUSH_IN) return smooth(e / RUSH_IN);
      if (e < RUSH_IN + RUSH_HOLD) return 1;
      return 1 - smooth((e - RUSH_IN - RUSH_HOLD) / RUSH_OUT);
    };

    // Each star is drawn as up to four cells (see `put`), so four entries per particle.
    const buckets = Array.from({ length: TONES.length * LEVELS }, () => new Int32Array(MAX * 4));
    const counts = new Int32Array(TONES.length * LEVELS);

    const t0 = performance.now();
    const time = () => (performance.now() - t0) / 1000;

    const seedDust = (i: number, anywhere: boolean) => {
      const x = Math.random() * W;
      px[i] = x;
      py[i] = anywhere ? Math.random() * (rimY(x) + shift) : rimY(x) + shift - Math.random() * 30;
      vx[i] = 0;
      vy[i] = 0;
      al[i] = 0;
    };

    // ---- The rim: smooth light plus a halftone of pixels, drawn once per size ----
    const drawRim = () => {
      // Drawn taller than the window so the planet's sides keep their light when the horizon rises.
      const below = Math.round(H * 0.6);
      const R = Math.max(W * 1.35, H * 1.9) * live.current.flat; // css
      const cx = W / 2;
      const top = H * live.current.horizon; // the planet's edge at the centre
      const cy = top + R;
      pad = 0;
      pcx = cx;
      pcy = cy;
      planet = { cx, cy, R, top };
      surfFresh = false;
      rim.style.height = `${H + below}px`;
      rim.style.bottom = "auto";
      rim.style.width = `${W + pad * 2}px`;
      rim.style.left = `${-pad}px`;
      rim.style.transformOrigin = `${pad + cx}px ${cy}px`;
      const dw = Math.round((W + pad * 2) * dpr);
      const dh = Math.round((H + below) * dpr);
      // Very large screens compute the light at half size; it is soft, so it scales cleanly.
      const k = dw * dh > 2_600_000 ? 0.5 : 1;
      const lw = Math.max(1, Math.round(dw * k));
      const lh = Math.max(1, Math.round(dh * k));
      rim.width = dw;
      rim.height = dh;

      rimY = (x: number) => cy - Math.sqrt(Math.max(0, R * R - (x - cx) * (x - cx)));

      // Light at a point: sets `air` (the glow above the planet) and `edge` (its bright limb).
      let air = 0;
      let edge = 0;
      const a1 = 1 / (H * 0.038);
      const a2k = 1 / (H * 0.13);
      const e1 = 1 / (H * 0.004);
      const e2 = 1 / (H * 0.0025);
      const fw = 1 / (W * 0.4);
      const light = (x: number, y: number) => {
        const d = Math.hypot(x - cx, y - cy) - R; // > 0 above the planet
        const q = (x - cx) * fw;
        const f = Math.exp(-q * q); // the light sits behind the middle
        if (d >= 0) {
          const e = d * e1;
          air = (0.95 * Math.exp(-d * a1) + 0.4 * Math.exp(-d * a2k)) * (0.18 + 0.82 * f);
          edge = Math.exp(-e * e) * (0.1 + 0.9 * f);
        } else {
          // Inside the planet: only a thin lit limb that falls away into black.
          const e = d * e2;
          air = 0.22 * Math.exp(d * a1 * 3.75) * f;
          edge = Math.exp(-e * e) * (0.1 + 0.9 * f);
        }
      };

      const off = document.createElement("canvas");
      off.width = lw;
      off.height = lh;
      const oc = off.getContext("2d")!;
      const img = oc.createImageData(lw, lh);
      const d = img.data;
      const from = Math.max(0, Math.floor((top - H * 0.62) * dpr * k));
      const s = 1 / (dpr * k);
      for (let y = from; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          light(x * s - pad, y * s);
          if (air < 0.002 && edge < 0.002) continue;
          // Mostly white and grey light with a little blue; the edge itself is drawn as pixels below.
          const a2 = air * air;
          const glow = edge * 0.32;
          let r = 34 * air + 150 * a2 + 250 * glow;
          let g = 46 * air + 160 * a2 + 252 * glow;
          let b = 92 * air + 168 * a2 + 255 * glow;
          // Triangular noise of about one step keeps the light from banding, fading out with the light.
          const n = (Math.random() - Math.random()) * 1.6 * Math.min(1, (air + edge) * 30);
          r += n;
          g += n;
          b += n;
          const o = (y * lw + x) * 4;
          d[o] = r;
          d[o + 1] = g;
          d[o + 2] = b;
          d[o + 3] = 255;
        }
      }
      oc.putImageData(img, 0, 0);
      rctx.clearRect(0, 0, dw, dh);
      rctx.imageSmoothingEnabled = true;
      rctx.imageSmoothingQuality = "high";
      rctx.drawImage(off, 0, 0, dw, dh);

      // Halftone over the light: square pixels, denser where the light is stronger.
      const c = Math.max(1, Math.round(CELL * dpr));
      const cols = Math.ceil(dw / c);
      const rows = Math.ceil(dh / c);
      const r0 = Math.max(0, Math.floor((top - H * 0.5) * dpr / c));
      const paths = [new Path2D(), new Path2D(), new Path2D()];
      // The planet's edge: whole square pixels on the halftone grid, in three strengths.
      const limb = [new Path2D(), new Path2D(), new Path2D()];
      sparks = [];
      for (let gy = r0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const x = ((gx + 0.5) * c) / dpr - pad;
          const y = ((gy + 0.5) * c) / dpr;
          light(x, y);
          if (edge > 0.22) {
            limb[edge > 0.62 ? 0 : edge > 0.4 ? 1 : 2].rect(gx * c, gy * c, c, c);
            if (Math.random() < 0.08) sparks.push({ x: gx * c - pad * dpr, y: gy * c, p: Math.random() * 40, s: 0.5 + Math.random() * 1.6 });
            continue;
          }
          const v = Math.min(1, air * 0.95 + edge * 0.6);
          const t = bayer(gx, gy);
          if (v * 0.9 > t + 0.13) {
            const tn = v > 0.62 ? 0 : v > 0.3 ? 1 : 2;
            paths[tn].rect(gx * c, gy * c, c, c);
            if (v > 0.22 && Math.random() < 0.06) sparks.push({ x: gx * c - pad * dpr, y: gy * c, p: Math.random() * 40, s: 0.5 + Math.random() * 1.6 });
          }
        }
      }
      const alphas = [0.55, 0.42, 0.34];
      paths.forEach((p, i) => {
        rctx.globalAlpha = alphas[i];
        rctx.fillStyle = TONES[i];
        rctx.fill(p);
      });
      rctx.fillStyle = "#fff";
      [0.95, 0.62, 0.32].forEach((a, i) => {
        rctx.globalAlpha = a;
        rctx.fill(limb[i]);
      });
      rctx.globalAlpha = 1;
      if (sparks.length > 320) sparks = sparks.sort(() => Math.random() - 0.5).slice(0, 320);
    };

    // ---- The night side: cloud bands under the planet's edge ----
    let cells = {
      n: 0,
      c: 0,
      cols: 0,
      rows: 0,
      gx: new Int16Array(0),
      gy: new Int16Array(0),
      x: new Float32Array(0), // css x of the cell's centre, minus the planet's centre
      v: new Float32Array(0),
      us: new Float32Array(0),
      lit: new Float32Array(0),
      thr: new Float32Array(0),
    };
    const layOutCells = (c: number) => {
      const { cx, cy, R, top } = planet;
      cells.n = 0;
      cells.c = c;
      if (!W || !H || R <= 1) return;
      // How far below the edge the clouds reach, fading into the dark long before the band ends.
      const depth = H * 0.55;
      const unit = H * 0.2; // the scale cloud sizes are set in
      const fw = 1 / (W * 0.42);
      // The edge curves down at the sides, so the band reaches further there and the clouds follow the curve.
      const edgeAt = (x: number) => cy - Math.sqrt(Math.max(0, R * R - (x - cx) * (x - cx)));
      const sag = Math.max(edgeAt(0), edgeAt(W)) - top;
      const rows = Math.ceil(((sag + depth) * dpr) / c) + 2;
      const cols = Math.ceil((W * dpr) / c) + 1;
      // Rows on the shared grid: the band starts on a whole cell.
      const r0 = Math.floor((top * dpr) / c);
      surfTop = r0 * c;
      const cap = rows * cols;
      const gxs = new Int16Array(cap);
      const gys = new Int16Array(cap);
      const xs = new Float32Array(cap);
      const vs = new Float32Array(cap);
      const uss = new Float32Array(cap);
      const lits = new Float32Array(cap);
      const thrs = new Float32Array(cap);
      let n = 0;
      for (let gy = 0; gy < rows; gy++) {
        const y = ((r0 + gy + 0.5) * c) / dpr;
        for (let gx = 0; gx < cols; gx++) {
          const x = ((gx + 0.5) * c) / dpr;
          const d = R - Math.hypot(x - cx, y - cy); // depth inside the planet
          if (d < H * 0.007 || d > depth) continue;
          const k = d / depth; // 0 at the edge, 1 at the end of the band
          const kk = d / unit;
          const q = (x - cx) * fw;
          // Light from the edge, strongest behind the middle and faded out before the band ends.
          const end = k < 0.7 ? 1 : 1 - smooth((k - 0.7) / 0.3);
          const lit = Math.exp(-kk * 1.1) * (0.3 + 0.7 * Math.exp(-q * q)) * end;
          if (lit < 0.01) continue;
          gxs[n] = gx;
          gys[n] = gy;
          xs[n] = -cx;
          // Seen from just above, the surface is squashed towards the edge: bands thin there and broaden further in.
          vs[n] = Math.sqrt(kk) * 5.2;
          uss[n] = (2.6 / W) * Math.max(0.55, 1.4 - 0.5 * kk);
          lits[n] = lit;
          thrs[n] = bayer(gx, r0 + gy) + 0.04;
          n++;
        }
      }
      cells = { n, c, cols, rows, gx: gxs, gy: gys, x: xs, v: vs, us: uss, lit: lits, thr: thrs };
    };

    // Draws the clouds at one position of the turning into `surf`, cells [from, to) at a time.
    type SurfJob = { step: number; surf: HTMLCanvasElement; at: number; paths: Path2D[] };
    let job: SurfJob | null = null;
    const startSurface = (step: number, surf: HTMLCanvasElement): SurfJob => ({ step, surf, at: 0, paths: [new Path2D(), new Path2D(), new Path2D()] });
    const workSurface = (j: SurfJob, budget: number) => {
      const c = cells.c;
      const to = Math.min(cells.n, j.at + budget);
      const { gx: gxs, gy: gys, x: xs, v: vs, us: uss, lit: lits, thr: thrs } = cells;
      for (let m = j.at; m < to; m++) {
        const gx = gxs[m];
        const v = vs[m];
        // The planet turns: features slide along lines of equal depth.
        const u = (((gx - j.step) * c) / dpr + xs[m]) * uss[m];
        // Warped into swirls and ragged patches, with a cover that comes and goes.
        const wu = u * 3.2 + (vnoise(u * 1.3 + seed, v * 0.5) - 0.5) * 1.8;
        const wv = v + (vnoise(u * 1.1 + seed * 0.7, v * 0.6 + 3) - 0.5) * 1.6;
        const n = fbm(wu + seed, wv) * 0.7 + fbm(u * 9 + seed, v * 2.4 + 7) * 0.3;
        const cover = vnoise(u * 0.8 + seed * 1.3, v * 0.3 + 11);
        const cloud = Math.max(0, Math.min(1, (n - (0.34 + 0.22 * cover)) / 0.2));
        const val = cloud * lits[m];
        if (val * 1.1 <= thrs[m]) continue;
        j.paths[val > 0.55 ? 0 : val > 0.28 ? 1 : 2].rect(gx * c, gys[m] * c, c, c);
      }
      j.at = to;
      if (to < cells.n) return false;
      const surf = j.surf;
      const sctx = surf.getContext("2d")!;
      if (surf.width !== cells.cols * c || surf.height !== cells.rows * c) {
        surf.width = cells.cols * c;
        surf.height = cells.rows * c;
      } else sctx.clearRect(0, 0, surf.width, surf.height);
      const alphas = [0.5, 0.36, 0.26];
      j.paths.forEach((p, i) => {
        sctx.globalAlpha = alphas[i];
        sctx.fillStyle = TONES[i === 0 ? 1 : 2];
        sctx.fill(p);
      });
      sctx.globalAlpha = 1;
      return true;
    };
    const drawSurfaceNow = (step: number, surf: HTMLCanvasElement) => void workSurface(startSurface(step, surf), Infinity);

    const size = () => {
      W = root.clientWidth;
      H = root.clientHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      fx.width = Math.round(W * dpr);
      fx.height = Math.round(H * dpr);
      // The rim is the costly part: draw it once the window has stopped changing size.
      if (!rimTimer) drawRim();
      clearTimeout(rimTimer);
      rimTimer = window.setTimeout(() => {
        rimTimer = 0;
        drawRim();
      }, 140);
      dust = Math.round(Math.min(MAX, Math.max(100, (W * H) / 8000)));
      wake();
    };

    // ---- Seed ----
    W = root.clientWidth;
    H = root.clientHeight;
    for (let i = 0; i < MAX; i++) {
      ph[i] = Math.random() * Math.PI * 2;
      sp[i] = 0.6 + Math.random() * 1.8;
      lift[i] = 0.4 + Math.random() * 0.9;
      tone[i] = Math.random() < 0.82 ? 0 : Math.random() < 0.6 ? 1 : 2;
      big[i] = Math.random() < 0.04 ? 1 : 0;
    }
    size();
    // Opening: the planet starts lower, from the very first frame.
    if (shift) rim.style.translate = `0 ${shift}px`;
    for (let i = 0; i < MAX; i++) seedDust(i, true);

    // ---- Frame ----
    function frame(nowMs: number) {
      raf = 0;
      const dt = Math.min((nowMs - last) / 1000, 1 / 30);
      last = nowMs;
      const t = time();
      const busyK = live.current.busy ? 1.9 : 1;
      const boost = still ? 0 : boostAt(t);
      const rushV = -rushDir * boost * RUSH_SPEED * H; // px a second, added to every star
      const streak = Math.abs(rushV) * 0.05; // the blur: how far it travels in 50 ms
      // Sideways with the world's turn, the same way its clouds go.
      const sweepV = rushDir * boost * W * 0.07;

      counts.fill(0);
      const cell = Math.max(1, Math.round(CELL * dpr));
      const add = (tn: number, a: number, code: number) => {
        if (a <= 0.02) return;
        const lv = Math.min(LEVELS - 1, Math.floor(a * LEVELS));
        const b = tn * LEVELS + lv;
        buckets[b][counts[b]++] = code;
      };
      // A star shares its light between the cells it straddles; entry codes: particle * 4 + right + below * 2.
      const put = (tn: number, a: number, i: number) => {
        if (a <= 0.02) return;
        // Measured from the cell's centre, so a star exactly on a cell lights only that cell.
        const gx = (px[i] * dpr) / cell - 0.5;
        const gy = (py[i] * dpr - shift * dpr) / cell - 0.5;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        add(tn, a * (1 - fx) * (1 - fy), i * 4);
        add(tn, a * fx * (1 - fy), i * 4 + 1);
        add(tn, a * (1 - fx) * fy, i * 4 + 2);
        add(tn, a * fx * fy, i * 4 + 3);
      };

      const dustFrom = MAX - dust;
      const goalShift = -live.current.raise;
      if (goalShift !== glide.to) Object.assign(glide, { from: gShift, to: goalShift, at: nowMs });
      gShift = still ? glide.to : glide.from + (glide.to - glide.from) * easeInOut(Math.min(1, (nowMs - glide.at) / SHIFT_MS));
      const left = introLeft(nowMs);
      const introPx = left * H * INTRO_DROP;
      if (introAt > 0 && (left > 0 || root.style.getPropertyValue("--ob-intro") !== "0px")) {
        // The light over the horizon rides up with it (it is drawn by its own canvas).
        root.style.setProperty("--ob-intro", `${introPx}px`);
      }
      const nextShift = gShift + introPx;
      if (nextShift !== shift) {
        shift = nextShift;
        rim.style.translate = `0 ${shift}px`;
      }
      for (let i = 0; i < MAX; i++) {
        // Dust: rises slowly off the horizon and sways. Ones past the count for this size fade away.
        const isDust = i >= dustFrom;
        if (!isDust && al[i] < 0.01) continue;
        // Stars barely drift, rising very slowly so the planet reads as what turns.
        const goalVy = -(1.4 + 3.2 * lift[i]) * busyK;
        const goalVx = Math.sin(t * 0.21 * sp[i] + ph[i]) * 1.2;
        if (!still) {
          const e = Math.min(1, dt * 0.9);
          vx[i] += (goalVx - vx[i]) * e;
          vy[i] += (goalVy - vy[i]) * e;
          px[i] += (vx[i] + sweepV) * dt;
          py[i] += (vy[i] + rushV) * dt;
        }
        // Stars only live in the sky: one below the horizon starts again from it, fading in.
        const under = py[i] > rimY(px[i]) + shift - 2;
        if (isDust && (py[i] < -8 || px[i] < -8 || px[i] > W + 8 || under)) {
          if (boost > 0.05) {
            // Mid rush: a star that leaves comes back in on the far side, so the sky stays full.
            px[i] = Math.random() * W;
            py[i] = rushDir > 0 ? rimY(px[i]) + shift - Math.random() * H * 0.25 : Math.random() * H * 0.25;
            vx[i] = 0;
            vy[i] = 0;
            al[i] = 0;
          } else seedDust(i, false);
        }
        const h = Math.max(0, Math.min(1, py[i] / (H * 0.9)));
        const goal = isDust ? (0.12 + 0.6 * h ** 1.6) * (0.55 + 0.45 * lift[i]) : 0;
        al[i] = still ? goal : al[i] + (goal - al[i]) * Math.min(1, dt * (isDust ? 1.6 : 2.2));
        const tw = still ? 1 : 0.7 + 0.3 * Math.sin(t * sp[i] + ph[i]);
        put(tone[i], al[i] * tw, i);
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, fx.width, fx.height);
      const c = Math.max(1, Math.round(CELL * dpr));
      // Every square sits on one grid with the planet's own pixels (which move with the horizon).
      const gy0 = shift * dpr;
      // The cell a star's light starts in (it may spill into the next one right and below).
      const cellX = (x: number) => Math.floor((x * dpr) / c - 0.5) * c;
      const cellY = (y: number) => Math.floor((y * dpr - gy0) / c - 0.5) * c + gy0;

      // The night side turns and fades in with the opening; page moves turn it further.
      const pos = still ? 0 : t * SURF_CELLS_PER_S + spinAt(t);
      const step = Math.floor(pos);
      const part = pos - step;
      const ahead = pos >= lastPos ? 1 : -1;
      lastPos = pos;
      if (!surfFresh || cells.c !== c) {
        layOutCells(c);
        for (const cv of surfs.values()) spare.push(cv);
        surfs.clear();
        job = null;
        surfFresh = true;
      }
      // The picture at position `n`: from the cache, finished if being built, or drawn now.
      const surfFor = (n: number) => {
        let cv = surfs.get(n);
        if (cv) return cv;
        if (job && job.step === n) {
          workSurface(job, Infinity);
          cv = job.surf;
          job = null;
        } else {
          cv = spare.pop() ?? document.createElement("canvas");
          drawSurfaceNow(n, cv);
        }
        surfs.set(n, cv);
        return cv;
      };
      const surfA = surfFor(step);
      const surfB = surfFor(step + 1);
      // Positions out of reach go back to be reused.
      for (const [n, cv] of surfs) {
        if (n < step - 1 || n > step + 3) {
          surfs.delete(n);
          spare.push(cv);
        }
      }
      // Build the next position it is turning towards, a slice each frame.
      if (!still) {
        const next = ahead > 0 ? step + 2 : step - 1;
        if (!surfs.has(next) && (!job || job.step !== next)) {
          if (job) spare.push(job.surf); // it turned the other way: that one isn't needed now
          job = startSurface(next, spare.pop() ?? document.createElement("canvas"));
        }
        // Quicker while it turns faster (a page change), so it stays ahead.
        const spinning = t - spin.at < SPIN_S;
        if (job && job.at < cells.n) workSurface(job, Math.ceil(cells.n / (spinning ? 2 : 4)));
        if (job && job.at >= cells.n) {
          surfs.set(job.step, job.surf);
          job = null;
        }
      }
      const surfIn = introAt < 0 ? 1 : smooth(Math.min(1, Math.max(0, (nowMs - introAt - 500) / 2200)));
      if (surfA.width && surfIn > 0) {
        ctx.globalAlpha = surfIn * (1 - part);
        ctx.drawImage(surfA, 0, surfTop + gy0);
        // Added, so a cell lit in both stays exactly as bright through the crossfade.
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = surfIn * part;
        ctx.drawImage(surfB, 0, surfTop + gy0);
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = 1;
      }
      // Sparkles on the rim: each flares now and then, turning with the planet.
      if (!still) {
        ctx.fillStyle = "#fff";
        const a = (turned * Math.PI) / 180;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const ox = pcx * dpr;
        const oy = pcy * dpr;
        for (const s of sparks) {
          const f = Math.sin(t * s.s + s.p);
          if (f < 0.7) continue;
          ctx.globalAlpha = ((f - 0.7) / 0.3) ** 2 * 0.9;
          const dx = s.x - ox;
          const dy = s.y - oy;
          ctx.fillRect(ox + dx * cos - dy * sin, oy + dx * sin + dy * cos + shift * dpr, c, c);
        }
      }

      for (let tn = 0; tn < TONES.length; tn++) {
        ctx.fillStyle = TONES[tn];
        for (let lv = 0; lv < LEVELS; lv++) {
          const b = tn * LEVELS + lv;
          const n = counts[b];
          if (!n) continue;
          ctx.globalAlpha = (lv + 0.5) / LEVELS;
          ctx.beginPath();
          const list = buckets[b];
          for (let j = 0; j < n; j++) {
            const code = list[j];
            const i = code >> 2;
            const s = big[i] ? c * 2 : c;
            // On the planet's grid, like a pixel of it, in one of the cells it straddles.
            ctx.rect(cellX(px[i]) + (code & 1) * c, cellY(py[i]) + ((code >> 1) & 1) * c, s, s);
          }
          ctx.fill();
          // Rushing: each dust star trails a fainter streak behind it, its motion blur.
          if (streak > 1) {
            ctx.globalAlpha = ((lv + 0.5) / LEVELS) * 0.38;
            ctx.beginPath();
            const len = streak * dpr;
            for (let j = 0; j < n; j++) {
              const code = list[j];
              const i = code >> 2;
              if (code & 3) continue;
              const s = big[i] ? c * 2 : c;
              const y = cellY(py[i]);
              ctx.rect(cellX(px[i]), rushDir > 0 ? y + s : y - len, s, len);
            }
            ctx.fill();
          }
        }
      }

      // Glints: now and then one of the bigger stars flashes a cross of pixels, as in pixel art skies.
      if (!still && boost < 0.05) {
        ctx.fillStyle = "#fff";
        for (let i = MAX - dust; i < MAX; i++) {
          if (!big[i] || al[i] < 0.15) continue;
          const g = Math.sin(t * sp[i] * 0.45 + ph[i] * 3);
          if (g < 0.9) continue;
          const a = ((g - 0.9) / 0.1) ** 2 * al[i] * 0.7;
          const x = cellX(px[i]);
          const y = cellY(py[i]);
          ctx.globalAlpha = a;
          ctx.fillRect(x - c, y + c / 2 - c / 2, c, c);
          ctx.fillRect(x + c * 2, y, c, c);
          ctx.fillRect(x + c / 2 - c / 2, y - c, c, c);
          ctx.fillRect(x, y + c * 2, c, c);
          ctx.globalAlpha = a * 0.5;
          ctx.fillRect(x - c * 2, y, c, c);
          ctx.fillRect(x + c * 3, y, c, c);
          ctx.fillRect(x, y - c * 2, c, c);
          ctx.fillRect(x, y + c * 3, c, c);
        }
        ctx.globalAlpha = 1;
      }

      // With reduced motion the picture is drawn once and only again when something changes.
      if (still) {
        running = false;
        return;
      }
      if (!document.hidden) raf = requestAnimationFrame(frame);
      else running = false;
    };

    function wake() {
      if (running || document.hidden) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    live.current.wake = wake;
    live.current.rush = (dir: 1 | -1) => {
      if (still) return;
      rushDir = dir;
      rushAt = time();
      // The world turns a little with it: the clouds a few cells on, the stars sweeping across.
      const now = time();
      spin.from = spinAt(now);
      spin.to = spin.from + dir * SPIN_CELLS;
      spin.at = now;
      wake();
    };

    const onVis = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        running = false;
      } else wake();
    };

    const ro = new ResizeObserver(() => {
      if (root.clientWidth !== W || root.clientHeight !== H) size();
    });
    ro.observe(root);
    document.addEventListener("visibilitychange", onVis);
    wake();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(rimTimer);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      live.current.wake = () => {};
      live.current.rush = () => {};
    };
  }, []);

  return (
    <>
      <canvas ref={rimRef} className="ob-stage__rim" data-busy={busy || undefined} aria-hidden="true" />
      <PixelLight level={light} top={horizon} flat={flat} lower={-raise / Math.max(1, window.innerHeight)} className="ob-stage__light" />
      <canvas ref={fxRef} className="ob-stage__fx" aria-hidden="true" />
    </>
  );
}
