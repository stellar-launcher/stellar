import type { ReactNode } from "react";

export interface ChipOption<T extends string> {
  value: T;
  label: ReactNode;
  /** A count after the label, quieter. */
  n?: number | null;
  className?: string;
}

/** A row of filter chips with one chosen; the chosen chip lights up with a quick fade, nothing slides. */
export function Chips<T extends string>({ value, onChange, onPoint, options, label, className = "" }: { value: T; onChange: (v: T) => void; onPoint?: (v: T) => void; options: ChipOption<T>[]; label: string; className?: string }) {
  return (
    <div className={`gchips ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={`chip ${o.className ?? ""}`} aria-pressed={o.value === value} onPointerEnter={onPoint && (() => onPoint(o.value))} onClick={() => onChange(o.value)}>
          {o.label}
          {o.n != null && <span className="gchips__n">{o.n}</span>}
        </button>
      ))}
    </div>
  );
}
