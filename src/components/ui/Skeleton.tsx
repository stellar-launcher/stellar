import { useRef, type CSSProperties } from "react";

/* Skeletons draw the shape of what's coming so nothing jumps, shown only if loading takes a moment. */

function Bone({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <span className={`skel ${className}`} style={style} aria-hidden="true" />;
}

/** Lines of text of uneven length, like a real paragraph or label. */
export function SkelLines({ count = 2, widths }: { count?: number; widths?: number[] }) {
  return (
    <span className="skel-lines">
      {Array.from({ length: count }, (_, i) => (
        <Bone key={i} className={i === 0 ? "skel--line" : "skel--line skel--thin"} style={{ width: `${widths?.[i] ?? (i === 0 ? 58 : 34 + ((i * 17) % 22))}%` }} />
      ))}
    </span>
  );
}

/** A list: a picture on the left (cover, square or none) and two lines beside it. */
export function SkelRows({ count = 3, thumb = "square", card = false, label = "Loading" }: { count?: number; thumb?: "square" | "cover" | "wide" | "none"; card?: boolean; label?: string }) {
  return (
    <div className={`skel-rows ${card ? "skel-rows--card" : ""}`} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skel-row">
          {thumb !== "none" && <Bone className={`skel-thumb skel-thumb--${thumb}`} />}
          <SkelLines widths={[62 - (i % 3) * 12, 36 - (i % 2) * 10]} />
        </div>
      ))}
    </div>
  );
}

/** A grid of covers, sized like the real ones. */
export function SkelCovers({ count = 12, min = 170, wide = false, label = "Loading games" }: { count?: number; min?: number; wide?: boolean; label?: string }) {
  return (
    <div className={`cover-skel-row cover-skel-row--wrap ${wide ? "cover-skel-row--wide" : ""}`} role="status" aria-busy="true" aria-label={label} style={{ ["--cover-min" as string]: `${min}px` }}>
      {Array.from({ length: count }, (_, i) => (
        <Bone key={i} className="cover-skel" />
      ))}
    </div>
  );
}

/** Cards side by side, like drives or saves. */
export function SkelCards({ count = 2, height = 120, min = 300 }: { count?: number; height?: number; min?: number }) {
  return (
    <div className="skel-cards" role="status" aria-busy="true" aria-label="Loading" style={{ ["--skel-min" as string]: `${min}px` }}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skel-card" style={{ height }}>
          <Bone className="skel-thumb skel-thumb--square" />
          <SkelLines widths={[50, 30]} />
          <Bone className="skel-bar" />
        </div>
      ))}
    </div>
  );
}

/** A game page (or a hub or an item in the store): the banner, the action row and two columns. */
export function SkelDetail({ label = "Loading" }: { label?: string }) {
  return (
    <article className="skel-detail" role="status" aria-busy="true" aria-label={label}>
      <div className="hero skel-hero">
        <div className="hero__content skel-hero__content">
          <Bone className="skel-logo" />
          <Bone className="skel--line skel-hero__line" />
          <span className="skel-actions skel-actions--over">
            <Bone className="skel-btn" />
            <Bone className="skel-round" />
            <Bone className="skel-round" />
          </span>
        </div>
      </div>
      {/* In the classic look the buttons sit under the banner, as on the real page. */}
      <span className="skel-actions skel-actions--below">
        <Bone className="skel-btn" />
        <Bone className="skel-round" />
        <Bone className="skel-round" />
      </span>
      <div className="skel-detail__cols">
        <div className="skel-panel">
          <SkelLines count={3} />
          <SkelLines count={2} />
        </div>
        <div className="skel-panel">
          <SkelLines count={3} widths={[44, 60, 38]} />
        </div>
      </div>
    </article>
  );
}

/** The store's front page: the featured stage with its picks beside it, then a row of covers. */
export function SkelStore() {
  return (
    <div className="skel-store" role="status" aria-busy="true" aria-label="Loading the store">
      <div className="featured">
        <div className="featured__stage skel-stage">
          <div className="featured__body">
            <Bone className="skel-logo" />
            <SkelLines widths={[80, 56]} />
            <span className="skel-actions">
              <Bone className="skel-btn" />
            </span>
          </div>
        </div>
        <SkelRows count={5} thumb="cover" />
      </div>
      <Bone className="skel--line skel-heading" />
      <SkelCovers count={6} min={170} />
    </div>
  );
}

/** Stats: the big total with its chart, then two panels. */
export function SkelStats() {
  return (
    <div className="skel-stats" role="status" aria-busy="true" aria-label="Loading your stats">
      <div className="skel-panel skel-chart">
        <span className="skel-chart__head">
          <Bone className="skel-figure" />
          <Bone className="skel--line skel--thin" style={{ width: 180 }} />
        </span>
        <span className="skel-chart__bars">
          {[46, 70, 28, 88, 54, 36, 62].map((h, i) => (
            <Bone key={i} className="skel-chart__bar" style={{ height: `${h}%` }} />
          ))}
        </span>
      </div>
      <div className="skel-detail__cols">
        <div className="skel-panel">
          <SkelRows count={4} thumb="square" />
        </div>
        <div className="skel-panel">
          <SkelRows count={4} thumb="none" />
        </div>
      </div>
    </div>
  );
}

/** A class for content replacing a skeleton: it fades up in place, and cached content gets nothing. */
export function useSettle(loading: boolean) {
  const was = useRef(loading);
  if (loading) was.current = true;
  return !loading && was.current ? "skel-settle" : "";
}
