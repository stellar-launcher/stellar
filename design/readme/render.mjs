// Writes the README's images into .github/readme/ at twice the scale. Needs puppeteer-core and Chrome.
// With `npm run dev:app` running, and capture/data.js and capture/out/ made first:
//   node design/readme/render.mjs [name ...]   (all of them, or only the ones named)
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, ".github/readme");
mkdirSync(out, { recursive: true });
const BASE = "http://localhost:1420/design/readme";
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const names = process.argv.slice(2);
const wanted = (id) => !names.length || names.includes(id);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const images = (page) => page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => ((i.onload = i.onerror = r), setTimeout(r, 10000)))))));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--hide-scrollbars", "--force-color-profile=srgb"] });
try {
  // The banner: the 1.0 thumbnail's tunnel without its gradients. A photo, so JPEG.
  if (wanted("banner")) {
    const b = await browser.newPage();
    await b.setViewport({ width: 960, height: 540, deviceScaleFactor: 2 });
    await b.goto(`${BASE}/banner.html`, { waitUntil: "networkidle0", timeout: 60000 });
    await images(b);
    await settle(1500);
    await b.screenshot({ path: join(out, "banner.jpg"), type: "jpeg", quality: 90 });
    console.log("banner");
  }

  // The cards, the real screens and the button, at twice the scale: round corners, so PNG.
  const c = await browser.newPage();
  await c.setViewport({ width: 2000, height: 1600, deviceScaleFactor: 2 });
  await c.goto(`${BASE}/cards.html`, { waitUntil: "networkidle0", timeout: 60000 });
  await images(c);
  await c.evaluate(() => (document.body.style.background = "transparent"));
  await settle(2500);
  for (const id of ["library", "looks", "performance", "playtime", "gta-heading", "screen", "screen-gta", "download"]) {
    if (!wanted(id)) continue;
    const el = await c.$(`#${id}`);
    const target = id === "download" ? await el.$("a") : el;
    await target.screenshot({ path: join(out, `${id}.png`), omitBackground: true });
    console.log(id);
  }
} finally {
  await browser.close();
}
