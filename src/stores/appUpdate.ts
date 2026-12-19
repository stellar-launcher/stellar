// Stellar's own updates: a found update downloads in the background, so "Update now" only installs it.
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { isDesktop, on } from "@/services/api";

export interface AppUpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
}

export type UpdatePhase = "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "installing" | "installed" | "error";

interface AppUpdateState {
  phase: UpdatePhase;
  info: AppUpdateInfo | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  checkedAt: number | null;
  /** The last check got an answer, whatever it was. */
  answered: boolean;
  /** The update screen covers the window. */
  going: boolean;
  /** The pop-up is open. */
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Looks for an update; a found one starts downloading by itself. Quiet: errors don't show. */
  check: (channel: string, quiet?: boolean) => Promise<AppUpdateInfo | null>;
  download: () => Promise<void>;
  /** Installs it and restarts. Quiet: it started by itself, so when it can't right now nothing pops up. */
  install: (quiet?: boolean) => Promise<void>;
}

const message = (e: unknown) => (typeof e === "string" ? e : ((e as Error)?.message ?? String(e)));

export const useAppUpdate = create<AppUpdateState>((set, get) => ({
  phase: "idle",
  info: null,
  downloaded: 0,
  total: null,
  error: null,
  checkedAt: null,
  answered: false,
  going: false,
  open: false,
  setOpen: (open) => set({ open }),
  check: async (channel, quiet = false) => {
    if (!isDesktop) return null;
    const busy = get().phase;
    if (busy === "checking" || busy === "downloading" || busy === "installing") return get().info;
    // An update already downloaded stays ready; checking again only looks for a newer one.
    const had = get();
    set({ phase: "checking", error: null });
    try {
      const info = await invoke<AppUpdateInfo | null>("check_update", { channel });
      if (!info) {
        set({ phase: "none", info: null, checkedAt: Date.now(), answered: true });
        return null;
      }
      const same = had.info?.version === info.version && had.phase === "ready";
      set({ phase: same ? "ready" : "available", info, checkedAt: Date.now(), answered: true });
      if (!same) void get().download();
      return info;
    } catch (e) {
      set({ phase: quiet ? had.phase === "checking" ? "idle" : had.phase : "error", error: quiet ? had.error : message(e), checkedAt: Date.now(), answered: false });
      return null;
    }
  },
  download: async () => {
    set({ phase: "downloading", downloaded: 0, total: null, error: null });
    try {
      await invoke("download_update");
      set({ phase: "ready" });
    } catch (e) {
      // Still installable: Update now downloads it again.
      set({ phase: "available", error: message(e) });
    }
  },
  install: async (quiet = false) => {
    set({ going: true, open: false });
    // A download under way finishes first, so the update isn't fetched twice.
    if (get().phase === "downloading") {
      await new Promise<void>((done) => {
        const stop = useAppUpdate.subscribe((s) => {
          if (s.phase !== "downloading") {
            stop();
            done();
          }
        });
      });
    }
    set({ phase: "installing", error: null });
    try {
      await invoke("install_update");
      set({ phase: "installed" });
      // On Windows the installer has taken over by now; elsewhere, start the new version.
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      // Back from the update screen: the pop-up says why, unless it started by itself.
      set({ phase: get().info ? "available" : "error", error: quiet ? null : message(e), going: false, open: !quiet });
    }
  },
}));

if (isDesktop) {
  void on<{ downloaded: number; total: number | null; phase: string }>("stellar://update-progress", (p) => {
    if (p.phase === "downloading") useAppUpdate.setState({ phase: "downloading", downloaded: p.downloaded, total: p.total });
    else if (p.phase === "ready" && useAppUpdate.getState().phase === "downloading") useAppUpdate.setState({ phase: "ready" });
  });
}

/** Whether there's a newer Stellar to show the mark for. */
export const hasAppUpdate = (phase: UpdatePhase) => phase === "available" || phase === "downloading" || phase === "ready";
