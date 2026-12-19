import { useState } from "react";
import { Select } from "@/components/ui/Select";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, RefreshCw, Trash2, TrendingDown } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { qk } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { EmptyState } from "@/components/ui/Controls";
import { CachedImage } from "@/components/game/CachedImage";
import { relativeTime } from "@/utils/format";
import type { WishlistItem } from "@/types";
import { attempt } from "@/utils/attempt";

const money = (n: number | null) => (n == null ? "No price" : n === 0 ? "Free" : `$${n.toFixed(2)}`);

export function WishlistPage() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<"added" | "price" | "title">("added");
  const q = useQuery({ queryKey: qk.wishlist, queryFn: api.wishlist, enabled: isDesktop });
  const items = [...(q.data ?? [])].sort((a, b) =>
    sort === "price" ? (a.currentPrice ?? 1e9) - (b.currentPrice ?? 1e9) : sort === "title" ? a.title.localeCompare(b.title) : b.addedAt - a.addedAt,
  );

  const refresh = async () => {
    setBusy(true);
    try {
      const drops = await api.wishlistRefresh();
      await qc.invalidateQueries({ queryKey: qk.wishlist });
      toast({ title: drops ? `${drops} price drop${drops === 1 ? "" : "s"} found` : "No price drops yet", tone: "ok" });
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Wishlist</h1>
        </div>
        <div className="toolbar">
          <label className="sr-only" htmlFor="wl-sort">Sort wishlist</label>
          <Select id="wl-sort" className="input" style={{ width: 170 }} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="added">Recently added</option>
            <option value="price">Lowest price</option>
            <option value="title">Title</option>
          </Select>
          <button className="btn" onClick={refresh} disabled={busy || !items.length}>
            <RefreshCw size={15} className={busy ? "spin-slow" : undefined} /> Check prices
          </button>
        </div>
      </div>
      {!items.length ? (
        <EmptyState icon={<Bookmark size={24} />} title="Your wishlist is empty" action={<button className="btn btn--primary" onClick={() => nav("/store")}>Browse the store</button>}>
          Add games from their store page to track their prices
        </EmptyState>
      ) : (
        <div className="rows card" style={{ padding: "4px 20px" }}>
          {items.map((it) => (
            <Row key={it.id} item={it} />
          ))}
        </div>
      )}
    </div>
  );
}

function Sparkline({ points }: { points: { price: number }[] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points.map((p) => p.price));
  const min = Math.min(...points.map((p) => p.price));
  const span = max - min || 1;
  const d = points.map((p, i) => `${i ? "L" : "M"}${(i / (points.length - 1)) * 80},${22 - ((p.price - min) / span) * 20}`).join(" ");
  return (
    <svg width="80" height="24" aria-hidden="true">
      <path d={d} fill="none" stroke="var(--text-2)" strokeWidth="1.5" />
    </svg>
  );
}

function Row({ item }: { item: WishlistItem }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [target, setTarget] = useState(item.targetPrice?.toString() ?? "");
  const save = () => {
    const v = target.trim() === "" ? null : Number(target.trim().replace(/^\$/, "").replace(",", "."));
    if (v !== null && (Number.isNaN(v) || v < 0)) {
      toast({ title: "Enter a valid target price", tone: "warn" });
      return;
    }
    if (v === item.targetPrice) return;
    attempt(api.wishlistUpdate(item.id, v, item.notes)).then(() => qc.invalidateQueries({ queryKey: qk.wishlist }));
  };
  const atTarget = item.targetPrice != null && item.currentPrice != null && item.currentPrice <= item.targetPrice;
  return (
    <div className="row" style={{ gap: 20 }}>
      <button className="store-card" style={{ flexDirection: "row", alignItems: "center", gap: 16, flex: 1, minWidth: 0 }} onClick={() => nav(`/store/game/${item.dealGameId}`)}>
        <div className="cover" style={{ width: 160, flexShrink: 0 }}>
          <CachedImage url={item.thumb} alt="" />
        </div>
        <span style={{ minWidth: 0 }}>
          <span className="tile__title" style={{ display: "block" }}>{item.title}</span>
          <span className="faint" style={{ fontSize: 12 }}>Added {relativeTime(item.addedAt).toLowerCase()} and checked {relativeTime(item.lastCheckedAt).toLowerCase()}</span>
        </span>
      </button>
      <Sparkline points={item.history} />
      <div style={{ width: 120, textAlign: "right" }}>
        <div style={{ fontWeight: 600, fontSize: "var(--text-lg)" }}>{money(item.currentPrice)}</div>
        <div className="faint" style={{ fontSize: 12 }}>Lowest seen {money(item.lowestSeen)}</div>
        {atTarget && (
          <span className="badge badge--ok" style={{ marginTop: 4 }}><TrendingDown size={12} /> At target</span>
        )}
      </div>
      <div className="field" style={{ width: 120 }}>
        <label htmlFor={`t-${item.id}`} style={{ fontSize: 12 }}>Target price ($)</label>
        <input id={`t-${item.id}`} className="input" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} onBlur={save} placeholder="None" />
      </div>
      <button
        className="icon-btn"
        aria-label={`Remove ${item.title} from wishlist`}
        onClick={() => attempt(api.wishlistRemove(item.id)).then(() => qc.invalidateQueries({ queryKey: qk.wishlist }))}
      >
        <Trash2 size={16} />
      </button>
    </div>
  );
}
