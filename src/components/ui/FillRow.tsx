import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/** One row of equal-width items, rendering only those that fit at `minItem` so none are hidden in the tab order. */
export function FillRow<T>({
  items,
  minItem,
  gap = 16,
  className = "cover-row",
  style,
  render,
  label,
}: {
  items: T[];
  minItem: number;
  gap?: number;
  className?: string;
  style?: CSSProperties;
  render: (item: T) => ReactNode;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = width ? Math.max(1, Math.floor((width + gap) / (minItem + gap))) : Math.max(1, items.length);
  return (
    <div
      ref={ref}
      className={className}
      style={{ ...style, columnGap: gap, gridAutoFlow: "row", gridTemplateColumns: `repeat(${fit}, minmax(0, 1fr))` }}
      role="list"
      aria-label={label}
    >
      {items.slice(0, fit).map((it, i) => (
        <div role="listitem" key={i} style={{ minWidth: 0 }}>
          {render(it)}
        </div>
      ))}
    </div>
  );
}
