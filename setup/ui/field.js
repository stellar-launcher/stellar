// The stage behind Stellar Setup on one canvas: planet rim, night-side cloud bands, install halftone light and stars.
(function () {
  "use strict";

  const TAU = Math.PI * 2;

  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOutC = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  function hash(i, j) {
    let h = (i * 374761393 + j * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const smooth = (x) => x * x * (3 - 2 * x);
  function vnoise(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const u = smooth(x - xi);
    const v = smooth(y - yi);
    const a = hash(xi, yi) + (hash(xi + 1, yi) - hash(xi, yi)) * u;
    const b = hash(xi, yi + 1) + (hash(xi + 1, yi + 1) - hash(xi, yi + 1)) * u;
    return a + (b - a) * v;
  }
  const fbm = (x, y) => vnoise(x, y) * 0.57 + vnoise(x * 2.03 + 5.2, y * 2.03 + 1.3) * 0.29 + vnoise(x * 4.1 + 9.7, y * 4.1 + 3.1) * 0.14;

  // A value that glides to each new target and turns smoothly if redirected on the way.
  function createGlide(value) {
    let from = value, to = value, speed = 0, start = -1e9, ms = 1;
    const part = (now) => clamp01((now - start) / ms);
    const at = (now) => {
      const u = part(now);
      if (u >= 1) return to;
      const d = to - from;
      const v = speed * ms;
      return from + u * (v + u * u * (10 * d - 6 * v + u * (-15 * d + 8 * v + u * (6 * d - 3 * v))));
    };
    const speedAt = (now) => {
      const u = part(now);
      if (u >= 1) return 0;
      const d = to - from;
      const v = speed * ms;
      return (v + u * u * (30 * d - 18 * v + u * (-60 * d + 32 * v + u * (30 * d - 15 * v)))) / ms;
    };
    return {
      at,
      moving: (now) => now - start < ms,
      go(target, now, length) {
        const p = at(now);
        speed = speedAt(now);
        from = p;
        to = target;
        start = now;
        ms = length;
      },
      jump(target) {
        from = to = target;
        speed = 0;
        start = -1e9;
      },
    };
  }

  function createField(canvas, opts) {
    const reduced = !!opts.reduced;
    const ctx = canvas.getContext("2d");
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    // Planet: as on the welcome screen, a little flatter and higher so the progress has clear black below.
    const CX = W / 2;
    const RIM = Math.round(H * 0.76); // rim height at the centre
    const R = Math.max(W * 1.35, H * 1.9) * 1.9;
    const CY = RIM + R;
    const rimY = (x) => CY - Math.sqrt(Math.max(0, R * R - (x - CX) * (x - CX)));

    // The rim, drawn once: dithered glow and limb under a halftone of square pixels, with flaring sparkles.
    const TONES = ["#ffffff", "#bcd3ff", "#5d88ff"];
    const CELLW = 3;
    const BAYER_W = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21].map((v) => (v + 0.5) / 64);
    const bayer = (x, y) => BAYER_W[(y & 7) * 8 + (x & 7)];
    let air = 0;
    let edge = 0;
    const a1 = 1 / (H * 0.038);
    const a2k = 1 / (H * 0.13);
    const e1 = 1 / (H * 0.004);
    const e2 = 1 / (H * 0.0025);
    const fw = 1 / (W * 0.4);
    function light(x, y) {
      const d = Math.hypot(x - CX, y - CY) - R; // > 0 above the planet
      const q = (x - CX) * fw;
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
    }
    const sparks = [];
    const rimCanvas = (() => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const g = c.getContext("2d");
      const dw = c.width;
      const dh = c.height;
      const img = g.createImageData(dw, dh);
      const d = img.data;
      const from = Math.max(0, Math.floor((RIM - H * 0.62) * dpr));
      for (let y = from; y < dh; y++) {
        for (let x = 0; x < dw; x++) {
          light(x / dpr, y / dpr);
          if (air < 0.002 && edge < 0.002) continue;
          // Mostly white and grey with a little blue; the edge itself is drawn as square pixels below.
          const a2 = air * air;
          const glow = edge * 0.32;
          // Fades out with the light, or where the light ends the noise would stop in a line.
          const n = (Math.random() - Math.random()) * 1.6 * Math.min(1, (air + edge) * 30);
          const o = (y * dw + x) * 4;
          d[o] = 34 * air + 150 * a2 + 250 * glow + n;
          d[o + 1] = 46 * air + 160 * a2 + 252 * glow + n;
          d[o + 2] = 92 * air + 168 * a2 + 255 * glow + n;
          d[o + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      // Halftone over the light: square pixels, denser where the light is stronger.
      const cs = Math.max(1, Math.round(CELLW * dpr));
      const cols = Math.ceil(dw / cs);
      const rows = Math.ceil(dh / cs);
      const r0 = Math.max(0, Math.floor(((RIM - H * 0.5) * dpr) / cs));
      const paths = [new Path2D(), new Path2D(), new Path2D()];
      // The planet's edge: whole square pixels on the same grid, in three strengths.
      const limb = [new Path2D(), new Path2D(), new Path2D()];
      for (let gy = r0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          light(((gx + 0.5) * cs) / dpr, ((gy + 0.5) * cs) / dpr);
          if (edge > 0.22) {
            limb[edge > 0.62 ? 0 : edge > 0.4 ? 1 : 2].rect(gx * cs, gy * cs, cs, cs);
            if (Math.random() < 0.08) sparks.push({ x: gx * cs, y: gy * cs, p: Math.random() * 40, s: 0.5 + Math.random() * 1.6 });
            continue;
          }
          const v = Math.min(1, air * 0.95 + edge * 0.6);
          if (v * 0.9 > bayer(gx, gy) + 0.13) {
            const tn = v > 0.62 ? 0 : v > 0.3 ? 1 : 2;
            paths[tn].rect(gx * cs, gy * cs, cs, cs);
            if (v > 0.22 && Math.random() < 0.06) sparks.push({ x: gx * cs, y: gy * cs, p: Math.random() * 40, s: 0.5 + Math.random() * 1.6 });
          }
        }
      }
      const alphas = [0.55, 0.42, 0.34];
      paths.forEach((p, i) => {
        g.globalAlpha = alphas[i];
        g.fillStyle = TONES[i];
        g.fill(p);
      });
      g.fillStyle = "#fff";
      [0.95, 0.62, 0.32].forEach((a, i) => {
        g.globalAlpha = a;
        g.fill(limb[i]);
      });
      g.globalAlpha = 1;
      if (sparks.length > 320) sparks.splice(320);
      return c;
    })();
    const sparkCell = Math.max(1, Math.round(CELLW * dpr));
    // Used while the planet grows in: the rim, cut to the part that has grown so far.
    const grow = document.createElement("canvas");
    const gctx = grow.getContext("2d");
    const bornAt = performance.now();
    // Where the planet sits, on whole screen pixels so the pixel art stays crisp; only page changes move it.
    const BASE = 0.76;
    const horizon = createGlide(0);
    const DROP_MS = 900;
    const RISE = 16;
    const RISE_MS = 2400;

    // While installing: halftone light rises from the horizon in drifting columns, taller as the progress grows.
    const HT = 8; // grid cell
    const htCols = [];
    for (let x = HT / 2; x < W; x += HT) htCols.push({ x, ry: rimY(x), seed: hash(Math.round(x / HT), 91) });

    // Stars
    const stars = [];
    for (let n = 0; n < 90; n++) {
      const x = rand() * W;
      const y = 56 + rand() * (rimY(x) - 150);
      const depth = 0.25 + rand() * 0.75;
      stars.push({ x, y, depth, size: rand() < 0.22 ? 2 : 1, a: 0.07 + rand() * 0.36 * depth, per: 6 + rand() * 10, ph: rand() * TAU });
    }

    // ---- The night side: cloud bands, built per cell once and crossfaded between turning positions ----
    const CS = Math.max(1, Math.round(CELLW * dpr)); // device px a cell
    const SURF_RATE = 3; // cells a second
    const cloudSeed = Math.floor(Math.random() * 500) + Math.random(); // a different sky each time
    const cells = (() => {
      const depth = H * 0.55;
      const unit = H * 0.2;
      const fwc = 1 / (W * 0.42);
      const sag = Math.max(rimY(0), rimY(W)) - RIM;
      const rows = Math.ceil(((sag + depth) * dpr) / CS) + 2;
      const cols = Math.ceil((W * dpr) / CS) + 1;
      const r0 = Math.floor((RIM * dpr) / CS);
      const list = { gx: [], gy: [], x: [], v: [], us: [], lit: [], thr: [], rows, cols, top: r0 * CS };
      // The surface softens towards the bottom of the window (the edge and its glow don't).
      const fadeFrom = RIM + (H - RIM) * 0.45;
      for (let gy = 0; gy < rows; gy++) {
        const y = ((r0 + gy + 0.5) * CS) / dpr;
        const low = 1 - 0.45 * smooth(clamp01((y - fadeFrom) / Math.max(1, H - fadeFrom)));
        for (let gx = 0; gx < cols; gx++) {
          const x = ((gx + 0.5) * CS) / dpr;
          const d = R - Math.hypot(x - CX, y - CY);
          if (d < H * 0.007 || d > depth) continue;
          const k = d / depth;
          const kk = d / unit;
          const q = (x - CX) * fwc;
          const end = k < 0.7 ? 1 : 1 - smooth((k - 0.7) / 0.3);
          const lit = Math.exp(-kk * 1.1) * (0.3 + 0.7 * Math.exp(-q * q)) * end * low;
          if (lit < 0.01) continue;
          list.gx.push(gx);
          list.gy.push(gy);
          list.x.push(-CX);
          // Squashed towards the edge, seen from just above it.
          list.v.push(Math.sqrt(kk) * 5.2);
          list.us.push((2.6 / W) * Math.max(0.55, 1.4 - 0.5 * kk));
          list.lit.push(lit);
          list.thr.push(bayer(gx, r0 + gy) + 0.04);
        }
      }
      list.n = list.gx.length;
      return list;
    })();
    const surfs = new Map();
    const spare = [];
    let job = null;
    const startSurface = (step, cv) => ({ step, cv, at: 0, paths: [new Path2D(), new Path2D(), new Path2D()] });
    function workSurface(j, budget) {
      const to = Math.min(cells.n, j.at + budget);
      for (let m = j.at; m < to; m++) {
        const gx = cells.gx[m];
        const v = cells.v[m];
        const u = (((gx - j.step) * CS) / dpr + cells.x[m]) * cells.us[m];
        // Warped: swirls and ragged patches, with a cover that comes and goes.
        const wu = u * 3.2 + (vnoise(u * 1.3 + cloudSeed, v * 0.5) - 0.5) * 1.8;
        const wv = v + (vnoise(u * 1.1 + cloudSeed * 0.7, v * 0.6 + 3) - 0.5) * 1.6;
        const n = fbm(wu + cloudSeed, wv) * 0.7 + fbm(u * 9 + cloudSeed, v * 2.4 + 7) * 0.3;
        const cover = vnoise(u * 0.8 + cloudSeed * 1.3, v * 0.3 + 11);
        const cloud = clamp01((n - (0.34 + 0.22 * cover)) / 0.2);
        const val = cloud * cells.lit[m];
        if (val * 1.1 <= cells.thr[m]) continue;
        j.paths[val > 0.55 ? 0 : val > 0.28 ? 1 : 2].rect(gx * CS, cells.gy[m] * CS, CS, CS);
      }
      j.at = to;
      if (to < cells.n) return false;
      const cv = j.cv;
      cv.width = cells.cols * CS;
      cv.height = cells.rows * CS;
      const g = cv.getContext("2d");
      const alphas = [0.5, 0.36, 0.26];
      j.paths.forEach((p, i) => {
        g.globalAlpha = alphas[i];
        g.fillStyle = TONES[i === 0 ? 1 : 2];
        g.fill(p);
      });
      return true;
    }
    function surfFor(n) {
      let cv = surfs.get(n);
      if (cv) return cv;
      if (job && job.step === n) {
        workSurface(job, Infinity);
        cv = job.cv;
        job = null;
      } else {
        cv = spare.pop() || document.createElement("canvas");
        workSurface(startSurface(n, cv), Infinity);
      }
      surfs.set(n, cv);
      return cv;
    }
    // A small extra turn when the page changes: it eases a few cells on, forward or back.
    const SPIN_CELLS = 7;
    const SPIN_MS = 1500;
    const spin = { from: 0, to: 0, at: -1e9 };
    const spinNow = (now) => spin.from + (spin.to - spin.from) * easeInOutC(clamp01((now - spin.at) / SPIN_MS));
    let lastPos = 0;

    // State
    const state = {
      lightLevel: 0,
      lightTarget: 0.75,
      energy: 0,
      energyTarget: 0,
    };

    let last = 0;
    let lastFrame = 0;
    function frame(now) {
      requestAnimationFrame(frame);
      const gliding = horizon.moving(performance.now());
      // Moving: draw every frame; at rest about 30 a second is plenty for the twinkle.
      const rising_in = !reduced && now - bornAt < 2800;
      const turning = !reduced && performance.now() - spin.at < SPIN_MS;
      const busy = gliding || rising_in || turning || Math.abs(state.energy - state.energyTarget) > 0.002 || Math.abs(state.lightLevel - state.lightTarget) > 0.002 || opts.isMoving();
      // Idle: 30 fps is plenty for a slow breath. Reduced motion: draw only on change.
      if (!busy && (reduced ? lastFrame > 0 : now - lastFrame < 32)) return;
      const dt = Math.min(64, now - (last || now));
      last = now;
      lastFrame = now;
      const k = 1 - Math.exp(-dt / 220);
      state.energy += (state.energyTarget - state.energy) * k;
      state.lightLevel += (state.lightTarget - state.lightLevel) * (1 - Math.exp(-dt / 500));
      const t = reduced ? 0 : now / 1000;
      const drop = horizon.at(reduced ? Infinity : now);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Installing: the halftone light rises with the progress; the planet stays where the page put it.
      const rising = easeOutCubic(clamp01(state.energy));
      if (rising > 0.002) {
        const reach = 40 + rising * 300; // how far up the light goes
        const s = reduced ? 0 : t;
        for (const c of htCols) {
          // Columns: two slow waves across the width give soft bands that move sideways.
          const band = 0.55 + 0.28 * Math.sin(c.x * 0.016 + s * 0.22) + 0.17 * Math.sin(c.x * 0.041 - s * 0.35 + c.seed * 2);
          const centre = 0.45 + 0.55 * Math.exp(-Math.pow((c.x - CX) / 380, 2));
          for (let up = HT / 2; up < reach; up += HT) {
            const fall = Math.exp(-up / (reach * 0.42));
            const v = rising * band * centre * fall;
            if (v < 0.12) continue;
            const size = Math.min(HT - 1, Math.round(HT * Math.sqrt(v)));
            if (size < 1) continue;
            const h = clamp01(up / 260); // higher up: a touch of blue
            const r = 236 - 96 * h, g = 238 - 78 * h, b = 244 - 10 * h;
            ctx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},${(0.1 + 0.62 * v).toFixed(3)})`;
            ctx.fillRect(Math.round(c.x - size / 2), Math.round(c.ry - up - size / 2) + drop, size, size);
          }
        }
      }

      // Stars with a little parallax, on the planet's pixel grid; one between cells shares its light so it glides.
      const spun = reduced ? 0 : spinNow(now);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (const s of stars) {
        const tw = reduced ? 0.8 : 0.62 + 0.38 * Math.sin(t * (TAU / s.per) + s.ph);
        const drift = reduced ? 0 : Math.sin(t / 20 + s.ph) * 3 * s.depth + spun * 4 * s.depth;
        const x = (((s.x + drift) % W) + W) % W;
        const a = s.a * tw * (s.size > 1 ? 1 : 0.8);
        const gx = (x * dpr) / CS - 0.5;
        const gy = (s.y * dpr) / CS - 0.5;
        const ix = Math.floor(gx);
        const iy = Math.floor(gy);
        const fx = gx - ix;
        const fy = gy - iy;
        ctx.fillStyle = "rgb(225,232,255)";
        const parts = [
          [0, 0, (1 - fx) * (1 - fy)],
          [1, 0, fx * (1 - fy)],
          [0, 1, (1 - fx) * fy],
          [1, 1, fx * fy],
        ];
        for (const [ox, oy2, w] of parts) {
          if (a * w < 0.01) continue;
          ctx.globalAlpha = a * w;
          ctx.fillRect((ix + ox) * CS, (iy + oy2) * CS, CS, CS);
        }
      }
      ctx.globalAlpha = 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // The planet grows once from the middle out, then breathes very slowly.
      const born = reduced ? 1 : easeOutCubic(clamp01((now - bornAt - 150) / 2600));
      const breath = reduced ? 1 : 0.9 + 0.1 * Math.cos(Math.max(0, now - bornAt - 2750) / 1000 * (Math.PI / 16));
      const oy = drop * dpr;
      const reach = born * 0.7; // half the width the light covers, as a part of the window
      const SOFT = 0.18;
      const shown = (x) => clamp01((reach - Math.abs(x / canvas.width - 0.5)) / SOFT);
      ctx.globalCompositeOperation = "lighter";
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      // The night side, turning: crossfading between two positions a cell apart.
      const pos = reduced ? 0 : t * SURF_RATE + spun;
      const step = Math.floor(pos);
      const part = pos - step;
      const ahead = pos >= lastPos ? 1 : -1;
      lastPos = pos;
      const sA = surfFor(step);
      const sB = surfFor(step + 1);
      for (const [n, cv] of surfs) {
        if (n < step - 1 || n > step + 3) {
          surfs.delete(n);
          spare.push(cv);
        }
      }
      if (!reduced) {
        const next = ahead > 0 ? step + 2 : step - 1;
        if (!surfs.has(next) && (!job || job.step !== next)) {
          if (job) spare.push(job.cv);
          job = startSurface(next, spare.pop() || document.createElement("canvas"));
        }
        const spinning = now - spin.at < SPIN_MS;
        if (job && workSurface(job, Math.ceil(cells.n / (spinning ? 2 : 4)))) {
          surfs.set(job.step, job.cv);
          job = null;
        }
      }
      const cloudsIn = reduced ? 1 : smooth(clamp01((now - bornAt - 600) / 2200));
      if (cloudsIn > 0) {
        ctx.globalAlpha = cloudsIn * (1 - part);
        ctx.drawImage(sA, 0, cells.top + oy);
        ctx.globalAlpha = cloudsIn * part;
        ctx.drawImage(sB, 0, cells.top + oy);
        ctx.globalAlpha = 1;
      }
      ctx.globalAlpha = Math.min(1, born * 3.3) * breath;
      if (born < 1) {
        grow.width = canvas.width;
        grow.height = canvas.height;
        gctx.globalCompositeOperation = "source-over";
        gctx.drawImage(rimCanvas, 0, 0);
        gctx.globalCompositeOperation = "destination-in";
        const lr = canvas.width * (0.5 - reach);
        const rr = canvas.width * (0.5 + reach);
        const grad = gctx.createLinearGradient(lr, 0, rr, 0);
        const soft = Math.min(0.5, SOFT / Math.max(0.001, reach * 2));
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(soft, "#000");
        grad.addColorStop(1 - soft, "#000");
        grad.addColorStop(1, "rgba(0,0,0,0)");
        gctx.fillStyle = grad;
        gctx.fillRect(lr, 0, rr - lr, canvas.height);
        ctx.drawImage(grow, 0, oy);
      } else ctx.drawImage(rimCanvas, 0, oy);
      // Sparkles on the rim: each flares now and then.
      if (!reduced) {
        ctx.fillStyle = "#fff";
        for (const s of sparks) {
          const f = Math.sin(t * s.s + s.p);
          if (f < 0.7) continue;
          ctx.globalAlpha = shown(s.x) * ((f - 0.7) / 0.3) ** 2 * 0.9;
          ctx.fillRect(s.x, s.y + oy, sparkCell, sparkCell);
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }
    requestAnimationFrame(frame);

    return {
      rimY,
      setLight(v) { state.lightTarget = v; },
      setHorizon(v, opening) {
        const to = Math.round((v - BASE) * H * dpr) / dpr;
        if (opening) horizon.jump(to + RISE);
        horizon.go(to, performance.now(), opening ? RISE_MS : DROP_MS);
      },
      setEnergy(v) { state.energyTarget = v; },
      // Turns the world a little: 1 forward, -1 back.
      turn(dir) {
        if (reduced) return;
        const now = performance.now();
        spin.from = spinNow(now);
        spin.to = spin.from + dir * SPIN_CELLS;
        spin.at = now;
      },
    };
  }

  window.createGlide = createGlide;
  window.createField = createField;
})();
