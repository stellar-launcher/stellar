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

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
