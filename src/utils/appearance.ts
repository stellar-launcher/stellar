import { contrastText } from "@/utils/format";
import type { Settings } from "@/stores/settings";

const asks = (query: string) => window.matchMedia(query).matches;

/** Puts the look and accessibility settings on the document; done before the first frame, so nothing jumps into place. */
export function applyAppearance(s: Settings) {
  const root = document.documentElement;
  const theme = s.theme === "system" ? (asks("(prefers-color-scheme: dark)") ? "dark" : "light") : s.theme;
  root.dataset.theme = theme;
  root.dataset.contrast = s.highContrast ? "high" : "normal";
  root.dataset.density = s.density;
  root.dataset.motion = s.reducedMotion === "on" || (s.reducedMotion === "system" && asks("(prefers-reduced-motion: reduce)")) ? "reduced" : "full";
  root.dataset.focus = s.strongFocus ? "strong" : "normal";
  root.dataset.cinematic = s.cinematic ? "on" : "off";
  // Keep the neutral default readable on the light theme.
  const accent = theme === "light" && s.accent.toLowerCase() === "#e5e5e5" ? "#18181b" : s.accent;
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-contrast", contrastText(accent));
  // For what lies on dark artwork whatever the theme.
  root.style.setProperty("--accent-on-art", s.accent);
  root.style.setProperty("--accent-on-art-contrast", contrastText(s.accent));
  root.style.setProperty("--ui-scale", String(s.uiScale));
  root.style.setProperty("--font-scale", String(s.fontScale));
}
