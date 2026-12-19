import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CaretRight, Check } from "@/components/icons";
import { placeSubmenu, type Point, type Size } from "@/utils/placement";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A choice that's on or off: a check shows beside it when on. */
  checked?: boolean;
  /** A smaller menu that opens beside this row. */
  submenu?: MenuEntry[];
}
/** Falsy entries are skipped, so a list can be built with `cond && {...}`. */
export type MenuEntry = MenuItem | "separator" | null | false | undefined;

/** The entries worth drawing: no empty groups, no space at either end or twice in a row. */
export function tidyEntries(items: MenuEntry[]): (MenuItem | "separator")[] {
  const out: (MenuItem | "separator")[] = [];
  for (const it of items) {
    if (!it) continue;
    if (it === "separator") {
      if (out.length && out[out.length - 1] !== "separator") out.push(it);
    } else out.push(it);
  }
  while (out[out.length - 1] === "separator") out.pop();
  return out;
}

const ITEM = "[role^=menuitem]:not([disabled])";

interface PanelProps {
  items: MenuEntry[];
  label: string;
  /** Where the panel goes, once its size is known. */
  place: (size: Size) => Point;
  closing?: boolean;
  /** Opened from the keyboard: no fade, and the first row has focus. */
  instant?: boolean;
  focusFirst?: boolean;
  /** Takes focus itself (not a row), so the arrow keys and Escape work straight away. */
  focusSelf?: boolean;
  /** Pressing a row doesn't take focus from where it is (a text field keeps its selection). */
  keepFocus?: boolean;
  /** A row was chosen, or the menu was dismissed: everything closes. */
  onClose: (restoreFocus: boolean) => void;
  /** For a submenu: back to the row that opened it. */
  onBack?: () => void;
  onPointerEnter?: () => void;
}

/** One panel of a menu, with its submenus. Shared by dropdowns and right click menus. */
export function MenuPanel({ items, label, place, closing, instant, focusFirst = true, focusSelf, keepFocus, onClose, onBack, onPointerEnter }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Point | null>(null);
  const [sub, setSub] = useState<{ index: number; row: HTMLElement; focus: boolean } | null>(null);
  const closeTimer = useRef(0);
  const list = tidyEntries(items);
  const hasChecks = list.some((it) => it !== "separator" && it.checked !== undefined);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(place({ width: el.offsetWidth, height: el.offsetHeight }));
    if (focusFirst) el.querySelector<HTMLElement>(ITEM)?.focus({ preventScroll: true });
    else if (focusSelf) el.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const openSub = (index: number, row: HTMLElement, focus: boolean) => {
    window.clearTimeout(closeTimer.current);
    setSub((s) => (s && s.index === index && !focus ? s : { index, row, focus }));
  };
  const laterCloseSub = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setSub(null), 180);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Keys pressed in a submenu are its own; they don't reach the menu that opened it.
    e.stopPropagation();
    const els = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      els[(n + els.length) % els.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? -1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key === "ArrowRight") {
      const row = document.activeElement as HTMLElement | null;
      const idx = Number(row?.dataset.index);
      const it = list[idx];
      if (row && it && it !== "separator" && it.submenu) {
        e.preventDefault();
        openSub(idx, row, true);
      }
    } else if (e.key === "ArrowLeft" && onBack) {
      e.preventDefault();
      onBack();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (onBack) onBack();
      else onClose(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      onClose(true);
    }
  };

  const subItem = sub ? list[sub.index] : null;

  return (
    <>
      <div
        ref={ref}
        className={`menu ${closing ? "is-closing" : ""} ${instant ? "menu--instant" : ""}`}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 } as CSSProperties}
        onKeyDown={onKeyDown}
        onPointerEnter={onPointerEnter}
        onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
        onContextMenu={(e) => e.preventDefault()}
      >
        {list.map((it, idx) => {
          if (it === "separator") return <div key={idx} className="menu__sep" role="separator" />;
          const isSub = !!it.submenu;
          const subOpen = sub?.index === idx;
          return (
            <button
              key={idx}
              type="button"
              data-index={idx}
              role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
              aria-checked={it.checked !== undefined ? it.checked : undefined}
              aria-haspopup={isSub ? "menu" : undefined}
              aria-expanded={isSub ? subOpen : undefined}
              className={`menu__item ${it.danger ? "menu__item--danger" : ""} ${subOpen ? "is-open" : ""}`}
              disabled={it.disabled}
              tabIndex={-1}
              onPointerEnter={(e) => {
                if (isSub && !it.disabled) openSub(idx, e.currentTarget, false);
                else if (sub) laterCloseSub();
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (isSub) {
                  // From the keyboard (Enter or Space), the submenu takes focus.
                  openSub(idx, e.currentTarget, e.detail === 0);
                  return;
                }
                onClose(false);
                it.onSelect?.();
              }}
            >
              {hasChecks && it.checked !== undefined ? (
                <span className="menu__check" aria-hidden="true">{it.checked && <Check size={14} />}</span>
              ) : (
                it.icon
              )}
              <span className="menu__label">{it.label}</span>
              {isSub && <CaretRight size={13} className="menu__caret" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {sub && subItem && subItem !== "separator" && subItem.submenu && (
        <MenuPanel
          key={`${sub.index}-${sub.focus}`}
          items={subItem.submenu}
          label={subItem.label}
          closing={closing}
          instant={instant || sub.focus}
          focusFirst={sub.focus}
          keepFocus={keepFocus}
          onClose={onClose}
          onPointerEnter={() => window.clearTimeout(closeTimer.current)}
          onBack={() => {
            sub.row.focus();
            setSub(null);
          }}
          place={(size) => {
            const r = sub.row.getBoundingClientRect();
            const p = ref.current!.getBoundingClientRect();
            return placeSubmenu(
              { left: r.left, top: r.top, width: r.width, height: r.height },
              { left: p.left, top: p.top, width: p.width, height: p.height },
              size,
              { width: window.innerWidth, height: window.innerHeight },
            );
          }}
        />
      )}
    </>
  );
}

/** Stays on screen a moment after closing so it can fade out. */
export function useFadeOut(open: boolean, ms = 120) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) return setShown(true);
    const t = window.setTimeout(() => setShown(false), ms);
    return () => window.clearTimeout(t);
  }, [open, ms]);
  return open || shown;
}

interface Props {
  trigger: (props: { onClick: (e: React.MouseEvent) => void; "aria-haspopup": "menu"; "aria-expanded": boolean }) => ReactNode;
  items: MenuEntry[];
  label: string;
  align?: "start" | "end";
}

/** Accessible dropdown menu: arrow keys, Home/End, Escape, click outside. */
export function Menu({ trigger, items, label, align = "end" }: Props) {
  const [open, setOpen] = useState(false);
  const [byKey, setByKey] = useState(false);
  const [gen, setGen] = useState(0);
  const anchor = useRef<HTMLElement | null>(null);
  const mounted = useFadeOut(open);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) anchor.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!t.closest?.(".menu") && !anchor.current?.contains(t)) setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest(".menu"))) setOpen(false);
    };
    const onBlur = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  return (
    <>
      {trigger({
        onClick: (e) => {
          e.stopPropagation();
          anchor.current = e.currentTarget as HTMLElement;
          setByKey(e.detail === 0);
          if (!open) setGen((g) => g + 1);
          setOpen((v) => !v);
        },
        "aria-haspopup": "menu",
        "aria-expanded": open,
      })}
      {mounted &&
        createPortal(
          <MenuPanel
            key={gen}
            items={items}
            label={label}
            closing={!open}
            instant={byKey}
            onClose={close}
            place={(m) => {
              const r = anchor.current!.getBoundingClientRect();
              let left = align === "end" ? r.right - m.width : r.left;
              let top = r.bottom + 6;
              if (top + m.height > window.innerHeight - 8) top = r.top - m.height - 6;
              left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8));
              // Whole pixels, so the menu's text and icons are sharp from the first frame.
              return { top: Math.round(Math.max(8, top)), left: Math.round(left) };
            }}
          />,
          document.body,
        )}
    </>
  );
}
