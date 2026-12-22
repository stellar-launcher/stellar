import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/games.css";
import "./styles/stats.css";
import "./styles/store.css";
import "./styles/library.css";
import "./styles/home.css";
import "./styles/motion.css";
import "./styles/onboarding.css";
import "./styles/look.css";
import "./styles/overlays.css";
import { installSmoothScroll } from "./utils/smoothScroll";

installSmoothScroll();

// Stellar's own font comes first: its files are on this PC, and text in another one would change under the player.
const font = Promise.all(["400", "500", "600", "700"].map((w) => document.fonts.load(`${w} 14px Geist`))).catch(() => []);
const longest = new Promise((r) => setTimeout(r, 400));

void Promise.race([font, longest]).then(() =>
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
