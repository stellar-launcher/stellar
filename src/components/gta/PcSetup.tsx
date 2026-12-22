import { create } from "zustand";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowSquareOut, ArrowsClockwise, CheckCircle, FolderOpen, Info, ShieldCheck, Warning } from "@/components/icons";
import { Dialog } from "@/components/ui/Dialog";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import type { PcCheck } from "@/types";
import { gk, useGtaActions, useGtaProgress, useWorking, during } from "./shared";
import { SkelRows } from "@/components/ui/Skeleton";

/** Whether the PC setup window is open, so any part of the hub can open it. */
export const usePcSetup = create<{ open: boolean; set: (open: boolean) => void }>((set) => ({ open: false, set: (open) => set({ open }) }));

export const pcKey = ["gta", "pc"] as const;

/** What the PC has and lacks for the builds. Read once a session; checking again is a click. */
export function usePcChecks() {
  return useQuery({ queryKey: pcKey, queryFn: api.gtaPcChecks, enabled: isDesktop, staleTime: 10 * 60_000 });
}

/** The things builds can't start without that this PC doesn't have. */
export function useMissing() {
  return (usePcChecks().data ?? []).filter((c) => c.group !== "recommended" && c.status === "missing");
}

function useFix() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const working = useWorking((s) => s.map);
  const busy = (id: string) => !!working[`pc:${id}`];
  const run = async (c: PcCheck) => {
    if (!c.fix) return;
    if (c.fix.kind === "link") {
      if (c.fix.url) api.openExternal(c.fix.url).catch(() => {});
      return;
    }
    await during(`pc:${c.id}`, "Installing", async () => {
      try {
        const msg = await api.gtaPcFix(c.id);
        toast({ title: msg, tone: "ok" });
      } catch (e) {
        toast({ title: `${c.title} didn't finish`, body: (e as Error).message ?? String(e), tone: "warn" });
      }
      qc.invalidateQueries({ queryKey: gk.hub });
      // Checked again before the button comes back, so it doesn't offer what was just installed.
      await qc.invalidateQueries({ queryKey: pcKey });
    });
  };
  return { busy, run };
}

function StatusIcon({ c }: { c: PcCheck }) {
  if (c.status === "ok") return <CheckCircle size={20} weight="fill" className="gpc__icon is-ok" aria-label="Fine" />;
  if (c.status === "info") return <Info size={20} weight="fill" className="gpc__icon" aria-label="Note" />;
  return <Warning size={20} weight="fill" className="gpc__icon is-warn" aria-label={c.status === "missing" ? "Missing" : "Worth fixing"} />;
}

/** A fix at work: a button that fills while it downloads and says what it's doing. */
function FixBusy({ c }: { c: PcCheck }) {
  const prog = useGtaProgress((s) => s.map[`pc:${c.id}`]);
  const downloads = c.id === "vcredist" || c.id.startsWith("setup:") || c.id.startsWith("rt:");
  const stage = prog?.stage ?? (downloads ? "download" : "apply");
  const pct = stage === "download" && prog && prog.total > 0 ? Math.min(100, (prog.received / prog.total) * 100) : null;
  const verb = stage === "download" ? "Downloading" : stage === "verify" ? "Checking" : stage === "install" ? "Installing" : "Applying";
  const text = pct !== null ? `${verb} ${Math.floor(pct)}%` : verb;
  return (
    <span className="btn btn--sm gprogbtn" role="progressbar" aria-label={`${c.title}: ${text}`} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100} data-indeterminate={pct === null || undefined}>
      <span className="gprogbtn__fill" style={pct !== null ? { translate: `${pct - 100}% 0` } : undefined} aria-hidden="true" />
      <span className="gprogbtn__text">{text}</span>
    </span>
  );
}

function Row({ c, busy, onFix }: { c: PcCheck; busy: boolean; onFix: () => void }) {
  const f = c.fix;
  const a = useGtaActions();
  return (
    <li className="gpc__row" data-status={c.status}>
      <StatusIcon c={c} />
      <div className="gpc__text">
        <div className="gpc__title">{c.title}</div>
        <div className="gpc__detail">{c.detail}</div>
      </div>
      {c.verified && (
        <span className="gpc__verified" data-tip="Every file matches the SHA-256 its publisher published">
          <ShieldCheck size={14} weight="fill" /> SHA-256 verified
        </span>
      )}
      {c.folder && (
        <button className="btn btn--sm btn--ghost" onClick={() => a.open(c.folder!)}>
          <FolderOpen size={14} /> Folder
        </button>
      )}
      {f && (
        <span className="gaction-slot" data-morph>
          {busy ? (
            <FixBusy c={c} />
          ) : (
            <button
              className={`btn btn--sm ${c.status === "missing" ? "btn--primary" : ""}`}
              onClick={onFix}
              data-tip={f.admin ? "Windows asks for permission" : f.reboot ? "Takes effect after a restart" : undefined}
            >
              {f.kind === "link" ? <ArrowSquareOut size={14} /> : f.admin ? <ShieldCheck size={14} weight="fill" /> : null}
              {f.label}
            </button>
          )}
        </span>
      )}
    </li>
  );
}

/** Everything the builds need, with what's there, what's missing and a fix for each. */
export function PcSetupDialog() {
  const open = usePcSetup((s) => s.open);
  const set = usePcSetup((s) => s.set);
  const q = usePcChecks();
  const { busy, run } = useFix();
  const checks = q.data ?? [];
  const needed = checks.filter((c) => c.group === "needed");
  const recommended = checks.filter((c) => c.group === "recommended");
  // Each build's own runtimes, under its name, in the order its script lists them.
  const sections: { name: string; items: PcCheck[] }[] = [];
  for (const c of checks.filter((x) => x.group === "runtimes")) {
    const name = c.section ?? "Runtimes";
    const s = sections.find((x) => x.name === name);
    if (s) s.items.push(c);
    else sections.push({ name, items: [c] });
  }
  const todo = checks.filter((c) => c.group !== "recommended" && c.status === "missing" && c.fix?.kind === "run");
  const working = checks.some((c) => busy(c.id));
  const installAll = async () => {
    for (const c of todo) await run(c);
  };
  return (
    <Dialog
      open={open}
      onClose={() => set(false)}
      wide
      title="PC setup"
      footer={
        <>
          <button className="btn btn--ghost gfoot-left" disabled={q.isFetching || working} onClick={() => q.refetch()}>
            <ArrowsClockwise size={15} className={q.isFetching ? "gpc__turn" : undefined} /> Check again
          </button>
          {todo.length > 0 ? (
            <button className="btn btn--primary" disabled={working} onClick={installAll}>
              {todo.length > 1 ? `Install all ${todo.length}` : "Install"}
            </button>
          ) : (
            <button className="btn btn--primary" onClick={() => set(false)}>Done</button>
          )}
        </>
      }
    >
      {q.isLoading ? (
        <SkelRows count={4} thumb="square" label="Checking this PC" />
      ) : q.isError ? (
        <p className="gpanel-note is-warn">{(q.error as Error).message}</p>
      ) : (
        <>
          <section className="gpc__sec" aria-labelledby="pc-need">
            <h3 id="pc-need" className="gpc__head">Needed to run builds</h3>
            <ul className="gpc__list">
              {needed.map((c) => (
                <Row key={c.id} c={c} busy={!!busy(c.id)} onFix={() => run(c)} />
              ))}
            </ul>
          </section>
          {sections.map((s, i) => (
            <section key={s.name} className="gpc__sec" aria-labelledby={`pc-rt-${i}`}>
              <h3 id={`pc-rt-${i}`} className="gpc__head">{s.name}</h3>
              <ul className="gpc__list">
                {s.items.map((c) => (
                  <Row key={c.id} c={c} busy={!!busy(c.id)} onFix={() => run(c)} />
                ))}
              </ul>
            </section>
          ))}
          <section className="gpc__sec" aria-labelledby="pc-rec">
            <h3 id="pc-rec" className="gpc__head">Recommended</h3>
            <ul className="gpc__list">
              {recommended.map((c) => (
                <Row key={c.id} c={c} busy={!!busy(c.id)} onFix={() => run(c)} />
              ))}
            </ul>
          </section>
          <p className="gpc__foot">Everything comes straight from its publisher and is checked before it installs</p>
        </>
      )}
    </Dialog>
  );
}
