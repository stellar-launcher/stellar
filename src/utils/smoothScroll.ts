import { calmMotion } from "@/utils/motion";
/** Eased mouse-wheel scrolling; touchpads, Ctrl-zoom, sideways scroll and Reduce motion are left to the browser. */
/** `pos` is the exact position (scrollTop rounds to device pixels); `set` is what we last wrote, to notice outside moves. */
type Anim = { target: number; pos: number; set: number; raf: number; last: number };
const running = new WeakMap<Element, Anim>();
/** How quickly the glide settles: about 90% of the way in 200ms, whatever the frame rate. */
const TAU = 85;

function reduced() {
  return calmMotion();
}

function scrollableParent(el: Element | null, dy: number): HTMLElement | null {
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    if (!(n instanceof HTMLElement)) continue;
    if (n.scrollHeight <= n.clientHeight + 1) continue;
    const oy = getComputedStyle(n).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const anim = running.get(n);
    const at = anim ? anim.target : n.scrollTop;
    const max = n.scrollHeight - n.clientHeight;
    // Pass the wheel on to the outer area once this one is at its end, like native scrolling.
    if ((dy > 0 && at < max - 0.5) || (dy < 0 && at > 0.5)) return n;
  }
  return null;
}

function onWheel(e: WheelEvent) {
  if (e.defaultPrevented || e.ctrlKey || e.shiftKey || reduced()) return;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  const lines = e.deltaMode === 1;
  const pages = e.deltaMode === 2;
  // Small pixel deltas come from touchpads and smooth wheels: keep native behaviour.
  if (!lines && !pages && Math.abs(e.deltaY) < 40) return;
  const target = e.target as Element | null;
  if (target?.closest("select, textarea, [data-native-scroll]")) return;
  const el = scrollableParent(target, e.deltaY);
  if (!el) return;
  e.preventDefault();

  const dy = lines ? e.deltaY * 40 : pages ? e.deltaY * el.clientHeight : e.deltaY;
  const max = el.scrollHeight - el.clientHeight;
  let anim = running.get(el);
  if (!anim) {
    anim = { target: el.scrollTop, pos: el.scrollTop, set: el.scrollTop, raf: 0, last: 0 };
    running.set(el, anim);
  }
  anim.target = Math.max(0, Math.min(max, anim.target + dy));
  if (anim.raf) return;
  const a = anim;
  const stop = () => {
    a.raf = 0;
    running.delete(el);
  };
  const step = (now: number) => {
    // Something else scrolled (keyboard, a link, the scrollbar): let it win.
    if (Math.abs(el.scrollTop - a.set) > 2) return stop();
    const dt = a.last ? Math.min(64, now - a.last) : 16;
    a.last = now;
    const diff = a.target - a.pos;
    if (Math.abs(diff) < 0.5) {
      el.scrollTop = a.target;
      return stop();
    }
    a.pos += diff * (1 - Math.exp(-dt / TAU));
    el.scrollTop = a.pos;
    a.set = el.scrollTop;
    a.raf = requestAnimationFrame(step);
  };
  a.raf = requestAnimationFrame(step);
}

/** Cancels the glide when the user grabs the scrollbar, presses keys or clicks a link that scrolls. */
function stopAll(e: Event) {
  const el = (e.target as Element | null)?.closest?.(".main") ?? document.querySelector(".main");
  if (!el) return;
  const a = running.get(el);
  if (a) {
    cancelAnimationFrame(a.raf);
    running.delete(el);
  }
}

export function installSmoothScroll() {
  window.addEventListener("wheel", onWheel, { passive: false, capture: false });
  window.addEventListener("keydown", stopAll, true);
  window.addEventListener("pointerdown", stopAll, true);
}
