import { useEffect, type RefObject } from "react";

/** A picture as a small grid of colours, so looking one up while scrolling costs nothing. */
interface Grid {
  w: number;
  h: number;
  px: Uint8ClampedArray;
}
const GRID = 48;
const grids = new Map<string, Grid | null>();

/** Dark icons from this brightness on, and light ones again under the second, so a trailer never makes them flicker. */
const TO_DARK = 0.2;
const TO_LIGHT = 0.16;

function shrink(art: CanvasImageSource, w: number, h: number): Grid | null {
  const c = document.createElement("canvas");
  c.width = GRID;
  c.height = Math.max(1, Math.round((GRID * h) / w));
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  try {
    g.drawImage(art, 0, 0, c.width, c.height);
    return { w: c.width, h: c.height, px: g.getImageData(0, 0, c.width, c.height).data };
  } catch {
    // A picture from elsewhere may be shown but not read.
    return null;
  }
}

/** The colours of what's on screen; `later` runs once a picture that had to be fetched for it is there. */
function gridOf(art: HTMLImageElement | HTMLVideoElement, later: () => void): Grid | null {
  if (art instanceof HTMLVideoElement) return art.videoWidth ? shrink(art, art.videoWidth, art.videoHeight) : null;
  const src = art.currentSrc || art.src;
  const known = grids.get(src);
  if (known !== undefined) return known;
  grids.set(src, null);
  const copy = new Image();
  copy.crossOrigin = "anonymous";
  copy.onload = () => {
    grids.set(src, shrink(copy, copy.naturalWidth, copy.naturalHeight));
    later();
  };
  copy.src = src;
  return null;
}

/** How bright the part of a picture under `box` looks, 0 to 1, with the page's own shade over it. */
function brightness(art: HTMLImageElement | HTMLVideoElement, grid: Grid, box: DOMRect) {
  const r = art.getBoundingClientRect();
  const [nw, nh] = art instanceof HTMLVideoElement ? [art.videoWidth, art.videoHeight] : [art.naturalWidth, art.naturalHeight];
  const css = getComputedStyle(art);
  const scale = css.objectFit === "contain" ? Math.min(r.width / nw, r.height / nh) : Math.max(r.width / nw, r.height / nh);
  const [px, py] = css.objectPosition.split(" ").map((p) => (p.endsWith("%") ? parseFloat(p) / 100 : 0.5));
  const left = r.left + (r.width - nw * scale) * px;
  const top = r.top + (r.height - nh * scale) * (py ?? 0.5);
  const at = (v: number, from: number, size: number, cells: number) => Math.min(cells - 1, Math.max(0, Math.floor(((v - from) / size) * cells)));
  const [x0, x1] = [at(box.left, left, nw * scale, grid.w), at(box.right, left, nw * scale, grid.w)];
  const [y0, y1] = [at(box.top, top, nh * scale, grid.h), at(box.bottom, top, nh * scale, grid.h)];
  const keep = 1 - (parseFloat(css.getPropertyValue("--corner-shade")) || 0);
  const linear = (v: number) => {
    const c = (v * keep) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  let sum = 0;
  let n = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++, n++) {
      const i = (y * grid.w + x) * 4;
      sum += 0.2126 * linear(grid.px[i]) + 0.7152 * linear(grid.px[i + 1]) + 0.0722 * linear(grid.px[i + 2]);
    }
  return sum / n;
}

const shows = (el: Element) => {
  for (let e: Element | null = el; e && e.id !== "main"; e = e.parentElement) {
    const css = getComputedStyle(e);
    if (css.visibility === "hidden" || Number(css.opacity) < 0.5) return false;
  }
  return true;
};

/** Marks `bar` with the tone that reads over the picture behind `part`: "dark", "light" or none without a picture. */
export function useToneBehind(bar: RefObject<HTMLElement | null>, part: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const head = bar.current;
    if (!head || !on) return;
    const main = document.getElementById("main");
    if (!main) return;
    let wide: (HTMLImageElement | HTMLVideoElement)[] = [];
    let raf = 0;
    const look = () => {
      raf = 0;
      const box = part.current?.getBoundingClientRect();
      if (!box) return;
      const under = wide.filter((a) => {
        const r = a.getBoundingClientRect();
        return r.left <= box.left && r.right >= box.right - 2 && r.top <= box.top && r.bottom >= box.bottom && shows(a);
      });
      const art = under[under.length - 1];
      if (!art) return void delete head.dataset.tone;
      const grid = gridOf(art, soon);
      if (!grid) return void (head.dataset.tone ??= "light");
      const l = brightness(art, grid, box);
      const was = head.dataset.tone;
      head.dataset.tone = l > (was === "dark" ? TO_LIGHT : TO_DARK) ? "dark" : "light";
    };
    const soon = () => {
      raf ||= requestAnimationFrame(look);
    };
    // The page's big pictures, found again now and then; in between only their place is read.
    const find = () => {
      if (document.hidden) return;
      wide = [...main.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video")].filter((a) => a.offsetWidth > window.innerWidth / 2);
      soon();
    };
    find();
    const every = window.setInterval(find, 600);
    main.addEventListener("load", find, true);
    main.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    return () => {
      window.clearInterval(every);
      cancelAnimationFrame(raf);
      main.removeEventListener("load", find, true);
      main.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
      delete head.dataset.tone;
    };
  }, [bar, part, on]);
}
