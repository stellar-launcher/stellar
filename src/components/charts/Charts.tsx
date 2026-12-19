// Minimal monochrome SVG charts, each with a visually hidden data table for screen readers.

import { useState } from "react";

export interface Datum {
  label: string;
  value: number;
  hint?: string;
}

function DataTable({ caption, data, format }: { caption: string; data: Datum[]; format: (v: number) => string }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Label</th>
          <th scope="col">Value</th>
        </tr>
      </thead>
      <tbody>
        {data.map((d) => (
          <tr key={d.label}>
            <th scope="row">{d.label}</th>
            <td>{format(d.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function BarChart({
  data,
  height = 180,
  format = (v) => String(v),
  caption,
  highlightLast,
}: {
  data: Datum[];
  height?: number;
  format?: (v: number) => string;
  caption: string;
  highlightLast?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const w = 100 / Math.max(1, data.length);
  return (
    <figure style={{ margin: 0 }}>
      <div style={{ position: "relative", height }} aria-hidden="true">
        <svg width="100%" height={height} preserveAspectRatio="none" viewBox={`0 0 100 ${height}`}>
          {[0.25, 0.5, 0.75, 1].map((t) => (
            <line key={t} x1="0" x2="100" y1={height - t * (height - 24) - 18} y2={height - t * (height - 24) - 18} stroke="var(--border-subtle)" strokeWidth="0.3" vectorEffect="non-scaling-stroke" />
          ))}
          {data.map((d, i) => {
            const h = (d.value / max) * (height - 24);
            const accent = hover === i || (highlightLast && i === data.length - 1);
            return (
              <rect
                key={d.label}
                x={i * w + w * 0.18}
                width={w * 0.64}
                y={height - 18 - h}
                height={Math.max(h, d.value > 0 ? 1.5 : 0)}
                rx="0.8"
                fill={accent ? "var(--accent)" : "var(--text-3)"}
                opacity={accent ? 1 : 0.55}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            );
          })}
        </svg>
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, display: "flex" }}>
          {data.map((d, i) => (
            <span
              key={d.label}
              style={{
                width: `${w}%`,
                textAlign: "center",
                fontSize: 11,
                color: "var(--text-3)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                visibility: data.length > 16 && i % Math.ceil(data.length / 8) !== 0 ? "hidden" : "visible",
              }}
            >
              {d.label}
            </span>
          ))}
        </div>
        {hover !== null && (
          <div
            className="tooltip"
            style={{ position: "absolute", left: `${(hover + 0.5) * w}%`, top: 0, translate: "-50% 0" }}
          >
            {data[hover].hint ?? data[hover].label}: {format(data[hover].value)}
          </div>
        )}
      </div>
      <DataTable caption={caption} data={data} format={format} />
    </figure>
  );
}
