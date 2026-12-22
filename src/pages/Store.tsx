import { useMemo, useState } from "react";
import { useNavigate, useNavigationType, useParams, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, ExternalLink, Bookmark, BookmarkCheck, ShoppingBag, Info, Library } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { qk, useVisibleGames } from "@/hooks/useData";
import { EmptyState } from "@/components/ui/Controls";
import { DiscoverTab } from "./StoreDiscover";
import { CachedImage } from "@/components/game/CachedImage";
import type { StoreDeal } from "@/types";
import { SkelCovers, SkelDetail } from "@/components/ui/Skeleton";

const SECTIONS: { id: string; title: string; params: Record<string, string> }[] = [
  { id: "featured", title: "Featured deals", params: { sortBy: "Deal Rating", AAA: "1", pageSize: "12" } },
  { id: "rated", title: "Highly rated", params: { sortBy: "Metacritic", metacritic: "80", pageSize: "12" } },
  { id: "recent", title: "Just discounted", params: { sortBy: "Recent", pageSize: "12" } },
  { id: "free", title: "Free right now", params: { upperPrice: "0", pageSize: "12" } },
  { id: "budget", title: "Under $10", params: { upperPrice: "10", sortBy: "Reviews", pageSize: "12" } },
  { id: "new", title: "Newest releases on sale", params: { sortBy: "Release", pageSize: "12" } },
];

function useStores() {
  return useQuery({ queryKey: ["store", "stores"], queryFn: api.storeList, enabled: isDesktop, staleTime: 24 * 3600_000 });
}

export function storeArt(d: { steamAppID: string | null; thumb: string }) {
  return d.steamAppID ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${d.steamAppID}/header.jpg` : d.thumb;
}

const money = (v: string | number) => {
  const n = typeof v === "string" ? Number(v) : v;
  return n === 0 ? "Free" : `$${n.toFixed(2)}`;
};

export function DealCard({ deal }: { deal: StoreDeal }) {
  const nav = useNavigate();
  const stores = useStores().data ?? [];
  const store = stores.find((s) => s.storeID === deal.storeID)?.storeName;
  const cut = Math.round(Number(deal.savings));
  return (
    <button className="store-card" onClick={() => nav(`/store/game/${deal.gameID}`)} aria-label={`${deal.title}, ${money(deal.salePrice)}${cut ? `, ${cut}% off` : ""}${store ? ` at ${store}` : ""}`}>
      <div className="cover">
        <CachedImage url={storeArt(deal)} alt="" />
      </div>
      <span className="tile__title">{deal.title}</span>
      <span className="price">
        {cut > 0 && <span className="price__cut">-{cut}%</span>}
        {cut > 0 && <span className="price__old">{money(deal.normalPrice)}</span>}
        <span className="price__now">{money(deal.salePrice)}</span>
        {store && <span className="faint" style={{ fontSize: 12, marginLeft: "auto" }}>{store}</span>}
      </span>
    </button>
  );
}

function Section({ title, params }: { title: string; params: Record<string, string> }) {
  const q = useQuery({ queryKey: ["store", "deals", params], queryFn: () => api.storeDeals(params), enabled: isDesktop, staleTime: 10 * 60_000 });
  return (
    <section className="section" aria-labelledby={`s-${title}`}>
      <div className="section-header">
        <h2 id={`s-${title}`} className="section-title">{title}</h2>
      </div>
      {q.isError ? (
        <p className="muted">{(q.error as Error).message}</p>
      ) : !q.data ? (
        <SkelCovers count={6} min={170} wide />
      ) : q.data.length === 0 ? (
        <p className="muted">Nothing here right now</p>
      ) : (
        <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
          {dedupe(q.data).map((d) => (
            <DealCard key={d.dealID} deal={d} />
          ))}
        </div>
      )}
    </section>
  );
}

function dedupe(deals: StoreDeal[]) {
  const seen = new Set<string>();
  return deals.filter((d) => (seen.has(d.gameID) ? false : (seen.add(d.gameID), true)));
}

/** Where the Store was left, for coming back to it from a game's page. */
const kept = { storeId: null as string | null, q: "", submitted: "", tab: "discover" as "discover" | "browse" };

export function StorePage() {
  const was = useNavigationType() === "POP" ? kept : { storeId: null, q: "", submitted: "", tab: "discover" as const };
  const enabled = useSettings((s) => s.s.storeEnabled);
  const set = useSettings((s) => s.set);
  const stores = useStores().data ?? [];
  const [storeId, setStoreId] = useState<string | null>(was.storeId);
  const [q, setQ] = useState(was.q);
  const [submitted, setSubmitted] = useState(was.submitted);
  const [tab, setTab] = useState<"discover" | "browse">(was.tab);
  Object.assign(kept, { storeId, q, submitted, tab });
  const nav = useNavigate();
  const search = useQuery({ queryKey: ["store", "search", submitted], queryFn: () => api.storeSearch(submitted), enabled: isDesktop && !!submitted && enabled });
  const activeStores = stores.filter((s) => s.isActive && ["1", "7", "8", "11", "13", "25", "3", "15", "31"].includes(s.storeID));

  return (
    <div className="page">
      <div className="store-top">
        <form
          className="search store-top__search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(q.trim());
            setTab("browse");
          }}
        >
          <Search size={16} aria-hidden="true" />
          <input className="input" type="search" aria-label="Search the store" placeholder="Search store" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <nav className="store-tabs" aria-label="Store sections">
          <button aria-current={tab === "discover" && !submitted ? "page" : undefined} onClick={() => { setTab("discover"); setSubmitted(""); setQ(""); }}>Discover</button>
          <button aria-current={tab === "browse" ? "page" : undefined} onClick={() => setTab("browse")}>Browse deals</button>
        </nav>
        <Link to="/wishlist" className="btn btn--ghost" aria-label="Wishlist"><Bookmark size={16} /> Wishlist</Link>
      </div>

      {!isDesktop ? (
        <EmptyState title="Desktop runtime required">The store is in the Stellar desktop app</EmptyState>
      ) : !enabled ? (
        <EmptyState
          icon={<ShoppingBag size={28} />}
          title="The online store is off"
          action={<button className="btn btn--primary" onClick={() => set("storeEnabled", true)}>Turn on the store</button>}
        >
          Turning it on sends your searches to Steam and CheapShark
        </EmptyState>
      ) : tab === "discover" && !submitted ? (
        <DiscoverTab />
      ) : (
        <>
          {submitted && (
            <button className="btn btn--ghost btn--sm" type="button" onClick={() => { setQ(""); setSubmitted(""); }}>
              Clear search
            </button>
          )}
          {!submitted && activeStores.length > 0 && (
            <div className="toolbar" role="group" aria-label="Filter by store">
              <button className="chip" aria-pressed={storeId === null} onClick={() => setStoreId(null)}>All stores</button>
              {activeStores.map((s) => (
                <button key={s.storeID} className="chip" aria-pressed={storeId === s.storeID} onClick={() => setStoreId(s.storeID)}>
                  {s.storeName}
                </button>
              ))}
            </div>
          )}

          {submitted ? (
            <section className="section" aria-live="polite">
              <h2 className="section-title" style={{ marginBottom: 16 }}>Results for “{submitted}”</h2>
              {search.isLoading ? (
                <SkelCovers count={6} min={170} label="Searching" />
              ) : search.isError ? (
                <p className="muted">{(search.error as Error).message}</p>
              ) : !search.data?.length ? (
                <EmptyState title="No games found">Try a shorter or different title</EmptyState>
              ) : (
                <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
                  {search.data.map((g) => (
                    <button key={g.gameID} className="store-card" onClick={() => nav(`/store/game/${g.gameID}`)}>
                      <div className="cover"><CachedImage url={storeArt({ steamAppID: g.steamAppID, thumb: g.thumb })} alt="" /></div>
                      <span className="tile__title">{g.external}</span>
                      <span className="price"><span className="faint">From</span> <span className="price__now">{money(g.cheapest)}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          ) : (
            SECTIONS.map((sec) => <Section key={sec.id + (storeId ?? "")} title={sec.title} params={storeId ? { ...sec.params, storeID: storeId } : sec.params} />)
          )}

          <p className="faint" style={{ marginTop: 40, fontSize: "var(--text-sm)", display: "flex", gap: 8 }}>
            <Info size={14} style={{ flexShrink: 0, marginTop: 3 }} aria-hidden="true" />
            Prices from CheapShark in US dollars and the store's price at checkout is what you pay
          </p>
        </>
      )}
    </div>
  );
}

export function StoreGamePage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const stores = useStores().data ?? [];
  const { games } = useVisibleGames();
  const q = useQuery({ queryKey: ["store", "game", id], queryFn: () => api.storeGame(id), enabled: isDesktop });
  const wishlist = useQuery({ queryKey: qk.wishlist, queryFn: api.wishlist, enabled: isDesktop }).data ?? [];
  const inWishlist = wishlist.find((w) => w.dealGameId === id);
  const owned = useMemo(() => {
    const t = q.data?.info.title.toLowerCase().replace(/[^a-z0-9]/g, "");
    return t ? games.find((g) => g.title.toLowerCase().replace(/[^a-z0-9]/g, "") === t) : undefined;
  }, [q.data, games]);

  if (q.isLoading) return <div className="page page--detail"><SkelDetail label="Loading the game" /></div>;
  if (q.isError || !q.data)
    return (
      <div className="page">
        <EmptyState title="Couldn't load this game" action={<button className="btn" onClick={() => nav("/store")}>Back to store</button>}>
          {(q.error as Error)?.message}
        </EmptyState>
      </div>
    );
  const g = q.data;
  const deals = [...g.deals].sort((a, b) => Number(a.price) - Number(b.price));
  const best = deals[0];
  const storeName = (sid: string) => stores.find((s) => s.storeID === sid)?.storeName ?? `Store ${sid}`;
  const hero = g.info.steamAppID ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.info.steamAppID}/library_hero.jpg` : null;

  const toggleWishlist = async () => {
    try {
      if (inWishlist) await api.wishlistRemove(inWishlist.id);
      else await api.wishlistAdd(id, g.info.title, storeArt(g.info), best ? Number(best.price) : null);
      await qc.invalidateQueries({ queryKey: qk.wishlist });
      toast({ title: inWishlist ? "Removed from wishlist" : "Added to wishlist", tone: "ok" });
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    }
  };

  return (
    <div className="page">
      <div className={`hero ${hero ? "" : "hero--fallback"}`}>
        {hero && <CachedImage url={hero} alt="" sweep />}
        <div className="hero__shade" />
        <div className="hero__content">
          <h1 className="hero__title">{g.info.title}</h1>
          {best && (
            <div className="hero__sub">
              Best price now {money(best.price)} at {storeName(best.storeID)}
            </div>
          )}
        </div>
      </div>
      <div className="detail-actions">
        {best && (
          <button className="btn btn--primary btn--lg" onClick={() => api.openExternal(`https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(best.dealID)}`)}>
            <ExternalLink size={17} /> View on {storeName(best.storeID)}
          </button>
        )}
        <button className="btn btn--lg" data-morph onClick={toggleWishlist} aria-pressed={!!inWishlist}>
          {inWishlist ? <BookmarkCheck size={17} /> : <Bookmark size={17} />} {inWishlist ? "On wishlist" : "Add to wishlist"}
        </button>
        {owned && (
          <Link className="btn btn--lg" to={`/game/${owned.id}`}>
            <Library size={17} /> In your library
          </Link>
        )}
        <div className="detail-facts">
          <div className="detail-fact">
            <div className="detail-fact__label">Lowest price ever</div>
            <div className="detail-fact__value">{money(g.cheapestPriceEver.price)}</div>
          </div>
          <div className="detail-fact">
            <div className="detail-fact__label">Seen</div>
            <div className="detail-fact__value">{new Date(g.cheapestPriceEver.date * 1000).toLocaleDateString()}</div>
          </div>
        </div>
      </div>

      <section className="section" aria-labelledby="where-h">
        <h2 id="where-h" className="section-title" style={{ marginBottom: 12 }}>Where to buy</h2>
        <div className="card card--flush">
          <table className="table">
            <thead>
              <tr>
                <th>Store</th>
                <th className="num">Regular</th>
                <th className="num">Discount</th>
                <th className="num">Price</th>
                <th><span className="sr-only">Open store</span></th>
              </tr>
            </thead>
            <tbody>
              {deals.map((d) => (
                <tr key={d.dealID}>
                  <td>{storeName(d.storeID)}</td>
                  <td className="num muted">{money(d.retailPrice)}</td>
                  <td className="num">{Math.round(Number(d.savings)) > 0 ? `-${Math.round(Number(d.savings))}%` : "—"}</td>
                  <td className="num"><strong>{money(d.price)}</strong></td>
                  <td style={{ textAlign: "right" }}>
                    <button className="btn btn--sm" onClick={() => api.openExternal(`https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(d.dealID)}`)}>
                      Open store <ExternalLink size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="faint" style={{ marginTop: 12, fontSize: "var(--text-sm)" }}>
          Prices in US dollars from CheapShark
        </p>
      </section>
    </div>
  );
}
