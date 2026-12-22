import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { calmMotion } from "@/utils/motion";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Clock, ImageIcon, Minus, Sparkles, Tag, X } from "@/components/icons";
import { PlatformLogo } from "@/components/game/PlatformLogo";
import { Switch } from "@/components/ui/Controls";
import { Stage } from "@/components/onboarding/Stage";
import { Discovery } from "@/components/onboarding/Discovery";
import { LookSetting } from "@/components/appearance/LookPicker";
import { flyIntoLibrary } from "@/components/onboarding/finale";
import { canTransition } from "@/utils/viewTransition";
import { stillMove } from "@/app/nav";
import mark from "@/assets/stellar-mark.svg";
import { useSettings, useSetting, ALL_PLATFORMS, type Settings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useQueryClient } from "@tanstack/react-query";
import { qk, useVisibleGames } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { PLATFORMS } from "@/utils/platforms";
import type { Platform } from "@/types";

type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

const LAUNCHERS: Platform[] = ALL_PLATFORMS.filter((p) => p !== "standalone");

const CHOICES: { k: BoolKey; icon: typeof Clock; title: string; text: string }[] = [
  { k: "trackPlaytime", icon: Clock, title: "Playtime", text: "Measured while a game runs" },
  { k: "fetchArtwork", icon: ImageIcon, title: "Artwork and details", text: "Covers and info for every game" },
  { k: "storeEnabled", icon: Tag, title: "Store prices", text: "Deals and wishlist price drops" },
  { k: "updateChecks", icon: Sparkles, title: "Stellar updates", text: "New versions as they ship" },
];

/** Stagger index for a child: each one fades in a beat after the one before it. */
const at = (i: number) => ({ "--i": i }) as CSSProperties;

const OUT_MS = 260;

/** First start: welcome, your choices, then finding your games, ending with the covers flying into the library. */
export function Onboarding() {
  const done = useSettings((st) => st.s.onboardingDone);
  const set = useSettings((st) => st.set);
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [leaving, setLeaving] = useState(false);
  const [closing, setClosing] = useState(false);
  // Shown from the very first frame on first start, so nothing of the app shows first; from Settings it fades in.
  const [instant, setInstant] = useState(!done);
  const root = useRef<HTMLDivElement>(null);
  // The app behind the welcome isn't laid out or drawn (it would cost frames) until games are found.
  const [behindReady, setBehindReady] = useState(false);
  useEffect(() => {
    const html = document.documentElement;
    if (!done && !behindReady) html.dataset.obCover = "";
    else delete html.dataset.obCover;
    return () => void delete html.dataset.obCover;
  }, [done, behindReady]);
  const [busy, setBusy] = useState(false);
  // Every move between pages sends the stars rushing past: up going forward, down going back.
  const [warp, setWarp] = useState<{ n: number; dir: 1 | -1 }>({ n: 0, dir: 1 });
  // While it looks for games the planet rises until its edge is just above the words.
  const [raise, setRaise] = useState(0);
  // The pixel light over the horizon: faint while you get started, rising as games are found.
  const [scanLight, setScanLight] = useState(0.14);
  const timer = useRef(0);

  // Opened again from Settings: it starts from the first step.
  useEffect(() => {
    if (done) {
      setInstant(false);
      setBehindReady(false);
      return;
    }
    setStep(0);
    setLeaving(false);
    setClosing(false);
    setBusy(false);
  }, [done]);

  useEffect(() => () => clearTimeout(timer.current), []);

  /** The step leaves as one piece, then the next one arrives from the side it was asked for. */
  function go(next: number) {
    if (leaving || next === step) return;
    setDir(next > step ? 1 : -1);
    setWarp((w) => ({ n: w.n + 1, dir: next > step ? 1 : -1 }));
    setLeaving(true);
    timer.current = window.setTimeout(() => {
      setStep(next);
      setLeaving(false);
    }, OUT_MS);
  }

  // Enter moves forward, so the whole intro works from the keyboard.
  useEffect(() => {
    if (done) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && step < 2 && !(e.target instanceof HTMLButtonElement)) go(step + 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (done) return null;

  /** Opens a page behind the welcome, with no motion when `still`. */
  const goBehind = (to: string, still = true) => {
    if (window.location.hash.replace(/^#/, "").split("?")[0] === to) return;
    stillMove.next = still;
    nav(to);
  };

  const finish = (to?: string) => {
    if (closing) return;
    setClosing(true);
    setBehindReady(true);
    const el = root.current;
    const fly = to === "/library" && !!el && canTransition();
    // The page changes behind the welcome while it still covers the window, so with no motion.
    if (to) goBehind(to, fly);
    // Into the library: the stage fades away and the covers fly to their tiles.
    if (fly && el) {
      void flyIntoLibrary(el, el.querySelector<HTMLElement>(".ob-fan")).then((land) => {
        // The welcome goes first, then the landed covers fade into their tiles, so nothing hitches.
        set("onboardingDone", true);
        requestAnimationFrame(() => requestAnimationFrame(land));
      });
      return;
    }
    el?.classList.add("is-closing");
    timer.current = window.setTimeout(() => set("onboardingDone", true), 520);
  };

  return createPortal(
    <div ref={root} className="ob" data-instant={instant || undefined} data-theme="dark" role="dialog" aria-modal="true" aria-labelledby="ob-title">
      <Stage intro busy={busy} warp={warp} raise={step === 2 ? raise : 0} light={step === 2 ? scanLight : step === 0 ? 0.16 : 0.08} />
      {/* While the planet is raised its lower half sinks into the dark, keeping the bottom quiet. */}
      <div className="ob__sink" data-on={(step === 2 && raise > 0) || undefined} aria-hidden="true" />
      <div className="ob__grain" aria-hidden="true" />
      <div className="ob__drag" data-tauri-drag-region />

      <div className="ob__top">
        <div className="ob__progress" role="progressbar" aria-label="Setup progress" aria-valuemin={1} aria-valuemax={3} aria-valuenow={step + 1}>
          {[0, 1, 2].map((i) => (
            <span key={i}>
              <i data-on={i <= step || undefined} />
            </span>
          ))}
        </div>
        {isDesktop && (
          <div className="ob__window">
            <button className="icon-btn icon-btn--sm" aria-label="Minimise" onClick={() => getCurrentWindow().minimize()}>
              <Minus size={16} />
            </button>
            <button className="icon-btn icon-btn--sm" aria-label="Close" onClick={() => getCurrentWindow().close()}>
              <X size={16} />
            </button>
          </div>
        )}
      </div>

      <div key={step} className={`ob__step ${leaving ? "is-leaving" : ""}`} style={{ "--dir": dir } as CSSProperties}>
        {step === 0 && <Welcome onNext={() => go(1)} onSkip={() => go(2)} />}
        {step === 1 && <Choices onBack={() => go(0)} onNext={() => go(2)} />}
        {step === 2 && <FindGames onBusy={setBusy} onLight={setScanLight} onRaise={setRaise} onBack={() => go(1)} onDone={finish} onFound={() => {
              setBehindReady(true);
              if (canTransition()) goBehind("/library");
            }} />}
      </div>
    </div>,
    document.body,
  );
}

function Welcome({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  return (
    <div className="ob-welcome">
      <img className="ob-welcome__mark ob-fade" style={at(0)} src={mark} alt="" draggable={false} />
      <h1 id="ob-title" className="ob__title ob-fade" style={at(2)}>
        Welcome to Stellar
      </h1>
      <p className="ob__lead ob-fade" style={at(3)}>
        Every game on this PC together in one calm place
      </p>
      <div className="ob__actions ob-fade" style={at(4)}>
        <button className="btn btn--primary btn--lg ob__cta" onClick={onNext} autoFocus>
          Get started
        </button>
      </div>
      <button className="ob__link ob-fade" style={at(5)} onClick={onSkip}>
        Skip to finding games
      </button>
    </div>
  );
}

function Choices({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  return (
    <div className="ob-choices">
      <h1 id="ob-title" className="ob__title ob__title--md ob-fade" style={at(0)}>
        Make it yours
      </h1>
      <p className="ob__lead ob-fade" style={at(1)}>
        Everything stays on this PC and you can change it later
      </p>
      <div className="ob-choices__grid">
        {CHOICES.map((c, i) => (
          <Choice key={c.k} k={c.k} Icon={c.icon} title={c.title} text={c.text} style={at(2 + i * 0.6)} />
        ))}
      </div>
      <div className="ob__actions ob-fade" style={at(5)}>
        <button className="btn btn--ghost btn--lg" onClick={onBack}>
          Back
        </button>
        <button className="btn btn--primary btn--lg ob__cta" onClick={onNext} autoFocus>
          Continue
        </button>
      </div>
    </div>
  );
}

/** A whole card toggles; the switch on it is the keyboard's way in. */
function Choice({ k, Icon, title, text, style }: { k: BoolKey; Icon: typeof Clock; title: string; text: string; style: CSSProperties }) {
  const on = useSetting(k) as boolean;
  const set = useSettings((st) => st.set);
  return (
    <div className="ob-choice ob-fade" data-on={on || undefined} style={style} onClick={() => set(k, !on as never)}>
      <span className="ob-choice__icon" aria-hidden="true">
        <Icon size={22} />
      </span>
      <span className="ob-choice__text">
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
      <span className="ob-choice__switch" onClick={(e) => e.stopPropagation()}>
        <Switch checked={on} onChange={(v) => set(k, v as never)} label={title} />
      </span>
    </div>
  );
}

function FindGames({
  onBusy,
  onLight,
  onBack,
  onDone,
  onFound,
  onRaise,
}: {
  onBusy: (v: boolean) => void;
  onLight: (v: number) => void;
  onBack: () => void;
  onDone: (to?: string) => void;
  /** Games were found: the library can get ready behind the welcome. */
  onFound: () => void;
  /** How far the planet should rise, in CSS px. */
  onRaise: (px: number) => void;
}) {
  const scan = useUi((s) => s.scan);
  const { games } = useVisibleGames();
  const enabled = useSetting("enabledPlatforms");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [minTime, setMinTime] = useState(false);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);

  const start = () => {
    if (!isDesktop) return onDone();
    setStartedAt(Date.now());
    setMinTime(false);
    setFailed(false);
    // Looking again starts the fan afresh; the first look keeps the mark where it is.
    if (startedAt != null) setRound((r) => r + 1);
    // Even an instant scan gets a moment on screen, so it reads as having looked.
    window.setTimeout(() => setMinTime(true), 2400);
    // The choices are made by now, so covers can be looked up while the games come in.
    api.setSetting("artworkChosen", true).catch(() => {});
    api.startScan().catch(() => setFailed(true));
  };

  const scanning = startedAt != null;
  // This scan, not one that finished earlier. If one was already running, wait for that instead.
  const ours = !!scan && scan.startedAt != null && startedAt != null && scan.startedAt >= startedAt - 1500;
  const finished = scanning && minTime && !!scan && !scan.running && (ours || failed);
  const found = games.length;
  // Built behind the welcome while you look at what was found, so it's ready the moment you go.
  useEffect(() => {
    if (finished && found) onFound();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished, found > 0]);
  const shownFound = Math.max(found, ours && scan ? scan.found : 0);
  const launchers = LAUNCHERS.filter((p) => enabled.includes(p));
  const nowIdx = scan?.running && scan.platform ? launchers.indexOf(scan.platform) : -1;
  // The scanner announces the library only once at the end, so read it after each launcher to show covers as found.
  const qc = useQueryClient();
  const step = scan?.running ? `${scan.done}:${scan.platform}` : "";
  useEffect(() => {
    if (scanning && step) void qc.invalidateQueries({ queryKey: qk.games });
  }, [scanning, step, qc]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of games) m.set(g.source, (m.get(g.source) ?? 0) + 1);
    return m;
  }, [games]);

  useEffect(() => {
    onBusy(scanning && !finished);
    return () => onBusy(false);
  }, [scanning, finished, onBusy]);

  // The light rises with the scan, a little more for every game, and stays up once they're in.
  const part = scan && ours && scan.total > 0 ? scan.done / scan.total : 0;
  const light = !scanning ? 0.14 : finished ? (found ? 0.72 : 0.22) : 0.22 + 0.4 * part + Math.min(0.2, shownFound * 0.012);
  useEffect(() => onLight(light), [light, onLight]);

  const title = finished ? (found ? `Found ${found} game${found === 1 ? "" : "s"}` : "No games yet") : scanning ? "Looking for games" : "Let's find your games";
  const lead = finished
    ? found
      ? "Your library is ready"
      : "Install one or add it yourself and it shows up here"
    : scanning
      ? shownFound
        ? `${shownFound} found so far`
        : "Reading every launcher on this PC"
      : "Stellar looks in every launcher you have";

  // Before looking, the mark and words sit in the middle; once it starts looking they move down.
  const scanRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [glide, setGlide] = useState(false);
  useLayoutEffect(() => {
    const el = scanRef.current;
    const st = stageRef.current;
    const tx = textRef.current;
    if (!el || !st || !tx) return;
    const measure = () => {
      // Looking: the planet's edge goes to just above where the words rest (without the glide).
      const ob = el.closest<HTMLElement>(".ob");
      if (ob) {
        let y = 0;
        let n: HTMLElement | null = tx;
        while (n && n !== ob) {
          y += n.offsetTop;
          n = n.offsetParent as HTMLElement | null;
        }
        onRaise(scanning ? Math.max(0, Math.round(ob.clientHeight * 0.88 - (y - 58))) : 0);
      }
      if (scanning) return el.style.setProperty("--lift", "0px");
      const h = st.clientHeight;
      const markSize = Math.min(108, Math.max(60, h * 0.2));
      const top = st.offsetTop + h - markSize - 2;
      const bottom = tx.offsetTop + tx.offsetHeight;
      el.style.setProperty("--lift", `${Math.max(0, Math.round((top + bottom) / 2 - el.clientHeight * 0.48))}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(tx);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);
  // Continue fades the words out and the fan glides up and smaller, keeping every cover for the flight.
  const [look, setLook] = useState(false);
  const [textOut, setTextOut] = useState(false);
  const hold = useRef(0);
  const outTimer = useRef(0);
  useEffect(() => () => clearTimeout(outTimer.current), []);
  const toLook = () => {
    if (textOut || look) return;
    setTextOut(true);
    outTimer.current = window.setTimeout(() => {
      hold.current = stageRef.current?.clientHeight ?? 0;
      setLook(true);
      setTextOut(false);
    }, 260);
  };
  useLayoutEffect(() => {
    const st = stageRef.current;
    const fan = st?.querySelector<HTMLElement>(".ob-fan");
    const h0 = hold.current;
    if (!look || !st || !fan || !h0) return;
    Object.assign(fan.style, { inset: "auto 0 0 0", height: `${h0}px`, transformOrigin: "50% 100%" });
    const still = calmMotion();
    let first = true;
    const fit = () => {
      const k = Math.min(1, st.clientHeight / h0);
      fan.dataset.k = String(k);
      if (first && !still) fan.animate([{ transform: `translateY(${h0 - st.clientHeight}px)` }, { transform: `scale(${k})` }], { duration: 1000, easing: "cubic-bezier(0.62, 0, 0.28, 1)" });
      first = false;
      fan.style.transform = `scale(${k})`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(st);
    return () => ro.disconnect();
  }, [look]);

  // It only glides once it's on screen, never while it's first placed.
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setGlide(true)));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div className="ob-scan" ref={scanRef} data-glide={glide || undefined}>
      <div className="ob-scan__stage" ref={stageRef}>
        <Discovery key={round} games={games} active={scanning} finished={finished} />
      </div>
      <div className={`ob-scan__text ${textOut ? "is-out" : ""}`} ref={textRef}>
        {look ? (
          <div key="look" className="ob-look">
            <h1 id="ob-title" className="ob__title ob__title--md ob-fade" style={at(0)}>
              Pick a look
            </h1>
            <p className="ob__lead ob-fade" style={at(1)}>
              You can change it any time in Settings
            </p>
            <div className="ob-look__picker ob-fade" style={at(2)}>
              <LookSetting fade={false} />
            </div>
            <div className="ob__actions ob-fade" style={at(3)}>
              <button className="btn btn--primary btn--lg ob__cta" onClick={() => onDone(found ? "/library" : undefined)} autoFocus>
                {found ? "Open my library" : "Open Stellar"}
              </button>
            </div>
          </div>
        ) : (
          <>
            <Swap as="h1" id="ob-title" className="ob__title ob__title--md" k={title.startsWith("Found") ? "found" : title}>
              {title}
            </Swap>
            <Swap as="p" className="ob__lead" k={finished ? `l-${found ? 1 : 0}` : scanning ? (shownFound ? "l-n" : "l-s") : "l"}>
              {lead}
            </Swap>

            <ul className="ob-launchers ob-fade" style={at(2)} aria-label="Launchers">
              {launchers.map((p, i) => {
                const state = !scanning ? "idle" : finished ? "done" : nowIdx < 0 ? "wait" : i < nowIdx ? "done" : i === nowIdx ? "now" : "wait";
                const n = counts.get(p) ?? 0;
                return (
                  <li key={p} data-state={state} data-tip={PLATFORMS[p]?.name}>
                    <PlatformLogo platform={p} size={22} />
                    <span className="sr-only">{PLATFORMS[p]?.name}</span>
                    <span className="ob-launchers__n" data-on={(scanning && (state === "done" || n > 0)) || undefined}>
                      {n}
                    </span>
                  </li>
                );
              })}
            </ul>

            <Swap className="ob__actions" k={finished ? (found ? "a-done" : "a-none") : "a"}>
              {finished ? (
                found ? (
                  <button className="btn btn--primary btn--lg ob__cta" onClick={toLook} autoFocus>
                    Continue
                  </button>
                ) : (
                  <>
                    <button className="btn btn--ghost btn--lg" onClick={start}>
                      Look again
                    </button>
                    <button className="btn btn--primary btn--lg ob__cta" onClick={toLook} autoFocus>
                      Continue
                    </button>
                  </>
                )
              ) : (
                <>
                  <button className="btn btn--ghost btn--lg" onClick={onBack} disabled={scanning}>
                    Back
                  </button>
                  <button className="btn btn--primary btn--lg ob__cta" onClick={start} disabled={scanning} autoFocus>
                    {scanning ? (
                      <>
                        <span className="spinner" aria-hidden="true" /> Looking
                      </>
                    ) : (
                      "Find my games"
                    )}
                  </button>
                </>
              )}
            </Swap>
          </>
        )}
      </div>
    </div>
  );
}

/** Words that change by crossfading; a new `k` starts a change, the same `k` just updates the words. */
function Swap({ k, as: Tag = "div", id, className, children }: { k: string; as?: "div" | "h1" | "p"; id?: string; className: string; children: ReactNode }) {
  const [gone, setGone] = useState<{ k: string; node: ReactNode }[]>([]);
  const last = useRef({ k, node: children });
  if (last.current.k !== k) {
    const prev = last.current;
    last.current = { k, node: children };
    setGone((g) => [...g.filter((x) => x.k !== prev.k && x.k !== k), prev]);
  } else last.current.node = children;
  useEffect(() => {
    if (!gone.length) return;
    const t = window.setTimeout(() => setGone([]), 340);
    return () => window.clearTimeout(t);
  }, [gone]);
  return (
    <div className="ob-stack">
      {gone.map((g) => (
        <Tag key={`out-${g.k}`} className={`${className} ob-swap-out`} aria-hidden="true">
          {g.node}
        </Tag>
      ))}
      <Tag key={k} id={id} className={`${className} ob-swap`}>
        {children}
      </Tag>
    </div>
  );
}
