// Stellar Setup screens, talking to the Rust side through window.ipc (wry). In a browser it simulates instead:
//   ?uninstall  ?nohub  ?installed=0.9.0  ?running  ?fail  ?page=options|installing|done|gone|error  ?at=0.42  ?skipintro  ?rm
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches || params.has("rm");
  const EASE = "cubic-bezier(0.2, 0, 0, 1)";
  if (reduced) document.documentElement.classList.add("rm");
  const W = window.innerWidth;
  const H = window.innerHeight;

  // Icons
  document.querySelectorAll("[data-icon]").forEach((el) => {
    const i = window.ICONS[el.dataset.icon];
    el.innerHTML = `<svg viewBox="0 0 ${i.w} ${i.h}" aria-hidden="true">${i.body}</svg>`;
  });

  // Grain tile, made once.
  (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 160;
    const g = c.getContext("2d");
    const img = g.createImageData(160, 160);
    for (let k = 0; k < img.data.length; k += 4) {
      const v = (Math.random() * 255) | 0;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = v;
      img.data[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    document.querySelector(".grain").style.backgroundImage = `url(${c.toDataURL()})`;
  })();

  // Where the mark and the planet's horizon sit on each page; higher while installing to leave the progress on black.
  const MARK = {
    welcome: { cx: W / 2, cy: 136, size: 64, light: 0.7, horizon: 0.88 },
    options: { cx: W / 2, cy: 66, size: 36, light: 0.4, horizon: 0.92 },
    installing: { cx: W / 2, cy: 226, size: 132, light: 1, horizon: 0.76 },
    done: { cx: W / 2, cy: 136, size: 64, light: 0.9, horizon: 0.88 },
    remove: { cx: W / 2, cy: 66, size: 36, light: 0.4, horizon: 0.92 },
    // Gone: the planet has nearly set.
    gone: { cx: W / 2, cy: 136, size: 64, light: 0.25, horizon: 0.96 },
    error: { cx: W / 2, cy: 136, size: 64, light: 0.4, horizon: 0.88 },
  };

  // The mark glides on the same curve as the planet, for the same time, so they move as one.
  const mark = $("mark");
  const glides = { cx: window.createGlide(MARK.welcome.cx), cy: window.createGlide(MARK.welcome.cy), size: window.createGlide(MARK.welcome.size) };
  const GLIDE_MS = 900;
  let tween = null;
  const field = window.createField($("field"), { reduced, isMoving: () => !!tween });
  function placeMark(m) {
    // Sized by its transform alone: a width is rounded to whole pixels, which made it tremble.
    mark.style.transform = `translate(${m.cx - m.size / 2}px, ${m.cy - m.size / 2}px) scale(${m.size / 132})`;
  }
  function moveMark(to) {
    field.setLight(to.light);
    field.setHorizon(to.horizon);
    if (reduced) return placeMark(to);
    const start = performance.now();
    for (const k in glides) glides[k].go(to[k], start, GLIDE_MS);
    const mine = (tween = {});
    const step = (now) => {
      if (tween !== mine) return;
      placeMark({ cx: glides.cx.at(now), cy: glides.cy.at(now), size: glides.size.at(now) });
      if (now - start < GLIDE_MS) requestAnimationFrame(step);
      else tween = null;
    };
    requestAnimationFrame(step);
  }
  placeMark(MARK.welcome);
  field.setHorizon(MARK.welcome.horizon, true);

  // Backend
  const native = !!(window.ipc && window.ipc.postMessage);
  const post = native ? (msg) => window.ipc.postMessage(JSON.stringify(msg)) : mockPost;

  const state = { page: null, dir: "", desktop: true, autostart: false, installed: null, version: "", busy: false, uninstall: false, library: false, hub: false };

  // Pages
  function go(page, how) {
    const from = state.page && document.querySelector(`[data-page="${state.page}"]`);
    const to = document.querySelector(`[data-page="${page}"]`);
    state.page = page;
    const d = how === "back" ? -1 : 1;
    const shift = how === "up" ? [`translateY(0)`, `translateY(-18px)`, `translateY(18px)`] : [`translateX(0)`, `translateX(${-28 * d}px)`, `translateX(${28 * d}px)`];
    if (from && from !== to) {
      from.classList.remove("active");
      if (reduced) from.style.opacity = "0";
      else from.animate([{ opacity: 1, transform: shift[0] }, { opacity: 0, transform: shift[1] }], { duration: 300, easing: EASE, fill: "forwards" });
    }
    to.classList.add("active");
    if (reduced) to.style.opacity = "1";
    else to.animate([{ opacity: 0, transform: shift[2] }, { opacity: 1, transform: shift[0] }], { duration: 560, delay: from ? 110 : 0, easing: EASE, fill: "both" });
    // The first page is where everything already is: the planet is still rising in.
    if (from || (page !== "welcome" && page !== "remove")) moveMark(MARK[page]);
    else field.setLight(MARK[page].light);
    // The world turns a little with each page: back the other way.
    if (from && from !== to) field.turn(how === "back" ? -1 : 1);
    const primary = to.querySelector("[data-primary]");
    if (primary) setTimeout(() => primary.focus({ preventScroll: true }), reduced ? 0 : 420);
  }

  // Text for this PC
  function applyInit(m) {
    if (m.mode === "uninstall") {
      state.uninstall = true;
      document.title = "Uninstall Stellar";
      $("installing-title").textContent = "Uninstalling Stellar";
      $("error-title").textContent = "Stellar is still here";
      // It opens on this page, so the mark and the planet start where it has them.
      placeMark(MARK.remove);
      for (const k in glides) glides[k] = window.createGlide(MARK.remove[k]);
      field.setHorizon(MARK.remove.horizon, true);
      return;
    }
    state.version = m.version;
    state.installed = m.installed;
    state.dir = m.dir;
    state.desktop = m.desktop;
    state.autostart = m.autostart;
    let title = "Welcome to Stellar";
    let line = "One launcher for every game you own";
    let action = "Install";
    const keep = "Your library stays just as it is";
    if (m.installed) {
      const v = m.installed.version || "An older version";
      if (m.installed.compare === "older") {
        title = "Update Stellar";
        line = `Version ${v} is installed. ${keep}`;
        action = "Update";
      } else if (m.installed.compare === "newer") {
        title = "Reinstall Stellar";
        line = `Stellar ${v} is installed, which is newer than this setup. ${keep}`;
        action = "Reinstall";
      } else {
        title = "Reinstall Stellar";
        line = `Stellar ${v} is already installed. ${keep}`;
        action = "Reinstall";
      }
      $("installing-title").textContent = m.installed.compare === "older" ? "Updating Stellar" : "Installing Stellar";
      $("change").hidden = true;
    }
    $("welcome-title").textContent = title;
    $("welcome-line").textContent = line;
    $("install").textContent = action;
    $("install2").textContent = action;
    if (m.running) {
      $("welcome-note").textContent = "Stellar closes for a moment while it updates";
      $("welcome-note").hidden = false;
    }
    setDir(m.dir);
    setSwitch($("desktop"), m.desktop);
    setSwitch($("autostart"), m.autostart);
  }
  const sizeText = (n) => (n >= 1e9 ? `${(n / 1073741824).toFixed(n >= 1e10 ? 0 : 1)} GB` : `${Math.max(1, Math.round(n / 1048576))} MB`);
  /** What there is to delete, once it's been counted. */
  function applyData(m) {
    $("library-value").textContent = `Playtime, collections and settings (${sizeText(m.library)})`;
    $("hub-row").hidden = !m.hasHub;
    $("hub-value").textContent = `${sizeText(m.hub)} and ${m.elsewhere ? "builds in other folders stay" : "they can't be brought back"}`;
  }
  function choose(key) {
    setSwitch($(key), (state[key] = !state[key]));
    $("remove").textContent = state.library || state.hub ? "Uninstall and delete" : "Uninstall";
  }
  function setDir(dir) {
    state.dir = dir;
    $("dir").textContent = dir;
    $("dir").title = dir;
  }
  function setSwitch(el, on) {
    el.setAttribute("aria-checked", on ? "true" : "false");
  }

  // Progress
  const prog = { target: 0, shown: 0, last: 0, done: false, running: false };
  function progressLoop(now) {
    const dt = Math.min(64, now - (prog.last || now));
    prog.last = now;
    prog.shown = reduced ? prog.target : prog.shown + (prog.target - prog.shown) * (1 - Math.exp(-dt / 320));
    if (prog.target - prog.shown < 0.0015) prog.shown = prog.target;
    $("fill").style.transform = `scaleX(${prog.shown})`;
    const pct = Math.floor(prog.shown * 100);
    $("pct").textContent = `${pct}%`;
    $("track").setAttribute("aria-valuenow", String(pct));
    // Uninstalling, the light goes out instead.
    field.setEnergy(state.uninstall ? 0.6 * (1 - prog.shown) : prog.shown);
    if (prog.done && prog.shown >= 1) {
      prog.running = false;
      setTimeout(() => {
        busy(false);
        // Done: the light settles lower, so the words stand on calm black.
        field.setEnergy(state.uninstall ? 0.08 : 0.4);
        go(state.uninstall ? "gone" : "done", "up");
      }, reduced ? 0 : 420);
      return;
    }
    if (prog.running) requestAnimationFrame(progressLoop);
  }
  let statusText = "Preparing";
  function setStatus(text) {
    if (text === statusText) return;
    statusText = text;
    const el = $("status");
    if (reduced) return void (el.textContent = text);
    el.classList.add("swap");
    setTimeout(() => {
      el.textContent = statusText;
      el.classList.remove("swap");
    }, 200);
  }
  function busy(on) {
    state.busy = on;
    document.body.classList.toggle("busy", on);
  }

  function startInstall() {
    if (state.busy) return;
    busy(true);
    prog.target = prog.shown = 0;
    prog.done = false;
    prog.running = true;
    prog.last = 0;
    statusText = state.uninstall ? "Closing Stellar" : "Preparing";
    $("status").textContent = statusText;
    $("fill").style.transform = "scaleX(0)";
    go("installing", "up");
    requestAnimationFrame(progressLoop);
    if (state.uninstall) post({ cmd: "uninstall", library: state.library, hub: state.hub });
    else post({ cmd: "install", dir: state.dir, desktop: state.desktop, autostart: state.autostart });
  }

  // Messages from Rust
  window.setup = {
    receive(m) {
      switch (m.type) {
        case "init":
          applyInit(m);
          start();
          break;
        case "data":
          applyData(m);
          break;
        case "folder":
          setDir(m.dir);
          break;
        case "progress":
          prog.target = Math.max(prog.target, m.value);
          setStatus(m.step);
          break;
        case "done":
          prog.target = 1;
          prog.done = true;
          if (state.uninstall)
            $("gone-line").textContent = m.left
              ? "Some of your data was in use and is still in its folder"
              : state.library
                ? "Thanks for playing"
                : "Your library is still here if you come back";
          setStatus("Finishing");
          break;
        case "error":
          prog.running = false;
          busy(false);
          field.setEnergy(0);
          $("error-line").textContent = m.message;
          go("error", "up");
          break;
      }
    },
  };

  // Intro: the mark fades in where it stands, then the words.
  let started = false;
  function start() {
    if (started) return;
    started = true;
    const jump = params.get("page");
    if (jump && jump !== "welcome") return previewJump(jump);
    go(state.uninstall ? "remove" : "welcome");
    const reveal = () => {
      mark.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduced ? 1 : 700, easing: EASE, fill: "forwards" });
      setTimeout(() => document.body.classList.remove("intro"), reduced ? 0 : 160);
    };
    if (reduced || params.has("skipintro")) {
      mark.style.opacity = "1";
      document.body.classList.remove("intro");
      return;
    }
    setTimeout(reveal, 250);
  }

  // Controls
  $("install").onclick = startInstall;
  $("install2").onclick = startInstall;
  $("remove").onclick = startInstall;
  $("library").onclick = () => choose("library");
  $("hub").onclick = () => choose("hub");
  $("keep").onclick = () => post({ cmd: "close" });
  $("bye").onclick = () => post({ cmd: "close" });
  $("options").onclick = () => go("options");
  $("back").onclick = () => go("welcome", "back");
  $("change").onclick = () => post({ cmd: "pick", dir: state.dir });
  $("desktop").onclick = () => setSwitch($("desktop"), (state.desktop = !state.desktop));
  $("autostart").onclick = () => setSwitch($("autostart"), (state.autostart = !state.autostart));
  $("retry").onclick = startInstall;
  $("open").onclick = () => post({ cmd: "open" });
  $("finish").onclick = () => post({ cmd: "close" });
  $("quit").onclick = () => post({ cmd: "close" });
  $("close").onclick = () => !state.busy && post({ cmd: "close" });
  $("minimise").onclick = () => post({ cmd: "minimise" });

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button, .panel")) return;
    post({ cmd: "drag" });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.page === "options") go("welcome", "back");
    if (e.key === "Enter" && !(document.activeElement && document.activeElement.tagName === "BUTTON")) {
      const p = document.querySelector(".page.active [data-primary]");
      if (p) p.click();
    }
  });
  document.addEventListener("contextmenu", (e) => e.preventDefault());

  // Wait for the font and the mark so the first frame is right.
  Promise.all([document.fonts.load('600 46px "Geist"'), mark.decode ? mark.decode().catch(() => {}) : 0]).then(() => post({ cmd: "ready" }));

  // Browser simulation
  function mockPost(msg) {
    const r = (m) => setTimeout(() => window.setup.receive(m), 0);
    switch (msg.cmd) {
      case "ready": {
        if (params.has("uninstall")) {
          r({ type: "init", mode: "uninstall", version: "1.0.0", preview: true });
          setTimeout(() => window.setup.receive({ type: "data", library: 31e6, hub: 15.2e9, hasHub: !params.has("nohub"), elsewhere: params.has("elsewhere") }), 300);
          break;
        }
        const v = params.get("installed");
        const cmp = v ? (v === "1.0.0" ? "same" : v > "1.0.0" ? "newer" : "older") : null;
        r({ type: "init", version: "1.0.0", preview: true, installed: v ? { version: v, compare: cmp } : null, dir: "C:\\Users\\Alex\\AppData\\Local\\Stellar", desktop: true, autostart: false, running: params.has("running") });
        break;
      }
      case "pick":
        r({ type: "folder", dir: "D:\\Games\\Stellar" });
        break;
      case "uninstall":
      case "install": {
        const stop = params.has("at") ? parseFloat(params.get("at")) : 2;
        const steps = state.uninstall ? [["Closing Stellar", 0, 0.12, 500], ["Removing Stellar", 0.12, 0.3, 900], ["Deleting your data", 0.3, 1, 1800]] : [["Preparing", 0, 0.08, 900], ["Copying files", 0.08, 0.92, 3800], ["Finishing", 0.92, 1, 1300]];
        let i = 0;
        let t0 = performance.now();
        const tick = () => {
          const [step, a, b, ms] = steps[i];
          const u = Math.min(1, (performance.now() - t0) / ms);
          const v = a + (b - a) * u;
          if (v >= stop) return r({ type: "progress", value: stop, step });
          if (params.has("fail") && i === 1 && u > 0.55) return r({ type: "error", message: "Close Stellar if it's open and try again" });
          r({ type: "progress", value: v, step });
          if (u >= 1) {
            i++;
            t0 = performance.now();
            if (i === steps.length) return r({ type: "done", dir: "C:\\Users\\Alex\\AppData\\Local\\Stellar" });
          }
          setTimeout(tick, 60);
        };
        tick();
        break;
      }
      default:
        console.log("setup:", msg.cmd);
    }
  }

  function previewJump(page) {
    mark.style.opacity = "1";
    document.body.classList.remove("intro");
    if (page === "installing") return startInstall();
    if (page === "error") {
      go("welcome");
      return window.setup.receive({ type: "error", message: "Close Stellar if it's open and try again" });
    }
    go(page);
    if (page === "done") field.setEnergy(0.4);
  }
})();
