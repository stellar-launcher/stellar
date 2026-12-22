// Stellar's own colour picker: a swatch opening a panel with a strength and brightness square, a hue bar and a hex field.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";

type Hsv = { h: number; s: number; v: number };

function hexToHsv(hex: string): Hsv {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0xe5e5e5;
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (k: number) => {
    const x = (k + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(x, 4 - x, 1));
  };
  return `#${[f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function ColorPicker({
  value,
  onChange,
  onPreview,
  label,
  checked,
}: {
  value: string;
  onChange: (hex: string) => void;
  /** While dragging: shows the colour without keeping it. */
  onPreview?: (hex: string) => void;
  label: string;
  /** The colour in use is this custom one, not one of the swatches beside it. */
  checked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const [hex, setHex] = useState(value);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const current = hsvToHex(hsv);

  // Opening starts from the colour in use.
  useEffect(() => {
    if (!open) return;
    setHsv(hexToHsv(value));
    setHex(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Placed under the swatch, kept inside the window.
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const w = 248;
    const h = panel.current?.offsetHeight ?? 300;
    const below = r.bottom + 10 + h < window.innerHeight;
    setPos({ left: Math.min(window.innerWidth - w - 12, Math.max(12, r.left + r.width / 2 - w / 2)), top: below ? r.bottom + 10 : r.top - 10 - h });
  }, [open]);

  const close = (refocus = false) => {
    if (!open || closing) return;
    setClosing(true);
    window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      if (refocus) trigger.current?.focus();
    }, 120);
  };

  // A click outside or Escape closes it.
  useEffect(() => {
    if (!open) return;
    const down = (e: globalThis.PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !trigger.current?.contains(t)) close();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(true);
      }
    };
    // It stands on its own, so it goes when its swatch moves away under it.
    const moved = (e: Event) => {
      if (!(e.target instanceof Node) || !panel.current?.contains(e.target)) close();
    };
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  });

  const show = (next: Hsv) => {
    setHsv(next);
    const x = hsvToHex(next);
    setHex(x);
    onPreview?.(x);
  };
  const keep = (next: Hsv = hsv) => onChange(hsvToHex(next));

  // Dragging in the square or along the bar: the pointer stays captured until it's let go.
  const drag = (read: (e: PointerEvent<HTMLDivElement>, el: DOMRect) => Hsv) => ({
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      show(read(e, el.getBoundingClientRect()));
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) show(read(e, e.currentTarget.getBoundingClientRect()));
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      e.currentTarget.releasePointerCapture(e.pointerId);
      keep(read(e, e.currentTarget.getBoundingClientRect()));
    },
  });
  const area = drag((e, r) => ({ ...hsv, s: clamp((e.clientX - r.left) / r.width), v: 1 - clamp((e.clientY - r.top) / r.height) }));
  const bar = drag((e, r) => ({ ...hsv, h: clamp((e.clientX - r.left) / r.width) * 360 }));

  // The arrows move them too, a little at a time (further with Shift).
  const nudge = (e: KeyboardEvent, change: (step: number) => Hsv | null) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const next = change(step);
    if (!next) return;
    e.preventDefault();
    show(next);
    keep(next);
  };

  const typed = (text: string) => {
    setHex(text);
    const t = text.trim().startsWith("#") ? text.trim() : `#${text.trim()}`;
    if (/^#[0-9a-f]{6}$/i.test(t)) {
      const next = hexToHsv(t);
      setHsv(next);
      onPreview?.(t.toLowerCase());
      onChange(t.toLowerCase());
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="radio"
        aria-checked={!!checked}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={label}
        className="swatch cpick__swatch"
        data-custom={checked || undefined}
        style={checked ? { background: value } : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      />
      {open &&
        createPortal(
          <div ref={panel} className="cpick" data-closing={closing || undefined} role="dialog" aria-label={label} style={{ top: pos.top, left: pos.left }}>
            <div
              className="cpick__area"
              style={{ background: `hsl(${hsv.h} 100% 50%)` }}
              role="slider"
              tabIndex={0}
              aria-label="Strength and brightness"
              aria-valuetext={`${Math.round(hsv.s * 100)}% strength, ${Math.round(hsv.v * 100)}% brightness`}
              onKeyDown={(e) =>
                nudge(e, (k) =>
                  e.key === "ArrowLeft" ? { ...hsv, s: clamp(hsv.s - k) } : e.key === "ArrowRight" ? { ...hsv, s: clamp(hsv.s + k) } : e.key === "ArrowUp" ? { ...hsv, v: clamp(hsv.v + k) } : e.key === "ArrowDown" ? { ...hsv, v: clamp(hsv.v - k) } : null,
                )
              }
              {...area}
            >
              <span className="cpick__thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: current }} />
            </div>
            <div
              className="cpick__hue"
              role="slider"
              tabIndex={0}
              aria-label="Hue"
              aria-valuemin={0}
              aria-valuemax={360}
              aria-valuenow={Math.round(hsv.h)}
              onKeyDown={(e) => nudge(e, (k) => (e.key === "ArrowLeft" ? { ...hsv, h: (hsv.h - k * 360 + 360) % 360 } : e.key === "ArrowRight" ? { ...hsv, h: (hsv.h + k * 360) % 360 } : null))}
              {...bar}
            >
              <span className="cpick__thumb cpick__thumb--hue" style={{ left: `${(hsv.h / 360) * 100}%`, background: `hsl(${hsv.h} 100% 50%)` }} />
            </div>
            <div className="cpick__foot">
              <span className="cpick__now" style={{ background: current }} aria-hidden="true" />
              <input
                className="input cpick__hex"
                value={hex}
                spellCheck={false}
                aria-label="Hex code"
                maxLength={7}
                onChange={(e) => typed(e.target.value)}
                onBlur={() => setHex(current)}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
