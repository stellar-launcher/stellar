import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowSquareOut, CaretLeft, DownloadSimple, ShareNetwork, WindowsLogo } from "@/components/icons";
import { Bookmark, BookmarkCheck, Library } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { qk, useVisibleGames } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { useSettings } from "@/stores/settings";
import { GlideImage } from "@/components/game/GlideImage";
import { CachedImage } from "@/components/game/CachedImage";
import { FillRow } from "@/components/ui/FillRow";
import { lean, unlean } from "@/utils/lean";
import { EmptyState } from "@/components/ui/Controls";
import { Trailer } from "@/components/media/Trailer";
import { MediaViewer } from "@/components/media/MediaViewer";
import { becauseText, useForYou } from "@/utils/recommend";
import { PegiBox } from "@/components/store/Pegi";
import { GameLogo } from "@/components/game/GameLogo";
import { HubPoster } from "@/components/gta/HubPoster";
import { PlatformLogo } from "@/components/game/PlatformLogo";
import type { GtaInfo, StoreItem } from "@/types";
import { SkelCovers, SkelDetail, SkelStore, useSettle } from "@/components/ui/Skeleton";

export function useDiscover(enabled: boolean) {
  return useQuery({ queryKey: ["store", "discover"], queryFn: () => api.storeDiscover(), enabled: isDesktop && enabled, staleTime: 30 * 60_000 });
}

const open = (it: StoreItem) => `/store/app/${it.appid}`;

/** Steam items open their page in Stellar; Epic items open the Epic Games Store in the browser. */
function ItemLink({ item, className, children, label }: { item: StoreItem; className: string; children: React.ReactNode; label?: string }) {
  if (item.source === "epic") {
    return (
      <a
        className={className}
        href={item.storeUrl}
        aria-label={label ? `${label}. Opens the Epic Games Store in your browser` : undefined}
        onClick={(e) => {
          e.preventDefault();
          api.openExternal(item.storeUrl);
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <Link className={className} to={open(item)} aria-label={label}>
      {children}
    </Link>
  );
}

function StoreMark({ item }: { item: StoreItem }) {
  return (
    <span className="store-mark" data-tip={item.source === "epic" ? "Epic Games Store" : "Steam"}>
      <PlatformLogo platform={item.source} size={12} />
    </span>
  );
}

const fmtDay = (ts: number) => new Date(ts * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function FreeCard({ item }: { item: StoreItem }) {
  const now = Date.now() / 1000;
  const live = (item.promoStart ?? 0) <= now;
  return (
    <ItemLink item={item} className="sfree" label={item.title}>
      <span className="scard__art sfree__art">
        <CachedImage url={item.landscape ?? item.capsule} alt="" />
        <span className={`sfree__band ${live ? "is-live" : ""}`}>{live ? "Free now" : "Coming soon"}</span>
      </span>
      <span className="scard__title">{item.title}</span>
      <span className="store-price__muted">
        {live ? `Free until ${fmtDay(item.promoEnd ?? now)}` : `Free from ${fmtDay(item.promoStart ?? now)} to ${fmtDay(item.promoEnd ?? now)}`}
      </span>
    </ItemLink>
  );
}

export function releaseText(it: StoreItem) {
  if (!it.releaseTs) return "Coming soon";
  const d = new Date(it.releaseTs * 1000);
  return it.comingSoon ? `Available ${d.toLocaleDateString()}` : d.toLocaleDateString();
}

export function StorePrice({ item, large }: { item: StoreItem; large?: boolean }) {
  const p = item.price;
  if (item.comingSoon) return <span className="store-price__muted">{releaseText(item)}</span>;
  if (!p) return null;
  if (p.free) return <span className={`store-price__now ${large ? "store-price--lg" : ""}`}>Free</span>;
  return (
    <span className={`store-price ${large ? "store-price--lg" : ""}`}>
      {p.discountPercent > 0 && <span className="store-price__cut">-{p.discountPercent}%</span>}
      {p.discountPercent > 0 && p.initialFormatted && <span className="store-price__old">{p.initialFormatted}</span>}
      <span className="store-price__now">{p.finalFormatted}</span>
    </span>
  );
}

function reviewText(it: StoreItem) {
  return it.reviewLabel && it.reviewPercent != null ? `${it.reviewLabel} · ${it.reviewPercent}%` : null;
}

// ------------------------------------------------------------------ featured carousel

/** A featured slot: a Steam item, or a Stellar hub (GTA VI) that opens inside Stellar. */
export type FeaturedItem = StoreItem & { to?: string; cta?: string; note?: string };

/** How many picks fit beside the stage; the list never grows taller than the artwork. */
function useFit(stage: React.RefObject<HTMLDivElement | null>, list: React.RefObject<HTMLOListElement | null>, total: number) {
  const [fit, setFit] = useState(total);
  useLayoutEffect(() => {
    const st = stage.current;
    const ls = list.current;
    if (!st || !ls) return;
    const measure = () => {
      // Narrow windows lay the picks out as a scrolling row under the stage: show them all.
      if (getComputedStyle(ls).flexDirection === "row") return setFit(total);
      const pick = ls.querySelector("li");
      if (!pick) return;
      const gap = parseFloat(getComputedStyle(ls).rowGap) || 0;
      const h = pick.getBoundingClientRect().height;
      if (!h) return;
      setFit(Math.max(1, Math.min(total, Math.floor((st.clientHeight + gap) / (h + gap)))));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(st);
    measure();
    return () => ro.disconnect();
  }, [stage, list, total]);
  return fit;
}

function Featured({ items: all }: { items: FeaturedItem[] }) {
  const nav = useNavigate();
  const stageRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const fit = useFit(stageRef, listRef, all.length);
  const items = all.slice(0, fit);
  const [i, setI] = useState(0);
  const [hover, setHover] = useState(false);
  const [playing, setPlaying] = useState(false);
  const cur = Math.min(i, items.length - 1);
  const it = items[cur];
  useEffect(() => {
    if (hover || playing || items.length < 2) return;
    const t = setTimeout(() => setI((x) => (Math.min(x, items.length - 1) + 1) % items.length), 9000);
    return () => clearTimeout(t);
  }, [i, hover, playing, items.length]);
  // In a row the scroll bar is hidden: the wheel scrolls it sideways and the active pick stays in view.
  useEffect(() => {
    const ls = listRef.current;
    if (!ls) return;
    const onWheel = (e: WheelEvent) => {
      if (ls.scrollWidth <= ls.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const max = ls.scrollWidth - ls.clientWidth;
      const next = Math.max(0, Math.min(max, ls.scrollLeft + e.deltaY));
      if (next === ls.scrollLeft) return;
      e.preventDefault();
      ls.scrollTo({ left: next, behavior: "smooth" });
    };
    ls.addEventListener("wheel", onWheel, { passive: false });
    return () => ls.removeEventListener("wheel", onWheel);
  }, []);
  useEffect(() => {
    const ls = listRef.current;
    const pick = ls?.children[cur] as HTMLElement | undefined;
    if (!ls || !pick || ls.scrollWidth <= ls.clientWidth) return;
    const pad = parseFloat(getComputedStyle(ls).paddingLeft) || 0;
    const left = pick.offsetLeft - ls.offsetLeft;
    if (left < ls.scrollLeft + pad || left + pick.offsetWidth > ls.scrollLeft + ls.clientWidth) {
      ls.scrollTo({ left: Math.max(0, left - pad), behavior: "smooth" });
    }
  }, [cur]);
  if (!it) return null;
  const go = () => (it.to ? nav(it.to) : it.source === "epic" ? api.openExternal(it.storeUrl) : nav(open(it)));
  return (
    <section className="featured" aria-label="Featured" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="featured__stage" ref={stageRef}>
        {it.hero && <GlideImage id={it.hero} url={it.hero} />}
        {it.trailer && <Trailer key={it.trailer} src={it.trailer} className="featured__trailer" onPlayingChange={setPlaying} />}
        <div className="featured__shade" />
        <div className="featured__body">
          {it.note && <span className="featured__eyebrow">{it.note}</span>}
          <GameLogo key={it.appid + it.title} url={it.logo} title={it.title} as="h2" className="featured__logo" textClassName="featured__title" minRatio={it.to ? 1 : undefined} />
          {it.description && <p className="featured__desc">{it.description}</p>}
          <div className="featured__actions">
            <button className="btn btn--light" onClick={go}>
              {it.cta ?? "View game"}
            </button>
            <StorePrice item={it} />
          </div>
        </div>
      </div>
      <ol className="featured__list" aria-label="Featured games" ref={listRef}>
        {items.map((x, n) => (
          <li key={x.appid + x.title}>
            <button className={`featured__pick ${n === cur ? "is-active" : ""}`} aria-current={n === cur} onClick={() => setI(n)}>
              <span className="featured__thumb">
                <CachedImage url={x.capsule ?? x.landscape} alt="" />
              </span>
              <span className="featured__pick-title">{x.title}</span>
              {n === cur && !hover && items.length > 1 && <span className="featured__progress" key={`${n}-${i}`} aria-hidden="true" />}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ------------------------------------------------------------------ cards

export function PortraitCard({ item, badge }: { item: StoreItem; badge?: string }) {
  return (
    <ItemLink item={item} className="scard" label={`${item.title}${item.price?.free ? ", free" : item.price?.finalFormatted ? `, ${item.price.finalFormatted}` : ""}`}>
      <span className="scard__art" onPointerMove={lean} onPointerLeave={unlean}>
        <CachedImage url={item.capsule ?? item.landscape} alt="" />
        <StoreMark item={item} />
      </span>
      <span className="scard__kind">{badge ?? (item.earlyAccess ? "Early Access" : "Base Game")}</span>
      <span className="scard__title">{item.title}</span>
      <StorePrice item={item} />
    </ItemLink>
  );
}

function ListRow({ item, rank }: { item: StoreItem; rank?: number }) {
  return (
    <Link className="slist__row" to={open(item)}>
      {rank != null && <span className="slist__rank">{rank}</span>}
      <span className="slist__thumb">
        <CachedImage url={item.capsule ?? item.landscape} alt="" />
      </span>
      <span className="slist__meta">
        <span className="slist__title">{item.title}</span>
        <StorePrice item={item} />
      </span>
    </Link>
  );
}

function DealCard({ item }: { item: StoreItem }) {
  return (
    <ItemLink item={item} className="sdeal" label={item.title}>
      <span className="sdeal__art">
        <CachedImage url={item.landscape ?? item.hero} alt="" />
        <StoreMark item={item} />
        <span className="sdeal__band">{item.price?.discountPercent ? `${item.price.discountPercent}% off this week` : "Deal of the week"}</span>
      </span>
      <span className="sdeal__title">{item.title}</span>
      <StorePrice item={item} />
    </ItemLink>
  );
}

function Shelf({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  const id = `shelf-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section className="shelf" aria-labelledby={id}>
      <div className="shelf__head">
        <h2 id={id} className="shelf__title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

// ------------------------------------------------------------------ picked for you

function ForYouShelf() {
  const { tags, basis, q, enabled } = useForYou();
  if (!enabled || q.isError || (q.data && !q.data.length)) return null;
  // Its room is held while it searches, so the shelves below stay where they are.
  if (!q.data)
    return (
      <Shelf title="Picked for you">
        <SkelCovers count={6} min={200} label="Finding games like yours" />
      </Shelf>
    );
  return (
    <Shelf title="Picked for you" action={<span className="foryou__why">{becauseText(basis)} · {tags.join(", ")}</span>}>
      <FillRow items={q.data} minItem={200} gap={20} render={(it) => <PortraitCard item={it} />} label="Picked for you" />
    </Shelf>
  );
}

// ------------------------------------------------------------------ discover tab

/** GTA VI leads the featured row and opens Stellar's own GTA VI hub. */
function gtaFeatured(g: GtaInfo): FeaturedItem {
  return {
    appid: -6,
    title: g.title,
    description: "Play the community projects on PC and Stellar installs and updates them for you",
    developer: "Rockstar Games",
    releaseTs: g.releaseTs,
    comingSoon: false,
    earlyAccess: false,
    reviewLabel: null,
    reviewPercent: null,
    reviewCount: 0,
    capsule: g.poster,
    landscape: g.titledHero,
    hero: g.hero ?? g.titledHero,
    logo: g.logo,
    trailer: g.trailers?.[0]?.hls ?? null,
    tags: [],
    price: null,
    storeUrl: g.storeUrl,
    source: "steam",
    promoStart: null,
    promoEnd: null,
    to: "/gta6",
    cta: "Open GTA VI hub",
    note: "Only on Stellar",
  };
}

export function useGtaInfo() {
  const enabled = useSettings((s) => s.s.storeEnabled);
  return useQuery({ queryKey: ["gta", "info"], queryFn: api.gtaInfo, enabled: isDesktop && enabled, staleTime: 6 * 3600_000 });
}

/** Wide banner on Discover for the GTA VI hub. */
function GtaBanner() {
  return (
    <Link to="/gta6" className="gta-banner" aria-label="Grand Theft Auto VI hub: community projects, mods and saves">
      <HubPoster />
      <span className="gta-banner__body">
        <span className="gta-banner__title">Every GTA VI project in one place</span>
        <span className="btn btn--primary gta-banner__cta">Open hub</span>
      </span>
    </Link>
  );
}

export function DiscoverTab() {
  const enabled = useSettings((s) => s.s.storeEnabled);
  const q = useDiscover(enabled);
  const info = useGtaInfo();
  const gta = info.data;
  const qc = useQueryClient();
  // GTA VI leads the page, so it waits for that too instead of changing its first picture later.
  const loading = q.isLoading || info.isLoading;
  const settle = useSettle(loading);
  if (loading) return <SkelStore />;
  if (q.isError || !q.data)
    return (
      <EmptyState
        title="Couldn't load the store"
        action={<button className="btn" onClick={() => qc.invalidateQueries({ queryKey: ["store", "discover"] })}>Try again</button>}
      >
        {(q.error as Error)?.message}
      </EmptyState>
    );
  const d = q.data;
  return (
    <div className={settle || undefined}>
      <Featured items={gta ? [gtaFeatured(gta), ...d.featured] : d.featured} />

      <ForYouShelf />

      {gta && <GtaBanner />}

      {d.newReleases.length > 0 && (
        <Shelf title="Discover something new">
          <FillRow items={d.newReleases} minItem={200} gap={20} render={(it) => <PortraitCard item={it} />} label="New releases" />
        </Shelf>
      )}

      <div className="slist-grid">
        {[
          { title: "Top sellers", items: d.topSellers, ranked: true },
          { title: "Most played", items: d.mostPlayed, ranked: true },
          { title: "Coming soon", items: d.comingSoon, ranked: false },
        ]
          .filter((c) => c.items.length)
          .map((c) => (
            <section key={c.title} className="slist" aria-label={c.title}>
              <h2 className="shelf__title">{c.title}</h2>
              {c.items.slice(0, 5).map((it, n) => (
                <ListRow key={it.appid} item={it} rank={c.ranked ? n + 1 : undefined} />
              ))}
            </section>
          ))}
      </div>

      {d.deals.length > 0 && (
        <Shelf title="Deals of the week">
          <FillRow items={d.deals} minItem={300} gap={20} render={(it) => <DealCard item={it} />} label="Deals" />
        </Shelf>
      )}

      {d.epicFree.length > 0 && (
        <Shelf title="Free games on Epic">
          <div className="sfree-row" role="list" aria-label="Free games on the Epic Games Store" style={{ gridTemplateColumns: `repeat(${Math.max(Math.min(d.epicFree.length, 4), 3)}, minmax(0, 1fr))` }}>
            {d.epicFree.slice(0, 4).map((it) => (
              <div role="listitem" key={it.storeUrl + it.title}>
                <FreeCard item={it} />
              </div>
            ))}
          </div>
        </Shelf>
      )}

      {d.epicDeals.length > 0 && (
        <Shelf title="Epic Games Store deals">
          <FillRow items={d.epicDeals} minItem={200} gap={20} render={(it) => <PortraitCard item={it} />} label="Epic Games Store deals" />
          <p className="faint" style={{ fontSize: 12, marginTop: 8 }}>Epic prices come from CheapShark in US dollars and yours may differ</p>
        </Shelf>
      )}

      {d.topSellers.length > 5 && (
        <Shelf title="Popular right now">
          <FillRow items={d.topSellers.slice(5)} minItem={200} gap={20} render={(it) => <PortraitCard item={it} />} label="Popular" />
        </Shelf>
      )}

      {d.comingSoon.length > 0 && (
        <Shelf title="Most anticipated">
          <FillRow items={d.comingSoon} minItem={200} gap={20} render={(it) => <PortraitCard item={it} badge="Coming soon" />} label="Coming soon" />
        </Shelf>
      )}

      <p className="faint store-note">
        Picked from Steam's charts with prices for your region ({d.region})
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ game page


export function StoreAppPage() {
  const { appid = "" } = useParams();
  const id = Number(appid);
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const { games } = useVisibleGames();
  const q = useQuery({ queryKey: ["store", "app", id], queryFn: () => api.storeApp(id), enabled: isDesktop && id > 0, staleTime: 30 * 60_000 });
  const wishlist = useQuery({ queryKey: qk.wishlist, queryFn: api.wishlist, enabled: isDesktop }).data ?? [];
  const [more, setMore] = useState(false);
  const installSteam = () =>
    api
      .storeInstallSteam(id)
      .then(() => toast({ title: "Installing with Steam", body: "Confirm it in Steam and the game joins your library when it's done" }))
      .catch((e) => toast({ title: "Couldn't start the install", body: String((e as Error)?.message ?? e), tone: "danger" }));
  const [tracking, setTracking] = useState(false);
  const owned = useMemo(() => {
    const t = q.data?.item.title.toLowerCase().replace(/[^a-z0-9]/g, "");
    return t ? games.find((g) => (g.source === "steam" && g.sourceId === String(id)) || g.title.toLowerCase().replace(/[^a-z0-9]/g, "") === t) : undefined;
  }, [q.data, games, id]);
  const wish = useMemo(() => wishlist.find((w) => q.data && w.title.toLowerCase() === q.data.item.title.toLowerCase()), [wishlist, q.data]);

  if (q.isLoading) return <div className="page page--detail"><SkelDetail label="Loading the game" /></div>;
  if (q.isError || !q.data)
    return (
      <div className="page">
        <EmptyState title="Couldn't load this game" action={<button className="btn" onClick={() => nav("/store")}>Back to store</button>}>
          {(q.error as Error)?.message}
        </EmptyState>
      </div>
    );
  const a = q.data;
  const it = a.item;

  const toggleWishlist = async () => {
    if (tracking) return;
    setTracking(true);
    try {
      if (wish) {
        await api.wishlistRemove(wish.id);
      } else {
        const matches = await api.storeBySteamApp(id);
        const m = matches[0];
        if (!m) throw new Error("Price tracking isn't available for this game yet");
        await api.wishlistAdd(m.gameID, it.title, it.landscape ?? m.thumb, Number(m.cheapest));
      }
      await qc.invalidateQueries({ queryKey: qk.wishlist });
      toast({ title: wish ? "Removed from wishlist" : "Added to wishlist", tone: "ok" });
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    } finally {
      setTracking(false);
    }
  };
  const share = async () => {
    await navigator.clipboard.writeText(it.storeUrl);
    toast({ title: "Store link copied", tone: "ok" });
  };

  return (
    <div className="page store-app">
      <button className="btn btn--ghost btn--sm" onClick={() => nav(-1)} style={{ marginBottom: 12 }}>
        <CaretLeft size={14} /> Store
      </button>
      <h1 className="store-app__title">{it.title}</h1>
      <div className="store-app__sub">
        {reviewText(it) && <span>{reviewText(it)}</span>}
        {it.reviewCount > 0 && <span className="faint">{it.reviewCount.toLocaleString()} reviews</span>}
        {it.tags.slice(0, 4).map((t) => (
          <span key={t} className="chip chip--static">{t}</span>
        ))}
      </div>

      <div className="store-app__layout">
        <div className="store-app__main">
          <MediaViewer media={a.media} hero={it.hero} />
          {it.description && <p className="store-app__lead">{it.description}</p>}
          {a.about && (
            <div className={`store-app__about ${more ? "is-open" : ""}`} data-morph="height">
              {a.about.split("\n\n").map((p, n) => (
                <p key={n}>{p}</p>
              ))}
            </div>
          )}
          {a.about && a.about.length > 600 && (
            <button className="btn btn--ghost btn--sm" onClick={() => setMore((m) => !m)} aria-expanded={more}>
              {more ? "Show less" : "Show more"}
            </button>
          )}
        </div>

        <aside className="store-app__side" aria-label="Purchase details">
          {it.logo && <GameLogo url={it.logo} title={it.title} className="store-app__logo" textClassName="sr-only" />}
          {a.pegiRating && <PegiBox rating={a.pegiRating} descriptors={a.pegiDescriptors} />}
          <span className="chip chip--static" style={{ alignSelf: "flex-start" }}>{it.earlyAccess ? "Early Access" : "Base Game"}</span>
          <StorePrice item={it} large />
          {owned ? (
            <Link className="btn btn--primary btn--lg btn--block" to={`/game/${owned.id}`}>
              <Library size={17} /> In your library
            </Link>
          ) : !it.comingSoon && it.price?.free && isDesktop ? (
            <button className="btn btn--primary btn--lg btn--block" onClick={installSteam}>
              <DownloadSimple size={17} weight="bold" /> Install free with Steam
            </button>
          ) : (
            <button className="btn btn--primary btn--lg btn--block" onClick={() => api.openExternal(it.storeUrl)}>
              <PlatformLogo platform="steam" size={17} /> {it.comingSoon ? "Wishlist on Steam" : it.price?.free ? "Get it on Steam" : "Buy on Steam"}
            </button>
          )}
          {!owned && !it.comingSoon && !it.price?.free && isDesktop && (
            <button className="btn btn--block" onClick={installSteam} data-tip="Steam checks that you own it and installs it">
              <DownloadSimple size={16} weight="bold" /> Own it on Steam? Install
            </button>
          )}
          {!it.comingSoon && (
            <button className="btn btn--block" onClick={toggleWishlist} disabled={tracking} aria-busy={tracking || undefined} aria-pressed={!!wish}>
              {tracking ? <span className="spinner" aria-hidden="true" /> : wish ? <BookmarkCheck size={16} /> : <Bookmark size={16} />} {wish ? "On your Stellar wishlist" : "Track price on wishlist"}
            </button>
          )}
          <dl className="store-app__facts">
            {it.developer && (<><dt>Developer</dt><dd>{it.developer}</dd></>)}
            {a.publisher && (<><dt>Publisher</dt><dd>{a.publisher}</dd></>)}
            <dt>Release date</dt>
            <dd>{a.releaseText ?? releaseText(it)}</dd>
            {a.genres.length > 0 && (<><dt>Genre</dt><dd>{a.genres.slice(0, 3).join(", ")}</dd></>)}
            {a.platforms.includes("windows") && (<><dt>Platform</dt><dd><WindowsLogo size={18} weight="fill" aria-label="Windows" /></dd></>)}
          </dl>
          <div className="store-app__minor">
            <button className="btn btn--block" onClick={share}><ShareNetwork size={16} weight="fill" /> Share</button>
            {a.website && <button className="btn btn--block" onClick={() => api.openExternal(a.website!)}><ArrowSquareOut size={16} /> Website</button>}
          </div>
          <p className="faint" style={{ fontSize: 12 }}>You buy on Steam and Stellar never takes payment</p>
        </aside>
      </div>
    </div>
  );
}
