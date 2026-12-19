import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CaretDown, Check } from "@/components/icons";

interface Option {
  value: string;
  label: ReactNode;
  text: string;
  disabled?: boolean;
}

interface Props {
  value: string | number;
  /** Shaped like a native change event, so a `<select>` swaps over without touching its handler. */
  onChange: (e: { target: { value: string } }) => void;
  /** `<option value>` elements, written the same way as inside a native select. */
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

function readOptions(children: ReactNode): Option[] {
  const out: Option[] = [];
  const walk = (nodes: ReactNode) =>
    Children.forEach(nodes, (c) => {
      if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(c)) return;
      if (c.type === "option") {
        const text = textOf(c.props.children);
        out.push({ value: String(c.props.value ?? text), label: c.props.children, text, disabled: c.props.disabled });
      } else {
        walk(c.props.children);
      }
    });
  walk(children);
  return out;
}

/** Stellar's own dropdown: opens under the button (above if no room), with arrow keys, Home, End, typing and Escape. */
export function Select({ value, onChange, children, className = "input", style, id, disabled, "aria-label": ariaLabel }: Props) {
  const options = readOptions(children);
  const current = options.find((o) => o.value === String(value));
  const [open, setOpen] = useState(false);
  // Stays on screen a moment after closing so it can fade out.
  const [shown, setShown] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();

  useEffect(() => {
    if (open) return setShown(true);
    const t = window.setTimeout(() => setShown(false), 120);
    return () => window.clearTimeout(t);
  }, [open]);

  const pick = (v: string) => {
    setOpen(false);
    button.current?.focus();
    if (v !== String(value)) onChange({ target: { value: v } });
  };

  // Where the list goes: under the button, or above when more fits there, on whole pixels for sharp text.
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const r = button.current.getBoundingClientRect();
    const full = list.current.scrollHeight + 2;
    const below = window.innerHeight - r.bottom - 14;
    const above = r.top - 14;
    const up = full > below && above > below;
    const maxHeight = Math.max(120, Math.min(full, up ? above : below, 340));
    const width = Math.max(Math.round(r.width), 150);
    const left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - width - 8)));
    setPos({ top: Math.round(up ? r.top - Math.min(full, maxHeight) - 6 : r.bottom + 6), left, width, maxHeight });
    const el = list.current.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.current.querySelector<HTMLElement>("[role=option]:not(:disabled)");
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const gone = () => setOpen(false);
    document.addEventListener("mousedown", away);
    // The page scrolling under an open list would leave it hanging in the air.
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, [open]);

  /** The option a typed letter (or a few, typed quickly) leads to. */
  const byTyping = (key: string, from: number) => {
    const now = Date.now();
    typed.current = { text: now - typed.current.at < 700 ? typed.current.text + key.toLowerCase() : key.toLowerCase(), at: now };
    const want = typed.current.text;
    const order = [...options.keys()].map((i) => (i + from + (want.length === 1 ? 1 : 0)) % options.length);
    return order.find((i) => !options[i].disabled && options[i].text.toLowerCase().startsWith(want));
  };

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
    } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing on the closed button picks straight away, as a native select does.
      const i = byTyping(e.key, Math.max(0, options.findIndex((o) => o.value === String(value))));
      if (i !== undefined) pick(options[i].value);
    }
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const els = [...(list.current?.querySelectorAll<HTMLElement>("[role=option]:not(:disabled)") ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    const go = (el?: HTMLElement) => {
      e.preventDefault();
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowDown") go(els[Math.min(i + 1, els.length - 1)]);
    else if (e.key === "ArrowUp") go(els[Math.max(i - 1, 0)]);
    else if (e.key === "Home" || e.key === "PageUp") go(els[0]);
    else if (e.key === "End" || e.key === "PageDown") go(els[els.length - 1]);
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const at = options.findIndex((o) => o.value === (document.activeElement as HTMLElement | null)?.dataset.value);
      const n = byTyping(e.key, Math.max(0, at));
      if (n !== undefined) go(list.current?.querySelector<HTMLElement>(`[data-i="${n}"]`) ?? undefined);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        id={id}
        className={`select ${className}`}
        style={style}
        disabled={disabled}
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onButtonKey}
      >
        <span className="select__value">{current?.label ?? " "}</span>
        <CaretDown size={14} className="select__caret" aria-hidden="true" />
      </button>
      {(open || shown) &&
        createPortal(
          <div
            ref={list}
            id={listId}
            className={`menu select-menu ${open ? "" : "is-closing"}`}
            role="listbox"
            aria-label={ariaLabel}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: pos?.width, maxHeight: pos?.maxHeight }}
            onKeyDown={onListKey}
          >
            {options.map((o, i) => (
              <button
                key={o.value}
                type="button"
                role="option"
                className="menu__item select-menu__item"
                aria-selected={o.value === String(value)}
                disabled={o.disabled}
                data-value={o.value}
                data-i={i}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  pick(o.value);
                }}
              >
                <span className="select-menu__label">{o.label}</span>
                <Check size={15} className="select-menu__check" aria-hidden="true" />
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
