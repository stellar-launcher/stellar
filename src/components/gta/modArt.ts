// Art for mods that have none: a small canvas picture painted from the mod's name, always the same for a name.

/** One colour family: the dark field, the main colour, a gentle neighbour of it and the bright core. */
type Palette = [deep: string, mid: string, accent: string, light: string];

export const PALETTES: Palette[] = [
  ["#03061a", "#2141e8", "#6a3df0", "#9cc0ff"], // ultramarine
  ["#020f16", "#0b7d9c", "#1f9e86", "#8ff0ff"], // deep sea
  ["#0a0618", "#5a2fd6", "#a23cc4", "#cdb8ff"], // violet
  ["#05081c", "#3a4fd0", "#b07ab8", "#d9c4f0"], // dusk sky
  ["#130705", "#c2461b", "#d98a2a", "#ffc19a"], // ember
  ["#140611", "#b52d73", "#d9576e", "#ffbada"], // rose
  ["#03110a", "#1d8a58", "#2a9c8c", "#aef2cd"], // moss
  ["#06090e", "#3d6488", "#5a6fa8", "#dcecff"], // steel
  ["#120c03", "#b8861b", "#c9621e", "#ffe2a3"], // gold
  ["#040b12", "#3f86bd", "#6aa9c9", "#e8f6ff"], // ice
];

export const seedOf = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function paletteOf(name: string): Palette {
  return PALETTES[seedOf(name) % PALETTES.length];
}

// ------------------------------------------------------------------ noise

/** A small fast random number generator, so the same seed always paints the same picture. */
function rng(seed: number) {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function makeNoise(seed: number) {
  const rand = rng(seed);
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const val = new Float32Array(256).map(() => rand());
  const fade = (t: number) => t * t * (3 - 2 * t);
  // Value noise: smooth, without the grid look at the sizes used here.
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const a = val[perm[(xi & 255) + perm[yi & 255]]];
    const b = val[perm[((xi + 1) & 255) + perm[yi & 255]]];
    const c = val[perm[(xi & 255) + perm[(yi + 1) & 255]]];
    const d = val[perm[((xi + 1) & 255) + perm[(yi + 1) & 255]]];
    const u = fade(xf);
    const v = fade(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  // Several layers of it, each finer and fainter, turned a little so they don't line up.
  const fbm = (x: number, y: number, oct = 4) => {
    let sum = 0;
    let amp = 0.5;
    for (let i = 0; i < oct; i++) {
      sum += amp * noise(x, y);
      const nx = 1.6 * x + 1.2 * y;
      y = -1.2 * x + 1.6 * y;
      x = nx;
      amp *= 0.5;
    }
    return sum / (1 - Math.pow(0.5, oct));
  };
  return { fbm, rand };
}

// ------------------------------------------------------------------ colour

const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)].map((v) => Math.pow(v / 255, 2.2));
const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** A colour along the family: 0 the dark field, then the main colour, its neighbour, the bright core. */
function ramp(pal: number[][]) {
  const stops = [0, 0.45, 0.75, 1];
  return (t: number, tint = 0) => {
    t = clamp(t);
    let i = 0;
    while (i < 2 && t > stops[i + 1]) i++;
    const k = smooth(0, 1, (t - stops[i]) / (stops[i + 1] - stops[i]));
    const a = pal[i];
    const b = pal[i + 1];
    let c = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    // A touch of the neighbouring colour where the shape asks for it.
    if (tint > 0) c = c.map((v, j) => v + (pal[2][j] - v) * tint * 0.6);
    return c;
  };
}

// ------------------------------------------------------------------ the styles

type Shade = (x: number, y: number) => [t: number, tint: number];

/** Silk: two or three ribbons of light bending across, each with a bright edge along its top. */
function silk(n: ReturnType<typeof makeNoise>): Shade {
  const r = n.rand;
  const count = 2 + Math.floor(r() * 2);
  const ribbons = Array.from({ length: count }, (_, i) => ({
    c: 0.3 + r() * 0.4 + i * 0.12,
    a1: 0.12 + r() * 0.16,
    f1: 1.2 + r() * 1.6,
    p1: r() * 6.28,
    a2: 0.04 + r() * 0.06,
    f2: 3 + r() * 3,
    p2: r() * 6.28,
    w: (i === 0 ? 0.07 : 0.03) + r() * 0.07,
    k: i ? 0.35 + r() * 0.25 : 1,
  }));
  const tilt = (r() - 0.5) * 0.5;
  return (x, y) => {
    let t = 0;
    let tint = 0;
    const warp = (n.fbm(x * 1.5, y * 1.5, 3) - 0.5) * 0.18;
    for (const b of ribbons) {
      const y0 = b.c + tilt * (x - 1) + b.a1 * Math.sin(b.f1 * x + b.p1) + b.a2 * Math.sin(b.f2 * x + b.p2) + warp;
      const d = y - y0;
      const body = Math.exp(-((d / b.w) ** 2)) * 0.55;
      const edge = Math.exp(-(((d + b.w * 0.55) / (b.w * 0.22)) ** 2));
      // The silk's own sheen: brighter where it turns towards the light.
      const sheen = 0.6 + 0.4 * Math.sin(b.f1 * x + b.p1 + 1.2);
      t = Math.max(t, (body * 0.8 + edge * 0.9) * sheen * b.k);
      tint = Math.max(tint, edge * b.k);
    }
    return [t, tint];
  };
}

/** Crest: a smooth wave rising across, lit along its edge, the light fading down into it. */
function crest(n: ReturnType<typeof makeNoise>): Shade {
  const r = n.rand;
  const c = 0.5 + r() * 0.15;
  const a = 0.18 + r() * 0.1;
  const f = 1.4 + r() * 1.2;
  const ph = r() * 6.28;
  const a2 = 0.04 + r() * 0.04;
  const ph2 = r() * 6.28;
  return (x, y) => {
    const y0 = c - a * Math.sin(f * x + ph) - a2 * Math.sin(2.7 * x + ph2);
    const d = y - y0;
    const rim = Math.exp(-((d / 0.028) ** 2));
    const glow = Math.exp(-Math.abs(d) / 0.09) * 0.5;
    const body = d > 0 ? 0.55 * Math.exp(-d / 0.35) : 0;
    const turn = 0.5 + 0.5 * Math.sin(x * 2.2 + ph);
    return [clamp(rim + glow * 0.9 + body * (0.6 + 0.4 * turn)), rim * turn];
  };
}

// Silk a little more often than the lit wave.
const STYLES = [silk, crest, silk, crest, silk];

// ------------------------------------------------------------------ painting

const W = 160;
const H = 90;
/** How much larger the finished picture is: drawn up smoothly, so its lines have no steps. */
const UP = 4;
const CPU: CanvasRenderingContext2DSettings = { willReadFrequently: true };
const made = new Map<string, string>();

function paint(name: string): Promise<string | null> {
  const seed = seedOf(name);
  const n = makeNoise(seed);
  const pal = paletteOf(name).map(hex);
  const colour = ramp(pal);
  const shade = STYLES[(seed >>> 4) % STYLES.length](n);
  // Some pictures are mirrored, so the same style doesn't always lean the same way.
  const flip = (seed >>> 9) & 1;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  // Kept off the graphics card: reading a picture back from it stops the page for 200ms.
  const ctx = canvas.getContext("2d", CPU)!;
  const img = ctx.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const u = ((flip ? W - 1 - i : i) / (W - 1)) * 2;
      const v = j / (H - 1);
      const [t, tint] = shade(u, v);
      // Darker towards the edges, so it sits in the card.
      const vig = 1 - 0.35 * ((u - 1) ** 2 * 0.6 + (v - 0.5) ** 2 * 1.2);
      const c = colour(t * vig, tint);
      const k = (j * W + i) * 4;
      img.data[k] = Math.round(Math.pow(clamp(c[0]), 1 / 2.2) * 255);
      img.data[k + 1] = Math.round(Math.pow(clamp(c[1]), 1 / 2.2) * 255);
      img.data[k + 2] = Math.round(Math.pow(clamp(c[2]), 1 / 2.2) * 255);
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const big = document.createElement("canvas");
  big.width = W * UP;
  big.height = H * UP;
  const up = big.getContext("2d", CPU)!;
  up.imageSmoothingQuality = "high";
  up.drawImage(canvas, 0, 0, big.width, big.height);
  // Encoded off the main thread; a data URL because the app's CSP doesn't allow blob pictures.
  return new Promise((done) =>
    big.toBlob(
      (b) => {
        if (!b) return done(null);
        const read = new FileReader();
        read.onload = () => done(read.result as string);
        read.onerror = () => done(null);
        read.readAsDataURL(b);
      },
      "image/jpeg",
      0.92,
    ),
  );
}

/** The picture for a mod, once it's painted; null until then. */
export function artFor(name: string): string | null {
  return made.get(name) ?? null;
}

type Job = { name: string; done: (url: string) => void; gone?: boolean };
const queue: Job[] = [];
let busy = false;
// Paint between frames rather than in idle time, which may not come while the market scrolls.
const channel = new MessageChannel();
channel.port1.onmessage = () => {
  const start = performance.now();
  while (queue.length && performance.now() - start < 3) {
    const job = queue.shift()!;
    const ready = made.get(job.name);
    if (ready) job.done(ready);
    else
      void paint(job.name).then((url) => {
        if (!url) return;
        made.set(job.name, url);
        if (!job.gone) job.done(url);
      });
  }
  if (queue.length) channel.port2.postMessage(0);
  else busy = false;
};
function work() {
  busy = true;
  channel.port2.postMessage(0);
}

/** Asks for a mod's picture; `done` gets it when it's painted (at once if it already is). */
export function requestArt(name: string, done: (url: string) => void): () => void {
  const have = made.get(name);
  if (have) {
    done(have);
    return () => {};
  }
  const job: Job = { name, done };
  queue.push(job);
  if (!busy) work();
  return () => {
    job.gone = true;
    const i = queue.indexOf(job);
    if (i >= 0) queue.splice(i, 1);
  };
}
