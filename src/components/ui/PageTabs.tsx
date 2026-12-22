import { useLayoutEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router-dom";

/** Where each tab bar's underline last sat, so it glides even when switching tabs swaps the page. */
const lastSpot = new Map<string, { x: number; w: number }>();

/** One underline for the whole tab bar that glides to the chosen tab instead of jumping. */
export function useTabIndicator(group: string) {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const set = (x: number, w: number) => {
      nav.style.setProperty("--ti-x", `${x}px`);
      nav.style.setProperty("--ti-w", `${w}px`);
    };
    const measure = () => {
      const a = nav.querySelector<HTMLElement>('[aria-current="page"]');
      return a ? { x: a.offsetLeft + 14, w: Math.max(0, a.offsetWidth - 28) } : null;
    };
    // Start where it was (or right on the tab the first time), without animating...
    const from = lastSpot.get(group) ?? measure();
    nav.dataset.tiInstant = "";
    if (from) set(from.x, from.w);
    void nav.offsetWidth;
    delete nav.dataset.tiInstant;
    // ...then glide to the tab that's chosen now.
    const to = measure();
    if (to) {
      set(to.x, to.w);
      lastSpot.set(group, to);
    } else nav.style.setProperty("--ti-w", "0px");
    // An observer's first report isn't a size change, and acting on it would cut the glide short.
    const seen = new WeakSet<Element>();
    const ro = new ResizeObserver((list) => {
      const changed = list.filter((e) => seen.has(e.target)).length;
      list.forEach((e) => seen.add(e.target));
      if (!changed) return;
      const m = measure();
      if (!m) return;
      nav.dataset.tiInstant = "";
      set(m.x, m.w);
      lastSpot.set(group, m);
      void nav.offsetWidth;
      delete nav.dataset.tiInstant;
    });
    ro.observe(nav);
    // A count that arrives later makes its tab wider, which the bar itself doesn't notice.
    nav.querySelectorAll("a").forEach((a) => ro.observe(a));
    return () => ro.disconnect();
  }, [pathname, group]);
  return ref;
}

/** Tabs joining related pages into one section; each tab is its own route, so links and back/forward keep working. */
export function PageTabs({ tabs, label }: { tabs: { to: string; label: string; end?: boolean; count?: number }[]; label: string }) {
  const ref = useTabIndicator(label);
  return (
    <nav className="page-tabs" aria-label={label} ref={ref}>
      {tabs.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end} className="page-tabs__tab">
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className="page-tabs__count">{t.count}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export const STATS_TABS = [
  { to: "/analytics", label: "Overview", end: true },
  { to: "/activity", label: "Activity" },
];
