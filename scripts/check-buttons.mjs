// Checks in a real browser that no button of the setup screens, Stellar Setup or a dialog is ever out of reach.
//   npm run check:buttons        needs Chrome or Edge; CHROME sets another path
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const browserPath = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => p && existsSync(p));
if (!browserPath) {
  console.error("Chrome or Edge is needed for this check. Set CHROME to its path");
  process.exit(1);
}

// From the default window down to what a 1080p laptop has left at 200% scaling, and smaller still.
const SIZES = [[1440, 900], [1280, 720], [1024, 640], [1093, 569], [960, 492], [800, 420]];
const SCALES = [1, 1.25];
const SETUP_SIZES = [[960, 600], [960, 492]];
/** Stops a hung run, so it never holds up a build. */
const LIMIT_MS = 75_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await createServer({ root, logLevel: "error", server: { port: 0, strictPort: false, hmr: false } });
await server.listen();
const base = `http://localhost:${server.httpServer.address().port}`;
const profile = mkdtempSync(join(tmpdir(), "stellar-buttons-"));
const browser = spawn(browserPath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });

/** One page of the browser, driven over its debugging port. */
async function open(port, url, w, h) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      waiting.set(++n, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const size = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const run = async (f, ...args) => {
    const r = await send("Runtime.evaluate", { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await size(w, h);
  await send("Page.navigate", { url });
  return { run, size, close: () => (ws.close(), fetch(`http://127.0.0.1:${port}/json/close/${t.id}`)) };
}

/** In the page: waits for a button and clicks it. */
const click = async (text) => {
  for (let i = 0; i < 400; i++) {
    const b = [...document.querySelectorAll(".ob button:not(:disabled)")].find((x) => x.textContent.trim() === text && !x.closest(".is-leaving, .ob-swap-out, .is-out"));
    if (b) return void b.click();
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`"${text}" never showed. On screen: ${document.body.innerText.slice(0, 200)}`);
};

/** In the page: the buttons that can't be clicked where they are. */
const outOfReach = async (scope, scale) => {
  document.documentElement.style.setProperty("--ui-scale", String(scale));
  await new Promise((r) => setTimeout(r, 120));
  for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish();
  await new Promise((r) => setTimeout(r, 60));
  const seen = [...document.querySelectorAll(scope)].filter((b) => b.checkVisibility({ visibilityProperty: true }) && !b.closest(".ob-swap-out"));
  const bad = seen.flatMap((b) => {
    const r = b.getBoundingClientRect();
    const inside = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return inside && (hit === b || b.contains(hit)) ? [] : [`"${b.textContent.trim() || b.id}" at ${Math.round(r.top)} to ${Math.round(r.bottom)} of ${innerHeight}`];
  });
  return { n: seen.length, bad };
};

const problems = [];
const started = Date.now();
const log = (what) => process.env.VERBOSE && console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${what}`);
let checks = 0;
async function check(page, name, scope, sizes, scales, least = 1) {
  log(name);
  for (const [w, h] of sizes) {
    await page.size(w, h);
    for (const scale of scales) {
      let { n, bad } = await page.run(outOfReach, scope, scale);
      // A busy PC can need a moment longer to show them.
      for (let i = 0; i < 6 && n < least; i++) {
        await wait(400);
        ({ n, bad } = await page.run(outOfReach, scope, scale));
      }
      checks++;
      const at = `${name}, ${w}x${h} at ${scale * 100}%`;
      if (n < least) problems.push(`${at}: ${n} buttons, expected at least ${least}`);
      problems.push(...bad.map((b) => `${at}: ${b}`));
    }
  }
  await page.size(...sizes[0]);
}

async function firstStart(port, games) {
  const page = await open(port, `${base}/tests/layout/index.html?games=${games}`, ...SIZES[0]);
  const actions = ".ob__actions .btn";
  const of = games ? "" : " without games";
  await page.run(click, "Get started");
  await wait(700);
  await check(page, `Make it yours${of}`, actions, SIZES, SCALES, 2);
  await page.run(click, "Back");
  await wait(700);
  await check(page, `Welcome${of}`, actions, SIZES, SCALES);
  await page.run(click, "Skip to finding games");
  await wait(700);
  await check(page, `Find your games${of}`, actions, SIZES, SCALES, 2);
  await page.run(click, "Find my games");
  await page.run(async () => {
    for (let i = 0; i < 400 && ![...document.querySelectorAll(".ob-swap .btn")].some((b) => b.textContent.trim() === "Continue"); i++) await new Promise((r) => setTimeout(r, 25));
  });
  await wait(500);
  await check(page, `Games found${of}`, actions, SIZES, SCALES, games ? 1 : 2);
  await page.run(click, "Continue");
  await wait(700);
  await check(page, `Pick a look${of}`, actions, SIZES, SCALES);
  await page.run(click, games ? "Open my library" : "Open Stellar");
  const left = await page.run(async () => {
    for (let i = 0; i < 400 && document.querySelector(".ob"); i++) await new Promise((r) => setTimeout(r, 25));
    return !!document.querySelector(".ob");
  });
  checks++;
  if (left) problems.push(`Pick a look${of}: the last button doesn't finish setup`);
  if (games) {
    // Any dialog, however long: its buttons stay.
    await page.run(() => {
      const d = document.createElement("div");
      d.className = "dialog-backdrop";
      d.innerHTML = `<div class="dialog"><div class="dialog__header"><h2 class="dialog__title">Long</h2></div><div class="dialog__body">${"<p>A long line of words in a dialog</p>".repeat(80)}</div><div class="dialog__footer"><button class="btn">Cancel</button><button class="btn btn--primary">OK</button></div></div>`;
      document.body.append(d);
    });
    await check(page, "A long dialog", ".dialog__footer .btn", SIZES, SCALES, 2);
  }
  await page.close();
}

/** Stellar Setup's own pages, which is a window of a fixed size. */
async function installer(port, name) {
  const extra = ["remove", "gone"].includes(name) ? "uninstall&" : name === "error" ? "fail&" : "";
  for (const size of SETUP_SIZES) {
    const page = await open(port, `${base}/setup/ui/index.html?${extra}skipintro&rm&page=${name}`, ...size);
    await page.run(async () => {
      for (let i = 0; i < 200 && !document.querySelector(".page.active"); i++) await new Promise((r) => setTimeout(r, 25));
    });
    await wait(300);
    await check(page, `Stellar Setup ${name}`, ".page.active button", [size], [1]);
    await page.close();
  }
}

const stop = setTimeout(() => {
  console.error(`The check didn't finish in ${LIMIT_MS / 1000} seconds`);
  browser.kill();
  process.exit(1);
}, LIMIT_MS);
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await wait(100);
  const port = readFileSync(portFile, "utf8").split("\n")[0].trim();
  log("browser ready");
  await Promise.all([firstStart(port, 14), firstStart(port, 0), ...["welcome", "options", "done", "remove", "gone", "error"].map((p) => installer(port, p))]);
} catch (e) {
  problems.push(e.message);
} finally {
  clearTimeout(stop);
  browser.kill();
  await server.close();
  await wait(400);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Chrome can hold its profile a moment longer; it's in the temporary folder.
  }
}
console.log(problems.length ? `Out of reach:\n  ${problems.join("\n  ")}` : `Every button is in reach (${checks} checks)`);
process.exit(problems.length ? 1 : 0);
