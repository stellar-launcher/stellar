import { useLayoutEffect, useRef, type RefObject } from "react";
import { calmMotion } from "@/utils/motion";

type Box = { el: HTMLElement; top: number; left: number; width: number; height: number };
type Snap = { box: HTMLElement; items: Map<string, Box>; h: number };

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** The soft focus things come into and go out of, like the rolling numbers. */
const BLUR = "blur(3px)";
/** Further than this, in pixels, and it fades across instead of gliding. */
const FAR = 280;

function snapOf(box: HTMLElement): Snap {
  const items = new Map<string, Box>();
  for (const el of box.querySelectorAll<HTMLElement>(":scope > [data-move-key]")) {
    items.set(el.dataset.moveKey!, { el, top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight });
  }
  return { box, items, h: box.offsetHeight };
}

/** Animates a list or grid as it changes: stays glide, new focus in, gone blur out (`data-move-key` per child); `plain` leaves the blur out, whose first use costs a frame or ten. */
export function useListMoves(ref: RefObject<HTMLElement | null>, deps: unknown[], plain = false) {
  const snap = useRef<Snap | null>(null);
  // Things also move between changes (a row opens, a resize): compare with where they are now.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fresh = () => {
      if (ref.current) snap.current = snapOf(ref.current);
    };
    const ro = new ResizeObserver(fresh);
    ro.observe(box);
    window.addEventListener("resize", fresh);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fresh);
    };
  });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) {
      snap.current = null;
      return;
    }
    const before = snap.current;
    const now = snapOf(box);
    snap.current = now;
    // A new list (its page swapped for another) has nothing to move from.
    if (!before || before.box !== box || calmMotion()) return;
    // Its own layer, so the fading copies of what's gone can sit under everything that stays.
    box.style.isolation = "isolate";
    const move: KeyframeAnimationOptions = { duration: 300, easing: EASE };

    // Something travelling a long way fades out and in instead: a long glide reads as a jumble.
    const far = new Set<string>();
    for (const [k, it] of now.items) {
      const was = before.items.get(k);
      if (was && Math.hypot(was.left - it.left, was.top - it.top) > FAR) far.add(k);
    }
    const top = box.getBoundingClientRect().top;
    const seen = (b: { top: number; height: number }) => top + b.top < window.innerHeight && top + b.top + b.height > 0;
    const coming = [...now.items].filter(([k]) => far.has(k) || !before.items.has(k));
    const going = [...before.items].filter(([k, b]) => (!now.items.has(k) || far.has(k)) && seen(b));
    // With many at once the soft focus is left out: blurring dozens of cards a frame stutters.
    const light = plain || coming.length + going.length > 14;

    if (Math.abs(before.h - now.h) >= 1) {
      // Clipped while it resizes, with rows packed at the top, so fading copies don't spill and grids don't relayout.
      const keep = { overflow: box.style.overflow, alignContent: box.style.alignContent };
      box.style.overflow = "clip";
      box.style.overflowClipMargin = "6px";
      box.style.alignContent = "start";
      const grow = box.animate([{ height: `${before.h}px` }, { height: `${now.h}px` }], move);
      const done = () => {
        box.style.overflow = keep.overflow;
        box.style.alignContent = keep.alignContent;
        box.style.removeProperty("overflow-clip-margin");
      };
      grow.finished.then(done, done);
    }

    let fresh = 0;
    for (const [k, it] of now.items) {
      const was = far.has(k) ? undefined : before.items.get(k);
      if (!was) {
        // In reading order, a breath apart, never a long wait; only what can be seen animates.
        if (!seen(it)) continue;
        const from: Keyframe = light ? { opacity: 0, transform: "translateY(6px)" } : { opacity: 0, transform: "translateY(6px)", filter: BLUR };
        const to: Keyframe = light ? { opacity: 1, transform: "none" } : { opacity: 1, transform: "none", filter: "blur(0px)" };
        it.el.animate([from, to], {
          duration: 260,
          delay: 60 + Math.min(fresh++, 5) * 22,
          easing: "cubic-bezier(0.23, 1, 0.32, 1)",
          fill: "backwards",
        });
        continue;
      }
      const dx = was.left - it.left;
      const dy = was.top - it.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      // A longer glide softens a touch on the way, like motion blur, and is sharp where it lands.
      const soft = !light && Math.hypot(dx, dy) > 40;
      it.el.animate(
        soft
          ? [
              { transform: `translate(${dx}px, ${dy}px)`, filter: "blur(0px)" },
              { filter: "blur(1.5px)", offset: 0.35 },
              { transform: "none", filter: "blur(0px)" },
            ]
          : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        move,
      );
    }

    // What's gone fades where it stood, as its last picture; only what was on screen, at most a screenful.
    for (const [, was] of going.slice(0, 24)) {
      const ghost = was.el.cloneNode(true) as HTMLElement;
      // A copy would replay its own fade-ins (art, text) as it fades out: those are turned off.
      ghost.classList.add("list-ghost");
      ghost.setAttribute("aria-hidden", "true");
      ghost.removeAttribute("data-move-key");
      ghost.inert = true;
      // Under the list (zIndex -1 in its own layer): what stays glides over it, never under it.
      Object.assign(ghost.style, { position: "absolute", top: `${was.top}px`, left: `${was.left}px`, width: `${was.width}px`, height: `${was.height}px`, margin: "0", pointerEvents: "none", zIndex: "-1" });
      box.appendChild(ghost);
      // Into soft focus as it fades, quicker than what comes in; many at once just fade.
      const out = ghost.animate(
        light
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [
              { opacity: 1, transform: "none", filter: "blur(0px)" },
              { opacity: 0, transform: "scale(0.97)", filter: BLUR },
            ],
        { duration: light ? 140 : 180, easing: "ease-out", fill: "forwards" },
      );
      const gone = () => ghost.remove();
      out.finished.then(gone, gone);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
