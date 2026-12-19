import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Game } from "@/types";
import { GameTile } from "./GameTile";
import { useSetting } from "@/stores/settings";

const VIRTUALIZE_AFTER = 240;

/** The cover size while the slider is held; the setting is saved once on release. */
let preview: number | null = null;
const listeners = new Set<() => void>();
const usePreviewSize = () =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => preview,
  );

/** Shows covers at `size` (null for the saved size) while keeping the cover at the top of the view in place. */
export function previewCoverSize(size: number | null) {
  const main = document.getElementById("main");
  const top = main?.getBoundingClientRect().top ?? 0;
  const tiles = main ? [...main.querySelectorAll<HTMLElement>(".cover-grid > [role=listitem], .cover-grid__row > [role=listitem]")] : [];
  const anchor = tiles.find((t) => t.getBoundingClientRect().bottom > top + 72);
  const before = anchor?.getBoundingClientRect().top;
  flushSync(() => {
    preview = size;
    listeners.forEach((l) => l());
  });
  if (main && anchor?.isConnected && before !== undefined) main.scrollTop += anchor.getBoundingClientRect().top - before;
}

/** The grid's spacing, in step with library.css; `meta` is the height of the name block under a cover. */
const GAPS = { bare: { x: 16, y: 16, meta: 0 }, named: { x: 20, y: 24, meta: 48 } };

type TileAction = Parameters<typeof GameTile>[0]["action"];

/** Responsive cover grid with even gaps, switching to row virtualisation for large libraries. */
export function GameGrid({ games, running, names = true, morph, action }: { games: Game[]; running?: Set<number>; names?: boolean; morph?: boolean; action?: TileAction }) {
  // The smallest a cover gets; covers alone start larger than covers with names under them.
  const saved = useSetting("coverSize");
  const size = usePreviewSize() ?? saved;
  const coverW = Math.round(size * (names ? 0.95 : 1.15));
  const g = names ? GAPS.named : GAPS.bare;
  const style = { "--cover-w": `${coverW}px`, "--grid-x": `${g.x}px`, "--grid-y": `${g.y}px` } as CSSProperties;

  if (games.length <= VIRTUALIZE_AFTER) {
    return (
      <div className={names ? "cover-grid" : "cover-grid cover-grid--bare"} style={style} role="list" aria-label="Games">
        {games.map((x) => (
          <div role="listitem" key={x.id}>
            <GameTile game={x} running={running?.has(x.id)} names={names} morph={morph} action={action} />
          </div>
        ))}
      </div>
    );
  }
  return <VirtualGrid games={games} running={running} names={names} coverW={coverW} action={action} />;
}

function VirtualGrid({ games, running, names, coverW, action }: { games: Game[]; running?: Set<number>; names: boolean; coverW: number; action?: TileAction }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const g = names ? GAPS.named : GAPS.bare;
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const cols = Math.max(1, Math.floor((width + g.x) / (coverW + g.x)));
  const colW = (width - g.x * (cols - 1)) / cols;
  const rowH = colW * (4 / 3) + g.meta + g.y;
  const rows = Math.ceil(games.length / cols);
  const scrollEl = () => document.getElementById("main") as HTMLElement | null;
  const v = useVirtualizer({
    count: rows,
    getScrollElement: scrollEl,
    estimateSize: () => rowH,
    overscan: 4,
    scrollMargin: ref.current?.offsetTop ?? 0,
  });
  // A new width or view changes every row's height.
  useEffect(() => {
    v.measure();
  }, [rowH, v]);
  return (
    <div ref={ref} role="list" aria-label="Games" aria-rowcount={rows} style={{ position: "relative", height: v.getTotalSize() }}>
      {v.getVirtualItems().map((row) => (
        <div
          key={row.key}
          className="cover-grid__row"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${row.start - v.options.scrollMargin}px)`,
            display: "grid",
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            columnGap: g.x,
          }}
        >
          {games.slice(row.index * cols, row.index * cols + cols).map((x) => (
            <div role="listitem" key={x.id}>
              <GameTile game={x} running={running?.has(x.id)} names={names} action={action} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
