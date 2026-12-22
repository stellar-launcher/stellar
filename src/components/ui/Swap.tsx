import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { calmMotion } from "@/utils/motion";

const OUT_MS = 130;
const GLIDE: KeyframeAnimationOptions = { duration: 320, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };

/**
 * The height going from one view's to the next, and only then: something opening inside a view moves by itself, and
 * a second height animated around it would hold it back and then jump. Another view on the way carries on from here.
 */
function useGlide(id: string, on: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const tall = useRef(0);
  const going = useRef<Animation | null>(null);
  const was = useRef(id);
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    const ro = new ResizeObserver(() => (tall.current = parseFloat(getComputedStyle(el).height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);
  useLayoutEffect(() => {
    if (was.current === id) return;
    was.current = id;
    const el = box.current;
    if (!on || !el || !tall.current || calmMotion()) return;
    const from = going.current?.playState === "running" ? parseFloat(getComputedStyle(el).height) : tall.current;
    // Held at the old height while the new one is measured, so the page is never shorter for a moment and scrolls up.
    el.style.height = `${from}px`;
    going.current?.cancel();
    const to = (el.lastElementChild as HTMLElement).offsetHeight;
    if (Math.abs(to - from) >= 1) going.current = el.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" }], GLIDE);
    el.style.removeProperty("height");
  }, [id, on]);
  return box;
}

/** One view handing over to another in the same place: the old one fades away under the new one, never a blank in between. */
export function Swap({
  id,
  children,
  className = "",
  glide,
  at,
}: {
  id: string;
  children: ReactNode;
  className?: string;
  /** Something stands under it: its height glides, so that moves along instead of snapping. */
  glide?: boolean;
  /** Its place in a row of tabs: the views then move the way you went. */
  at?: number;
}) {
  const [now, setNow] = useState(id);
  const [leaving, setLeaving] = useState<{ id: string; node: ReactNode } | null>(null);
  // The first view just stands there; its page brings it in.
  const [swapped, setSwapped] = useState(false);
  const [way, setWay] = useState(0);
  const last = useRef({ children, at });
  const box = useGlide(id, !!glide);
  if (now !== id) {
    setNow(id);
    setSwapped(true);
    setWay(at === undefined || last.current.at === undefined ? 0 : Math.sign(at - last.current.at));
    setLeaving(calmMotion() ? null : { id: now, node: last.current.children });
  }
  useEffect(() => {
    last.current = { children, at };
  });
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(null), OUT_MS);
    return () => window.clearTimeout(t);
  }, [leaving]);
  return (
    <div className="swap" ref={box} data-way={way ? "" : undefined} style={way ? ({ "--way": way } as CSSProperties) : undefined}>
      {/* The same element as before by its key, so nothing in it starts over while it goes. */}
      {leaving && leaving.id !== id && (
        <div key={leaving.id} className={`swap__out ${className}`} aria-hidden="true" inert>
          {leaving.node}
        </div>
      )}
      <div key={id} className={`${swapped ? "swap__in" : ""} ${className}`}>
        {children}
      </div>
    </div>
  );
}
