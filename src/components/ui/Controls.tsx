import { useEffect, useState, useRef, type ReactNode, type ButtonHTMLAttributes, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
  badge?: number;
  outline?: boolean;
  size?: "sm" | "md";
}

/** Icon-only button with an accessible label and Stellar's tooltip (Tooltip.tsx). */
export function IconButton({ label, children, badge, outline, size = "md", className = "", ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      className={`icon-btn ${outline ? "icon-btn--outline" : ""} ${size === "sm" ? "icon-btn--sm" : ""} ${className}`}
      {...rest}
    >
      {children}
      {!!badge && <span className="icon-btn__dot" aria-hidden="true">{badge > 99 ? "99+" : badge}</span>}
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; icon?: ReactNode; iconOnly?: boolean; disabled?: boolean; tip?: string }[];
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.iconOnly ? o.label : undefined}
          data-tip={o.tip ?? (o.iconOnly ? o.label : undefined)}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {!o.iconOnly && o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty" role="status">
      {icon && (
        <span className="empty__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="empty__title">{title}</div>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
      {hint && <div className="stat__hint">{hint}</div>}
    </div>
  );
}

/** A value shown ahead of the real one, dropped when the real value changes or after a few seconds. */
function useHeld<T>(real: T): [{ v: T } | null, (v: T) => void] {
  const [held, setHeld] = useState<{ v: T } | null>(null);
  useEffect(() => setHeld(null), [real]);
  useEffect(() => {
    if (!held) return;
    const t = window.setTimeout(() => setHeld(null), 4000);
    return () => window.clearTimeout(t);
  }, [held]);
  return [held, (v) => setHeld({ v })];
}

/** Stellar's slider; `commitOnRelease` applies on let go and `quiet` dims the filled part. */
export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  format = (v) => String(v),
  commitOnRelease,
  disabled,
  quiet,
  onDrag,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  label: string;
  format?: (v: number) => string;
  commitOnRelease?: boolean;
  disabled?: boolean;
  quiet?: boolean;
  /** The value under the pointer while dragging, and null when the drag ends. */
  onDrag?: (v: number | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  // What was let go of stays shown until the new value arrives, so a background save never snaps back.
  const [held, setHeld] = useHeld(value);
  const shown = drag ?? (held ? held.v : value);
  const pct = Math.min(100, Math.max(0, ((shown - min) / (max - min || 1)) * 100));
  const snap = (v: number) => {
    const n = Math.round((v - min) / step) * step + min;
    return Math.min(max, Math.max(min, Number(n.toFixed(6))));
  };
  const fromX = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return snap(min + ((x - r.left) / r.width) * (max - min));
  };
  const move = (v: number) => {
    setDrag(v);
    onDrag?.(v);
    if (!commitOnRelease && v !== value) onChange(v);
  };
  const end = () => {
    setDrag(null);
    onDrag?.(null);
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    move(fromX(e.clientX));
  };
  const up = () => {
    if (drag !== null && (commitOnRelease || quiet) && (drag !== value || quiet)) {
      setHeld(drag);
      onChange(drag);
    }
    end();
  };
  const key = (e: KeyboardEvent) => {
    const big = Math.max(step, (max - min) / 10);
    const next =
      e.key === "ArrowRight" || e.key === "ArrowUp" ? shown + step
      : e.key === "ArrowLeft" || e.key === "ArrowDown" ? shown - step
      : e.key === "PageUp" ? shown + big
      : e.key === "PageDown" ? shown - big
      : e.key === "Home" ? min
      : e.key === "End" ? max
      : null;
    if (next === null) return;
    e.preventDefault();
    const v = snap(next);
    if (v !== value || quiet) {
      setHeld(v);
      onChange(v);
    }
  };
  return (
    <div
      ref={track}
      className="slider"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={format(shown)}
      aria-disabled={disabled || undefined}
      data-dragging={drag !== null || undefined}
      data-quiet={(quiet && drag === null && held === null) || undefined}
      data-end={pct > 94 || undefined}
      style={{ "--p": pct } as React.CSSProperties}
      onPointerDown={down}
      onPointerMove={(e) => drag !== null && move(fromX(e.clientX))}
      onPointerUp={up}
      onPointerCancel={end}
      onKeyDown={key}
    >
      <span className="slider__on" aria-hidden="true" />
      <span className="slider__off" aria-hidden="true">
        <span className="slider__stop" />
      </span>
      <span className="slider__handle" aria-hidden="true" />
      {/* Beside the handle, not inside it: the handle thins while held, and the number must not. */}
      <span className="slider__bubble" aria-hidden="true">{format(shown)}</span>
    </div>
  );
}

/** An amount with a slider and a box for the exact number; `value` null means the default, named by `defaultLabel`. */
export function Dial({
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
  label,
  defaultLabel = "Default",
  defaultAt,
}: {
  value: number | null;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number | null) => void;
  label: string;
  defaultLabel?: string;
  /** Where the default sits on the slider, shown dimmed while no value is chosen. */
  defaultAt?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  // Shown at once; the real value follows when the setting is saved.
  const [held, setHeld] = useHeld(value);
  const now = held ? held.v : value;
  const commit = (v: number | null) => {
    if (v === now) return;
    setHeld(v);
    onChange(v);
  };
  return (
    <div className="amount">
      <Slider
        value={now ?? defaultAt ?? max}
        min={min}
        max={max}
        step={step}
        label={label}
        quiet={now === null}
        format={(v) => `${v} ${unit}`.trim()}
        commitOnRelease
        onDrag={setDrag}
        onChange={(v) => commit(v)}
      />
      <div className="amount__field">
        <input
          className="input amount__input"
          inputMode="numeric"
          aria-label={`${label}${unit ? ` in ${unit}` : ""}`}
          placeholder="Default"
          value={text ?? (drag !== null ? String(drag) : now === null ? "" : String(now))}
          onFocus={(e) => {
            setText(now === null ? "" : String(now));
            requestAnimationFrame(() => e.target.select());
          }}
          onChange={(e) => setText(e.target.value.replace(min < 0 ? /(?!^-)[^\d]/g : /[^\d]/g, ""))}
          onBlur={() => {
            if (text !== null) commit(text === "" || text === "-" ? null : Math.min(max, Math.max(min, Number(text))));
            setText(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setText(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        {unit && <span className="amount__unit">{unit}</span>}
      </div>
      <button type="button" className="btn btn--ghost btn--sm amount__reset" data-hidden={now === null || undefined} tabIndex={now === null ? -1 : 0} onClick={() => commit(null)}>
        {defaultLabel}
      </button>
    </div>
  );
}
