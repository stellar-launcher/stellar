// Stellar's own update: a pop-up, then a full-window screen while it updates.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@/components/ui/Dialog";
import { Stage } from "@/components/onboarding/Stage";
import { useAppUpdate } from "@/stores/appUpdate";
import { formatBytes } from "@/utils/format";
import { calmMotion } from "@/utils/motion";
import mark from "@/assets/stellar-mark.svg";

export function AppUpdateDialog() {
  const { open, setOpen, phase, info, downloaded, total, error, install, going } = useAppUpdate();
  const busy = phase === "installing" || phase === "installed";
  const close = () => !busy && setOpen(false);
  // One line per change, without list marks or full stops.
  const notes = (info?.notes ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/\.\s*$/, "").trim())
    .filter(Boolean);
  return (
    <>
      <Dialog
        open={open && !!info && !going}
        onClose={close}
        className="appupd"
        hero={<UpdateHero />}
        title={`Stellar ${info?.version ?? ""} is here`}
        description="A fresh version is ready and only takes a moment"
        footer={
          <>
            <button className="btn btn--ghost" onClick={close}>
              Later
            </button>
            <button className="btn btn--primary" onClick={() => void install()} data-autofocus>
              Update now
            </button>
          </>
        }
      >
        {notes.length > 0 && (
          <div className="appupd__notes">
            <div className="appupd__head">What's new</div>
            <ul className="appupd__list">
              {notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>
        )}
        {error && <p className="appupd__error">{error}</p>}
      </Dialog>
      {going && <UpdateScreen phase={phase} downloaded={downloaded} total={total} version={info?.version ?? ""} />}
    </>
  );
}

/** The pop-up's top: the welcome sky in miniature, with light rising off the planet as it opens. */
function UpdateHero() {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const t = window.setTimeout(() => setLevel(0.22), 160);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="appupd__hero" aria-hidden="true" data-theme="dark">
      <Stage light={level} />
      <img className="appupd__mark" src={mark} alt="" draggable={false} />
    </div>
  );
}

/** A share that glides to each new value, so a finished download fills the line instead of starting at its end. */
function useEased(to: number) {
  const [shown, setShown] = useState(() => (calmMotion() ? to : 0));
  const now = useRef(shown);
  useEffect(() => {
    if (calmMotion()) {
      now.current = to;
      setShown(to);
      return;
    }
    let raf = 0;
    let last = performance.now();
    const step = (t: number) => {
      now.current += (to - now.current) * (1 - Math.exp(-Math.max(0, t - last) / 420));
      last = t;
      const there = Math.abs(to - now.current) < 0.002;
      if (there) now.current = to;
      setShown(now.current);
      if (!there) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return shown;
}

/** While it updates: the whole window, like Stellar Setup's installing screen. */
function UpdateScreen({ phase, downloaded, total, version }: { phase: string; downloaded: number; total: number | null; version: string }) {
  // Downloading fills most of the line, installing the rest; then Windows' installer takes over.
  const part = phase === "downloading" ? (total ? 0.9 * (downloaded / total) : 0.1) : phase === "installed" ? 1 : 0.95;
  const shown = useEased(part);
  const pct = Math.round(shown * 100);
  // Each new phase turns the world a little, as moving between pages does on the welcome screen.
  const [warp, setWarp] = useState<{ n: number; dir: 1 | -1 }>({ n: 0, dir: 1 });
  const lastPhase = useRef(phase);
  useEffect(() => {
    if (lastPhase.current === phase) return;
    lastPhase.current = phase;
    setWarp((w) => ({ n: w.n + 1, dir: 1 }));
  }, [phase]);
  const status =
    phase === "downloading"
      ? total
        ? `Downloading ${formatBytes(downloaded)} of ${formatBytes(total)}`
        : "Downloading"
      : phase === "installed"
        ? "Opening Stellar again"
        : "Installing and Stellar opens again by itself";
  return createPortal(
    <div className="appupd-screen" role="dialog" aria-modal="true" aria-labelledby="appupd-title" data-theme="dark">
      <div className="appupd-screen__drag" data-tauri-drag-region />
      <Stage intro warp={warp} light={0.18 + 0.62 * part} busy={phase !== "installed"} horizon={0.74} flat={1.9} />
      <img className="appupd-screen__mark" src={mark} alt="" draggable={false} />
      <div className="appupd-screen__progress">
        <div className="appupd-screen__head">
          <span id="appupd-title">Updating to Stellar {version}</span>
          <span className="appupd-screen__pct">{pct}%</span>
        </div>
        <div className="appupd-screen__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Update progress">
          <span style={{ transform: `scaleX(${shown})` }} />
        </div>
        <div className="appupd-screen__status">{status}</div>
      </div>
    </div>,
    document.body,
  );
}
