import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { calmMotion } from "@/utils/motion";
import { createPortal } from "react-dom";
import { placeTip, type TipSide } from "@/utils/placement";

/* Stellar's one tooltip: `data-tip`, placed by `data-tip-side`; a stray `title` becomes a `data-tip`. */

const DELAY = 500;
/** How soon after one tip closes the next opens straight away. */
const WARM = 300;

interface Shown {
  el: Element;
  text: string;
  side: TipSide;
  instant: boolean;
}

const reducedMotion = () =>
  calmMotion();

/** The nearest element with a tip, turning a native `title` into one on the way. */
function tipTarget(from: EventTarget | null): Element | null {
  let el = from instanceof Element ? from : null;
  while (el && el !== document.documentElement) {
    if (el.hasAttribute("data-tip")) return el.getAttribute("data-tip") ? el : null;
    const title = el.getAttribute("title");
    if (title) {
      el.removeAttribute("title");
      el.setAttribute("data-tip", title);
      if (!el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

export function TooltipLayer() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const cur = useRef<Shown | null>(null);
  cur.current = shown;

  useEffect(() => {
    let timer = 0;
    let pending: Element | null = null;
    let closedAt = 0;

    const show = (el: Element, instant: boolean) => {
      const text = el.getAttribute("data-tip");
      if (!text) return;
      const side = (el.getAttribute("data-tip-side") as TipSide | null) ?? "top";
      setShown({ el, text, side, instant: instant || reducedMotion() });
    };
    const hide = () => {
      window.clearTimeout(timer);
      pending = null;
      if (cur.current) closedAt = performance.now();
      setShown(null);
    };
    const want = (el: Element) => {
      if (cur.current?.el === el || pending === el) return;
      window.clearTimeout(timer);
      // Already reading tips: the next one comes straight away.
      const warm = !!cur.current || performance.now() - closedAt < WARM;
      if (cur.current) {
        cur.current = null;
        setShown(null);
      }
      if (warm) {
        pending = null;
        show(el, true);
        return;
      }
      pending = el;
      timer = window.setTimeout(() => {
        pending = null;
        if (el.isConnected) show(el, false);
      }, DELAY);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = tipTarget(e.target);
      if (el) want(el);
      else if (cur.current || pending) hide();
    };
    const onOut = (e: PointerEvent) => {
      const active = cur.current?.el ?? pending;
      if (!active) return;
      const to = e.relatedTarget as Node | null;
      if (to && active.contains(to)) return;
      // Leaving the window, or going to something with no tip: pointerover sees to the rest.
      if (!to) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (!t || !(t instanceof Element)) return;
      let visible = false;
      try {
        visible = t.matches(":focus-visible");
      } catch {
        visible = false;
      }
      if (!visible) return;
      const el = tipTarget(t);
      if (el) want(el);
    };
    const onBlur = (e: FocusEvent) => {
      const active = cur.current?.el ?? pending;
      if (active && active.contains(e.target as Node)) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (cur.current || pending)) hide();
    };
    const onDown = () => {
      // Pressing is doing, not reading: the tip goes, and doesn't come straight back.
      hide();
      closedAt = 0;
    };

    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", onBlur, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("contextmenu", onDown, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("wheel", hide, { passive: true });
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("focusout", onBlur, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("contextmenu", onDown, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("wheel", hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, []);

  // While a tip shows: it follows its text when that changes, and goes when its element does.
  useEffect(() => {
    if (!shown) return;
    const mo = new MutationObserver(() => {
      if (!shown.el.isConnected) return setShown(null);
      const text = shown.el.getAttribute("data-tip");
      if (!text) setShown(null);
      else if (text !== shown.text) setShown({ ...shown, text, instant: true });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    mo.observe(shown.el, { attributes: true, attributeFilter: ["data-tip"] });
    return () => mo.disconnect();
  }, [shown]);

  useLayoutEffect(() => {
    if (!shown || !ref.current) return setPos(null);
    const r = shown.el.getBoundingClientRect();
    const t = ref.current;
    setPos(
      placeTip(
        { left: r.left, top: r.top, width: r.width, height: r.height },
        { width: t.offsetWidth, height: t.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        shown.side,
      ),
    );
  }, [shown]);

  if (!shown) return null;
  return createPortal(
    <div
      ref={ref}
      className={`tip ${shown.instant ? "tip--instant" : ""}`}
      role="tooltip"
      aria-hidden="true"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden" }}
    >
      {shown.text}
    </div>,
    document.body,
  );
}
