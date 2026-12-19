import type { CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { projects as bundled } from "../../../src-tauri/gta_projects.json";
import type { GtaHub, GtaProjectView } from "@/types";
import { gk, ProjectArt } from "./shared";
import "@/styles/gta.css";

/** The hub's builds: the hub's own list once it has loaded, the catalog bundled with Stellar until then. */
export function useHubProjects(): GtaProjectView[] {
  const qc = useQueryClient();
  const live = qc.getQueryData<GtaHub>(gk.hub)?.projects.filter((p) => !p.custom);
  if (live && live.length > 0) return live;
  return (bundled as unknown as GtaProjectView[]).map((p) => ({ ...p, page: "", installed: null, present: false, running: false, busy: false, supported: true, installDir: null }));
}

/** Where the cards sit on the plane, as [column, row]. The first is the one in focus, in the middle. */
const SPOTS: [number, number][] = [
  [1, 1],
  [0, 0],
  [1, 0],
  [2, 0],
  [0, 1],
  [2, 1],
  [0, 2],
  [1, 2],
  [2, 2],
  [3, 0],
  [3, 1],
  [3, 2],
];
/** Card size and the gap between cards on the plane, in px. */
const CARD_W = 236;
const CARD_H = 92;
const GAP_X = 56;
const GAP_Y = 44;
/** How many ticks the meter has, and how many are lit. */
const TICKS = 36;
const LIT = 23;

const at = ([c, r]: [number, number]) => ({ x: c * (CARD_W + GAP_X), y: r * (CARD_H + GAP_Y) });

/** Banner art for the GTA VI hub: builds as cards on an angled plane, wired to the one in focus. */
export function HubPoster() {
  const list = useHubProjects();
  const cards = list.slice(0, SPOTS.length);
  const focus = at(SPOTS[0]);
  const fx = focus.x + CARD_W / 2;
  const fy = focus.y + CARD_H / 2;
  const width = 4 * CARD_W + 3 * GAP_X;
  const height = 3 * CARD_H + 2 * GAP_Y;
  const [fc, fr] = SPOTS[0];
  // Wires run through the gaps between cards, so none crosses a card.
  const gapBelow = (row: number) => (row + 1) * (CARD_H + GAP_Y) - GAP_Y / 2;
  const wires = cards.slice(1).map((p, i) => {
    const [c, r] = SPOTS[i + 1];
    const { x, y } = at(SPOTS[i + 1]);
    const cx = x + CARD_W / 2;
    if (r === fr && Math.abs(c - fc) === 1) {
      const from = c < fc ? x + CARD_W : x;
      const to = c < fc ? focus.x : focus.x + CARD_W;
      return { id: p.id, d: `M${from},${fy} H${to}` };
    }
    const below = r > fr;
    const from = below ? y : y + CARD_H;
    const to = below ? focus.y + CARD_H : focus.y;
    if (c === fc) return { id: p.id, d: `M${cx},${from} V${to}` };
    const gy = gapBelow(below ? fr : fr - 1);
    const start = r === fr ? y : from;
    return { id: p.id, d: `M${cx},${start} V${gy} H${fx} V${to}` };
  });

  return (
    <div className="hub-poster" aria-hidden="true" inert>
      <div className="hub-poster__glow" />
      <div className="hub-poster__view">
        <div className="hub-poster__plane" style={{ width, height }}>
          <svg className="hub-poster__wires" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            {wires.map((w) => (
              <path key={w.id} d={w.d} />
            ))}
          </svg>
          {cards.map((p, i) => {
            const [c, r] = SPOTS[i];
            const { x, y } = at(SPOTS[i]);
            const far = Math.abs(c - SPOTS[0][0]) + Math.abs(r - SPOTS[0][1]);
            const lead = i === 0;
            return (
              <div key={p.id} className={`hub-poster__card ${lead ? "is-lead" : ""}`} style={{ left: x, top: y, width: CARD_W, height: CARD_H, "--far": far } as CSSProperties}>
                <div className="hub-poster__id">
                  <ProjectArt p={p} name={false} className="hub-poster__icon" />
                  <span className="hub-poster__text">
                    <span className="hub-poster__name">{p.name}</span>
                    <span className="hub-poster__line">{p.tagline}</span>
                  </span>
                </div>
                {lead && (
                  <div className="hub-poster__meter">
                    <span className="hub-poster__pct">{Math.round((LIT / TICKS) * 100)}</span>
                    <span className="hub-poster__ticks">
                      {Array.from({ length: TICKS }, (_, t) => (
                        <i key={t} className={t < LIT ? "is-on" : undefined} />
                      ))}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
