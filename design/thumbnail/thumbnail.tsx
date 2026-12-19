// Stellar 1.0's 16:9 thumbnail: the demo library's covers line a tunnel that fades into the dark.
import type { CSSProperties } from "react";
import ReactDOM from "react-dom/client";
import covers from "./covers.json";
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "./thumbnail.css";

const ART = covers.filter((c) => c.title !== "Grand Theft Auto VI").map((c) => c.src);
const PER_RING = 12;
const RINGS = 9;

function Tunnel() {
  const tiles = [];
  let n = 0;
  for (let r = 0; r < RINGS; r++) {
    for (let k = 0; k < PER_RING; k++) {
      // Each ring turned half a step from the last, so the covers interlock like bricks.
      const angle = (360 / PER_RING) * (k + (r % 2) * 0.5) + 8;
      const src = ART[(n * 5 + r * 3) % ART.length];
      n++;
      tiles.push(<img key={`${r}-${k}`} className="tile" src={src} alt="" style={{ "--a": `${angle}deg`, "--r": r } as CSSProperties} />);
    }
  }
  return <div className="tunnel">{tiles}</div>;
}

function Thumbnail() {
  return (
    <div className="thumb">
      <div className="sky" />
      <div className="scene">
        <Tunnel />
      </div>
      <div className="glow" />
      <div className="thumb__body">
        <h1 className="thumb__title">
          Stellar <span>1.0</span>
        </h1>
        <p className="thumb__line">Every game on your PC, together in one calm place</p>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Thumbnail />);
