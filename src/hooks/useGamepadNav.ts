// Controller navigation: stick or D-pad moves focus, A presses, B goes back, bumpers switch tabs, Start plays.
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useUi } from "@/stores/ui";

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const B = { a: 0, b: 1, y: 3, lb: 4, rb: 5, start: 9, up: 12, down: 13, left: 14, right: 15 } as const;
type Dir = "up" | "down" | "left" | "right";

/** Everything else that opens over the page. */
const OVERLAYS = ".gsp-scrim:not(.is-closing) .gsp, .mm-viewer, .cpick, .notifs:not(.is-closing), .ob";
/** Search keeps the keyboard in its field, so the controller presses keys there instead of moving the focus. */
const search = () => document.querySelector<HTMLElement>(".gsp-scrim:not(.is-closing) .gsp__input");
const press = (el: HTMLElement, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

/** Where the focus may go: the window on top (a dialog or an open menu), else the whole app. */
function scope(): HTMLElement {
  const menus = document.querySelectorAll<HTMLElement>(".menu");
  if (menus.length) return menus[menus.length - 1];
  const dialogs = document.querySelectorAll<HTMLElement>(".dialog-backdrop:not(.is-closing) .dialog");
  if (dialogs.length) return dialogs[dialogs.length - 1];
  return document.querySelector<HTMLElement>(OVERLAYS) ?? document.body;
}

function visible(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.pointerEvents !== "none" && !el.closest("[inert], [aria-hidden='true']");
}

function candidates(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
}

/** The nearest control in a direction: mostly how far along it, with a penalty for being off to the side. */
export function nearest(from: DOMRect, rects: DOMRect[], dir: Dir): number {
  const horizontal = dir === "left" || dir === "right";
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best = -1;
  let bestScore = Infinity;
  rects.forEach((r, i) => {
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    const along = (horizontal ? dx : dy) * sign;
    if (along < 4) return;
    // Side by side on the other axis counts as lined up, however far the centres are apart.
    const overlap = horizontal ? Math.min(from.bottom, r.bottom) - Math.max(from.top, r.top) : Math.min(from.right, r.right) - Math.max(from.left, r.left);
    const off = overlap > 0 ? 0 : Math.abs(horizontal ? dy : dx);
    const score = along + off * 3;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Where the focus was last: a button that turns into another one (Play into Stop) takes the focus with it. */
let spot: { rect: DOMRect; root: HTMLElement } | null = null;

/** Whatever is nearest to a place, in any direction. */
function closest(to: DOMRect, list: HTMLElement[]) {
  const mid = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2] as const;
  const [x, y] = mid(to);
  let best = list[0];
  let far = Infinity;
  for (const el of list) {
    const [ex, ey] = mid(el.getBoundingClientRect());
    const d = Math.hypot(ex - x, ey - y);
    if (d < far) [best, far] = [el, d];
  }
  return best;
}

function focus(el: HTMLElement) {
  document.documentElement.dataset.pad = "";
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
}

function move(dir: Dir) {
  const field = search();
  if (field) return void (dir === "up" || dir === "left" ? press(field, "ArrowUp") : press(field, "ArrowDown"));
  const root = scope();
  const list = candidates(root);
  if (!list.length) return;
  const now = document.activeElement as HTMLElement | null;
  if (!now || !root.contains(now) || !list.includes(now)) {
    if (spot?.root === root && document.contains(root)) {
      const { rect } = spot;
      spot = null;
      return focus(closest(rect, list));
    }
    // Nothing chosen yet: start in the page, not in the sidebar.
    const main = document.getElementById("main");
    focus((root === document.body && list.find((el) => main?.contains(el))) || list[0]);
    return;
  }
  // A slider or a list moves its own value sideways instead of giving the focus away.
  const horizontal = dir === "left" || dir === "right";
  if (horizontal && (now.getAttribute("role") === "slider" || (now instanceof HTMLInputElement && now.type === "range"))) {
    now.dispatchEvent(new KeyboardEvent("keydown", { key: dir === "left" ? "ArrowLeft" : "ArrowRight", bubbles: true }));
    return;
  }
  if (horizontal && now instanceof HTMLSelectElement) {
    const next = now.selectedIndex + (dir === "right" ? 1 : -1);
    if (next >= 0 && next < now.options.length) {
      now.selectedIndex = next;
      now.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return;
  }
  const others = list.filter((el) => el !== now);
  const i = nearest(now.getBoundingClientRect(), others.map((el) => el.getBoundingClientRect()), dir);
  if (i >= 0) focus(others[i]);
}

/** The bumpers: the page's own tabs when it has them, else the sidebar. */
function step(by: 1 | -1) {
  if (scope() !== document.body) return;
  const groups = [".page-tabs a", ".sidebar a.nav-item"];
  for (const sel of groups) {
    const items = [...document.querySelectorAll<HTMLElement>(sel)].filter(visible);
    const at = items.findIndex((el) => el.getAttribute("aria-current") === "page" || el.classList.contains("active"));
    if (items.length < 2 || at < 0) continue;
    items[(at + by + items.length) % items.length].click();
    return;
  }
}

function back(nav: (n: number) => void) {
  const field = search();
  if (field) return void press(field, "Escape");
  if (scope() !== document.body) {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return;
  }
  nav(-1);
}

export function useGamepadNav(enabled: boolean) {
  // The router hands out a new function each page change; the loop must outlive that or held buttons recount.
  const nav = useRef(useNavigate());
  nav.current = useNavigate();
  useEffect(() => {
    if (!enabled || typeof navigator.getGamepads !== "function") return;
    let raf = 0;
    const held: Record<string, number> = {};
    /** True once when a button goes down, and again while it's held (for directions only). */
    const fire = (key: string, down: boolean, now: number, repeat: boolean) => {
      if (!down) {
        delete held[key];
        return false;
      }
      if (!(key in held)) {
        held[key] = now + 380;
        return true;
      }
      if (repeat && now >= held[key]) {
        held[key] = now + 130;
        return true;
      }
      return false;
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (!document.hasFocus()) return;
      const pad = [...navigator.getGamepads()].find((p) => p && p.connected);
      if (!pad) return;
      const pressed = (i: number) => !!pad.buttons[i]?.pressed;
      const [x, y] = [pad.axes[0] ?? 0, pad.axes[1] ?? 0];
      const dirs: [Dir, boolean][] = [
        ["up", pressed(B.up) || y < -0.6],
        ["down", pressed(B.down) || y > 0.6],
        ["left", pressed(B.left) || x < -0.6],
        ["right", pressed(B.right) || x > 0.6],
      ];
      for (const [d, down] of dirs) if (fire(d, down, now, true)) move(d);
      if (fire("a", pressed(B.a), now, false)) {
        const el = document.activeElement as HTMLElement | null;
        const field = search();
        if (field) press(field, "Enter");
        else if (el && el !== document.body) {
          document.documentElement.dataset.pad = "";
          spot = { rect: el.getBoundingClientRect(), root: scope() };
          el.click();
        } else move("down");
      }
      if (fire("b", pressed(B.b), now, false)) back((n) => nav.current(n));
      if (fire("lb", pressed(B.lb), now, false)) step(-1);
      if (fire("rb", pressed(B.rb), now, false)) step(1);
      if (fire("y", pressed(B.y), now, false)) useUi.getState().focusSearch();
      if (fire("start", pressed(B.start), now, false) && scope() === document.body) document.querySelector<HTMLElement>("[data-pad-start]:not(:disabled):not([inert] *)")?.click();
      // The right stick scrolls the page (or the window on top).
      const ry = pad.axes[3] ?? 0;
      if (Math.abs(ry) > 0.25) {
        const root = scope();
        const box = root === document.body ? document.getElementById("main") : (root.querySelector<HTMLElement>(".dialog__body") ?? root);
        box?.scrollBy({ top: ry * 22 });
      }
    };
    const start = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      if ([...navigator.getGamepads()].some((p) => p && p.connected)) return;
      cancelAnimationFrame(raf);
      raf = 0;
    };
    // The focus ring for the controller goes away as soon as the mouse is used again.
    const mouse = () => delete document.documentElement.dataset.pad;
    window.addEventListener("gamepadconnected", start);
    window.addEventListener("gamepaddisconnected", stop);
    window.addEventListener("mousemove", mouse, { passive: true });
    if ([...navigator.getGamepads()].some((p) => p && p.connected)) start();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("gamepadconnected", start);
      window.removeEventListener("gamepaddisconnected", stop);
      window.removeEventListener("mousemove", mouse);
      mouse();
    };
  }, [enabled]);
}
