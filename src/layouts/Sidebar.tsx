import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { calmMotion } from "@/utils/motion";
import { Link, NavLink, useLocation } from "react-router-dom";
import { PanelLeftClose, PanelLeftOpen, Settings, LifeBuoy, DiscordLogo, Warning } from "@/components/icons";
import { NAV, sectionOf } from "@/app/nav";
import { useSettings } from "@/stores/settings";
import { useQuery } from "@tanstack/react-query";
import { useVisibleGames } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { hasAppUpdate, useAppUpdate } from "@/stores/appUpdate";
import { CinematicRail } from "./CinematicRail";

/** Stellar's Discord server. */
export const DISCORD_INVITE = "https://discord.gg/sxTezzYXm7";

/** Below this width the full sidebar would take too much of the window: it shows icons only. */
const NARROW = "(max-width: 1180px)";
const narrowQuery = typeof window !== "undefined" ? window.matchMedia(NARROW) : null;
const subscribe = (cb: () => void) => {
  narrowQuery?.addEventListener("change", cb);
  return () => narrowQuery?.removeEventListener("change", cb);
};
function useNarrow() {
  return useSyncExternalStore(subscribe, () => !!narrowQuery?.matches, () => false);
}

export function Sidebar() {
  const s = useSettings((st) => st.s);
  const set = useSettings((st) => st.set);
  const { games, all } = useVisibleGames();
  // Cinematic mode always uses the floating icon rail, and a small window the icons alone.
  const narrow = useNarrow();
  const collapsed = s.sidebarCollapsed || s.cinematic || narrow;
  // The cinematic rail shows the name under the pointer itself, so it needs no tooltips.
  const tips = collapsed && !s.cinematic;
  const counts: Record<string, number | undefined> = {
    library: games.length || undefined,
    installed: games.filter((g) => g.installed).length || undefined,
    favorites: games.filter((g) => g.favorite).length || undefined,
    hidden: all.filter((g) => g.hidden).length || undefined,
  };
  // Who is at this PC, from Windows itself. It never leaves the app.
  const me = useQuery({ queryKey: ["local-user"], queryFn: api.localUser, enabled: isDesktop, staleTime: Infinity }).data;
  // A newer Stellar: a yellow mark beside the version, shown even when the version is turned off.
  const upd = useAppUpdate();
  const update = hasAppUpdate(upd.phase) && upd.info;
  const visible = s.navOrder.filter((id) => NAV[id] && !s.navHidden.includes(id));
  const main = visible.filter((id) => NAV[id].group === "main");
  const more = visible.filter((id) => NAV[id].group === "more");

  const discord = !s.navHidden.includes("discord");

  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  useItemMoves(navRef, [...main, ...more, discord ? "discord" : "", s.cinematic && update ? "update" : ""].join(","), s.cinematic);
  // A page with its own entry lights it; any other Library page lights Library.
  const own = visible.find((id) => pathname === NAV[id].path || pathname.startsWith(NAV[id].path + "/"));
  const current = (id: string) => (own ? own === id : id === "library" && sectionOf(pathname) === "library");
  const item = (id: string) => {
    const n = NAV[id];
    const Icon = n.icon;
    return (
      <Link
        key={id}
        to={n.path}
        aria-current={current(id) ? "page" : undefined}
        className="nav-item"
        data-tip={tips ? n.label : undefined}
        data-tip-side="right"
        aria-label={collapsed ? n.label : undefined}
        data-ctx="nav"
        data-ctx-id={id}
      >
        <Icon size={18} aria-hidden="true" />
        <span className="nav-item__label">{n.label}</span>
        {counts[id] !== undefined && <span className="nav-item__count" aria-label={`${counts[id]} games`}>{counts[id]}</span>}
      </Link>
    );
  };

  return (
    <nav ref={navRef} className="sidebar" data-collapsed={collapsed} aria-label="Main navigation" data-ctx="sidebar">
      {s.cinematic && <CinematicRail nav={navRef} />}
      {main.map(item)}
      {more.length > 0 && <div className="sidebar__group-label">More</div>}
      {more.map(item)}
      <div className="sidebar__spacer" />
      {discord && (
      <button
        type="button"
        className="nav-item sidebar__discord"
        data-tip={tips ? "Join our Discord" : undefined}
        data-tip-side="right"
        data-ctx="link"
        data-ctx-url={DISCORD_INVITE}
        aria-label={collapsed ? "Join our Discord" : undefined}
        onClick={() => void api.openExternal(DISCORD_INVITE)}
      >
        <DiscordLogo size={18} aria-hidden="true" />
        <span className="nav-item__label">Discord</span>
      </button>
      )}
      <NavLink to="/support" className="nav-item" data-tip={tips ? "Support" : undefined} data-tip-side="right" aria-label={collapsed ? "Support" : undefined}>
        <LifeBuoy size={18} aria-hidden="true" />
        <span className="nav-item__label">Support</span>
      </NavLink>
      <NavLink to="/settings" className="nav-item" data-tip={tips ? "Settings" : undefined} data-tip-side="right" aria-label={collapsed ? "Settings" : undefined}>
        <Settings size={18} aria-hidden="true" />
        <span className="nav-item__label">Settings</span>
      </NavLink>
      {/* The rail has no version line, so its yellow mark is an item of its own. */}
      {s.cinematic && update && (
        <button type="button" className="nav-item sidebar__update" data-tip={`Stellar ${update.version} is here`} data-tip-side="right" aria-label={`Update to Stellar ${update.version}`} onClick={() => upd.setOpen(true)}>
          <Warning size={18} aria-hidden="true" />
        </button>
      )}
      {!narrow && (
      <button
        className="nav-item sidebar__collapse"
        style={{ border: 0, background: "transparent", cursor: "pointer", width: "100%" }}
        onClick={() => set("sidebarCollapsed", !collapsed)}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        data-tip={tips ? "Expand sidebar" : undefined}
        data-tip-side="right"
        aria-expanded={!collapsed}
      >
        {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        <span className="nav-item__label">Collapse</span>
      </button>
      )}
      {((me && (s.sidebarProfile || s.sidebarVersion)) || update) && (
        <div className="sidebar__me">
          {me && s.sidebarProfile && (
            <div className="sidebar__user" data-tip={tips ? me.name : undefined} data-tip-side="right">
              {me.picture ? (
                <img className="sidebar__avatar" src={me.picture} alt="" draggable={false} />
              ) : (
                <span className="sidebar__avatar sidebar__avatar--letter" aria-hidden="true">
                  {me.name.trim().charAt(0).toUpperCase() || "?"}
                </span>
              )}
              <span className="nav-item__label sidebar__name">{me.name}</span>
            </div>
          )}
          {update ? (
            <button
              type="button"
              className="sidebar__version sidebar__version--update"
              onClick={() => upd.setOpen(true)}
              data-tip={`Stellar ${update.version} is available`}
              aria-label={`Update to Stellar ${update.version}`}
            >
              <Warning size={14} aria-hidden="true" />
              <span className="sidebar__version-text">Stellar {update.currentVersion}</span>
            </button>
          ) : (
            me && s.sidebarVersion && <span className="sidebar__version">Stellar {me.version}</span>
          )}
        </div>
      )}
    </nav>
  );
}

/** Where each item of the sidebar sits, and the sidebar's height, for animating a change. */
type Snap = { cine: boolean; h: number; items: Map<string, { el: HTMLElement; top: number; left: number; width: number; height: number }> };
const keyOf = (el: HTMLElement) => el.dataset.ctxId ?? el.getAttribute("href") ?? el.className;

function snapOf(nav: HTMLElement, cine: boolean): Snap {
  const items = new Map<string, Snap["items"] extends Map<string, infer V> ? V : never>();
  for (const el of nav.querySelectorAll<HTMLElement>(":scope > .nav-item")) {
    items.set(keyOf(el), { el, top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight });
  }
  return { cine, h: nav.offsetHeight, items };
}

/** Showing, hiding or reordering items slides the sidebar to its new layout. */
function useItemMoves(navRef: React.RefObject<HTMLElement | null>, order: string, cinematic: boolean) {
  const snap = useRef<Snap | null>(null);
  // A resized window moves the items too: what they're compared with stays where they are now.
  useLayoutEffect(() => {
    const fresh = () => {
      if (navRef.current) snap.current = snapOf(navRef.current, cinematic);
    };
    window.addEventListener("resize", fresh);
    return () => window.removeEventListener("resize", fresh);
  }, [navRef, cinematic]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const before = snap.current;
    const now = snapOf(nav, cinematic);
    snap.current = now;
    const calm = calmMotion();
    // Switching look lays the whole sidebar out anew (the look's own change animates that).
    if (!before || calm || before.cine !== cinematic) return;
    const opts: KeyframeAnimationOptions = { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };
    if (cinematic && Math.abs(before.h - now.h) >= 1) nav.animate([{ height: `${before.h}px` }, { height: `${now.h}px` }], opts);
    for (const [k, it] of now.items) {
      const was = before.items.get(k);
      if (!was) it.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 120, easing: "ease-out", fill: "backwards" });
      else if (Math.abs(was.top - it.top) >= 1) it.el.animate([{ transform: `translateY(${was.top - it.top}px)` }, { transform: "none" }], opts);
    }
    // A hidden item fades out where it stood: its last picture, laid over the sidebar for a moment.
    for (const [k, was] of before.items) {
      if (now.items.has(k)) continue;
      const ghost = was.el.cloneNode(true) as HTMLElement;
      ghost.setAttribute("aria-hidden", "true");
      ghost.removeAttribute("href");
      Object.assign(ghost.style, { position: "absolute", top: `${was.top}px`, left: `${was.left}px`, width: `${was.width}px`, height: `${was.height}px`, margin: "0", pointerEvents: "none" });
      nav.appendChild(ghost);
      const out = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" });
      const gone = () => ghost.remove();
      out.finished.then(gone, gone);
    }
  }, [order, cinematic]);
}
