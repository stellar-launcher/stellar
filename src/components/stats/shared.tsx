import { ChevronDown, ChevronUp } from "@/components/icons";
import { formatDuration } from "@/utils/format";
// Small pieces shared by the Stats pages, plus the stat card parts the Fortnite island stats reuse.
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Play time to the nearest minute, the way the rest of Stellar writes it: "45 min", "2 h 5 min". */
export function fmtDur(sec: number) {
  if (!(sec > 0)) return "0 min";
  return formatDuration(Math.max(1, Math.round(sec / 60)) * 60);
}

/** A tooltip drawn on top of everything (rendered into <body>), so no card can cover it. */
type TipState = { x: number; y: number; body: ReactNode } | null;
export type Tip = {
  show: (el: Element, body: ReactNode) => void;
  hide: () => void;
  node: ReactNode;
};
export function useTip(): Tip {
  const [tip, setTip] = useState<TipState>(null);
  useEffect(() => {
    if (!tip) return;
    const off = () => setTip(null);
    window.addEventListener("scroll", off, true);
    return () => window.removeEventListener("scroll", off, true);
  }, [tip]);
  const show = (el: Element, body: ReactNode) => {
    const r = el.getBoundingClientRect();
    setTip({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top), body });
  };
  const hide = () => setTip(null);
  const node = tip
    ? createPortal(
        <div className="float-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
          {tip.body}
        </div>,
        document.body,
      )
    : null;
  return { show, hide, node };
}

// ------------------------------------------------------------------ stat cards (island stats)

export function Delta({ value, label }: { value: number | null; label: string }) {
  if (value == null) return <span className="delta">{label}</span>;
  return (
    <span className={`delta ${value >= 0 ? "delta--up" : "delta--down"}`}>
      {value >= 0 ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />} {Math.abs(value)}% <span className="delta__vs">{label}</span>
    </span>
  );
}

/** A thin trend line. */
export function Spark({ values }: { values: number[] }) {
  const W = 120;
  const H = 40;
  const max = Math.max(1, ...values);
  const line = values.map((v, i) => `${i ? "L" : "M"}${((i / Math.max(1, values.length - 1)) * W).toFixed(1)},${(H - 3 - (v / max) * (H - 8)).toFixed(1)}`).join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={line} className="spark__line" pathLength={1} />
    </svg>
  );
}

export function Ring({ frac, label }: { frac: number; label: string }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" aria-hidden="true">
      <svg viewBox="0 0 48 48">
        <circle cx="24" cy="24" r={r} className="ring__track" />
        <circle cx="24" cy="24" r={r} className="ring__val" style={{ strokeDasharray: `${c * Math.min(1, frac)} ${c}` }} />
      </svg>
      <span>{label}</span>
    </div>
  );
}

export function StatCard({ title, aside, value, children }: { title: string; aside?: ReactNode; value: ReactNode; children?: ReactNode }) {
  return (
    <section className="scard">
      <header className="scard__head">
        <span>{title}</span>
      </header>
      <div className="scard__row">
        <div className="scard__value">{value}</div>
        {aside && <div className="scard__aside">{aside}</div>}
      </div>
      <div className="scard__foot">{children}</div>
    </section>
  );
}
