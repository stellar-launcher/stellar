/** Whether to keep things still: Stellar's Reduce motion setting decides (data-motion on <html>), else Windows. */
export function calmMotion(): boolean {
  const m = document.documentElement.dataset.motion;
  return m ? m === "reduced" : matchMedia("(prefers-reduced-motion: reduce)").matches;
}
