import {
  House,
  ShoppingBag,
  Library,
  HardDrive,
  Heart,
  Layers,
  ChartColumn,
  Download,
  Users,
  Activity,
  History,
  EyeOff,
  Bookmark,
  GtaSix,
  type LucideIcon,
} from "@/components/icons";

export interface NavDef {
  id: string;
  label: string;
  path: string;
  icon: LucideIcon;
  group: "main" | "more";
}

export const NAV: Record<string, NavDef> = {
  home: { id: "home", label: "Home", path: "/home", icon: House, group: "main" },
  store: { id: "store", label: "Store", path: "/store", icon: ShoppingBag, group: "main" },
  gta6: { id: "gta6", label: "GTA VI", path: "/gta6", icon: GtaSix, group: "main" },
  library: { id: "library", label: "Library", path: "/library", icon: Library, group: "main" },
  installed: { id: "installed", label: "Installed", path: "/installed", icon: HardDrive, group: "main" },
  favorites: { id: "favorites", label: "Favorites", path: "/favorites", icon: Heart, group: "main" },
  collections: { id: "collections", label: "Collections", path: "/collections", icon: Layers, group: "main" },
  analytics: { id: "analytics", label: "Stats", path: "/analytics", icon: ChartColumn, group: "main" },
  downloads: { id: "downloads", label: "Downloads", path: "/downloads", icon: Download, group: "main" },
  friends: { id: "friends", label: "Friends", path: "/friends", icon: Users, group: "main" },
  activity: { id: "activity", label: "Activity", path: "/activity", icon: Activity, group: "main" },
  recent: { id: "recent", label: "Recently played", path: "/recent", icon: History, group: "more" },
  hidden: { id: "hidden", label: "Hidden games", path: "/hidden", icon: EyeOff, group: "more" },
  wishlist: { id: "wishlist", label: "Wishlist", path: "/wishlist", icon: Bookmark, group: "more" },
};

/** Pages that share one header with tabs. */
export function sectionOf(path: string) {
  if (/^\/(library|installed|favorites|recent|collections|hidden)(\/|$)/.test(path)) return "library";
  if (/^\/(analytics|activity)(\/|$)/.test(path)) return "stats";
  if (path.startsWith("/gta6")) return "gta6";
  if (path.startsWith("/settings")) return "settings";
  // A store game opens as a page of its own, not as a tab of the store.
  return path;
}

/** How a page change looks (motion.css, Pages): "page", "tab" under a fixed header, or "live". */
export type MoveKind = "page" | "tab" | "live";
export function planMove(from: string, to: string, scrolled: boolean): { kind: MoveKind; top: boolean; glide?: boolean } {
  if (sectionOf(from) !== sectionOf(to)) return { kind: "page", top: true };
  if (sectionOf(to) === "gta6") {
    // The hub opens at the top; its tabs change in place, and a build's own page is a move to another page.
    const idA = from.split("/")[3];
    const idB = to.split("/")[3];
    if (idA || idB) return { kind: "page", top: true };
    return { kind: "live", top: true, glide: scrolled };
  }
  // Settings keeps its section list in place itself (Settings.tsx).
  return { kind: "tab", top: false };
}

/** The move in progress: `from` is the scroll before it, `last` the page left, `restore` where the new page opens. */
export const move: { kind: MoveKind; glide?: boolean; carried?: boolean; from: number; last: string; restore?: number; before?: () => void } = { kind: "page", from: 0, last: "" };

/** Set right before navigating to change page with no motion at all, for that one move. */
export const stillMove = { next: false };

/** A collection opened inside the Library's Collections tab (/collections/12). */
export const collectionIdOf = (path: string) => /^\/collections\/([^/]+)/.exec(path)?.[1] ?? null;

/** Which way a tab change goes: sideways along tabs, up or down along a list, zero if not an entry. */
export function tabStep(to: string, from = ""): { x: number; y: number } {
  const inTo = collectionIdOf(to);
  const inFrom = collectionIdOf(from);
  if (to.startsWith("/collections") && from.startsWith("/collections") && inTo !== inFrom) {
    return { x: inTo ? 30 : -30, y: 0 };
  }
  // A collection sits under the Collections tab.
  const tab = inTo ? "/collections" : to;
  const link = [...document.querySelectorAll<HTMLAnchorElement>(".main nav a")].find((a) => a.getAttribute("href") === `#${tab}`);
  const nav = link?.closest("nav");
  const now = nav?.querySelector('a[aria-current="page"]');
  if (!link || !nav || !now || now === link) return { x: 0, y: 0 };
  const links = [...nav.querySelectorAll("a")];
  const way = Math.sign(links.indexOf(link) - links.indexOf(now as HTMLAnchorElement));
  return getComputedStyle(nav).flexDirection === "column" ? { x: 0, y: 22 * way } : { x: 30 * way, y: 0 };
}
