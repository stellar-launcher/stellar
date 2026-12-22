import { picturesOnTheWay } from "@/components/game/CachedImage";

/** A slow disk or download never keeps the page away longer than this. */
const LONGEST_MS = 1200;

/** Everything on the first screen of the page is there: its data, its logo and its pictures. */
function pageReady(main: HTMLElement) {
  if (!main.firstElementChild?.clientHeight || picturesOnTheWay() > 0) return false;
  const inView = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  if ([...main.querySelectorAll('[aria-busy="true"]')].some((e) => !e.closest("button") && inView(e))) return false;
  return [...main.querySelectorAll("img")].every((i) => i.complete || !inView(i));
}

/**
 * When Stellar opens, the title bar and the rail are there at once and the page fades in as one piece when it's
 * ready. Without this its text stood alone on an empty screen first and moved up as the logo came in (motion.css).
 */
export function openPage() {
  const root = document.documentElement;
  root.dataset.opening = "wait";
  let done = false;
  const show = () => {
    if (done) return;
    done = true;
    root.dataset.opening = "show";
    window.setTimeout(() => delete root.dataset.opening, 400);
  };
  let calm = 0;
  const look = () => {
    const main = document.getElementById("main");
    // A few looks in a row: what one step of loading brings in often asks for the next.
    calm = main && pageReady(main) ? calm + 1 : 0;
    if (calm >= 3) show();
    else if (!done) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  // By the clock, as a window that isn't drawn yet has no frames to count.
  window.setTimeout(show, LONGEST_MS);
}
