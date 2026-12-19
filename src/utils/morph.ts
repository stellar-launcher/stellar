import { calmMotion } from "@/utils/motion";

/** Elements with `data-morph` ("width", "height" or "both") glide to their new size instead of snapping. */
const last = new WeakMap<Element, { w: number; h: number }>();
const moving = new WeakSet<Element>();
const MS = 260;
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

const ro = new ResizeObserver((entries) => {
  for (const e of entries) {
    const el = e.target as HTMLElement;
    const box = e.borderBoxSize?.[0];
    const w = box ? box.inlineSize : el.offsetWidth;
    const h = box ? box.blockSize : el.offsetHeight;
    const was = last.get(el);
    if (moving.has(el)) continue;
    last.set(el, { w, h });
    if (!was || calmMotion() || !el.isConnected) continue;
    const mode = el.dataset.morph || "width";
    const dw = mode !== "height" && Math.abs(w - was.w) >= 1;
    const dh = mode !== "width" && Math.abs(h - was.h) >= 1;
    if (!dw && !dh) continue;
    // Only real changes of content: a hidden element (0 by 0) appearing isn't one.
    if ((dw && (was.w === 0 || w === 0)) || (dh && (was.h === 0 || h === 0))) continue;
    const from: Keyframe = { overflow: "hidden" };
    const to: Keyframe = { overflow: "hidden" };
    if (dw) {
      from.width = `${was.w}px`;
      to.width = `${w}px`;
    }
    if (dh) {
      from.height = `${was.h}px`;
      to.height = `${h}px`;
    }
    moving.add(el);
    const a = el.animate([from, to], { duration: MS, easing: EASE });
    const done = () => {
      moving.delete(el);
      last.set(el, { w: el.offsetWidth, h: el.offsetHeight });
    };
    a.finished.then(done, done);
  }
});

const watched = new WeakSet<Element>();
function watch(root: ParentNode) {
  for (const el of root.querySelectorAll("[data-morph]")) {
    if (watched.has(el)) continue;
    watched.add(el);
    ro.observe(el, { box: "border-box" });
  }
}

let installed = false;
/** Starts watching every `[data-morph]` element, now and as they appear. Call once. */
export function installMorph() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  watch(document);
  new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (!(n instanceof Element)) continue;
        if (n.matches("[data-morph]") && !watched.has(n)) {
          watched.add(n);
          ro.observe(n, { box: "border-box" });
        }
        watch(n);
      }
      if (m.type === "attributes" && m.target instanceof Element && m.target.matches("[data-morph]") && !watched.has(m.target)) {
        watched.add(m.target);
        ro.observe(m.target, { box: "border-box" });
      }
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-morph"] });
}
