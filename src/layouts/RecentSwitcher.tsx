import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { SquaresFour } from "@/components/icons";
import { useRunning, useVisibleGames } from "@/hooks/useData";
import { useSettings } from "@/stores/settings";
import { isBackgroundApp } from "@/utils/library";
import { CachedImage } from "@/components/game/CachedImage";
import { calmMotion } from "@/utils/motion";

/** Cinematic mode: recently played games in the title bar; hidden on Home, which has its own shelf. */
export function RecentSwitcher() {
  const cinematic = useSettings((s) => s.s.cinematic);
  const { games } = useVisibleGames();
  const running = new Set(useRunning().data ?? []);
  const nav = useNavigate();
  const loc = useLocation();
  const strip = useRef<HTMLDivElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const blur = useRef<HTMLDivElement>(null);
  const edge = useRef<SVGPathElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const home = loc.pathname === "/" || loc.pathname === "/home";
  const recent = [...games]
    .filter((g) => g.installed && !isBackgroundApp(g))
    .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.sortTitle.localeCompare(b.sortTitle))
    .slice(0, 8);
  const show = cinematic && recent.length > 0;

  useEffect(() => {
    const s = strip.current;
    const g = glass.current;
    const b = blur.current;
    const e = edge.current;
    const nm = name.current;
    const rl = ruler.current;
    if (!s || !g || !b || !e || !nm || !rl) return;

    const PAD = 14; // inside the bump, either side of the name
    const DROP = 30; // how far the bump hangs below the strip
    const FILLET = 10; // the inward curve joining it to the strip
    const now = { x: 0, w: 0, open: 0 };
    const vel = { x: 0, w: 0, open: 0 };
    const goal = { x: 0, w: 0, open: 0 };
    let text = "";
    let hovered: HTMLElement | null = null;
    let raf = 0;
    let last = 0;
    let closeTimer = 0;

    const widthOf = (t: string) => {
      rl.textContent = t;
      return rl.getBoundingClientRect().width;
    };

    // The strip (a pill) and the bump under it, as one outline.
    const geometry = () => {
      const SW = s.clientWidth;
      const SH = s.clientHeight;
      const r = SH / 2;
      const open = Math.max(0, now.open);
      const reach = open > 0.002 ? DROP * Math.min(open, 1.15) : 0;
      // It narrows as it draws in, down to a small hill, never a wide flat slab.
      const full = Math.max(0, Math.min(now.w, SW));
      const w = Math.min(full, 24 + (full - 24) * Math.pow(Math.min(open, 1), 0.7));
      // Centred under its game, lining up with the strip's end near the ends.
      const cx = Math.min(SW - w / 2, Math.max(w / 2, now.x));
      return { SW, SH, r, open, reach, w, cx };
    };
    // The strip's bottom edge at x: its flat bottom, or on one of its round ends.
    const edgeY = (x: number, SW: number, r: number) => {
      const d = x < r ? r - x : x > SW - r ? x - (SW - r) : 0;
      return r + Math.sqrt(Math.max(0, r * r - d * d));
    };
    // A point `f` along the strip's bottom edge from x towards its end (dir -1 left, 1 right).
    const along = (x: number, f: number, dir: -1 | 1, SW: number, SH: number, r: number) => {
      const c = dir < 0 ? r : SW - r; // the end's centre
      const flat = dir < 0 ? x - r : SW - r - x; // flat bottom left before the round end
      let a: number; // angle round the end, from its bottom point
      if (flat >= f) return { x: x + dir * f, y: SH, round: false };
      if (flat >= 0) a = (f - flat) / r;
      else a = Math.asin(Math.min(1, -flat / r)) + f / r;
      a = Math.min(a, Math.PI * 0.9);
      return { x: c + dir * r * Math.sin(a), y: r + r * Math.cos(a), round: true };
    };
    const shape = () => {
      const { SW, SH, r, reach, w, cx } = geometry();
      const pill = `M${r},0 H${SW - r} A${r},${r} 0 0 1 ${SW - r},${SH} H${r} A${r},${r} 0 0 1 ${r},0 Z`;
      if (reach < 0.5 || w < 1) return pill;
      const bl = cx - w / 2;
      const br = cx + w / 2;
      const yb = SH + reach;
      const jl = edgeY(bl, SW, r);
      const jr = edgeY(br, SW, r);
      // The joins keep their width as it gets shallow, so the strip always eases into it.
      const fx = Math.min(FILLET, w / 2);
      const f = Math.min(FILLET, reach * 0.6);
      const el = along(bl, fx, -1, SW, SH, r);
      const er = along(br, fx, 1, SW, SH, r);
      // The bottom: round corners when open, widening to one flat curve while shallow so it closes as a low hill.
      const k = Math.min(1, reach / (DROP * 0.7));
      const rx = Math.min(w / 2, 14 + Math.max(0, w / 2 - 14) * (1 - k) * (1 - k));
      const ryL = Math.min(14, Math.max(0.1, yb - jl - f));
      const ryR = Math.min(14, Math.max(0.1, yb - jr - f));
      // Top, then down the right end to where the bump joins it.
      const right = er.round
        ? `A${r},${r} 0 0 1 ${er.x},${er.y}`
        : `A${r},${r} 0 0 1 ${SW - r},${SH} H${er.x}`;
      const left = el.round ? `A${r},${r} 0 0 1 ${r},0` : `H${r} A${r},${r} 0 0 1 ${r},0`;
      return (
        `M${r},0 H${SW - r} ${right} Q${br},${jr} ${br},${Math.min(jr + f, yb - ryR)} V${yb - ryR} ` +
        `A${rx},${ryR} 0 0 1 ${br - rx},${yb} H${bl + rx} A${rx},${ryL} 0 0 1 ${bl},${yb - ryL} ` +
        `V${Math.min(jl + f, yb - ryL)} Q${bl},${jl} ${el.x},${el.y} ${left} Z`
      );
    };
    const draw = () => {
      const d = shape();
      const { SH, open, cx } = geometry();
      g.style.clipPath = `path("${d}")`;
      b.style.clipPath = `path("${d}")`;
      e.setAttribute("d", d);
      // The name sits at the open bump's middle below the strip, uncovered as it flows out and fading on the way in.
      nm.style.transform = `translate(${cx}px, ${SH + DROP / 2}px) translate(-50%, -50%)`;
      nm.style.opacity = String(Math.min(1, Math.max(0, (open - 0.25) / 0.5)));
      if (nm.textContent !== text) nm.textContent = text;
    };

    const step = (t: number) => {
      raf = 0;
      const dt = Math.min(1 / 30, (t - (last || t)) / 1000);
      last = t;
      let moving = false;
      const spring = (k: keyof typeof now, stiff: number, damp: number, eps = 0.5) => {
        vel[k] += (stiff * stiff * (goal[k] - now[k]) - 2 * damp * stiff * vel[k]) * dt;
        now[k] += vel[k] * dt;
        if (Math.abs(goal[k] - now[k]) > eps || Math.abs(vel[k]) > eps * 4) moving = true;
        else {
          now[k] = goal[k];
          vel[k] = 0;
        }
      };
      spring("x", 24, 0.85);
      spring("w", 20, 0.85);
      spring("open", goal.open > now.open ? 15 : 20, 0.9, 0.003);
      draw();
      if (moving) raf = requestAnimationFrame(step);
      else last = 0;
    };
    const kick = () => {
      if (calmMotion()) {
        Object.assign(now, goal);
        Object.assign(vel, { x: 0, w: 0, open: 0 });
        draw();
        return;
      }
      if (!raf) raf = requestAnimationFrame(step);
    };

    const open = (item: HTMLElement) => {
      clearTimeout(closeTimer);
      hovered = item;
      text = item.getAttribute("aria-label") ?? "";
      const x = item.offsetLeft + item.offsetWidth / 2;
      // From closed it flows out right under the game instead of gliding there.
      if (now.open < 0.05) {
        now.x = goal.x = x;
        vel.x = 0;
        nm.textContent = text;
      }
      goal.x = x;
      goal.w = Math.ceil(widthOf(text)) + PAD * 2;
      goal.open = 1;
      kick();
    };
    const close = () => {
      clearTimeout(closeTimer);
      // A short grace, so crossing the gap between two games doesn't close it.
      closeTimer = window.setTimeout(() => {
        if (hovered?.isConnected && hovered.matches(":hover")) return;
        hovered = null;
        goal.open = 0;
        kick();
      }, 90);
    };
    const onOver = (ev: PointerEvent) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>(".recent-switch__item, .recent-switch__all");
      if (item && s.contains(item)) open(item);
      else close();
    };
    const onFocus = (ev: FocusEvent) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>(".recent-switch__item, .recent-switch__all");
      if (item?.matches(":focus-visible")) open(item);
    };
    const onBlur = (ev: FocusEvent) => {
      if (!s.contains(ev.relatedTarget as Node)) close();
    };
    // Clicking or leaving takes the label away at once (a page is about to change).
    const onDown = () => {
      clearTimeout(closeTimer);
      hovered = null;
      goal.open = 0;
      kick();
    };

    s.addEventListener("pointerover", onOver);
    s.addEventListener("pointerleave", close);
    s.addEventListener("focusin", onFocus);
    s.addEventListener("focusout", onBlur);
    s.addEventListener("pointerdown", onDown);
    const ro = new ResizeObserver(() => draw());
    ro.observe(s);
    draw();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(closeTimer);
      ro.disconnect();
      s.removeEventListener("pointerover", onOver);
      s.removeEventListener("pointerleave", close);
      s.removeEventListener("focusin", onFocus);
      s.removeEventListener("focusout", onBlur);
      s.removeEventListener("pointerdown", onDown);
    };
  }, [show]);

  if (!show) return null;
  return (
    <div ref={strip} className="recent-switch" role="list" aria-label="Recently played" data-away={home || undefined} inert={home || undefined}>
      <div ref={blur} className="recent-switch__blur" aria-hidden="true" />
      <div ref={glass} className="recent-switch__glass" aria-hidden="true">
        <svg className="recent-switch__edge">
          <path ref={edge} />
        </svg>
        <span ref={name} className="recent-switch__name" />
        <span ref={ruler} className="recent-switch__name recent-switch__ruler" />
      </div>
      {recent.map((g) => (
        <button
          key={g.id}
          role="listitem"
          className={`recent-switch__item ${loc.pathname === `/game/${g.id}` ? "is-active" : ""}`}
          data-running={running.has(g.id) || undefined}
          aria-label={g.title}
          data-ctx="game"
          data-ctx-id={g.id}
          onClick={() => nav(`/game/${g.id}`)}
        >
          <CachedImage url={g.coverUrl ?? g.heroUrl} alt="" />
        </button>
      ))}
      <button className="recent-switch__all" aria-label="Library" onClick={() => nav("/library")}>
        <SquaresFour size={16} weight="bold" />
      </button>
    </div>
  );
}
