import { useEffect, useRef } from "react";
import { calmMotion } from "@/utils/motion";

/** Pixel light rising from a planet's edge; `level` (0 to 1) sets its height and brightness. */
export function PixelLight({
  level,
  top = 0.88,
  lower = 0,
  flat = 1,
  className,
}: {
  level: number;
  top?: number;
  lower?: number;
  /** A flatter planet: its radius times this. */
  flat?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const want = useRef({ level, lower });
  want.current = { level, lower };
  const wake = useRef<() => void>(() => {});

  useEffect(() => {
    wake.current();
  }, [level, lower]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = () => calmMotion();
    const HT = 8;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let shown = 0;
    let shownLower = want.current.lower;
    // The horizon glides to a new height along a smooth curve (the same as the welcome's stage).
    const GLIDE_MS = 1000;
    const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const glide = { from: shownLower, to: shownLower, at: -1e9 };
    let raf = 0;
    let last = 0;

    const planet = () => {
      const R = Math.max(W * 1.35, H * 1.9) * flat;
      const cx = W / 2;
      const cy = H * top + R + shownLower * H;
      return { R, cx, cy, down: shownLower * H };
    };
    const size = () => {
      const r = canvas.getBoundingClientRect();
      W = r.width;
      H = r.height;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
    };

    const draw = (t: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (shown >= 0.004) {
        const { R, cx, cy, down } = planet();
        const rising = 1 - Math.pow(1 - Math.min(1, shown), 3);
        const scale = Math.min(1.6, Math.max(0.8, H / 700));
        const reach = (40 + rising * 300) * scale;
        for (let x = HT / 2; x < W; x += HT) {
          const rim = cy - Math.sqrt(Math.max(0, R * R - (x - cx) * (x - cx)));
          const seed = ((Math.round(x / HT) * 2654435761) >>> 0) / 4294967295;
          const band = 0.55 + 0.28 * Math.sin(x * 0.016 + t * 0.22) + 0.17 * Math.sin(x * 0.041 - t * 0.35 + seed * 2);
          const centre = 0.45 + 0.55 * Math.exp(-(((x - cx) / (W * 0.4)) ** 2));
          for (let up = HT / 2; up < reach; up += HT) {
            const v = rising * band * centre * Math.exp(-up / (reach * 0.42));
            if (v < 0.12) continue;
            const s = Math.min(HT - 1, Math.round(HT * Math.sqrt(v)));
            if (s < 1) continue;
            const h = Math.min(1, up / (260 * scale));
            const r = 236 - 96 * h;
            const g = 238 - 78 * h;
            const b = 244 - 10 * h;
            ctx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},${(0.1 + 0.62 * v).toFixed(3)})`;
            ctx.fillRect(Math.round(x - s / 2), Math.round(rim - down - up - s / 2) + down, s, s);
          }
        }
      }

    };

    const frame = (now: number) => {
      raf = 0;
      const dt = Math.min(64, now - (last || now));
      last = now;
      const still = reduced();
      const goal = want.current;
      const k = still ? 1 : 1 - Math.exp(-dt / 600);
      shown += (goal.level - shown) * k;
      if (goal.lower !== glide.to) Object.assign(glide, { from: shownLower, to: goal.lower, at: now });
      shownLower = still ? glide.to : glide.from + (glide.to - glide.from) * easeInOut(Math.min(1, (now - glide.at) / GLIDE_MS));
      draw(still ? 0 : now / 1000);
      const settling = Math.abs(goal.level - shown) > 0.002 || Math.abs(goal.lower - shownLower) > 0.0003;
      // Keep moving while there's light to drift (about 30 frames a second is plenty), or while it settles.
      if (document.hidden) return;
      if (settling) raf = requestAnimationFrame(frame);
      else if (!still && shown > 0.004) raf = window.setTimeout(() => (raf = requestAnimationFrame(frame)), 26) as unknown as number;
    };
    const go = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    wake.current = go;
    const ro = new ResizeObserver(() => {
      size();
      go();
    });
    ro.observe(canvas);
    const onVis = () => !document.hidden && go();
    document.addEventListener("visibilitychange", onVis);
    size();
    go();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      wake.current = () => {};
    };
  }, [top, flat]);

  return <canvas ref={ref} className={className} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />;
}
