import { useLayoutEffect, useRef, useState } from "react";
import { calmMotion } from "@/utils/motion";

/** Folds something shut as it fades, gap included; render it while `drawn`, with `ref` on its outermost element. */
export function useAway<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const [drawn, setDrawn] = useState(open);
  const was = useRef(open);
  const going = useRef<Animation | null>(null);
  if (open && !drawn) setDrawn(true);
  useLayoutEffect(() => {
    if (was.current === open) return;
    was.current = open;
    const el = ref.current;
    if (!el || calmMotion()) {
      if (!open) setDrawn(false);
      return;
    }
    // Turned round on the way: it carries on from how it looks now.
    const now = getComputedStyle(el);
    const mid = going.current?.playState === "running" ? { height: now.height, opacity: now.opacity, marginTop: now.marginTop, marginBottom: now.marginBottom, paddingTop: now.paddingTop, paddingBottom: now.paddingBottom, minHeight: now.minHeight } : null;
    going.current?.cancel();
    const cs = getComputedStyle(el);
    const gap = parseFloat(getComputedStyle(el.parentElement!).rowGap) || 0;
    const last = !el.nextElementSibling;
    const full = { height: `${el.offsetHeight}px`, opacity: "1", marginTop: cs.marginTop, marginBottom: cs.marginBottom, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, minHeight: "0px" };
    const shut = { height: "0px", opacity: "0", marginTop: last ? `${-gap}px` : "0px", marginBottom: last ? "0px" : `${-gap}px`, paddingTop: "0px", paddingBottom: "0px", minHeight: "0px" };
    el.style.overflow = "clip";
    const a = el.animate([mid ?? (open ? shut : full), open ? full : shut], { duration: 300, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: open ? "none" : "forwards" });
    going.current = a;
    a.onfinish = () => {
      el.style.removeProperty("overflow");
      if (!open) setDrawn(false);
    };
  }, [open]);
  return { ref, drawn };
}
