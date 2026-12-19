import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { HashRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { move, planMove, stillMove, tabStep } from "@/app/nav";
import { canTransition, glideToTop, slideIn, stopGlide, withTransition } from "@/utils/viewTransition";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSettings } from "@/stores/settings";
import { AppShell } from "@/layouts/AppShell";
import { railHole } from "@/layouts/CinematicRail";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { isDesktop } from "@/services/api";
import { HomePage } from "@/pages/Home";
import { LibraryPage } from "@/pages/Library";
import { GameDetailPage } from "@/pages/GameDetail";

const StorePage = lazy(() => import("@/pages/Store").then((m) => ({ default: m.StorePage })));
const StoreAppPage = lazy(() => import("@/pages/StoreDiscover").then((m) => ({ default: m.StoreAppPage })));
const StoreGamePage = lazy(() => import("@/pages/Store").then((m) => ({ default: m.StoreGamePage })));
const WishlistPage = lazy(() => import("@/pages/Wishlist").then((m) => ({ default: m.WishlistPage })));
const AnalyticsPage = lazy(() => import("@/pages/Analytics").then((m) => ({ default: m.AnalyticsPage })));
const DownloadsPage = lazy(() => import("@/pages/Downloads").then((m) => ({ default: m.DownloadsPage })));
const WorldsPage = lazy(() => import("@/pages/Worlds").then((m) => ({ default: m.WorldsPage })));
const GtaHubPage = lazy(() => import("@/pages/GtaHub").then((m) => ({ default: m.GtaHubPage })));
const FriendsPage = lazy(() => import("@/pages/Friends").then((m) => ({ default: m.FriendsPage })));
const ActivityPage = lazy(() => import("@/pages/Activity").then((m) => ({ default: m.ActivityPage })));
const SettingsPage = lazy(() => import("@/pages/Settings").then((m) => ({ default: m.SettingsPage })));
const LegalPage = lazy(() => import("@/pages/Legal").then((m) => ({ default: m.LegalPage })));
const SupportPage = lazy(() => import("@/pages/Support").then((m) => ({ default: m.SupportPage })));

/** Loads every page's code while the app is idle after starting. */
function preloadPages() {
  const load = () =>
    [
      () => import("@/pages/Store"),
      () => import("@/pages/StoreDiscover"),
      () => import("@/pages/GtaHub"),
      () => import("@/pages/Analytics"),
      () => import("@/pages/Activity"),
      () => import("@/pages/Downloads"),
      () => import("@/pages/Settings"),
      () => import("@/pages/Wishlist"),
      () => import("@/pages/Support"),
      () => import("@/pages/Worlds"),
      () => import("@/pages/Friends"),
    ].forEach((f, n) => window.setTimeout(() => void f().catch(() => {}), n * 120));
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(load, { timeout: 3000 });
  else setTimeout(load, 1500);
}

const queryClient = new QueryClient({
  // Nearly everything is asked of this PC, so nothing waits for the internet to be there.
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1, networkMode: "always" }, mutations: { networkMode: "always" } },
});

function StartRedirect() {
  const start = useSettings((s) => s.s.startPage);
  return <Navigate to={start || "/home"} replace />;
}

/** The live animations of the page or tab arriving, so a new move can stop them. */
let arriving: Animation[] = [];

/** The pages: every move between them is shown as one view transition. */
function PageRoutes() {
  const loc = useLocation();
  const [shown, setShown] = useState(loc);
  const top = useRef(false);
  /** Cinematic: how far the next page rises from as it arrives, once the last one has gone. */
  const cineIn = useRef<{ from: number; at: number } | null>(null);
  /** Where the tab bar was on screen when a tab changed from scrolled down (see the glide). */
  const glideFrom = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (loc === shown) return;
    // The same page with other parameters (a filter in the address): nothing to carry out.
    if (loc.pathname === shown.pathname) return setShown(loc);
    const main = document.getElementById("main");
    const scrolled = (main?.scrollTop ?? 0) > 4;
    const plan = planMove(shown.pathname, loc.pathname, scrolled);
    move.kind = plan.kind;
    move.glide = !!plan.glide;
    stopGlide();
    move.from = main?.scrollTop ?? 0;
    move.last = shown.pathname;
    move.restore = undefined;
    move.before?.();
    const swap = () => {
      top.current = plan.top;
      setShown(loc);
    };
    // The page animates itself, or the move is hidden: nothing to carry out.
    if (plan.kind === "live" && plan.glide && main && canTransition()) {
      top.current = false;
      glideFrom.current = main.querySelector(".ghub__tabbar")?.getBoundingClientRect().top ?? null;
      setShown(loc);
      return;
    }
    if (plan.kind === "live" || stillMove.next) {
      stillMove.next = false;
      return swap();
    }
    // Cinematic: the same moves as Classic, played on the live page (a view transition froze the window).
    if (plan.kind === "page" && document.documentElement.dataset.cinematic === "on" && canTransition() && main) {
      arriving.forEach((a) => a.cancel());
      arriving = [];
      const page = main.firstElementChild as HTMLElement | null;
      if (!page) return swap();
      // The fade and the move run on their own curves; the page shrinks about the middle of the window.
      const o = `50% ${main.scrollTop + main.clientHeight / 2}px`;
      arriving = [
        page.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: "ease-out", fill: "forwards" }),
        page.animate(
          [
            { transform: "none", transformOrigin: o },
            { transform: `translateY(${scrolled ? 24 : -8}px) scale(0.99)`, transformOrigin: o },
          ],
          { duration: 110, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
        ),
      ];
      // The new page is built while the old one fades, then grows into place: no empty window between.
      cineIn.current = { from: scrolled ? -20 : 12, at: performance.now() + 90 };
      const t = window.setTimeout(swap, 80);
      return () => {
        // Another move before this one went over: it goes over at once.
        window.clearTimeout(t);
      };
    }
    // Only what leaves is a picture (motion.css); what arrives is the live page, moved in whole screen pixels.
    const step = plan.kind === "tab" ? tabStep(loc.pathname, shown.pathname) : { x: 0, y: 0 };
    const root = document.documentElement.style;
    let leaving: HTMLElement | null = null;
    withTransition(plan.kind, swap, {
      before: () => {
        arriving.forEach((a) => a.cancel());
        arriving = [];
        root.setProperty("--vt-x", `${step.x}px`);
        root.setProperty("--vt-y", `${step.y}px`);
        root.setProperty("--vt-out", scrolled ? "44px" : "-14px");
        // A tab: what's under the header leaves; the header stays. Another page: all of it leaves.
        const body = plan.kind === "tab" ? main?.querySelector<HTMLElement>(".vt-body") : null;
        leaving = body ?? main;
        if (leaving) leaving.style.viewTransitionName = body ? "vt-body" : "page";
        // Cinematic: the picture of what leaves gets a hole where the floating rail and title bar are.
        const cine = document.documentElement.dataset.cinematic === "on";
        const box = leaving?.getBoundingClientRect();
        const bar = document.querySelector(".titlebar")?.getBoundingClientRect();
        const cut = box && bar ? Math.max(0, Math.round(bar.bottom - box.top)) : 0;
        const hole = cine && box ? (railHole(box, cut) ?? `inset(${cut}px 0 0 0)`) : null;
        if (hole) root.setProperty("--vt-hole", hole);
        else root.removeProperty("--vt-hole");
      },
      applied: () => {
        // The part that stays on screen (page frame, Settings section body) isn't pictured again.
        if (leaving) leaving.style.viewTransitionName = "";
        const frame = document.getElementById("main");
        if (!frame) return;
        const fade = (el: Element, delay: number, duration: number) =>
          el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, delay, easing: "ease-out", fill: "backwards" });
        const body = plan.kind === "tab" ? frame.querySelector(".vt-body") : null;
        if (body) {
          arriving = [fade(body, 100, 180), slideIn(body, step, { duration: 420, delay: 100, prop: "offset" })].filter((a): a is Animation => !!a);
          return;
        }
        // A whole page: rising from below the frame moves, arriving from above the page moves inside it.
        const page = frame.firstElementChild;
        const from = { x: 0, y: plan.kind === "page" && scrolled ? -56 : 26 };
        const mover = from.y > 0 ? frame : page;
        if (!page || !mover) return;
        // Cinematic: the old page fades away over the new one, so the window never dips to black.
        if (document.documentElement.dataset.cinematic === "on") {
          arriving = [];
          return;
        }
        arriving = [fade(page, 120, 200), slideIn(mover, from, { duration: 420, delay: 120, prop: mover === frame ? "offset" : "translate" })].filter((a): a is Animation => !!a);
      },
      after: () => {
        for (const v of ["--vt-x", "--vt-y", "--vt-out", "--vt-hole"]) root.removeProperty(v);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc]);
  // Runs in the same step as the swap, so the new page is captured where it opens.
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const main = document.getElementById("main");
    if (top.current && main) main.scrollTop = move.restore ?? 0;
    const from = glideFrom.current;
    glideFrom.current = null;
    const bar = from != null ? main?.querySelector(".ghub__tabbar") : null;
    if (main && move.carried) {
      // The hub moved itself (its banner still showed) and put the view at the top already.
      move.carried = false;
    } else if (main && bar && from != null) {
      main.scrollTop += bar.getBoundingClientRect().top - from;
      void glideToTop(main);
    }
    // Cinematic: the new page rises into place (or settles from above) as it fades in.
    const rise = cineIn.current;
    cineIn.current = null;
    const page = main?.firstElementChild as HTMLElement | null;
    if (rise && page) {
      // The fade out held its end (the same page element can stay, as in the GTA hub): let it go.
      arriving.forEach((a) => a.cancel());
      const delay = Math.max(0, rise.at - performance.now());
      const o = `50% ${(main?.scrollTop ?? 0) + (main?.clientHeight ?? 0) / 2}px`;
      arriving = [
        page.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay, easing: "ease-out", fill: "backwards" }),
        page.animate(
          [
            { transform: `translateY(${rise.from}px) scale(0.985)`, transformOrigin: o },
            { transform: "none", transformOrigin: o },
          ],
          { duration: 280, delay, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "backwards" },
        ),
      ];
    }
    const h = main?.querySelector<HTMLElement>("h1");
    if (h) {
      h.tabIndex = -1;
      h.focus({ preventScroll: true });
    }
  }, [shown.pathname]);
  return (
    <ErrorBoundary at={shown.pathname}>
    <Routes location={shown}>
      <Route path="/" element={<StartRedirect />} />
      <Route path="/home" element={<HomePage />} />
      <Route path="/store" element={<StorePage />} />
      <Route path="/store/game/:id" element={<StoreGamePage />} />
      <Route path="/store/app/:appid" element={<StoreAppPage />} />
      <Route path="/wishlist" element={<WishlistPage />} />
      {/* One Library page for all its tabs; a collection opens inside its Collections tab. */}
      {["/library", "/installed", "/favorites", "/recent", "/hidden", "/collections", "/collections/:id"].map((path) => (
        <Route key={path} path={path} element={<LibraryPage />} />
      ))}
      <Route path="/game/:id" element={<GameDetailPage />} />
      <Route path="/analytics" element={<AnalyticsPage />} />
      <Route path="/downloads" element={<DownloadsPage />} />
      <Route path="/worlds/:kind" element={<WorldsPage />} />
      <Route path="/worlds/:kind/:id" element={<WorldsPage />} />
      <Route path="/gta6" element={<GtaHubPage />} />
      <Route path="/gta6/:tab" element={<GtaHubPage />} />
      <Route path="/gta6/:tab/:id" element={<GtaHubPage />} />
      <Route path="/friends" element={<FriendsPage />} />
      <Route path="/activity" element={<ActivityPage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/settings/:section" element={<SettingsPage />} />
      <Route path="/legal" element={<LegalPage />} />
      <Route path="/legal/:doc" element={<LegalPage />} />
      <Route path="/support" element={<SupportPage />} />
      <Route path="*" element={<StartRedirect />} />
    </Routes>
    </ErrorBoundary>
  );
}

export function App() {
  const loaded = useSettings((s) => s.loaded);
  const load = useSettings((s) => s.load);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(preloadPages, []);

  if (!loaded) return null;
  return (
    <QueryClientProvider client={queryClient}>
      {/* Navigations apply at once, not deferred, so PageRoutes captures the new page. */}
      <HashRouter useTransitions={false}>
        <AppShell>
          <Suspense fallback={<div className="page" aria-busy="true" />}>
            <PageRoutes />
          </Suspense>
        </AppShell>
      </HashRouter>
    </QueryClientProvider>
  );
}

export { isDesktop };
