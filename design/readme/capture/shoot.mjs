// Pictures Stellar's real screens for the README cards. Needs puppeteer-core and Chrome; writes out/<name>.png.
// With `npm run dev:app` running: node design/readme/capture/shoot.mjs [name ...]
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
mkdirSync(out, { recursive: true });
const BASE = "http://localhost:1420/design/readme/capture/index.html";
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

export const SHOTS = {
  home: { q: "look=cinematic&art=1&feature=Cyberpunk%202077", route: "/home" },
  // For the Cinematic or Classic card: Home with the game before.
  "home-expedition": { q: "look=cinematic&art=1&feature=Clair%20Obscur:%20Expedition%2033", route: "/home" },
  library: { q: "look=classic&art=1", route: "/library" },
  "library-cinematic": { q: "look=cinematic&art=1", route: "/library" },
  game: { q: "look=classic&art=1", route: "/game/2" },
  stats: { q: "look=classic&art=1", route: "/analytics" },
  "gta-play": { q: "look=cinematic", route: "/gta6" },
  "gta-play-classic": { q: "look=classic", route: "/gta6" },
  "gta-builds": { q: "look=classic", route: "/gta6/builds" },
  "gta-saves": { q: "look=classic", route: "/gta6/saves" },
};

const want = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--hide-scrollbars", "--force-color-profile=srgb"] });
try {
  for (const [name, s] of Object.entries(SHOTS)) {
    if (want.length && !want.includes(name)) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: s.w ?? 1440, height: s.h ?? 900, deviceScaleFactor: 2 });
    await page.goto(`${BASE}?${s.q}#${s.route}`, { waitUntil: "networkidle0", timeout: 60000 });
    // Let the art fade in and the page settle.
    await new Promise((r) => setTimeout(r, s.wait ?? 4000));
    await page.evaluate(() => Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => ((i.onload = i.onerror = r), setTimeout(r, 8000))))));
    await new Promise((r) => setTimeout(r, 800));
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log("pictured", name);
    await page.close();
  }
} finally {
  await browser.close();
}
