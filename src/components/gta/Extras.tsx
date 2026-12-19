// The hub's helpers: what to try when a build stops, and adding a build that isn't in the catalog.
import { useEffect, useState } from "react";
import { Select } from "@/components/ui/Select";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "@/components/icons";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { Dialog } from "@/components/ui/Dialog";
import type { GtaDiagnosis } from "@/types";
import { USUAL_FIXES, useGtaActions, useHelp, useHub } from "./shared";
import { DoctorBody } from "./Doctor";

/** What went wrong and what to try, as buttons. Opens from a failed start, a crash, or a build's menu. */
export function HelpDialog() {
  const hub = useHub().data;
  const now = useHelp((s) => s.now);
  const p = hub?.projects.find((x) => x.id === now?.id);
  const close = () => useHelp.getState().open(null);
  if (!hub) return null;
  const d: GtaDiagnosis | null = now?.diagnosis ?? (now ? { kind: "unknown", title: now.reason ? "It stopped" : "Fix a problem", cause: now.reason ?? "Try these from the top", fixes: now.fixes?.length ? now.fixes : USUAL_FIXES, evidence: null } : null);
  return (
    <Dialog
      open={!!p && !!d}
      onClose={close}
      title={p && d ? (now?.diagnosis ? d.title : now?.reason ? `${p.name} stopped` : `Fix a problem with ${p.name}`) : ""}
      footer={
        <button className="btn btn--primary" onClick={close} data-autofocus>
          Close
        </button>
      }
    >
      {p && d && <DoctorBody hub={hub} p={p} d={d} onFix={close} />}
    </Dialog>
  );
}

/** Adds a build the catalog doesn't know: its folder and the file that starts it. */
export function CustomDialog({ open, onClose, folder }: { open: boolean; onClose: () => void; folder?: string | null }) {
  const a = useGtaActions();
  const toast = useUi((s) => s.toast);
  const [dir, setDir] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [starts, setStarts] = useState<string[]>([]);
  const [start, setStart] = useState("");
  const [args, setArgs] = useState("");
  const [busy, setBusy] = useState(false);
  const use = async (d: string) => {
    setDir(d);
    setName((n) => n || (d.split(/[\\/]/).filter(Boolean).pop() ?? "").slice(0, 40));
    const found = await api.gtaCustomStarts(d).catch(() => [] as string[]);
    setStarts(found);
    setStart(found[0] ?? "");
  };
  // Opened from "Add a folder" with the folder already chosen.
  useEffect(() => {
    if (open && folder) use(folder);
    if (!open) {
      setDir(null);
      setName("");
      setStarts([]);
      setStart("");
      setArgs("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, folder]);
  const pickDir = async () => {
    const chosen = await openDialog({ directory: true, title: "Choose the build's folder" });
    if (typeof chosen === "string") use(chosen);
  };
  const pickStart = async () => {
    const chosen = await openDialog({ title: "Choose the file that starts it", defaultPath: dir ?? undefined, filters: [{ name: "Programs and scripts", extensions: ["exe", "cmd", "bat", "ps1"] }] });
    if (typeof chosen !== "string") return;
    const rel = dir && chosen.toLowerCase().startsWith(dir.toLowerCase()) ? chosen.slice(dir.length).replace(/^[\\/]+/, "") : chosen;
    setStarts((s) => (s.includes(rel) ? s : [rel, ...s]));
    setStart(rel);
  };
  const add = async () => {
    if (!dir) return;
    setBusy(true);
    try {
      await api.gtaCustomAdd(name, dir, start, args);
      toast({ title: `${name.trim()} added`, body: "Stellar starts it and backs up its saves", tone: "ok" });
      a.refresh();
      onClose();
    } catch (e) {
      toast({ title: "Couldn't add it", body: (e as Error).message, tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add your own build"
      description="Stellar starts it and leaves its files alone"
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
          {dir ? (
            <button className="btn btn--primary" onClick={add} disabled={busy || !name.trim() || !start}>Add</button>
          ) : (
            <button className="btn btn--primary" onClick={pickDir} data-autofocus>
              <FolderOpen size={15} /> Choose folder
            </button>
          )}
        </>
      }
    >
      {dir && (
        <div className="gform gform--plain">
          <div className="field">
            <span className="field__label">Folder</span>
            <div className="gline">
              <span className="mono gbreak gadopt__dir">{dir}</span>
              <button className="btn btn--ghost btn--sm" onClick={pickDir}>Change</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="cb-name">Name</label>
            <input id="cb-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          </div>
          <div className="field">
            <label htmlFor="cb-start">Start file</label>
            <div className="gline">
              {starts.length > 0 ? (
                <Select id="cb-start" className="input gform__grow" value={start} onChange={(e) => setStart(e.target.value)}>
                  {starts.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </Select>
              ) : (
                <span className="field__hint gform__grow">No program or script at the top of this folder</span>
              )}
              <button className="btn btn--sm" onClick={pickStart}>Browse</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="cb-args">Arguments</label>
            <input id="cb-args" className="input mono" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="Leave empty if unsure" spellCheck={false} />
            <span className="field__hint">{"{gameExe}"} becomes your game's path and {"{console}"} the console profile</span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
