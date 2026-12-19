import { useEffect, useRef, type RefObject } from "react";
import { calmMotion } from "@/utils/motion";

/** The rail's outline for a hole, while it's on screen (see railHole). */
let holeOf: ((box: DOMRect, top: number) => string) | null = null;

/** A clip for the leaving page's picture with a hole the shape of the rail, so the live rail shows through. */
export function railHole(box: DOMRect, top = 0) {
  return holeOf?.(box, top) ?? null;
}

/** Cinematic mode's floating rail: one glass shape whose bump flows out at the hovered item. */
export function CinematicRail({ nav }: { nav: RefObject<HTMLElement | null> }) {
  const glass = useRef<HTMLDivElement>(null);
  const blurRail = useRef<HTMLDivElement>(null);
  const blurBump = useRef<HTMLDivElement>(null);
  const edge = useRef<SVGPathElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const hit = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const rail = nav.current;
    const g = glass.current;
    const e = edge.current;
    const nm = name.current;
    const rl = ruler.current;
    const ht = hit.current;
    const br0 = blurRail.current;
    const bb0 = blurBump.current;
    if (!rail || !g || !e || !nm || !rl || !ht || !br0 || !bb0) return;
    const bRail: HTMLDivElement = br0;
    const bBump: HTMLDivElement = bb0;
    const calm = () => calmMotion();

    // A name's width, measured on a hidden copy of the label: the same font, exactly.
    const widthOf = (text: string) => {
      rl.textContent = text;
      return rl.getBoundingClientRect().width;
    };

    const PAD_L = 14; // inside the bump, before the name
    const PAD_R = 18;
    const FILLET = 12; // the inward curve joining the bump to the rail
    let bumpH = 38; // as tall as the item it's beside

    // Springs: where the bump is (its middle), how far it reaches out, and how open it is.
    const now = { y: 0, w: 0, open: 0 };
    const vel = { y: 0, w: 0, open: 0 };
    const goal = { y: 0, w: 0, open: 0 };
    let text = "";
    let hovered: HTMLElement | null = null;
    let raf = 0;
    let last = 0;
    let closeTimer = 0;

    // The rail and bump outline moved by (ox, oy): (0, 0) for the glass, elsewhere for railHole.
    const geometry = (at: typeof now = now) => {
      const RW = rail.clientWidth;
      const H = rail.clientHeight;
      const open = Math.max(0, at.open);
      const o1 = Math.min(1, open);
      // How far the bump stands out past the rail, on a curve that hurries through the smallest sizes.
      const reach = open > 0.002 ? Math.max(0, at.w * Math.pow(Math.min(open, 1.2), 1.4)) : 0;
      // Its height tapers as it draws in, so the last of it is a low smooth hill, never a block.
      const h = Math.min(bumpH, 2 + reach);
      const cy = Math.min(H - 1, Math.max(1, at.y));
      return { RW, H, o1, reach, h, cy };
    };
    const shape = (ox: number, oy: number, at: typeof now = now) => {
      const { RW, H, reach, h, cy } = geometry(at);
      const r = RW / 2; // the rail's round ends
      const P = (x: number, y: number) => `${x + ox},${y + oy}`;
      const A = (rx: number, ry: number, x: number, y: number, sweep = 1) => `A${rx},${ry} 0 0 ${sweep} ${P(x, y)}`;
      const left = `${A(r, r, 0, H - r)} V${r + oy} ${A(r, r, r, 0)} Z`;
      if (reach < 0.5) return `M${P(r, 0)} ${A(r, r, RW, r)} V${H - r + oy} ${A(r, r, r, H)} ${left}`;
      const bt = Math.max(0.5, cy - h / 2);
      const bb = Math.min(H - 0.5, cy + h / 2);
      const xr = RW + reach;
      // The joins are wide and gentle while it is small, so it reads as one soft rise out of the rail.
      const f = Math.min(FILLET, reach * 0.6, h * 0.6);
      // Points on the rail's round ends: the top from its top point clockwise, the bottom anticlockwise.
      const onTop = (th: number) => A(r, r, r + r * Math.sin(th), r - r * Math.cos(th));
      const onBot = (ps: number) => [r + r * Math.sin(ps), H - r + r * Math.cos(ps)] as const;
      // Where the bump's top edge meets the rail, with a soft curve starting a little before it.
      let top: string;
      let jx: number;
      if (bt >= r) {
        jx = RW;
        const run = bt - r; // the straight side above the bump
        top = f <= run ? `${A(r, r, RW, r)} V${bt - f + oy}` : onTop(Math.max(0, Math.PI / 2 - (f - run) / r));
      } else {
        const thJ = Math.acos((r - bt) / r);
        jx = r + r * Math.sin(thJ);
        top = onTop(Math.max(0, thJ - f / r));
      }
      top += ` Q${P(jx, bt)} ${P(jx + f, bt)}`;
      let bot: string;
      let kx: number;
      if (bb <= H - r) {
        kx = RW;
        const run = H - r - bb;
        if (f <= run) bot = ` Q${P(RW, bb)} ${P(RW, bb + f)} V${H - r + oy} ${A(r, r, r, H)}`;
        else {
          const [x, y] = onBot(Math.max(0, Math.PI / 2 - (f - run) / r));
          bot = ` Q${P(RW, bb)} ${P(x, y)} ${A(r, r, r, H)}`;
        }
      } else {
        const psK = Math.acos((bb - (H - r)) / r);
        kx = r + r * Math.sin(psK);
        const [x, y] = onBot(Math.max(0, psK - f / r));
        bot = ` Q${P(kx, bb)} ${P(x, y)} ${A(r, r, r, H)}`;
      }
      // The bump's end is fully round: half a circle when there's room, a flatter ellipse while short.
      const ry = (bb - bt) / 2;
      const rx = Math.max(0.1, Math.min(ry, xr - Math.max(jx, kx) - f));
      const mid = (bt + bb) / 2;
      return `M${P(r, 0)} ${top} H${xr - rx + ox} ${A(rx, ry, xr, mid)} ${A(rx, ry, xr - rx, bb)} H${kx + f + ox}${bot} ${left}`;
    };
    holeOf = (box: DOMRect, top: number) => {
      const rr = rail.getBoundingClientRect();
      // From `top` down: what's above it (the floating title bar) stays live too.
      const outer = `M0,${top} H${box.width} V${box.height} H0 Z`;
      // Where the label is heading, not where it is, so it never runs into the page picture.
      return `path(evenodd, "${outer} ${shape(rr.left - box.left, rr.top - box.top, goal)}")`;
    };

    const draw = () => {
      const { RW, o1, reach, h, cy } = geometry();
      const d = shape(0, 0);
      // Behind, the blur clipped to each part; in front, the tint, edge line and name clipped to the whole shape.
      bRail.style.clipPath = `path("${shape(0, 0, { ...now, open: 0 })}")`;
      bBump.style.left = `${RW}px`;
      bBump.style.visibility = reach > 0 ? "visible" : "hidden";
      bBump.style.clipPath = `path("${shape(-RW, 0)}")`;
      g.style.clipPath = `path("${d}")`;
      e.setAttribute("d", d);
      // The name rides in the bump and changes at once when moving to another item.
      nm.style.opacity = "1";
      nm.style.transform = `translate(${RW + PAD_L}px, ${cy}px) translateY(-50%)`;
      if (nm.textContent !== text) nm.textContent = text;
      // Clicking the name opens the page too: a target the size of the bump.
      Object.assign(ht.style, {
        transform: `translate(${RW}px, ${cy - h / 2}px)`,
        width: `${reach * o1}px`,
        height: `${h}px`,
        pointerEvents: o1 > 0.5 ? "auto" : "none",
      });
    };

    const step = (t: number) => {
      raf = 0;
      const dt = Math.min(1 / 30, (t - (last || t)) / 1000);
      last = t;
      let moving = false;
      // Slightly under-damped for a liquid feel; settled within `eps` of the goal.
      const spring = (k: keyof typeof now, stiff: number, damp: number, eps = 0.5) => {
        vel[k] += (stiff * stiff * (goal[k] - now[k]) - 2 * damp * stiff * vel[k]) * dt;
        now[k] += vel[k] * dt;
        if (Math.abs(goal[k] - now[k]) > eps || Math.abs(vel[k]) > eps * 4) moving = true;
        else {
          now[k] = goal[k];
          vel[k] = 0;
        }
      };
      spring("y", 24, 0.85);
      spring("w", 20, 0.85);
      spring("open", goal.open > now.open ? 15 : 20, 0.9, 0.003);
      draw();
      if (moving) raf = requestAnimationFrame(step);
      else last = 0;
    };
    const kick = () => {
      if (calm()) {
        Object.assign(now, goal);
        Object.assign(vel, { y: 0, w: 0, open: 0 });
        nm.textContent = text;
        draw();
        return;
      }
      if (!raf) raf = requestAnimationFrame(step);
    };

    const nameOf = (item: HTMLElement) => item.getAttribute("aria-label") || item.querySelector(".nav-item__label")?.textContent || "";
    const place = (item: HTMLElement) => {
      bumpH = item.offsetHeight;
      nm.style.lineHeight = `${bumpH}px`;
      return item.offsetTop + item.offsetHeight / 2;
    };
    // The item whose name is open keeps its shape lit until the name closes.
    const light = (item: HTMLElement | null) => {
      if (hovered !== item) hovered?.removeAttribute("data-lit");
      hovered = item;
      item?.setAttribute("data-lit", "");
    };
    const show = (item: HTMLElement) => {
      clearTimeout(closeTimer);
      light(item);
      text = nameOf(item);
      const y = place(item);
      // Opening from closed: it flows out right at the item instead of gliding there.
      if (now.open < 0.05) {
        now.y = goal.y = y;
        vel.y = 0;
        nm.textContent = text;
      }
      goal.y = y;
      goal.w = Math.ceil(widthOf(text)) + PAD_L + PAD_R;
      goal.open = 1;
      kick();
    };
    const hide = () => {
      clearTimeout(closeTimer);
      // A short grace, so moving across a gap between items doesn't close it.
      const close = () => {
        // During a page change the pointer seems to leave the rail: wait until it's done, then check again.
        if (document.documentElement.dataset.vt) {
          closeTimer = window.setTimeout(close, 120);
          return;
        }
        if (hovered?.isConnected && hovered.matches(":hover")) return;
        light(null);
        goal.open = 0;
        kick();
      };
      closeTimer = window.setTimeout(close, 90);
    };

    const onOver = (ev: PointerEvent) => {
      const t = ev.target as HTMLElement;
      const item = t.closest<HTMLElement>(".nav-item");
      if (item && rail.contains(item)) show(item);
      else if (t.closest(".rail-bubble__hit")) clearTimeout(closeTimer);
      else hide();
    };
    const onLeave = () => hide();
    const onFocus = (ev: FocusEvent) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>(".nav-item");
      if (item && item.matches(":focus-visible")) show(item);
    };
    const onBlur = (ev: FocusEvent) => {
      if (!rail.contains(ev.relatedTarget as Node)) hide();
    };
    // The name is part of the item: clicking it goes there too.
    const onHit = () => hovered?.click();

    rail.addEventListener("pointerover", onOver);
    rail.addEventListener("pointerleave", onLeave);
    rail.addEventListener("focusin", onFocus);
    rail.addEventListener("focusout", onBlur);
    ht.addEventListener("click", onHit);
    // Items move and resize with the window: the bump goes straight to where its item is now.
    const ro = new ResizeObserver(() => {
      if (hovered && goal.open > 0) {
        now.y = goal.y = place(hovered);
        vel.y = 0;
      }
      draw();
    });
    ro.observe(rail);
    draw();
    return () => {
      holeOf = null;
      light(null);
      cancelAnimationFrame(raf);
      clearTimeout(closeTimer);
      ro.disconnect();
      rail.removeEventListener("pointerover", onOver);
      rail.removeEventListener("pointerleave", onLeave);
      rail.removeEventListener("focusin", onFocus);
      rail.removeEventListener("focusout", onBlur);
      ht.removeEventListener("click", onHit);
    };
  }, [nav]);

  return (
    <>
      <div ref={blurRail} className="rail-blur" aria-hidden="true" />
      <div ref={blurBump} className="rail-blur rail-blur--bump" aria-hidden="true" />
      <div ref={glass} className="rail-glass" aria-hidden="true">
        <svg className="rail-glass__edge">
          <path ref={edge} />
        </svg>
        <span ref={name} className="rail-glass__name" />
        <span ref={ruler} className="rail-glass__name rail-glass__ruler" />
      </div>
      <span ref={hit} className="rail-bubble__hit" aria-hidden="true" />
    </>
  );
}
