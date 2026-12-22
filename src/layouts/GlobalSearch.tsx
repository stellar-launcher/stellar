import { attempt } from "@/utils/attempt";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Accessibility, Bell, ChartColumn, Clock, Download, Heart, House, Library, LifeBuoy, Palette, Flag, GtaSix, Play, RefreshCw, Search, Settings, ShieldCheck, ShoppingBag, Tag, Users, Wrench, X, ChevronUp, ChevronDown, Update } from "@/components/icons";
import type { AppIcon } from "@/components/icons";
import { CachedImage } from "@/components/game/CachedImage";
import { useLaunch, useVisibleGames } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { useSetting } from "@/stores/settings";
import { api, isDesktop } from "@/services/api";
import { isBackgroundApp, searchGames } from "@/utils/library";
import { platformName } from "@/utils/platforms";
import type { Game } from "@/types";

type Icon = AppIcon;

/** Places you can jump to by name. Keywords catch the words people actually type. */
const PLACES: {
  label: string;
  path: string;
  icon: Icon;
  keywords: string;
  group: "Pages" | "Settings";
}[] = [
  {
    label: "Home",
    path: "/home",
    icon: House,
    keywords: "start overview",
    group: "Pages",
  },
  {
    label: "Store",
    path: "/store",
    icon: ShoppingBag,
    keywords: "shop deals buy sale",
    group: "Pages",
  },
  {
    label: "Wishlist",
    path: "/wishlist",
    icon: Heart,
    keywords: "wanted price",
    group: "Pages",
  },
  {
    label: "GTA VI",
    path: "/gta6",
    icon: GtaSix,
    keywords: "gta grand theft auto vi 6",
    group: "Pages",
  },
  {
    label: "Mission guide",
    path: "/gta6/saves/guide",
    icon: Flag,
    keywords: "gta story walkthrough missions help stuck progress chapter",
    group: "Pages",
  },
  {
    label: "GTA VI setting profiles",
    path: "/gta6/settings",
    icon: GtaSix,
    keywords: "gta share code friend profile preset build settings",
    group: "Pages",
  },
  {
    label: "Library",
    path: "/library",
    icon: Library,
    keywords: "games all collection",
    group: "Pages",
  },
  {
    label: "Stats",
    path: "/analytics",
    icon: ChartColumn,
    keywords: "analytics playtime statistics hours",
    group: "Pages",
  },
  {
    label: "Downloads",
    path: "/downloads",
    icon: Download,
    keywords: "installs queue disk storage",
    group: "Pages",
  },
  {
    label: "Friends",
    path: "/friends",
    icon: Users,
    keywords: "social people",
    group: "Pages",
  },
  {
    label: "Support",
    path: "/support",
    icon: LifeBuoy,
    keywords: "help faq logs problem",
    group: "Pages",
  },
  {
    label: "General",
    path: "/settings/general",
    icon: Settings,
    keywords: "startup tray start page",
    group: "Settings",
  },
  {
    label: "Appearance",
    path: "/settings/appearance",
    icon: Palette,
    keywords: "theme look colour cinematic sidebar",
    group: "Settings",
  },
  {
    label: "Library settings",
    path: "/settings/library",
    icon: Library,
    keywords: "platforms launchers scan folders",
    group: "Settings",
  },
  {
    label: "Notifications",
    path: "/settings/notifications",
    icon: Bell,
    keywords: "alerts price drops",
    group: "Settings",
  },
  {
    label: "Accessibility",
    path: "/settings/accessibility",
    icon: Accessibility,
    keywords: "motion contrast text size",
    group: "Settings",
  },
  {
    label: "Privacy",
    path: "/settings/privacy",
    icon: ShieldCheck,
    keywords: "data tracking network",
    group: "Settings",
  },
  {
    label: "Updates",
    path: "/settings/updates",
    icon: Update,
    keywords: "version upgrade",
    group: "Settings",
  },
  {
    label: "Advanced",
    path: "/settings/advanced",
    icon: Wrench,
    keywords: "reset cache developer",
    group: "Settings",
  },
];

const QUICK = [
  "/store",
  "/library",
  "/analytics",
  "/downloads",
  "/settings/general",
];
const RECENT_KEY = "stellar.search.recent";

const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]").slice(0, 5);
  } catch {
    return [];
  }
};

/** Shows the part of a title that matched in full strength, the rest a step quieter. */
function Highlight({ text, q }: { text: string; q: string }) {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return <>{text}</>;
  const lower = text.toLowerCase();
  const hit = new Array(text.length).fill(false);
  for (const t of terms) {
    let i = lower.indexOf(t);
    while (i !== -1) {
      for (let k = i; k < i + t.length; k++) hit[k] = true;
      i = lower.indexOf(t, i + t.length);
    }
  }
  const out: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || hit[i] !== hit[start]) {
      const part = text.slice(start, i);
      out.push(
        hit[start] ? (
          <mark key={start}>{part}</mark>
        ) : (
          <span key={start}>{part}</span>
        ),
      );
      start = i;
    }
  }
  return <>{out}</>;
}

/** Waits until typing pauses, so the store is asked once per word, not once per key. */
function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

type Item = { key: string; run: () => void };

/** Title bar search: recents first, then games, pages, settings, actions and deals; Ctrl K opens it on every page. */
export function GlobalSearch({ pill = true }: { pill?: boolean }) {
  const nav = useNavigate();
  const launch = useLaunch();
  const { games } = useVisibleGames();
  const storeOn = useSetting("storeEnabled");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  // Stays on screen a moment after closing so the palette can fade out.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) return setShown(true);
    const t = window.setTimeout(() => {
      setShown(false);
      setQ("");
    }, 130);
    return () => window.clearTimeout(t);
  }, [open]);
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState(readRecent);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tick = useUi((s) => s.searchFocusTick);
  const asked = useRef(tick);
  useEffect(() => {
    if (tick === asked.current) return;
    asked.current = tick;
    setOpen(true);
  }, [tick]);
  // The keyboard comes back to where it was once it closes.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => input.current?.focus());
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  const query = q.trim();
  const dq = useDebounced(query, 280);

  const store = useQuery({
    queryKey: ["global-search-store", dq],
    queryFn: () => api.storeSearch(dq),
    enabled: isDesktop && storeOn && open && dq.length >= 3,
    staleTime: 5 * 60_000,
  });

  const recentGames = useMemo(
    () =>
      [...games]
        .filter((g) => g.installed && !isBackgroundApp(g) && g.lastPlayedAt)
        .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
        .slice(0, 6),
    [games],
  );
  const gameHits = useMemo(
    () => (query ? searchGames(games, query).slice(0, 6) : []),
    [games, query],
  );
  const placeHits = useMemo(() => {
    if (!query) return PLACES.filter((p) => QUICK.includes(p.path));
    const terms = query.toLowerCase().split(/\s+/);
    return PLACES.filter((p) =>
      terms.every((t) => `${p.label} ${p.keywords}`.toLowerCase().includes(t)),
    ).slice(0, 5);
  }, [query]);
  const showRescan =
    isDesktop &&
    query.length >= 2 &&
    "rescan refresh scan find games".includes(query.toLowerCase());
  const storeHits = query && dq === query ? (store.data ?? []).slice(0, 3) : [];

  const remember = (text: string) => {
    if (!text) return;
    const next = [
      text,
      ...recent.filter((r) => r.toLowerCase() !== text.toLowerCase()),
    ].slice(0, 5);
    setRecent(next);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  };
  const close = () => setOpen(false);
  const go = (path: string) => {
    remember(query);
    close();
    nav(path);
  };
  const play = (g: Game) => {
    remember(query);
    close();
    launch(g);
  };

  // Every selectable row, in the order the arrow keys walk through them.
  const items: Item[] = [];
  const add = (key: string, run: () => void) => items.push({ key, run }) - 1;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % Math.max(items.length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + items.length) % Math.max(items.length, 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      items[active]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (q) setQ("");
      else close();
    } else if (e.key === "Tab") e.preventDefault();
  };

  useEffect(() => setActive(0), [query, open]);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-i="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);


  // One highlight that glides to the selected row instead of each row lighting up on its own.
  const [hl, setHl] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    const next = el && el.classList.contains("gs-row") ? { top: el.offsetTop, height: el.offsetHeight } : null;
    // Only when it actually moved: setting a fresh object every render would render forever.
    setHl((cur) => (cur?.top === next?.top && cur?.height === next?.height ? cur : next));
  });

  const row = (i: number) => ({
    "data-i": i,
    id: `gs-${i}`,
    role: "option" as const,
    "aria-selected": i === active,
    onMouseMove: () => i !== active && setActive(i),
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
  });

  let body: ReactNode;
  if (!query) {
    body = (
      <>
        {recentGames.length > 0 && (
          <section className="gs__group">
            <h3 className="gs__label">Jump back in</h3>
            <div className="gs__shelf">
              {recentGames.map((g) => {
                const i = add(`r-${g.id}`, () => go(`/game/${g.id}`));
                return (
                  <div
                    key={g.id}
                    className="gs-card"
                    {...row(i)}
                    onClick={() => go(`/game/${g.id}`)}
                  >
                    <span className="gs-card__art">
                      <CachedImage url={g.coverUrl ?? g.heroUrl} alt="" />
                      <button
                        className="gs-card__play"
                        tabIndex={-1}
                        aria-label={`Play ${g.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          play(g);
                        }}
                      >
                        <Play size={22} />
                      </button>
                    </span>
                    <span className="gs-card__title">{g.title}</span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {recent.length > 0 && (
          <section className="gs__group">
            <div className="gs__head">
              <h3 className="gs__label">Recent searches</h3>
              <button
                className="gs__clear"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setRecent([]);
                  localStorage.removeItem(RECENT_KEY);
                }}
              >
                Clear
              </button>
            </div>
            {recent.map((r) => {
              const i = add(`s-${r}`, () => setQ(r));
              return (
                <button
                  key={r}
                  className="gs-row"
                  {...row(i)}
                  onClick={() => setQ(r)}
                >
                  <span className="gs-row__icon">
                    <Clock size={17} />
                  </span>
                  <span className="gs-row__title">{r}</span>
                </button>
              );
            })}
          </section>
        )}
        <section className="gs__group">
          <h3 className="gs__label">Go to</h3>
          {placeHits.map((p) => {
            const i = add(p.path, () => go(p.path));
            return (
              <button
                key={p.path}
                className="gs-row"
                {...row(i)}
                onClick={() => go(p.path)}
              >
                <span className="gs-row__icon">
                  <p.icon size={17} />
                </span>
                <span className="gs-row__title">
                  {p.label === "General" ? "Settings" : p.label}
                </span>
              </button>
            );
          })}
        </section>
      </>
    );
  } else {
    const pages = placeHits.filter((p) => p.group === "Pages");
    const settings = placeHits.filter((p) => p.group === "Settings");
    body = (
      <>
        {gameHits.length > 0 && (
          <section className="gs__group">
            <h3 className="gs__label">Games</h3>
            {gameHits.map((g) => {
              const i = add(`g-${g.id}`, () => go(`/game/${g.id}`));
              return (
                <div
                  key={g.id}
                  className="gs-row gs-row--game"
                  {...row(i)}
                  onClick={() => go(`/game/${g.id}`)}
                >
                  <span className="gs-row__thumb">
                    <CachedImage url={g.coverUrl ?? g.heroUrl} alt="" />
                  </span>
                  <span className="gs-row__text">
                    <span className="gs-row__title">
                      <Highlight text={g.title} q={query} />
                    </span>
                    <span
                      className={`gs-row__meta ${g.installed ? "is-ready" : ""}`}
                    >
                      {g.installed ? "Installed" : "Not installed"} on{" "}
                      {platformName(g.source)}
                    </span>
                  </span>
                  {g.installed && (
                    <button
                      className="gs-row__play"
                      aria-label={`Play ${g.title}`}
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        play(g);
                      }}
                    >
                      <Play size={14} /> Play
                    </button>
                  )}
                </div>
              );
            })}
          </section>
        )}
        {(pages.length > 0 || settings.length > 0 || showRescan) && (
          <section className="gs__group">
            <h3 className="gs__label">Pages and settings</h3>
            {[...pages, ...settings].map((p) => {
              const i = add(p.path, () => go(p.path));
              return (
                <button
                  key={p.path}
                  className="gs-row"
                  {...row(i)}
                  onClick={() => go(p.path)}
                >
                  <span className="gs-row__icon">
                    <p.icon size={17} />
                  </span>
                  <span className="gs-row__title">
                    <Highlight text={p.label} q={query} />
                  </span>
                  {p.group === "Settings" && (
                    <span className="gs-row__aside">Settings</span>
                  )}
                </button>
              );
            })}
            {showRescan &&
              (() => {
                const run = () => {
                  close();
                  void attempt(api.startScan(), "Scanning for games");
                };
                const i = add("rescan", run);
                return (
                  <button className="gs-row" {...row(i)} onClick={run}>
                    <span className="gs-row__icon">
                      <RefreshCw size={17} />
                    </span>
                    <span className="gs-row__title">Rescan my launchers</span>
                    <span className="gs-row__aside">Action</span>
                  </button>
                );
              })()}
          </section>
        )}
        {gameHits.length === 0 &&
          placeHits.length === 0 &&
          !showRescan &&
          storeHits.length === 0 && (
            <p className="gs__empty">
              Nothing in your library matches “{query}”
            </p>
          )}
        <section className="gs__group">
          {(() => {
            const path = `/library?q=${encodeURIComponent(query)}`;
            const i = add("all", () => go(path));
            return (
              <button
                className="gs-row gs-row--all"
                {...row(i)}
                onClick={() => go(path)}
              >
                <span className="gs-row__icon">
                  <Search size={17} />
                </span>
                <span className="gs-row__title">
                  Search the whole library for “{query}”
                </span>
              </button>
            );
          })()}
        </section>
        {/* The store answers late, so its results go last and nothing above them moves. */}
        {storeHits.length > 0 && (
          <section className="gs__group">
            <h3 className="gs__label">In the store</h3>
            {storeHits.map((s) => {
              const path = `/store/game/${s.gameID}`;
              const i = add(`st-${s.gameID}`, () => go(path));
              return (
                <button
                  key={s.gameID}
                  className="gs-row gs-row--game"
                  {...row(i)}
                  onClick={() => go(path)}
                >
                  <span className="gs-row__thumb gs-row__thumb--wide">
                    <CachedImage url={s.thumb} alt="" />
                  </span>
                  <span className="gs-row__text">
                    <span className="gs-row__title">
                      <Highlight text={s.external} q={query} />
                    </span>
                    <span className="gs-row__meta">From ${s.cheapest}</span>
                  </span>
                  <span className="gs-row__aside">
                    <Tag size={14} /> Deal
                  </span>
                </button>
              );
            })}
          </section>
        )}
        {store.isFetching && storeHits.length === 0 && (
          <p className="gs__pending">
            <span className="spinner" aria-hidden="true" /> Checking the store
          </p>
        )}
      </>
    );
  }

  return (
    <>
      {pill && <button
        type="button"
        className="titlebar__search gs-pill"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Search games, pages and settings"
      >
        <Search size={15} aria-hidden="true" />
        <span className="gs-pill__text">Search</span>
        <kbd className="titlebar__kbd" aria-hidden="true">Ctrl K</kbd>
      </button>}
      {shown &&
        createPortal(
          <div
            className={`gsp-scrim ${open ? "" : "is-closing"}`}
            onPointerDown={(e) => e.target === e.currentTarget && close()}
          >
            <div ref={root} className="gsp" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onKey} onMouseDown={(e) => e.target !== input.current && e.preventDefault()}>
              <div className="gsp__bar">
                <Search size={20} aria-hidden="true" />
                <input
                  ref={input}
                  className="gsp__input"
                  type="search"
                  placeholder="Search games, pages and settings"
                  aria-label="Search"
                  role="combobox"
                  aria-expanded
                  aria-controls="gs-panel"
                  aria-activedescendant={items.length ? `gs-${active}` : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
                {q ? (
                  <button className="gsp__x" aria-label="Clear search" onMouseDown={(e) => e.preventDefault()} onClick={() => setQ("")}>
                    <X size={15} />
                  </button>
                ) : (
                  <kbd className="gsp__esc" aria-hidden="true">Esc</kbd>
                )}
              </div>
              <div className="gsp__scroll" ref={list} id="gs-panel" role="listbox" aria-label="Search results">
                <span className="gsp__hl" aria-hidden="true" data-on={hl ? "" : undefined} style={hl ? { translate: `0 ${hl.top}px`, height: hl.height } : undefined} />
                <div className="gsp__body" key={query ? "q" : "idle"}>
                  {body}
                </div>
              </div>
              <footer className="gsp__foot" aria-hidden="true">
                <span><kbd><ChevronUp size={13} /></kbd><kbd><ChevronDown size={13} /></kbd> Move</span>
                <span><kbd>Enter</kbd> Open</span>
                <span><kbd>Esc</kbd> Close</span>
              </footer>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
