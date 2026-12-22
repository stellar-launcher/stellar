import { applyAppearance } from "@/utils/appearance";
import { create } from "zustand";
import { api, isDesktop } from "@/services/api";
import type { NotificationCategory, Platform } from "@/types";

/** How the Library shows games: covers alone, covers with their names under them, or a list. */
export type LibraryView = "covers" | "grid" | "list";
/** The view a stored value stands for; older compact grid and details-panel list map to covers and list. */
export function libraryViewOf(v: unknown): LibraryView {
  if (v === "grid" || v === "list" || v === "covers") return v;
  if (v === "details") return "list";
  return "covers";
}
export type SortKey =
  | "alpha"
  | "alphaDesc"
  | "recent"
  | "mostPlayed"
  | "leastPlayed"
  | "added"
  | "platform"
  | "release"
  | "size";

export interface LibraryFilters {
  status: "all" | "installed" | "notInstalled";
  platforms: Platform[];
  genres: string[];
  favoritesOnly: boolean;
  played: "any" | "recent" | "never";
}

export interface SavedView {
  id: string;
  name: string;
  sort: SortKey;
  filters: LibraryFilters;
}

export interface HomeWidget {
  id: "welcome" | "continue" | "stats" | "recentlyAdded" | "library" | "mostPlayed" | "activity" | "discover" | "forYou";
  visible: boolean;
  wide: boolean;
}

export interface Settings {
  // General
  startPage: string;
  libraryView: LibraryView;
  launchOnStartup: boolean;
  startMinimized: boolean;
  minimizeToTray: boolean;
  closeToTray: boolean;
  /** Starts quietly with Windows and keeps tracking play time while the window is closed. */
  trackInBackground: boolean;
  confirmExit: boolean;
  keyboardShortcuts: boolean;
  /** Move through Stellar with a controller while it's the window in front. */
  controllerNav: boolean;
  /** The recommended settings line on the GTA VI overview was closed with its X. */
  gtaRecHidden: boolean;
  /** Messages in the GTA VI hub closed with their cross (components/gta/hidden.ts). */
  gtaHidden: string[];
  /** The mission guide shows the names of missions still far ahead. */
  gtaGuideShowAll: boolean;
  onboardingDone: boolean;
  // Appearance
  theme: "dark" | "light" | "system";
  accent: string;
  fontScale: number;
  uiScale: number;
  density: "comfortable" | "compact";
  coverSize: number;
  /** "Good afternoon" and today's date at the top of Home. */
  showGreeting: boolean;
  /** Full-screen, Apple TV-style banners on game pages, Store, Home and Library. */
  cinematic: boolean;
  /** Per-game override of "this is an app, not a game" (game id → true/false). */
  appMarks: Record<string, boolean>;
  reducedMotion: "system" | "on" | "off";
  highContrast: boolean;
  strongFocus: boolean;
  sidebarCollapsed: boolean;
  /** At the foot of the sidebar: Stellar's version, and the Windows account's picture and name. */
  sidebarVersion: boolean;
  sidebarProfile: boolean;
  navOrder: string[];
  /** Which default nav order the saved one has caught up with. */
  navVersion: number;
  navHidden: string[];
  homeWidgets: HomeWidget[];
  // Library
  scanOnStartup: boolean;
  backgroundScanMinutes: number;
  enabledPlatforms: Platform[];
  fetchArtwork: boolean;
  librarySort: SortKey;
  libraryFilters: LibraryFilters;
  savedViews: SavedView[];
  // Analytics
  trackPlaytime: boolean;
  discordPresence: boolean;
  showImportedPlaytime: boolean;
  /** A running game's readings with their graphs (on), or as plain figures (off). */
  perfGraphs: boolean;
  retentionDays: number;
  // Notifications
  notificationsEnabled: boolean;
  nativeNotifications: boolean;
  notificationSound: boolean;
  notifyCategories: Record<NotificationCategory, boolean>;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  notificationRetentionDays: number;
  // Network / privacy
  storeEnabled: boolean;
  /** "Picked for you" in the Store and on Home, from your favourite genres (worked out on this PC). */
  recommendations: boolean;
  updateChecks: boolean;
  // Updates
  updateChannel: "stable" | "beta";
  autoInstallUpdates: boolean;
  // Advanced
  developerMode: boolean;
}

export const ALL_PLATFORMS: Platform[] = ["steam", "epic", "xbox", "gog", "ea", "ubisoft", "battlenet", "riot", "standalone"];

/** The cover size slider's range, in pixels. */
export const COVER_MIN = 96;
export const COVER_MAX = 320;

export const DEFAULT_NAV = ["home", "gta6", "library", "analytics", "downloads", "store"];
/** Bumped when the default order changes in a way saved orders should follow once. 2: Store moved to the bottom. */
const NAV_VERSION = 2;

export const DEFAULT_FILTERS: LibraryFilters = {
  status: "all",
  platforms: [],
  genres: [],
  favoritesOnly: false,
  played: "any",
};

export const DEFAULT_WIDGETS: HomeWidget[] = [
  { id: "welcome", visible: true, wide: true },
  { id: "continue", visible: true, wide: true },
  { id: "stats", visible: true, wide: true },
  { id: "recentlyAdded", visible: true, wide: true },
  { id: "mostPlayed", visible: true, wide: false },
  { id: "activity", visible: true, wide: false },
  { id: "library", visible: true, wide: true },
  { id: "forYou", visible: true, wide: true },
  { id: "discover", visible: true, wide: true },
];

export const DEFAULT_SETTINGS: Settings = {
  startPage: "/home",
  libraryView: "covers",
  launchOnStartup: false,
  startMinimized: false,
  minimizeToTray: false,
  closeToTray: true,
  trackInBackground: true,
  confirmExit: false,
  keyboardShortcuts: true,
  controllerNav: true,
  gtaRecHidden: false,
  gtaHidden: [],
  gtaGuideShowAll: false,
  onboardingDone: false,
  theme: "dark",
  accent: "#e5e5e5",
  fontScale: 1,
  uiScale: 1,
  density: "comfortable",
  coverSize: 200,
  showGreeting: false,
  cinematic: false,
  appMarks: {},
  reducedMotion: "system",
  highContrast: false,
  strongFocus: false,
  sidebarCollapsed: false,
  sidebarVersion: true,
  sidebarProfile: false,
  navOrder: DEFAULT_NAV,
  navVersion: NAV_VERSION,
  navHidden: [],
  homeWidgets: DEFAULT_WIDGETS,
  scanOnStartup: true,
  backgroundScanMinutes: 30,
  enabledPlatforms: ALL_PLATFORMS,
  fetchArtwork: true,
  librarySort: "alpha",
  libraryFilters: DEFAULT_FILTERS,
  savedViews: [],
  trackPlaytime: true,
  discordPresence: true,
  showImportedPlaytime: true,
  perfGraphs: false,
  retentionDays: 0,
  notificationsEnabled: true,
  nativeNotifications: true,
  notificationSound: true,
  notifyCategories: {
    newGames: true,
    wishlist: true,
    scan: true,
    launch: true,
    appUpdates: true,
    system: true,
  },
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
  notificationRetentionDays: 30,
  storeEnabled: true,
  recommendations: true,
  updateChecks: true,
  updateChannel: "stable",
  autoInstallUpdates: false,
  developerMode: false,
};

const LS_KEY = "stellar.settings.preview";

interface SettingsState {
  loaded: boolean;
  s: Settings;
  load: () => Promise<void>;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  /** Back to the defaults; the welcome only shows again when everything was deleted. */
  reset: (everything?: boolean) => Promise<void>;
}

export const useSettings = create<SettingsState>((setState, get) => ({
  loaded: false,
  s: DEFAULT_SETTINGS,
  load: async () => {
    let stored: Record<string, unknown> = {};
    try {
      stored = isDesktop ? await api.getSettings() : JSON.parse(localStorage.getItem(LS_KEY) ?? "{}");
    } catch (e) {
      console.error("Failed to load settings", e);
    }
    const merged = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    for (const [k, v] of Object.entries(stored)) {
      if (k in DEFAULT_SETTINGS && v !== null && v !== undefined) merged[k] = v;
    }
    // Make sure newly-introduced nav items and widgets appear for existing users.
    const s = merged as unknown as Settings;
    // New items go in at their default position (after the item before them), not at the end.
    for (const id of DEFAULT_NAV) {
      if (s.navOrder.includes(id)) continue;
      const before = DEFAULT_NAV[DEFAULT_NAV.indexOf(id) - 1];
      const at = before ? s.navOrder.indexOf(before) : -1;
      s.navOrder = at >= 0 ? [...s.navOrder.slice(0, at + 1), id, ...s.navOrder.slice(at + 1)] : [...s.navOrder, id];
    }
    s.navOrder = s.navOrder.filter((id) => DEFAULT_NAV.includes(id));
    // Pinning is gone (the order alone decides): what was pinned stays at the top, once.
    const pins = (Array.isArray(stored.navPinned) ? (stored.navPinned as string[]) : []).filter((id) => s.navOrder.includes(id));
    if (pins.length) s.navOrder = [...pins, ...s.navOrder.filter((id) => !pins.includes(id))];
    // Once: Store moved to the bottom of the list.
    const navMoved = ((stored.navVersion as number | undefined) ?? 1) < NAV_VERSION;
    if (navMoved) {
      s.navOrder = [...s.navOrder.filter((id) => id !== "store"), "store"];
      s.navVersion = NAV_VERSION;
    }
    for (const w of DEFAULT_WIDGETS) if (!s.homeWidgets.some((x) => x.id === w.id)) s.homeWidgets = [...s.homeWidgets, w];
    s.notifyCategories = { ...DEFAULT_SETTINGS.notifyCategories, ...s.notifyCategories };
    s.libraryFilters = { ...DEFAULT_FILTERS, ...s.libraryFilters };
    s.libraryView = libraryViewOf(s.libraryView);
    applyAppearance(s);
    setState({ s, loaded: true });
    if ((navMoved || pins.length) && isDesktop) {
      api.setSetting("navOrder", s.navOrder).catch(() => {});
      if (pins.length) api.setSetting("navPinned", []).catch(() => {});
      api.setSetting("navVersion", s.navVersion).catch(() => {});
    }
  },
  set: (key, value) => {
    const next = { ...get().s, [key]: value };
    setState({ s: next });
    if (isDesktop) {
      api.setSetting(key as string, value).catch((e) => console.error("Failed to save setting", key, e));
    } else {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
    }
  },
  reset: async (everything = false) => {
    if (isDesktop) {
      await api.resetSettings();
      // Tracking in the background is on by default, and Windows has to start Stellar for it.
      await import("@tauri-apps/plugin-autostart").then((m) => m.enable()).catch(() => {});
      if (everything) localStorage.clear();
    } else localStorage.removeItem(LS_KEY);
    setState({ s: { ...DEFAULT_SETTINGS, onboardingDone: !everything && get().s.onboardingDone } });
  },
}));

export const useSetting = <K extends keyof Settings>(key: K) => useSettings((st) => st.s[key]);
