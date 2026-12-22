// Typed wrapper around Tauri IPC commands; filesystem, registry, process and network access live in Rust.
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  PerfLive,
  PwInstall, PwInstalled,
  PwMod,
  ActivityEvent,
  AnalyticsSummary,
  AppInfo,
  AppNotification,
  Collection,
  DownloadItem,
  DriveInfo,
  GameExtras,
  DuplicateGroup,
  Game,
  GamePatch,
  LaunchEvent,
  Platform,
  PlatformStatus,
  ScanProgress,
  Session,
  SmartRules,
  StoreDeal,
  StoreGameDetail,
  StoreInfo,
  WishlistItem,
  StoreDiscover,
  StoreItem,
  StoreApp,
  GtaInfo,
  GtaHub,
  GtaHealthItem,
  GtaBuildAdvice, GtaBuildOption, GtaCode, GtaProfiles,
  PcCheck,
  GtaLatest,
  GtaRelease,
  GtaSettings,
  GtaGameCheck,
  MpPlatform,
  MpServer,
  GtaSavesView,
  GtaSaveHealth, GtaSaveVersion,
  GtaModFolder,
  GtaModStatus,
  GtaFolder,
} from "@/types";

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop) throw new Error("This only works in the Stellar app");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    // Rust returns user-facing error strings; normalise them into Error objects.
    throw new Error(typeof e === "string" ? e : (e as Error)?.message ?? "Unknown error");
  }
}

export function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (!isDesktop) return Promise.resolve(() => {});
  return listen<T>(event, (e) => cb(e.payload));
}

export const fileSrc = (path: string) => (isDesktop ? convertFileSrc(path) : path);

export const api = {
  // Library
  listGames: () => call<Game[]>("list_games"),
  updateGame: (id: number, patch: GamePatch) => call<Game>("update_game", { id, patch }),
  addStandaloneGame: (exePath: string, title?: string) => call<Game>("add_standalone_game", { exePath, title: title ?? null }),
  removeGame: (id: number) => call<void>("remove_game", { id }),

  // Scanning
  startScan: (platforms?: Platform[]) => call<void>("start_scan", { platforms: platforms ?? null }),
  cancelScan: () => call<void>("cancel_scan"),
  scanProgress: () => call<ScanProgress>("get_scan_progress"),
  platformStatus: () => call<PlatformStatus[]>("get_platform_status"),

  // Duplicates
  findDuplicates: () => call<DuplicateGroup[]>("find_duplicates"),
  mergeGames: (keepId: number, mergeIds: number[]) => call<void>("merge_games", { keepId, mergeIds }),
  unmergeGame: (id: number) => call<void>("unmerge_game", { id }),
  dismissDuplicate: (key: string) => call<void>("dismiss_duplicate", { key }),

  // Launching
  launchGame: (id: number) => call<void>("launch_game", { id }),
  /** Closes a running game. False when it's still open and only `force` would end it. */
  stopGame: (id: number, force: boolean) => call<boolean>("stop_game", { id, force }),
  runningGames: () => call<number[]>("get_running_games"),
  /** Running games with when each sitting started (ms): it carries on through a restart of Stellar. */
  runningSince: () => call<[number, number][]>("get_running_since"),
  /** Starts an install through the game's launcher; returns how ("started" | "store" | "client"). */
  installGame: (id: number) => call<string>("install_game", { id }),
  storeInstallSteam: (appid: number) => call<void>("store_install_steam", { appid }),
  gameExtras: (id: number) => call<GameExtras>("game_extras", { id }),
  fortniteIslands: (cursor?: string) => call<any>("fortnite_islands", { cursor: cursor ?? null }),
  fortniteIsland: (code: string) => call<any>("fortnite_island", { code }),
  fortniteDiscover: () => call<any>("fortnite_discover"),
  fortniteIslandArt: (code: string) => call<{ landscape: string | null; portrait: string | null; logo: string | null } | null>("fortnite_island_art", { code }),
  robloxSorts: () => call<any>("roblox_sorts"),
  robloxSearch: (query: string) => call<any>("roblox_search", { query }),
  robloxExperience: (universeId: number) => call<any>("roblox_experience", { universeId }),
  robloxServers: (placeId: number, cursor?: string, fewestFirst = false, hideFull = false) =>
    call<any>("roblox_servers", { placeId, cursor: cursor ?? null, fewestFirst, hideFull }),
  robloxJoin: (placeId: number, serverId?: string) => call<void>("roblox_join", { placeId, serverId: serverId ?? null }),
  openLauncherDownloads: (platform: Platform) => call<void>("open_launcher_downloads", { platform }),
  listDrives: () => call<DriveInfo[]>("list_drives"),
  openPlatformClient: (platform: Platform) => call<void>("open_platform_client", { platform }),
  openStorePage: (id: number) => call<void>("open_store_page", { id }),
  openInstallFolder: (id: number) => call<void>("open_install_folder", { id }),
  openExternal: (url: string) => call<void>("open_external_url", { url }),

  // GTA VI hub
  gtaInfo: () => call<GtaInfo>("gta_info"),
  gtaHub: () => call<GtaHub>("gta_hub"),
  gtaCheckUpdates: (force = false) => call<GtaLatest[]>("gta_check_updates", { force }),
  gtaReleases: (id: string) => call<GtaRelease[]>("gta_releases", { id }),
  gtaSetSettings: (settings: GtaSettings) => call<GtaGameCheck>("gta_set_settings", { settings }),
  gtaSetFavorite: (id: string, on: boolean) => call<void>("gta_set_favorite", { id, on }),
  gtaSetProjectOptions: (id: string, extraArgs: string, env: Record<string, string>) => call<void>("gta_set_project_options", { id, extraArgs, env }),
  gtaInstall: (id: string, tag?: string) => call<{ version: string; verified: boolean; needsSetup: boolean }>("gta_install", { id, tag: tag ?? null }),
  gtaCancel: (id: string) => call<void>("gta_cancel", { id }),
  gtaUninstall: (id: string) => call<void>("gta_uninstall", { id }),
  gtaAdopt: (id: string, dir: string) => call<void>("gta_adopt", { id, dir }),
  gtaIdentifyFolder: (dir: string) => call<string[]>("gta_identify_folder", { dir }),
  gtaCustomStarts: (dir: string) => call<string[]>("gta_custom_starts", { dir }),
  gtaCustomAdd: (name: string, dir: string, start: string, args: string) => call<string>("gta_custom_add", { name, dir, start, args }),
  gtaMove: (id: string, to: string) => call<string>("gta_move", { id, to }),
  gtaShortcut: (id: string) => call<string>("gta_shortcut", { id }),
  gtaHelpReport: (id: string) => call<string>("gta_help_report", { id }),
  gtaHealth: (id?: string | null) => call<GtaHealthItem[]>("gta_health", { id: id ?? null }),
  gtaBuildAdvice: (id: string) => call<GtaBuildAdvice | null>("gta_build_advice", { id }),
  gtaRollback: (id: string) => call<string>("gta_rollback", { id }),
  gtaForgetPrevious: (id: string) => call<void>("gta_forget_previous", { id }),
  gtaLaunch: (id: string) => call<void>("gta_launch", { id }),
  gtaMp: () => call<MpPlatform[]>("gta_mp"),
  gtaMpServers: (platform: string, force: boolean) => call<MpServer[]>("gta_mp_servers", { platform, force }),
  gtaMpInstall: (platform: string) => call<void>("gta_mp_install", { platform }),
  /** "playing" when the game starts, "launcher" when its launcher takes it from here. */
  gtaMpJoin: (platform: string, server: string, account: boolean) => call<"playing" | "launcher">("gta_mp_join", { platform, server, account }),
  gtaMpName: (name: string) => call<void>("gta_mp_name", { name }),
  gtaMpOpen: (platform: string) => call<void>("gta_mp_open", { platform }),
  gtaMpAdd: (link: string) => call<string>("gta_mp_add", { link }),
  gtaMpForget: (server: string) => call<void>("gta_mp_forget", { server }),
  /** A build's program running in the background that Stellar isn't playing, if there is one. */
  gtaLeftover: (id: string) => call<string | null>("gta_leftover", { id }),
  /** Closes it. False when its window is still open and only `force` would end it. */
  gtaCloseLeftover: (id: string, force: boolean) => call<boolean>("gta_close_leftover", { id, force }),
  gtaStop: (id: string) => call<void>("gta_stop", { id }),
  gtaSendInput: (id: string, text: string) => call<void>("gta_send_input", { id, text }),
  gtaAcceptsInput: (id: string) => call<boolean>("gta_accepts_input", { id }),
  gtaPcChecks: () => call<PcCheck[]>("gta_pc_checks"),
  gtaPcFix: (id: string) => call<string>("gta_pc_fix", { id }),
  /** The Windows account's name and picture, and Stellar's version. Read on this PC only. */
  localUser: () => call<{ name: string; picture: string | null; version: string }>("local_user"),
  gtaRunning: () => call<{ id: string; started: number; status: string | null; ready?: boolean; playing?: boolean; played?: number }[]>("gta_running"),
  gtaLog: (id: string, lines = 400) => call<string>("gta_log", { id, lines }),
  gtaSetup: (id: string) => call<void>("gta_setup", { id }),
  gtaCompanion: (id: string) => call<void>("gta_companion", { id }),
  // Saves: playthroughs with a name; the one in use goes into whichever build Play starts.
  gtaSaves: () => call<GtaSavesView>("gta_saves"),
  gtaSaveUse: (id: string) => call<void>("gta_save_use", { id }),
  gtaSaveNew: (name: string, useIt: boolean) => call<string>("gta_save_new", { name, useIt }),
  gtaSaveRename: (id: string, name: string) => call<void>("gta_save_rename", { id, name }),
  gtaSaveDuplicate: (id: string, name?: string) => call<string>("gta_save_duplicate", { id, name: name ?? null }),
  gtaSaveCopyInto: (from: string, to: string) => call<void>("gta_save_copy_into", { from, to }),
  gtaSaveDelete: (id: string) => call<void>("gta_save_delete", { id }),
  gtaSaveVersions: (id: string) => call<GtaSaveVersion[]>("gta_save_versions", { id }),
  gtaSaveRestoreVersion: (id: string, file: string) => call<void>("gta_save_restore_version", { id, file }),
  gtaSaveHealth: (id: string) => call<GtaSaveHealth>("gta_save_health", { id }),
  gtaSaveRepair: (id: string) => call<void>("gta_save_repair", { id }),
  gtaSaveSeen: (id: string) => call<void>("gta_save_seen", { id }),
  gtaSaveImport: (zipPath: string, name: string) => call<string>("gta_save_import", { zipPath, name }),
  gtaSaveExport: (id: string, dest: string) => call<void>("gta_save_export", { id, dest }),
  gtaCommunitySaves: () => call<{ name: string; label: string; added: boolean }[]>("gta_community_saves"),
  gtaCommunitySaveGet: (name: string) => call<string>("gta_community_save_get", { name }),
  gtaFoundSaves: () =>
    call<
      {
        label: string;
        /** The launcher they're from by its id, or "pc" for a build's own folder. */
        source: string;
        /** That launcher's name, empty for a build's own folder. */
        from: string;
        path: string;
        files: number;
        bytes: number;
        modified: number | null;
        zip: boolean;
        /** The save Stellar made from these, and whether they have newer progress than it. */
        save: string | null;
        saveName: string | null;
        newer: boolean;
        playedSince: boolean;
      }[]
    >("gta_found_saves"),
  gtaFoundSaveImport: (path: string) => call<string>("gta_found_save_import", { path }),
  gtaFoundSaveUpdate: (path: string) => call<string>("gta_found_save_update", { path }),
  gtaBuildConfig: (id: string) => call<Record<string, Record<string, string>>>("gta_build_config", { id }),
  gtaBuildOptions: (id: string) => call<GtaBuildOption[]>("gta_build_options", { id }),
  gtaBuildOptionSet: (id: string, file: string, key: string, value: string | null) => call<void>("gta_build_option_set", { id, file, key, value }),
  gtaBuildOptionsShare: (id: string) => call<void>("gta_build_options_share", { id }),
  gtaProfiles: (id: string) => call<GtaProfiles>("gta_profiles", { id }),
  /** Keeps how the build is set now, as a new profile or in the one given by `over`. */
  gtaProfileSave: (id: string, name: string, gpu: string | null, over: string | null = null) => call<string>("gta_profile_save", { id, name, gpu, over }),
  gtaProfileRename: (profile: string, name: string) => call<void>("gta_profile_rename", { profile, name }),
  gtaProfileDelete: (profile: string) => call<void>("gta_profile_delete", { profile }),
  gtaProfileUse: (profile: string) => call<void>("gta_profile_use", { profile }),
  gtaProfileBack: (id: string) => call<void>("gta_profile_back", { id }),
  gtaProfileCode: (profile: string) => call<{ code: string; leftOut: number }>("gta_profile_code", { profile }),
  gtaCodeRead: (text: string, id: string) => call<GtaCode>("gta_code_read", { text, id }),
  gtaCodeAdd: (text: string, id: string, keepResolution: boolean) => call<string>("gta_code_add", { text, id, keepResolution }),
  gtaBuildConfigSet: (id: string, file: string, key: string, value: string | null) => call<void>("gta_build_config_set", { id, file, key, value }),
  gtaForeignBuilds: () => call<{ project: string; launcher: string; launcherName: string; dir: string; version: string | null; cacheBytes: number; oursBytes: number | null }[]>("gta_foreign_builds"),
  /** Other GTA VI launchers on this PC, with the game folder and saves Stellar doesn't have yet. */
  gtaLaunchers: () => call<{ id: string; name: string; game: string | null; saves: number }[]>("gta_launchers"),
  gtaBringOver: (id: string) => call<{ game: boolean; saves: number; failed: number }>("gta_bring_over", { id }),
  gtaImportCache: (id: string) => call<number>("gta_import_cache", { id }),
  gtaAddToLibrary: () => call<number>("gta_add_to_library"),
  gtaLibraryId: () => call<number | null>("gta_library_id"),
  gtaMods: () => call<GtaModFolder[]>("gta_mods"),
  gtaModToggle: (dir: string, name: string, enable: boolean) => call<void>("gta_mod_toggle", { dir, name, enable }),
  gtaModRemove: (dir: string, name: string) => call<void>("gta_mod_remove", { dir, name }),
  gtaModAdd: (dir: string, src: string) => call<string>("gta_mod_add", { dir, src }),
  gtaModInstallCatalog: (modId: string, dir: string) => call<string>("gta_mod_install_catalog", { modId, dir }),
  gtaModStatus: (force = false) => call<GtaModStatus[]>("gta_mod_status", { force }),
  /** Community mods from Portwatch VI, and installing one from its creator's GitHub release. */
  gtaPortwatchMods: (force = false) => call<PwMod[]>("gta_portwatch_mods", { force }),
  gtaPortwatchInstall: (id: string, dir: string, vise = false) => call<PwInstall>("gta_portwatch_install", { id, dir, vise }),
  /** The newest version of each installed mod, from its creator's releases. */
  gtaPortwatchLatest: (force = false) => call<Record<string, string>>("gta_portwatch_latest", { force }),
  /** Starts a mod's own launcher or setup, or opens its folder. */
  gtaPortwatchOpen: (id: string) => call<void>("gta_portwatch_open", { id }),
  gtaPortwatchInstalled: () => call<PwInstalled[]>("gta_portwatch_installed"),
  gtaPortwatchToggle: (id: string, dir: string, enable: boolean) => call<void>("gta_portwatch_toggle", { id, dir, enable }),
  gtaPortwatchRemove: (id: string, dir: string) => call<void>("gta_portwatch_remove", { id, dir }),
  gtaFolders: () => call<GtaFolder[]>("gta_folders"),
  gtaFolderSize: (path: string) => call<number>("gta_folder_size", { path }),
  gtaOpen: (path: string) => call<void>("gta_open", { path }),
  gtaClearCache: (path: string) => call<void>("gta_clear_cache", { path }),
  gtaPortStatus: (force = false) => call<any>("gta_port_status", { force }),

  // Collections
  listCollections: () => call<Collection[]>("list_collections"),
  createCollection: (name: string, description: string | null, rules: SmartRules | null) =>
    call<Collection>("create_collection", { name, description, rules }),
  updateCollection: (id: number, name: string, description: string | null, rules: SmartRules | null) =>
    call<void>("update_collection", { id, name, description, rules }),
  deleteCollection: (id: number) => call<void>("delete_collection", { id }),
  setCollectionGames: (id: number, gameIds: number[]) => call<void>("set_collection_games", { id, gameIds }),
  toggleCollectionGame: (id: number, gameId: number, present: boolean) =>
    call<void>("toggle_collection_game", { id, gameId, present }),

  // Sessions & analytics
  listSessions: (gameId?: number) => call<Session[]>("list_sessions", { gameId: gameId ?? null }),
  addManualSession: (gameId: number, startedAt: number, durationSec: number) =>
    call<void>("add_manual_session", { gameId, startedAt, durationSec }),
  deleteSession: (id: number) => call<void>("delete_session", { id }),
  clearSessions: () => call<void>("clear_sessions"),
  analytics: (sinceMs: number | null) => call<AnalyticsSummary>("analytics_summary", { sinceMs }),

  // Activity & notifications
  listActivity: (limit = 50, gameId?: number) => call<ActivityEvent[]>("list_activity", { limit, gameId: gameId ?? null }),
  listNotifications: () => call<AppNotification[]>("list_notifications"),
  markNotificationsRead: (ids: number[] | null) => call<void>("mark_notifications_read", { ids }),
  clearNotifications: () => call<void>("clear_notifications"),
  pushNotification: (category: string, title: string, body: string, link: string | null) =>
    call<void>("push_notification", { category, title, body, link }),

  // Settings
  getSettings: () => call<Record<string, unknown>>("get_settings"),
  setSetting: (key: string, value: unknown) => call<void>("set_setting", { key, value }),
  resetSettings: () => call<void>("reset_settings"),

  // Downloads
  listDownloads: () => call<DownloadItem[]>("list_downloads"),
  /** A running game's live performance: "game:<id>" for Library games, "gta:<build>" for hub builds. */
  perfLive: (key: string) => call<PerfLive | null>("perf_live", { key }),

  // Artwork
  cacheImage: (url: string) => call<string | null>("cache_image", { url }),
  /** A copy at most `width` pixels wide, for cards. */
  cacheThumb: (url: string, width: number) => call<string | null>("cache_thumb", { url, width }),
  cacheLogo: (url: string) => call<string | null>("cache_logo", { url }),
  clearCache: () => call<void>("clear_cache"),

  // Store & wishlist (CheapShark public API, proxied through Rust)
  storeDeals: (params: Record<string, string>) => call<StoreDeal[]>("store_deals", { params }),
  storeSearch: (title: string) => call<{ gameID: string; external: string; cheapest: string; thumb: string; steamAppID: string | null }[]>("store_search", { title }),
  storeGame: (gameId: string) => call<StoreGameDetail>("store_game", { gameId }),
  storeList: () => call<StoreInfo[]>("store_list"),
  storeDiscover: (refresh = false) => call<StoreDiscover>("store_discover", { refresh }),
  storeForYou: (tags: string[]) => call<StoreItem[]>("store_for_you", { tags }),
  storeApp: (appid: number) => call<StoreApp>("store_app", { appid }),
  storeBySteamApp: (appid: number) => call<{ gameID: string; external: string; cheapest: string; thumb: string }[]>("store_by_steam_app", { appid }),
  wishlist: () => call<WishlistItem[]>("wishlist_list"),
  wishlistAdd: (dealGameId: string, title: string, thumb: string | null, price: number | null) =>
    call<void>("wishlist_add", { dealGameId, title, thumb, price }),
  wishlistRemove: (id: number) => call<void>("wishlist_remove", { id }),
  wishlistUpdate: (id: number, targetPrice: number | null, notes: string | null) =>
    call<void>("wishlist_update", { id, targetPrice, notes }),
  wishlistRefresh: () => call<number>("wishlist_refresh"),

  // System
  appInfo: () => call<AppInfo>("app_info"),
  readLogs: (lines: number) => call<string>("read_logs", { lines }),
  exportData: (path: string) => call<void>("export_data", { path }),
  diagnosticsReport: (includePaths: boolean) => call<string>("diagnostics_report", { includePaths }),
  writeTextFile: (path: string, contents: string) => call<void>("write_text_file", { path, contents }),
  backupDatabase: (path: string) => call<void>("backup_database", { path }),
  restoreDatabase: (path: string) => call<void>("restore_database", { path }),
  deleteAllData: () => call<void>("delete_all_data"),
  openPath: (path: string) => call<void>("open_path", { path }),
  /** The window can listen now: what the tray asked for while it was opening, a page or "exit". */
  pageReady: () => call<string | null>("page_ready"),
  quitApp: () => call<void>("quit_app"),
};

export const events = {
  scanProgress: "stellar://scan-progress",
  libraryChanged: "stellar://library-changed",
  launch: "stellar://launch",
  notification: "stellar://notification",
  navigate: "stellar://navigate",
  exitRequested: "stellar://exit-requested",
  gtaProgress: "gta://progress",
  gtaChanged: "gta://changed",
  gtaLaunch: "gta://launch",
  gtaOnline: "gta://online",
};

export type { LaunchEvent };
