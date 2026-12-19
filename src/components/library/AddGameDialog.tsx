import { useState } from "react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen } from "@/components/icons";
import { Dialog } from "@/components/ui/Dialog";
import { api } from "@/services/api";
import { qk } from "@/hooks/useData";
import { useUi } from "@/stores/ui";

export function AddGameDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [path, setPath] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useUi((s) => s.toast);

  const browse = async () => {
    const picked = await openFile({
      multiple: false,
      directory: false,
      title: "Choose the game's program",
      filters: [{ name: "Programs and shortcuts", extensions: ["exe", "lnk", "url", "bat", "cmd"] }],
    });
    if (typeof picked === "string") {
      setPath(picked);
      setError(null);
    }
  };

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const g = await api.addStandaloneGame(path, title.trim() || undefined);
      await qc.invalidateQueries({ queryKey: qk.games });
      toast({ title: `${g.title} added`, tone: "ok" });
      onClose();
      setPath("");
      setTitle("");
      nav(`/game/${g.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a game"
      description="For games outside your launchers like an emulator or a DRM free game"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!path || busy} onClick={add}>
            {busy ? "Adding…" : "Add game"}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="add-path">Program</label>
        <div style={{ display: "flex", gap: 8 }}>
          <input id="add-path" className="input" value={path} readOnly placeholder="No file chosen" aria-describedby={error ? "add-error" : undefined} aria-invalid={!!error} />
          <button className="btn" onClick={browse} data-autofocus>
            <FolderOpen size={16} /> Browse
          </button>
        </div>
        {error && <div id="add-error" className="field__error" role="alert">{error}</div>}
      </div>
      <div className="field">
        <label htmlFor="add-title">Title (optional)</label>
        <input id="add-title" className="input" value={title} maxLength={120} placeholder="Uses the folder name if left empty" onChange={(e) => setTitle(e.target.value)} />
      </div>
    </Dialog>
  );
}
