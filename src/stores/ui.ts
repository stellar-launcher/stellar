import { create } from "zustand";
import type { LaunchState, ScanProgress } from "@/types";

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone?: "info" | "ok" | "warn" | "danger";
  /** An optional button, such as "View log". */
  action?: { label: string; run: () => void };
  /** Stays until closed instead of fading after a few seconds. */
  sticky?: boolean;
  /** Set while it folds away, just before it's removed. */
  leaving?: boolean;
}

interface UiState {
  toasts: Toast[];
  toast: (t: Omit<Toast, "id">) => void;
  dismissToast: (id: number) => void;
  notificationsOpen: boolean;
  setNotificationsOpen: (v: boolean) => void;
  launch: Record<number, { state: LaunchState; message: string | null }>;
  setLaunch: (gameId: number, state: LaunchState, message: string | null) => void;
  /** Games being closed from Stellar right now. */
  closing: number[];
  setClosing: (gameId: number, on: boolean) => void;
  scan: ScanProgress | null;
  setScan: (p: ScanProgress) => void;
  searchFocusTick: number;
  focusSearch: () => void;
}

let nextId = 1;

export const useUi = create<UiState>((set, get) => ({
  toasts: [],
  toast: (t) => {
    const id = nextId++;
    // The same message again takes the place of the one still showing, rather than stacking up.
    const same = get().toasts.find((x) => !x.leaving && x.title === t.title && x.body === t.body);
    set({ toasts: same ? get().toasts.map((x) => (x === same ? { ...t, id } : x)) : [...get().toasts, { ...t, id }] });
    if (!t.sticky) setTimeout(() => get().dismissToast(id), t.action ? 9000 : 5000);
  },
  // Closing folds the toast away first, so the others glide into place instead of jumping.
  dismissToast: (id) => {
    const t = get().toasts.find((x) => x.id === id);
    if (!t || t.leaving) return;
    set({ toasts: get().toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x)) });
    setTimeout(() => set({ toasts: get().toasts.filter((x) => x.id !== id) }), 220);
  },
  notificationsOpen: false,
  setNotificationsOpen: (v) => set({ notificationsOpen: v }),
  launch: {},
  setLaunch: (gameId, state, message) => set({ launch: { ...get().launch, [gameId]: { state, message } } }),
  closing: [],
  setClosing: (gameId, on) => set({ closing: on ? [...get().closing.filter((x) => x !== gameId), gameId] : get().closing.filter((x) => x !== gameId) }),
  scan: null,
  setScan: (p) => set({ scan: p }),
  searchFocusTick: 0,
  focusSearch: () => set({ searchFocusTick: get().searchFocusTick + 1 }),
}));
