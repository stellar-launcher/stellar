import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { MenuPanel, tidyEntries, useFadeOut, type MenuEntry } from "./Menu";
import { placeAtPoint } from "@/utils/placement";

/* Right click menus: open one with `openContextMenu(e, items)` or the `useContextMenus` resolver. */

interface Open {
  x: number;
  y: number;
  items: MenuEntry[];
  label: string;
  /** Opened from the keyboard (the menu key or Shift F10): no fade. */
  instant: boolean;
  /** Where focus was, to go back to when the menu closes from the keyboard. */
  returnTo: HTMLElement | null;
  /** Leaves focus where it is (a text field keeps its caret and selection). */
  keepFocus: boolean;
  id: number;
}

let nextId = 1;
const useCtx = create<{ menu: Open | null; open: (m: Omit<Open, "id">) => void; close: () => void }>((set) => ({
  menu: null,
  open: (m) => set({ menu: { ...m, id: nextId++ } }),
  close: () => set({ menu: null }),
}));

/** Events already given a menu by a component's own handler. */
const handled = new WeakSet<Event>();

type AnyMouse = MouseEvent | React.MouseEvent;
const native = (e: AnyMouse): MouseEvent => ("nativeEvent" in e ? e.nativeEvent : e);

/** Was it the keyboard's menu key rather than the mouse? */
export function fromKeyboard(e: MouseEvent) {
  const pt = (e as PointerEvent).pointerType;
  return pt === "" || (e.clientX === 0 && e.clientY === 0 && e.screenX === 0 && e.screenY === 0);
}

/** Opens a menu where the pointer is (or under the focused element, from the keyboard). */
export function openContextMenu(e: AnyMouse, items: MenuEntry[], label = "Actions", opts: { keepFocus?: boolean } = {}) {
  const ev = native(e);
  e.preventDefault();
  e.stopPropagation();
  handled.add(ev);
  if (!tidyEntries(items).length) return;
  const keyboard = fromKeyboard(ev);
  let { clientX: x, clientY: y } = ev;
  if (keyboard) {
    const r = (ev.target as Element).getBoundingClientRect();
    x = r.left + Math.min(24, r.width / 2);
    y = r.top + Math.min(r.height, 40);
  }
  const active = document.activeElement;
  useCtx.getState().open({ x, y, items, label, instant: keyboard, returnTo: active instanceof HTMLElement ? active : null, keepFocus: !!opts.keepFocus });
}

export const closeContextMenu = () => useCtx.getState().close();

export type ContextResolver = (target: Element, e: MouseEvent) => { items: MenuEntry[]; label: string; keepFocus?: boolean } | null;

/** Takes over right click for the whole app. `resolve` decides the menu for what was clicked. */
export function useContextMenus(resolve: ContextResolver) {
  const latest = useRef(resolve);
  latest.current = resolve;
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      // In development, Shift and right click still opens the WebView's menu, for Inspect.
      if (import.meta.env.DEV && e.shiftKey) return;
      e.preventDefault();
      if (handled.has(e)) return;
      const target = e.target instanceof Element ? e.target : null;
      // Right click inside an open menu does nothing.
      if (!target || target.closest(".menu")) return;
      const found = latest.current(target, e);
      if (found) openContextMenu(e, found.items, found.label, { keepFocus: found.keepFocus });
      else closeContextMenu();
    };
    document.addEventListener("contextmenu", onContext);
    return () => document.removeEventListener("contextmenu", onContext);
  }, []);
}

/** Draws the open right click menu. Mounted once, in the app shell. */
export function ContextMenuHost() {
  const menu = useCtx((s) => s.menu);
  const close = useCtx((s) => s.close);
  // The last menu, kept while it fades out.
  const [last, setLast] = useState<Open | null>(menu);
  if (menu && menu !== last) setLast(menu);
  const mounted = useFadeOut(!!menu);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".menu")) close();
    };
    // A menu that left focus where it was still closes with Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(document.activeElement as Element | null)?.closest?.(".menu")) {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest(".menu"))) close();
    };
    const onWheel = (e: WheelEvent) => {
      if (!(e.target instanceof Element && e.target.closest(".menu"))) close();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu, close]);

  const shown = menu ?? last;
  if (!mounted || !shown) return null;
  return createPortal(
    <MenuPanel
      key={shown.id}
      items={shown.items}
      label={shown.label}
      closing={!menu}
      instant={shown.instant}
      focusFirst={shown.instant && !shown.keepFocus}
      focusSelf={!shown.keepFocus}
      keepFocus={shown.keepFocus}
      onClose={(restore) => {
        close();
        if (restore && shown.returnTo?.isConnected) shown.returnTo.focus({ preventScroll: true });
      }}
      place={(size) => placeAtPoint(shown.x, shown.y, size, { width: window.innerWidth, height: window.innerHeight })}
    />,
    document.body,
  );
}
