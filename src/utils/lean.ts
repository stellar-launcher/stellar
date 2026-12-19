import type { PointerEvent } from "react";
import { calmMotion } from "@/utils/motion";

const still = () => calmMotion();

/** A cover leans towards the pointer: `onPointerMove={lean}` and `onPointerLeave={unlean}`. */
export function lean(e: PointerEvent<HTMLElement>) {
  if (e.pointerType !== "mouse") return;
  const el = e.currentTarget;
  const art = el.querySelector<HTMLElement>("[data-lean]") ?? el;
  const r = art.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  if (!still()) {
    el.style.setProperty("--rx", `${((0.5 - y) * 7).toFixed(2)}deg`);
    el.style.setProperty("--ry", `${((x - 0.5) * 7).toFixed(2)}deg`);
  }
}

export function unlean(e: PointerEvent<HTMLElement>) {
  const s = e.currentTarget.style;
  s.removeProperty("--rx");
  s.removeProperty("--ry");
}
