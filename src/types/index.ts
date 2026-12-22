// Data contracts shared with the Rust core; field names mirror src-tauri/src/models.rs (serde camelCase).

export type Platform =
  | "steam"
  | "epic"
  | "xbox"
  | "gog"
  | "ea"
  | "ubisoft"
  | "battlenet"
  | "riot"
  | "standalone";

export interface Game {
  id: number;
  source: Platform;
  sourceId: string;
  title: string;
  sortTitle: string;
  developer: string | null;
  publisher: string | null;
  releaseDate: string | null;
  genres: string[];
  description: string | null;
  installPath: string | null;
  installSize: number | null;
  installed: boolean;
  launchUri: string | null;
  exePath: string | null;
  workingDir: string | null;
  launchArgs: string | null;
  /** The same three as the player set them, if they did. */
  ownExe: string | null;
  ownDir: string | null;
  ownArgs: string | null;
  storeUrl: string | null;
  coverUrl: string | null;
  heroUrl: string | null;
  logoUrl: string | null;
  favorite: boolean;
  hidden: boolean;
  excludeTracking: boolean;
  addedAt: number;
  lastPlayedAt: number | null;
  /** Minutes imported from the platform's own records (e.g. Steam localconfig.vdf). */
  importedPlaytimeMin: number | null;
  /** Seconds tracked by Stellar's own process monitor. */
  trackedPlaytimeSec: number;
  trackedSessions: number;
  updateState: string | null;
  /** HLS stream of the main trailer, when the store provides one. */
  trailerUrl: string | null;
  trailerPoster: string | null;
  /** PEGI rating: "3" | "7" | "12" | "16" | "18" | "!" (parental guidance). */
  pegiRating: string | null;
  pegiDescriptors: string[];
  mergedInto: number | null;
  collections: number[];
}

export interface GamePatch {
  title?: string;
  developer?: string | null;
  publisher?: string | null;
  releaseDate?: string | null;
  genres?: string[];
  description?: string | null;
  coverUrl?: string | null;
  heroUrl?: string | null;
  exePath?: string | null;
  workingDir?: string | null;
  launchArgs?: string | null;
  favorite?: boolean;
  hidden?: boolean;
  excludeTracking?: boolean;
}

export interface Collection {
  id: number;
  name: string;
  description: string | null;
  isSmart: boolean;
  rules: SmartRules | null;
  createdAt: number;
  gameIds: number[];
}

export interface SmartRules {
  match: "all" | "any";
  conditions: SmartCondition[];
}

export type SmartCondition =
  | { field: "installed"; value: boolean }
  | { field: "favorite"; value: boolean }
  | { field: "platform"; value: Platform }
  | { field: "genre"; value: string }
  | { field: "playedWithinDays"; value: number }
  | { field: "playtimeHoursLessThan"; value: number }
  | { field: "playtimeHoursMoreThan"; value: number }
  | { field: "neverPlayed"; value: boolean };

export interface Session {
  id: number;
  gameId: number;
  startedAt: number;
  endedAt: number | null;
  durationSec: number;
  kind: "tracked" | "manual";
}

export interface ActivityEvent {
  id: number;
  gameId: number | null;
  kind: "installed" | "detected" | "removed" | "played" | "launched" | "launch_failed" | "updated" | "favorited" | "scan";
  detail: string | null;
  createdAt: number;
}

export interface AppNotification {
  id: number;
  category: NotificationCategory;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: number;
}

export type NotificationCategory =
  | "newGames"
  | "wishlist"
  | "scan"
  | "launch"
  | "appUpdates"
  | "system";

export interface ScanProgress {
  running: boolean;
  phase: string;
  platform: Platform | null;
  done: number;
  total: number;
  found: number;
  added: number;
  removed: number;
  errors: { platform: string; message: string }[];
  startedAt: number | null;
  finishedAt: number | null;
}

export interface PlatformStatus {
  platform: Platform;
  detected: boolean;
  clientPath: string | null;
  gameCount: number;
  note: string | null;
}

export type LaunchState = "preparing" | "launching" | "running" | "failed" | "closed";

export interface LaunchEvent {
  gameId: number;
  state: LaunchState;
  message: string | null;
}

export interface DuplicateGroup {
  key: string;
  games: Game[];
}

export interface DriveInfo {
  root: string;
  label: string;
  freeBytes: number;
  totalBytes: number;
  /** Installed games in the library on this drive. */
  games: number;
}

export interface DownloadItem {
  gameId: number | null;
  title: string;
  source: Platform;
  state: "downloading" | "updateRequired" | "paused" | "incomplete" | "queued";
  bytesDone: number | null;
  bytesTotal: number | null;
  /** Bytes written into the install folder so far, and the amount to write. */
  bytesWritten: number | null;
  bytesToWrite: number | null;
  /** The launcher's own measured download rate (bytes/s), when it reports one. */
  netRate: number | null;
  detail: string | null;
}

export interface AnalyticsSummary {
  totalGames: number;
  installedGames: number;
  trackedSec: number;
  importedMin: number;
  sessions: number;
  avgSessionSec: number;
  playedThisWeek: number;
  playedThisMonth: number;
  daily: { day: string; sec: number }[];
  perGame: { gameId: number; title: string; source: Platform; trackedSec: number; importedMin: number; sessions: number; lastPlayedAt: number | null }[];
  perPlatform: { source: Platform; games: number; trackedSec: number; importedMin: number }[];
  perGenre: { genre: string; games: number; trackedSec: number }[];
}

export interface WishlistItem {
  id: number;
  dealGameId: string;
  title: string;
  thumb: string | null;
  currentPrice: number | null;
  lowestSeen: number | null;
  targetPrice: number | null;
  notes: string | null;
  addedAt: number;
  lastCheckedAt: number | null;
  history: { price: number; checkedAt: number }[];
}

export interface StoreDeal {
  dealID: string;
  gameID: string;
  storeID: string;
  title: string;
  salePrice: string;
  normalPrice: string;
  savings: string;
  metacriticScore: string;
  steamRatingText: string | null;
  steamAppID: string | null;
  releaseDate: number;
  lastChange: number;
  thumb: string;
}

export interface StoreInfo {
  storeID: string;
  storeName: string;
  isActive: number;
}

export interface StoreGameDetail {
  info: { title: string; steamAppID: string | null; thumb: string };
  cheapestPriceEver: { price: string; date: number };
  deals: { storeID: string; dealID: string; price: string; retailPrice: string; savings: string }[];
}

export interface AppInfo {
  version: string;
  name: string;
  os: string;
  osVersion: string;
  arch: string;
  dataDir: string;
  logDir: string;
  cacheDir: string;
  dbPath: string;
  dbSizeBytes: number;
  cacheSizeBytes: number;
  gameCount: number;
  sessionCount: number;
  schemaVersion: number;
}

// ---- Store discovery (Steam public catalogue, ranked in the backend)
export interface StorePrice {
  free: boolean;
  finalFormatted: string | null;
  initialFormatted: string | null;
  discountPercent: number;
}
export interface StoreItem {
  appid: number;
  title: string;
  description: string | null;
  developer: string | null;
  releaseTs: number | null;
  comingSoon: boolean;
  earlyAccess: boolean;
  reviewLabel: string | null;
  reviewPercent: number | null;
  reviewCount: number;
  capsule: string | null;
  landscape: string | null;
  hero: string | null;
  logo: string | null;
  trailer: string | null;
  tags: string[];
  price: StorePrice | null;
  storeUrl: string;
  /** Which store the price and link belong to. */
  source: "steam" | "epic";
  promoStart: number | null;
  promoEnd: number | null;
}
export interface StoreDiscover {
  region: string;
  featured: StoreItem[];
  newReleases: StoreItem[];
  topSellers: StoreItem[];
  deals: StoreItem[];
  mostPlayed: StoreItem[];
  comingSoon: StoreItem[];
  epicFree: StoreItem[];
  epicDeals: StoreItem[];
  fetchedAt: number;
}
export interface StoreMedia {
  kind: "video" | "image";
  url: string;
  thumb: string;
  /** Full-size still for a trailer. */
  poster?: string | null;
}
export interface StoreApp {
  item: StoreItem;
  about: string | null;
  publisher: string | null;
  releaseText: string | null;
  genres: string[];
  platforms: string[];
  pegiRating: string | null;
  pegiDescriptors: string[];
  media: StoreMedia[];
  website: string | null;
}

export interface ExtraLink {
  kind: string;
  url: string;
  title: string;
}

export interface GameExtras {
  source: "steam" | "epic" | null;
  requirements: { label: string; minimum: string | null; recommended: string | null }[];
  languagesAudio: string | null;
  languagesText: string | null;
  socials: ExtraLink[];
  links: ExtraLink[];
  metacritic: number | null;
  metacriticUrl: string | null;
  recommendations: number | null;
  legal: string | null;
  privacyUrl: string | null;
}

// ------------------------------------------------------------------ GTA VI hub
export interface GtaInfo {
  title: string;
  description: string | null;
  releaseTs: number | null;
  price: string | null;
  poster: string | null;
  hero: string | null;
  titledHero: string | null;
  logo: string | null;
  square: string | null;
  screenshots: string[];
  trailers: { title: string; hls: string; poster: string | null }[];
  pegi: string | null;
  storeUrl: string;
}
export interface GtaCmd {
  label?: string | null;
  program: string;
  args: string[];
  env: Record<string, string>;
  window: boolean;
  needs?: string | null;
}
export interface GtaProject {
  id: string;
  name: string;
  author: string;
  tagline: string;
  description: string;
  gpus: string[];
  tags: string[];
  source: { host: string; base?: string | null; repo: string };
  prerelease: boolean;
  kind: "zip" | "exe";
  place: "own" | "game";
  setup: GtaCmd | null;
  launch: GtaCmd;
  companion: GtaCmd | null;
  saves: string[];
  mods: string | null;
  caches: string[];
  portwatch: string | null;
  website: string | null;
  help: string | null;
  /** The project's own icon, when its authors publish one. */
  icon?: string | null;
  /** A build the player added themselves: Stellar starts it, and never downloads or deletes it. */
  custom?: boolean;
  /** The checksum file its authors publish with each release, when they do. */
  checksums?: string | null;
}
export interface GtaInstalled {
  version: string;
  asset: string;
  dir: string;
  files: string[];
  installedAt: number;
  verified: boolean;
  gpu: string | null;
  setupDone: boolean;
  playSec: number;
  lastPlayed: number | null;
  launches: number;
  extraArgs: string;
  env: Record<string, string>;
  /** The last few sessions, newest first. */
  sessions?: GtaSession[];
  /** The version the last update replaced, kept for going back to it. */
  previous?: GtaPrevious | null;
}
/** Why a session ended badly, with fixes the hub can run. */
export interface GtaDiagnosis {
  kind: string;
  title: string;
  cause: string;
  fixes: string[];
  evidence: string | null;
}
export interface GtaSession {
  at: number;
  secs: number;
  /** How much of that it was playable; missing for sessions from before Stellar told them apart. */
  played?: number | null;
  version: string;
  avgFps: number | null;
  lowFps: number | null;
  samples: number;
  console: string;
  frameGen: string;
  upscale: string;
  resolution: string;
  outcome: "played" | "stopped" | "failed" | "crashed";
  code: number | null;
  diagnosis: GtaDiagnosis | null;
}
export interface GtaPrevious {
  version: string;
  asset: string;
  verified: boolean;
  path: string;
  files: string[];
  keptAt: number;
  bytes: number;
}
/** One check before Play. */
export interface GtaHealthItem {
  id: string;
  status: "ok" | "warn" | "bad";
  title: string;
  detail: string;
  fix: string | null;
  fixLabel: string | null;
  url: string | null;
}
/** A build's own advice for this PC (LarpCity's `larp recommend`). */
/** One of a build's own settings (gta/options.rs). */
export interface GtaBuildOption {
  file: string;
  key: string;
  label: string;
  group: "frames" | "picture" | "detail" | "light" | "hdr" | "camera" | "controls" | "overlay" | "memory" | "other";
  about: string | null;
  /** Each value and its name; empty for a number. */
  values: [string, string][];
  /** Lowest, highest, step and unit. */
  number: [number, number, number, string] | null;
  untested: boolean;
  default: string | null;
  /** Set for this build; null leaves it to the hub's setting in `shared`, else to the build. */
  value: string | null;
  shared: string | null;
}

/** The hub's game settings a profile holds: the same for every build. */
export type GtaProfileShared = Pick<GtaSettings, "console" | "resolution" | "windowMode" | "frameRate" | "frameGen" | "upscale">;

/** A build's own setting in a profile, in words. */
export interface GtaProfileLine {
  key: string;
  label: string;
  value: string;
}

export interface GtaProfile {
  id: string;
  name: string;
  /** The card it was made on. */
  gpu: string | null;
  fromCode: boolean;
  shared: GtaProfileShared;
  lines: GtaProfileLine[];
  /** The build is set to exactly this now. */
  on: boolean;
}

export interface GtaProfiles {
  list: GtaProfile[];
  canGoBack: boolean;
}

/** What a friend's code would set, before anything changes. */
export interface GtaCode {
  name: string;
  gpu: string | null;
  /** The build it was made for, when Stellar knows it. */
  madeFor: string | null;
  /** The build it goes to here. */
  build: string;
  shared: GtaProfileShared;
  lines: GtaProfileLine[];
  /** Settings this build doesn't have. */
  missing: number;
}

export interface GtaBuildAdvice {
  pc: string | null;
  changes: { key: string; now: string; to: string; why: string; evidence: string }[];
  advice: string[];
}
export interface GtaProjectView extends GtaProject {
  page: string;
  installed: GtaInstalled | null;
  present: boolean;
  running: boolean;
  busy: boolean;
  supported: boolean;
  installDir: string | null;
  /** The player put it there themselves: Stellar never deletes it. */
  theirs: boolean;
}
export interface GtaSettings {
  gameDir: string | null;
  gameExe: string;
  gpu: "auto" | "nvidia" | "amd" | "intel";
  console: "series-x" | "series-s";
  consoleChosen?: boolean;
  resolution: string;
  projectsDir: string | null;
  prereleases: boolean;
  checkUpdates: boolean;
  autoUpdate: boolean;
  showConsole: boolean;
  minimizeOnLaunch: boolean;
  keepDownloads: boolean;
  backupBeforeRestore: boolean;
  defaultProject: string | null;
  notifyReady: boolean;
  gameIcon: boolean;
  autoBackup: boolean;
  keepAwake: boolean;
  /** "" leaves it to the build. */
  windowMode: "fullscreen" | "windowed" | "";
  frameRate: "30" | "40" | "60" | "";
  frameGen: "off" | "2x" | "";
  upscale: "native" | "quality" | "balanced" | "performance" | "ultra performance" | "";
}
export interface GtaGameCheck {
  dir: string | null;
  exe: string | null;
  found: boolean;
  message: string;
}
export interface GtaCatalogMod {
  id: string;
  name: string;
  author: string;
  description: string;
  source: { host: string; base?: string | null; repo: string };
  file: string;
}
export interface GtaHistory {
  at: number;
  project: string;
  kind: string;
  text: string;
}
/** One thing a PC needs for the GTA VI builds, checked by Stellar. */
export interface PcCheck {
  id: string;
  group: "needed" | "runtimes" | "recommended";
  section: string | null;
  folder: string | null;
  verified: boolean;
  title: string;
  status: "ok" | "missing" | "warn" | "info";
  detail: string;
  fix: { label: string; kind: "run" | "link"; url: string | null; admin: boolean; reboot: boolean } | null;
}

export interface GtaHub {
  settings: GtaSettings;
  gpu: { names: string[]; vendor: string; vramMb?: number | null; driver?: string | null };
  effectiveGpu: string;
  /** The PC's RAM in MB. */
  ramMb?: number;
  /** The console profile that fits this PC's graphics card, when its memory is known. */
  suggestedConsole?: GtaSettings["console"] | null;
  game: GtaGameCheck;
  projects: GtaProjectView[];
  mods: GtaCatalogMod[];
  favorites: string[];
  history: GtaHistory[];
  catalogUpdated: string;
  catalogSource: "bundled" | "online";
  dataDir: string;
  projectsDir: string;
}
export interface GtaLatest {
  id: string;
  tag: string | null;
  published: string | null;
  prerelease: boolean;
  asset: string | null;
  size: number;
  notes: string;
  url: string | null;
  error: string | null;
  /** The installed version is older than this one. */
  behind?: boolean;
}
export interface GtaRelease {
  tag: string;
  name: string;
  published: string | null;
  prerelease: boolean;
  notes: string;
  url: string;
  assets: { name: string; url: string; size: number; digest: string | null }[];
}
export interface GtaProgress {
  id: string;
  stage: "download" | "verify" | "extract" | "setup" | "copy" | "remove" | "move" | "install" | "apply" | "done" | "error" | "cancelled";
  received: number;
  total: number;
  message: string | null;
}
/** A save: one playthrough with a name. The one in use goes into whichever build Play starts. */
export interface GtaSave {
  id: string;
  name: string;
  created: number;
  updated: number;
  playedWith: string | null;
  playedAt: number | null;
  /** "new", "copy", "imported", "americas", "found", or the build it was first played with. */
  origin: string;
  /** The launcher it was brought over from, by its id. */
  launcher: string | null;
  files: number;
  bytes: number;
  versions: number;
  path: string;
  /** In a build that is running right now. */
  playing: boolean;
  /** "repaired" until the player has seen it. */
  health: "fine" | "repaired" | "damaged";
  /** What Stellar did after a crash damaged it, and up to when its progress goes. */
  repair: { at: number; how: "game" | "mended" | "version" | "kept" | "part" | "name"; until: number } | null;
  /** How far its newest progress is in the story (gta/story.rs). */
  story: GtaStory | null;
}
export interface GtaStory {
  /** As the game counts it, 0 to 100. */
  percent: number;
  /** The mission finished last, in the game's language. */
  mission: string | null;
  autosave: boolean;
  at: number;
}
/** A full look at one save: its files, every earlier version and the copy in the game's folder. */
export interface GtaSaveHealth {
  files: number;
  damaged: number;
  versions: number;
  /** The versions that can't be brought back, by file. */
  badVersions: string[];
  /** The build whose folder holds it and how that copy compares. */
  game: [string, "same" | "newer" | "damaged" | "behind"] | null;
  /** Where damaged files were set aside. */
  aside: string | null;
}
export interface GtaSaveVersion {
  file: string;
  /** When that progress was saved, and when it was replaced. */
  at: number;
  replaced: number;
  reason: string;
  bytes: number;
  /** Its file can be opened; one cut off by a crash can't. */
  ok: boolean;
}
export interface GtaSavesView {
  saves: GtaSave[];
  current: string | null;
  dir: string;
  builds: { project: string; save: string | null }[];
}
export interface GtaModFolder {
  dir: string;
  projects: string[];
  exists: boolean;
  items: { name: string; enabled: boolean; isDir: boolean; bytes: number; modified: number | null }[];
}
/** A community mod listed on Portwatch VI (gta/portwatch.rs). */
export interface PwMod {
  id: string;
  name: string;
  summary: string;
  category: string;
  licence: string | null;
  icon: string | null;
  banner: string | null;
  likes: number;
  verified: boolean;
  authors: string[];
  /** Reports per build: how many tried it there and how many said it works. */
  works: { build: string; name: string; yes: number; n: number }[];
  version: string | null;
  page: string | null;
  /** "owner/name" on GitHub: only these can be downloaded by Stellar. */
  github: string | null;
  updated: number | null;
  /** When it was first listed. */
  listed: number | null;
  /** The creator's description, markdown. */
  body: string;
  /** Screenshots. */
  gallery: string[];
  /** Newest first. */
  releases: { version: string; stable: boolean; published: number | null; notes: string }[];
}

/** What installing a mod came to; "vise" needs that loader first and "none" has no download. */
export interface PwInstall {
  version: string;
  kind: PwInstalled["kind"] | "none";
  build: string | null;
}

/** The multiplayer mods the hub can join servers with, by their id in the market. */
export type MpPlatformId = "fastermp" | "sixm-sixm-win" | "revivedmp";
export interface MpPlatform {
  id: MpPlatformId;
  /** Ready to join from Stellar. */
  installed: boolean;
  /** Its own launcher is on this PC. */
  launcher: boolean;
  /** That launcher has a build to play with. */
  setUp: boolean;
  /** The player's name on servers joined without an account. */
  name: string;
  build: string | null;
  /** That build can't load mods. */
  noMods: boolean;
  buildDir: string | null;
  gameDir: string | null;
}
export interface MpServer {
  id: string;
  name: string;
  description: string;
  players: number | null;
  max: number | null;
  region: string | null;
  mode: string | null;
  tags: string[];
  official: boolean;
  /** Joins from Stellar; otherwise it's picked in its launcher. */
  direct: boolean;
}

/** A server that turned the player away. */
export interface OnlineNews {
  title: string;
  body: string;
}

export interface PwInstalled {
  id: string;
  /** Its name and icon as installed, or as the catalogue has them now. */
  name?: string | null;
  icon?: string | null;
  dir: string;
  /** "mod" turns on and off, "app" has its own launcher, "files" goes in by hand, "vise" is the VISE loader. */
  kind: "mod" | "app" | "files" | "vise";
  /** What it put at the top of the mods folder: these turn on and off together. */
  entries: string[];
  bytes: number;
  version: string;
  present: boolean;
  /** All of it is in the mods folder (not set aside as off). */
  enabled: boolean;
}

export interface GtaModStatus {
  modId: string;
  dir: string;
  installed: boolean;
  /** The version Stellar installed; null for copies added by hand. */
  version: string | null;
  latest: string | null;
  published: string | null;
  size: number;
  error: string | null;
}
export interface GtaFolder {
  group: string;
  project: string | null;
  kind: "game" | "projects" | "backups" | "logs" | "downloads" | "install" | "saves" | "mods" | "cache";
  label: string;
  path: string;
  exists: boolean;
}

/** One second of a running game: frame rate, processor share, memory, GPU load and video memory. */
export interface PerfSample {
  t: number;
  fps: number | null;
  cpu: number;
  ramMb: number;
  gpu: number | null;
  vramMb: number | null;
}
export interface PerfRange {
  avg: number;
  max: number;
  low: number;
}
export interface PerfLive {
  running: boolean;
  started: number;
  ended: number | null;
  samples: PerfSample[];
  fps: PerfRange | null;
  cpu: PerfRange | null;
  ram: PerfRange | null;
  gpu: PerfRange | null;
  vram: PerfRange | null;
  totalRamMb: number;
}
