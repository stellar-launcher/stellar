import { useRef, type CSSProperties, type PointerEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, isDesktop } from "@/services/api";
import { qk } from "@/hooks/useData";
import { useSetting } from "@/stores/settings";
import { hasAppUpdate, useAppUpdate, type UpdatePhase } from "@/stores/appUpdate";
import { Stage } from "@/components/onboarding/Stage";
import { calmMotion } from "@/utils/motion";
import mark from "@/assets/stellar-mark.svg";

/** The top of Settings, Updates: the logo over the welcome planet, showing the update's progress. */
export function UpdateSky() {
  const channel = useSetting("updateChannel");
  const checksOn = useSetting("updateChecks");
  const info = useQuery({ queryKey: qk.appInfo, queryFn: api.appInfo, enabled: isDesktop });
  const { phase, info: found, downloaded, total, error, check, setOpen } = useAppUpdate();
  const newer = !!found && (hasAppUpdate(phase) || phase === "installing" || phase === "installed");
  const version = newer ? found.version : info.data?.version;
  const part = phase === "downloading" ? (total ? Math.min(1, downloaded / total) : 0) : 1;

  const words: Record<UpdatePhase, string> = {
    idle: "See if there's something new",
    checking: "Looking for something new",
    none: "You're up to date",
    available: error ?? "A new version is here",
    downloading: total ? `Downloading ${Math.round(part * 100)}%` : "Downloading",
    ready: "Ready when you are",
    installing: "Updating",
    installed: "Opening Stellar again",
    error: error ?? "Couldn't check just now",
  };
  const off = !checksOn && !newer;
  const line = off ? "Update checks are turned off" : words[phase];

  // The logo leans a little towards the pointer, wherever it is over the sky.
  const logo = useRef<HTMLDivElement>(null);
  const lean = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || calmMotion()) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    if (logo.current) logo.current.style.transform = `perspective(700px) rotateX(${(-y * 22).toFixed(2)}deg) rotateY(${(x * 30).toFixed(2)}deg)`;
  };
  const rest = () => {
    if (logo.current) logo.current.style.transform = "";
  };

  return (
    <div className="upsky" data-theme="dark" onPointerMove={lean} onPointerLeave={rest}>
      <Stage light={phase === "downloading" ? 0.08 + 0.26 * part : phase === "ready" ? 0.34 : 0.08} busy={phase === "checking" || phase === "downloading"} horizon={0.785} flat={1.5} />
      <div className="upsky__words">
        <div ref={logo} className="upsky__logo" data-phase={phase} style={{ "--mark": `url("${mark}")`, "--part": part } as CSSProperties} aria-hidden="true">
          <span className="upsky__dim" />
          <span className="upsky__fill">
            <span />
          </span>
          <span className="upsky__scan">
            <span />
          </span>
        </div>
        <h3 className="upsky__title" key={version}>
          Stellar {version}
        </h3>
        <p className="upsky__line" key={off ? "off" : phase} role="status">
          {line}
        </p>
      </div>
      <div className="upsky__act" key={off ? "off" : hasAppUpdate(phase) ? "new" : phase === "error" ? "again" : "check"}>
        {off ? (
          <Link className="btn" to="/settings/privacy">
            Open Privacy
          </Link>
        ) : phase === "available" || phase === "ready" ? (
          <button className="btn btn--primary" onClick={() => setOpen(true)}>
            Update now
          </button>
        ) : phase === "idle" || phase === "none" || phase === "error" ? (
          <button className="btn" disabled={!isDesktop} onClick={() => void check(channel)}>
            {phase === "error" ? "Try again" : "Check for updates"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
