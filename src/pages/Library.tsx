import { PageTabs } from "@/components/ui/PageTabs";
import { collectionGames, isBackgroundApp } from "@/utils/library";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams, useNavigationType } from "react-router-dom";
import { withTransition } from "@/utils/viewTransition";
import { collectionIdOf } from "@/app/nav";
import { LayoutGrid, Grid3x3, List, SlidersHorizontal, RefreshCw, Plus, Search, Gamepad2, Merge, Eye, MoreHorizontal, HardDrive, Heart, History, Layers, Sparkles } from "@/components/icons";
import { useCollections, useRunning, useUpdateGame, useVisibleGames } from "@/hooks/useData";
import { DEFAULT_FILTERS, libraryViewOf, useSettings, type LibraryFilters, type LibraryView, type SortKey } from "@/stores/settings";
import { allGenres, filterGames, searchGames, sortGames } from "@/utils/library";
import { GameGrid, previewCoverSize } from "@/components/game/GameGrid";
import { COVER_MAX, COVER_MIN } from "@/stores/settings";
import { GameList } from "@/components/game/GameList";
import { EmptyState, Segmented, IconButton, Slider } from "@/components/ui/Controls";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { FilterDialog } from "@/components/library/FilterDialog";
import { AddGameDialog } from "@/components/library/AddGameDialog";
import { DuplicatesDialog, useDuplicates } from "@/components/library/DuplicatesDialog";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import { CollectionDialog, CollectionsTab, CollectionView } from "./Collections";
import type { Game } from "@/types";
import { SkelCovers, SkelRows } from "@/components/ui/Skeleton";

type Tab = "all" | "installed" | "favorites" | "recent" | "collections" | "hidden";

/** The Library's tabs, each with its own address; they are one page (a collection opens at /collections/12). */
const TABS: { id: Tab; to: string; label: string }[] = [
  { id: "all", to: "/library", label: "All games" },
  { id: "installed", to: "/installed", label: "Installed" },
  { id: "favorites", to: "/favorites", label: "Favourites" },
  { id: "recent", to: "/recent", label: "Recently played" },
  { id: "collections", to: "/collections", label: "Collections" },
  { id: "hidden", to: "/hidden", label: "Hidden" },
];
const tabOf = (path: string): Tab => TABS.find((t) => path === t.to || path.startsWith(t.to + "/"))?.id ?? "all";
const NAMES: Record<Tab, string> = { all: "games", installed: "installed games", favorites: "favourites", recent: "recently played", collections: "collections", hidden: "hidden games" };

const VIEWS: { value: LibraryView; label: string; icon: ReactNode; iconOnly: true }[] = [
  { value: "covers", label: "Covers", icon: <Grid3x3 size={16} />, iconOnly: true },
  { value: "grid", label: "Covers with names", icon: <LayoutGrid size={16} />, iconOnly: true },
  { value: "list", label: "List", icon: <List size={16} />, iconOnly: true },
];

/** The last search, for coming back to it from a game's page. */
let lastSearch = "";

export function LibraryPage() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const tab = tabOf(pathname);
  const collId = tab === "collections" ? collectionIdOf(pathname) : null;
  const [params, setParams] = useSearchParams();
  const s = useSettings((st) => st.s);
  const set = useSettings((st) => st.set);
  const { games, all, isLoading } = useVisibleGames();
  const collQ = useCollections();
  const collections = useMemo(() => collQ.data ?? [], [collQ.data]);
  const coll = collId ? collections.find((c) => String(c.id) === collId) : undefined;
  const running = new Set(useRunning().data ?? []);
  const scan = useUi((st) => st.scan);
  const toast = useUi((st) => st.toast);
  const update = useUpdateGame();
  const duplicates = useDuplicates().data ?? [];
  // Search carries across tabs, but a collection opens unsearched or the words would hide its games.
  const back = useNavigationType() === "POP";
  const [q, setQ] = useState(() => params.get("q") ?? (back ? lastSearch : ""));
  lastSearch = q;
  const [qColl, setQColl] = useState(collId);
  if (qColl !== collId) {
    setQColl(collId);
    setQ("");
  }
  const [filterOpen, setFilterOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(() => params.get("duplicates") === "1");
  const [editing, setEditing] = useState<"new" | "newSmart" | null>(null);
  const view = libraryViewOf(s.libraryView);

  // A search or new collection asked for in the address is taken in once, then the address is plain.
  useEffect(() => {
    const ask = params.get("q");
    const fresh = params.get("new");
    if (ask === null && !fresh && !params.get("duplicates")) return;
    if (ask !== null) setQ(ask);
    if (fresh) setEditing(fresh === "smart" ? "newSmart" : "new");
    setParams({}, { replace: true });
  }, [params, setParams]);

  const cutoff = useMemo(() => Date.now() - 30 * 86_400_000, []);
  const lists = useMemo(
    () => ({
      all: games,
      installed: games.filter((g) => g.installed),
      favorites: games.filter((g) => g.favorite),
      recent: games.filter((g) => g.lastPlayedAt && g.lastPlayedAt >= cutoff && !isBackgroundApp(g)),
      collections: [] as Game[],
      hidden: all.filter((g) => g.hidden),
    }),
    // The player's own marks decide what counts as an app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [games, all, cutoff, s.appMarks],
  );
  const inColl = useMemo(() => (coll ? collectionGames(coll, games) : []), [coll, games]);
  const base = coll ? inColl : lists[tab];

  const filters: LibraryFilters = tab === "installed" ? { ...s.libraryFilters, status: "all" } : s.libraryFilters;
  const sort: SortKey = tab === "recent" ? "recent" : s.librarySort;
  // A collection you arranged keeps your order; everything else follows the chosen sort.
  const keepOrder = !!coll && !coll.isSmart;
  const results = useMemo(() => {
    const found = filterGames(searchGames(base, q, collections), filters);
    return keepOrder ? found : sortGames(found, sort, s.showImportedPlaytime);
  }, [base, q, collections, filters, sort, keepOrder, s.showImportedPlaytime]);
  const genres = useMemo(() => allGenres(games), [games]);
  const activeFilterCount =
    (filters.status !== "all" ? 1 : 0) + filters.platforms.length + filters.genres.length + (filters.favoritesOnly ? 1 : 0) + (filters.played !== "any" ? 1 : 0);

  /** Changing view morphs each cover to its new place and size (motion.css). */
  const changeView = (v: LibraryView) => {
    if (v === view) return;
    // Scrolled down, covers would glide over the title bar on their way: change in place.
    const scrolled = (document.getElementById("main")?.scrollTop ?? 0) > 8;
    if (results.length > 240 || scrolled) return set("libraryView", v);
    withTransition("library", () => set("libraryView", v));
  };

  const rescan = () =>
    api.startScan().then(
      () => toast({ title: "Scanning for games" }),
      (e) => toast({ title: (e as Error).message, tone: "warn" }),
    );

  const hasAnyGames = all.length > 0;
  const counts = { ...Object.fromEntries(TABS.map((t) => [t.id, lists[t.id].length])), collections: collections.length } as Record<Tab, number>;
  const isCollList = tab === "collections" && !collId;
  const clearAll = () => {
    setQ("");
    set("libraryFilters", DEFAULT_FILTERS);
  };

  /** The games, in the chosen view. */
  const shelf = (list: Game[], morph = true) => {
    const action = tab === "hidden" ? { label: "Unhide", icon: <Eye size={14} />, run: (g: Game) => update.mutate({ id: g.id, patch: { hidden: false } }) } : undefined;
    if (view === "list") return <GameList games={list} running={running} morph={morph} action={action} />;
    return <GameGrid games={list} running={running} names={view === "grid"} morph={morph} action={action} />;
  };

  let body: ReactNode;
  if (!isDesktop) {
    body = (
      <EmptyState icon={<Gamepad2 size={28} />} title="Desktop runtime required">
        Finding games only works in the Stellar desktop app
      </EmptyState>
    );
  } else if (isCollList) {
    body = <CollectionsTab q={q} onNew={() => setEditing("new")} />;
  } else if (collId && !coll) {
    body = collQ.isLoading ? (
      <SkelCovers min={Math.round(s.coverSize * 0.85)} label="Loading the collection" />
    ) : (
      <EmptyState icon={<Layers size={28} />} title="This collection is gone" action={<button className="btn" onClick={() => navigate("/collections", { replace: true })}>All collections</button>} />
    );
  } else if (coll) {
    body = <CollectionView key={coll.id} collection={coll} shown={results} all={inColl} body={shelf(results)} />;
  } else if (isLoading) {
    body = view === "list" ? <SkelRows count={10} thumb="cover" label="Loading your library" /> : <SkelCovers min={Math.round(s.coverSize * (view === "grid" ? 0.95 : 1.15))} label="Loading your library" />;
  } else if (!hasAnyGames) {
    body = (
      <EmptyState
        icon={<Gamepad2 size={32} />}
        title={scan?.running ? "Looking for games" : "No games found yet"}
        action={
          <div className="toolbar">
            <button className="btn btn--primary" onClick={rescan} disabled={scan?.running}>Scan this PC</button>
            <button className="btn" onClick={() => setAddOpen(true)}>Add a game</button>
          </div>
        }
      >
        Stellar checks all your launchers or you can add a game by hand
      </EmptyState>
    );
  } else if (results.length === 0) {
    const nothingHere = !q && activeFilterCount === 0;
    const empty: Record<Tab, [ReactNode, string, string]> = {
      all: [<Search size={28} />, "No games", ""],
      installed: [<HardDrive size={28} />, "Nothing installed", "Games you install show up here"],
      favorites: [<Heart size={28} />, "No favourites yet", "Press the heart on a game to keep it here"],
      recent: [<History size={28} />, "Nothing played lately", "Games you played in the last 30 days show up here"],
      collections: [<Layers size={28} />, "", ""],
      hidden: [<Eye size={28} />, "No hidden games", "Hide a game from its page to keep your library tidy"],
    };
    const [icon, title, text] = nothingHere ? empty[tab] : [<Search size={28} />, "No games match", "Try another search or fewer filters"];
    body = (
      <EmptyState icon={icon} title={title} action={!nothingHere && <button className="btn" onClick={clearAll}>Clear search and filters</button>}>
        {text}
      </EmptyState>
    );
  } else {
    body = shelf(results);
  }

  const more: MenuEntry[] = [
    { label: scan?.running ? "Scanning for games" : "Scan for games", icon: <RefreshCw size={14} />, onSelect: rescan, disabled: !isDesktop || !!scan?.running },
    { label: "Add a game", icon: <Plus size={14} />, onSelect: () => setAddOpen(true), disabled: !isDesktop },
    "separator",
    { label: "New collection", icon: <Layers size={14} />, onSelect: () => setEditing("new"), disabled: !isDesktop },
    { label: "New smart collection", icon: <Sparkles size={14} />, onSelect: () => setEditing("newSmart"), disabled: !isDesktop },
    "separator",
    { label: "Review duplicates", icon: <Merge size={14} />, onSelect: () => setDupOpen(true) },
  ];

  return (
    <div className="page lib">
      <div className="lib-header">
        <h1 className="page-title">
          Library
          {games.length > 0 && <span className="title-count">{games.length}</span>}
        </h1>
        {scan?.running && (
          <span className="lib-header__scan" role="status">
            <RefreshCw size={14} className="spin-slow" aria-hidden="true" /> Scanning
          </span>
        )}
      </div>

      <PageTabs tabs={TABS.map((t) => ({ to: t.to, label: t.label, end: t.id !== "collections", count: counts[t.id] }))} label="Library sections" />

      {/* One toolbar for every tab, so it stays put when the tab changes. */}
      <div className="lib-toolbar">
        <div className="search lib-toolbar__search">
          <Search size={16} aria-hidden="true" />
          <input
            className="input"
            type="search"
            aria-label={coll ? `Search ${coll.name}` : `Search ${NAMES[tab]}`}
            placeholder={isCollList ? "Search collections" : coll ? "Search this collection" : "Search your library"}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {!isCollList && (
          <button className="btn lib-toolbar__filter" onClick={() => setFilterOpen(true)} aria-label={`Filter and sort${activeFilterCount ? `, ${activeFilterCount} filters on` : ""}`}>
            <SlidersHorizontal size={16} /> Filter and sort
            {activeFilterCount > 0 && <span className="lib-toolbar__badge" aria-hidden="true">{activeFilterCount}</span>}
          </button>
        )}
        {!isCollList && activeFilterCount > 0 && (
          <button className="btn btn--ghost lib-toolbar__clear" onClick={() => set("libraryFilters", DEFAULT_FILTERS)}>
            Clear filters
          </button>
        )}
        <div className="lib-toolbar__end">
          {isCollList ? (
            <button className="btn btn--primary" onClick={() => setEditing("new")} disabled={!isDesktop}>
              <Plus size={15} /> New collection
            </button>
          ) : (
            <>
              {view !== "list" && (
                <div className="lib-size">
                  <Slider
                    min={COVER_MIN}
                    max={COVER_MAX}
                    step={1}
                    value={s.coverSize}
                    label="Cover size"
                    format={(v) => `${v}px`}
                    commitOnRelease
                    onDrag={(v) => previewCoverSize(v)}
                    onChange={(v) => {
                      set("coverSize", v);
                      previewCoverSize(null);
                    }}
                  />
                </div>
              )}
              <Segmented<LibraryView> label="Library view" value={view} onChange={changeView} options={VIEWS} />
            </>
          )}
          <Menu
            label="More library actions"
            items={more}
            trigger={(p) => (
              <IconButton label="More library actions" {...p}>
                <MoreHorizontal size={18} />
              </IconButton>
            )}
          />
        </div>
      </div>

      {/* What changes from tab to tab slides in from the side it sits on (motion.css). */}
      <div className="vt-body lib-body" key={collId ? `collection-${collId}` : tab}>
        {tab === "all" && duplicates.length > 0 && !q && (
          <div className="lib-note">
            <Merge size={16} aria-hidden="true" />
            <span>
              {duplicates.length} {duplicates.length === 1 ? "game is" : "games are"} on more than one platform
            </span>
            <button className="btn btn--sm btn--ghost" onClick={() => setDupOpen(true)}>Review</button>
          </div>
        )}
        {body}
      </div>

      <FilterDialog
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        sort={sort}
        filters={filters}
        genres={genres}
        lockStatus={tab === "installed"}
        onApply={(so, fi) => {
          // A tab's own order and filter stay with the tab instead of becoming the choice everywhere.
          if (so !== sort) set("librarySort", so);
          set("libraryFilters", tab === "installed" ? { ...fi, status: s.libraryFilters.status } : fi);
        }}
        views={s.savedViews}
        onDeleteView={(id) => set("savedViews", s.savedViews.filter((x) => x.id !== id))}
        onSaveView={(name, so, fi) => {
          set("savedViews", [...s.savedViews, { id: crypto.randomUUID(), name, sort: so, filters: fi }]);
          toast({ title: `Saved the view ${name}`, tone: "ok" });
        }}
      />
      <AddGameDialog open={addOpen} onClose={() => setAddOpen(false)} />
      <DuplicatesDialog open={dupOpen} onClose={() => setDupOpen(false)} />
      <CollectionDialog open={!!editing} collection={null} smart={editing === "newSmart"} onClose={() => setEditing(null)} />
    </div>
  );
}
