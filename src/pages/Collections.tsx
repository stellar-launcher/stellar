import { Select } from "@/components/ui/Select";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Sparkles, MoreHorizontal, Pencil, Trash2, ChevronLeft, X, Layers, GripVertical, Search, CheckCircle, ChevronUp, ChevronDown } from "@/components/icons";
import { useCollections, useVisibleGames, qk } from "@/hooks/useData";
import { api, isDesktop } from "@/services/api";
import { collectionGames } from "@/utils/library";
import { GameCover } from "@/components/game/GameCover";
import { Dialog, ConfirmDialog, useFresh } from "@/components/ui/Dialog";
import { Menu } from "@/components/ui/Menu";
import { EmptyState, IconButton } from "@/components/ui/Controls";
import { useUi } from "@/stores/ui";
import { ALL_PLATFORMS } from "@/stores/settings";
import { platformName } from "@/utils/platforms";
import type { Collection, Game, Platform, SmartCondition, SmartRules } from "@/types";
import { CachedImage } from "@/components/game/CachedImage";
import { CoverFan } from "@/components/game/CoverFan";

/** The Library's Collections tab: a tile per collection; one opens in the tab (CollectionView). */
/** Your own covers fanned out when there are some, the plain icon until then. */
function CoverFanOr({ games }: { games: Game[] }) {
  const recent = [...games].sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0));
  return recent.filter((g) => g.coverUrl).length >= 3 ? <CoverFan games={recent} /> : <Layers size={28} />;
}

export function CollectionsTab({ q, onNew }: { q: string; onNew: () => void }) {
  const cols = useCollections().data ?? [];
  const { games } = useVisibleGames();
  const shown = cols.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  if (cols.length === 0)
    return (
      <EmptyState icon={<CoverFanOr games={games} />} title="No collections yet" action={<button className="btn btn--primary" onClick={onNew} disabled={!isDesktop}>Create a collection</button>}>
        Group games your way, or let a smart collection sort them for you
      </EmptyState>
    );
  if (shown.length === 0) return <EmptyState icon={<Search size={28} />} title="No collections match" />;
  return (
    <div className="coll-grid">
      {shown.map((c) => {
        const list = collectionGames(c, games);
        return (
          <Link key={c.id} to={`/collections/${c.id}`} state={{ fromList: true }} className="coll-tile" data-ctx="collection" data-ctx-id={c.id}>
            {/* First game's wide picture blurred behind, up to three covers fanned out in front. */}
            <div className="coll-tile__art" aria-hidden="true">
              {list[0]?.heroUrl && (
                <span className="coll-tile__glow">
                  <CachedImage url={list[0].heroUrl} alt="" />
                </span>
              )}
              <div className="coll-tile__covers" data-count={Math.min(3, list.length)}>
                {list.slice(0, 3).map((g) => (
                  <GameCover key={g.id} game={g} />
                ))}
                {list.length === 0 && <div className="cover coll-tile__empty"><Layers size={22} /></div>}
              </div>
            </div>
            <div className="coll-tile__text">
              <span className="coll-tile__name">
                {c.isSmart && <Sparkles size={13} aria-label="Smart collection" />}
                <span>{c.name}</span>
              </span>
              <span className="coll-tile__count">{list.length} {list.length === 1 ? "game" : "games"}</span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

/** One collection opened in the tab: `shown` is its games after the Library's filters, `all` every game in it. */
export function CollectionView({ collection: c, shown, all, body }: { collection: Collection; shown: Game[]; all: Game[]; body: ReactNode }) {
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const fromList = !!(loc.state as { fromList?: boolean } | null)?.fromList;
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const [arrange, setArrange] = useState(false);
  // A new collection opens with the game picker, since that's what comes next.
  const [addOpen, setAddOpen] = useState(() => !!(loc.state as { pick?: boolean } | null)?.pick && !c.isSmart);
  const [dragId, setDragId] = useState<number | null>(null);
  const back = () => (fromList ? nav(-1) : nav("/collections"));
  // The picker opens once: coming back to this collection later (back and forward) doesn't open it again.
  useEffect(() => {
    const st = loc.state as { pick?: boolean } | null;
    if (st?.pick) nav(loc.pathname, { replace: true, state: { ...st, pick: false } });
  }, [loc.state, loc.pathname, nav]);

  /** Saves the order; games in it that don't show here (hidden, or their launcher is off) stay in it. */
  const saveOrder = (ids: number[], without?: number) => {
    const unseen = c.gameIds.filter((id) => id !== without && !all.some((g) => g.id === id));
    return api.setCollectionGames(c.id, [...ids, ...unseen]).then(
      () => qc.invalidateQueries({ queryKey: qk.collections }),
      (e) => toast({ title: (e as Error).message, tone: "danger" }),
    );
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = all.map((g) => g.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(ids);
  };

  return (
    <div className="lib-coll">
      <div className="lib-coll__head">
        <IconButton label="Back to collections" onClick={back} className="lib-coll__back">
          <ChevronLeft size={22} />
        </IconButton>
        <h2 className="lib-coll__name">
          {c.isSmart && <Sparkles size={16} aria-label="Smart collection" />}
          <span>{c.name}</span>
        </h2>
        <span className="lib-coll__count" aria-label={`${all.length} ${all.length === 1 ? "game" : "games"}`}>{all.length}</span>
        <div className="lib-coll__actions">
          {!c.isSmart && all.length > 1 && (
            <button className="btn btn--ghost" aria-pressed={arrange} onClick={() => setArrange(!arrange)}>
              {arrange ? "Done" : "Arrange"}
            </button>
          )}
          {!c.isSmart && (
            <button className="btn" onClick={() => setAddOpen(true)} disabled={!isDesktop}>
              <Plus size={15} /> Add games
            </button>
          )}
          <Menu
            label="Collection actions"
            items={[
              { label: c.isSmart ? "Edit rules" : "Rename", icon: <Pencil size={14} />, onSelect: () => setEdit(true) },
              { label: "Delete collection", icon: <Trash2 size={14} />, danger: true, onSelect: () => setDel(true) },
            ]}
            trigger={(p) => (
              <IconButton label="Collection actions" {...p}>
                <MoreHorizontal size={18} />
              </IconButton>
            )}
          />
        </div>
      </div>
      {c.description && <p className="lib-coll__desc">{c.description}</p>}

      {all.length === 0 ? (
        <EmptyState
          icon={<Layers size={28} />}
          title={c.isSmart ? "No games match these rules" : "Nothing here yet"}
          action={
            c.isSmart ? (
              <button className="btn" onClick={() => setEdit(true)}>Edit rules</button>
            ) : (
              <button className="btn btn--primary" onClick={() => setAddOpen(true)} disabled={!isDesktop}>Add games</button>
            )
          }
        >
          {c.isSmart ? "Change the rules to take in more games" : "Pick games for it or add one from its page"}
        </EmptyState>
      ) : arrange && !c.isSmart ? (
        <ol className="lib-arrange" aria-label="Arrange games with the up and down buttons or by dragging rows">
          {all.map((g, i) => (
            <li
              key={g.id}
              draggable
              data-dragging={dragId === g.id || undefined}
              onDragStart={() => setDragId(g.id)}
              onDragEnd={() => setDragId(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragId == null || dragId === g.id) return;
                const ids = all.map((x) => x.id).filter((x) => x !== dragId);
                ids.splice(i, 0, dragId);
                saveOrder(ids);
                setDragId(null);
              }}
              className="lib-arrange__row"
              data-ctx="game"
              data-ctx-id={g.id}
            >
              <GripVertical size={16} className="lib-arrange__grip" aria-hidden="true" />
              <span className="lib-row__thumb"><CachedImage url={g.coverUrl} alt="" /></span>
              <span className="lib-arrange__name">{g.title}</span>
              <IconButton size="sm" label={`Move ${g.title} up`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={15} /></IconButton>
              <IconButton size="sm" label={`Move ${g.title} down`} disabled={i === all.length - 1} onClick={() => move(i, 1)}><ChevronDown size={15} /></IconButton>
              <IconButton size="sm" label={`Take ${g.title} out of the collection`} onClick={() => saveOrder(all.map((x) => x.id).filter((x) => x !== g.id), g.id)}><X size={14} /></IconButton>
            </li>
          ))}
        </ol>
      ) : shown.length === 0 ? (
        <EmptyState icon={<Search size={28} />} title="No games match" >Try another search or fewer filters</EmptyState>
      ) : (
        body
      )}

      <CollectionDialog open={edit} collection={c} smart={c.isSmart} onClose={() => setEdit(false)} />
      <AddGamesDialog open={addOpen} collection={c} onClose={() => setAddOpen(false)} />
      <ConfirmDialog
        open={del}
        title={`Delete “${c.name}”?`}
        description="Its games stay in your library"
        confirmLabel="Delete"
        danger
        onCancel={() => setDel(false)}
        onConfirm={() =>
          api.deleteCollection(c.id).then(
            () => {
              setDel(false);
              nav("/collections", { replace: true });
              void qc.invalidateQueries({ queryKey: qk.collections });
            },
            (e) => toast({ title: (e as Error).message, tone: "danger" }),
          )
        }
      />
    </div>
  );
}

/** Picks the games in a collection by their covers: those in it are bright with a check. */
function AddGamesDialog({ open, collection, onClose }: { open: boolean; collection: Collection; onClose: () => void }) {
  const { games } = useVisibleGames();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [sel, setSel] = useState<Set<number>>(() => new Set(collection.gameIds));
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  // Opening it again starts from what's in the collection now.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSel(new Set(collection.gameIds));
      setQ("");
    }
  }
  const sorted = useMemo(() => [...games].sort((a, b) => a.sortTitle.localeCompare(b.sortTitle)), [games]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? sorted.filter((g) => g.title.toLowerCase().includes(needle)) : sorted;
  const toggle = (id: number) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const save = async () => {
    setSaving(true);
    try {
      const keep = collection.gameIds.filter((id) => sel.has(id));
      const added = sorted.filter((g) => sel.has(g.id) && !collection.gameIds.includes(g.id)).map((g) => g.id);
      await api.setCollectionGames(collection.id, [...keep, ...added]);
      await qc.invalidateQueries({ queryKey: qk.collections });
      await qc.invalidateQueries({ queryKey: qk.games });
      onClose();
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Games in ${collection.name}`}
      wide
      footer={
        <>
          <span className="pick-count" aria-live="polite">
            {sel.size} {sel.size === 1 ? "game" : "games"} chosen
          </span>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={save} disabled={saving}>Done</button>
        </>
      }
    >
      <div className="search pick-search">
        <Search size={16} aria-hidden="true" />
        <input className="input" type="search" placeholder="Search your library" aria-label="Search games" value={q} onChange={(e) => setQ(e.target.value)} data-autofocus />
      </div>
      {shown.length === 0 ? (
        <div className="pick-none">No games match</div>
      ) : (
        <ul className="pick-grid" aria-label="Games">
          {shown.map((g) => {
            const on = sel.has(g.id);
            return (
              <li key={g.id}>
                <button type="button" className="pick" aria-pressed={on} aria-label={g.title} onClick={() => toggle(g.id)}>
                  <span className="pick__art">
                    <GameCover game={g} />
                  </span>
                  <span className="pick__check" aria-hidden="true">
                    <CheckCircle size={22} />
                  </span>
                  <span className="pick__name" aria-hidden="true">{g.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

const FIELD_LABELS: Record<SmartCondition["field"], string> = {
  installed: "Is installed",
  favorite: "Is a favourite",
  platform: "Platform is",
  genre: "Genre is",
  playedWithinDays: "Played within (days)",
  playtimeHoursLessThan: "Playtime less than (hours)",
  playtimeHoursMoreThan: "Playtime more than (hours)",
  neverPlayed: "Never played",
};

function defaultCondition(field: SmartCondition["field"]): SmartCondition {
  switch (field) {
    case "installed":
    case "favorite":
    case "neverPlayed":
      return { field, value: true };
    case "platform":
      return { field, value: "steam" };
    case "genre":
      return { field, value: "RPG" };
    case "playedWithinDays":
      return { field, value: 30 };
    case "playtimeHoursLessThan":
    case "playtimeHoursMoreThan":
      return { field, value: 5 };
  }
}

export function CollectionDialog({ open, collection, smart, onClose }: { open: boolean; collection: Collection | null; smart: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const nav = useNavigate();
  const [name, setName] = useState(collection?.name ?? "");
  const [desc, setDesc] = useState(collection?.description ?? "");
  const [rules, setRules] = useState<SmartRules>(collection?.rules ?? { match: "all", conditions: [{ field: "installed", value: true }] });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useFresh(open, () => {
    setName(collection?.name ?? "");
    setDesc(collection?.description ?? "");
    setRules(collection?.rules ?? { match: "all", conditions: [{ field: "installed", value: true }] });
    setErr(null);
  });

  const save = async () => {
    if (saving) return;
    if (!name.trim()) {
      setErr("Give the collection a name");
      return;
    }
    setSaving(true);
    try {
      const r = smart ? rules : null;
      if (collection) await api.updateCollection(collection.id, name, desc || null, r);
      else {
        const c = await api.createCollection(name, desc || null, r);
        // It opens inside the Library's Collections tab, with the game picker for a plain one.
        nav(`/collections/${c.id}`, { state: { pick: !smart } });
      }
      await qc.invalidateQueries({ queryKey: qk.collections });
      onClose();
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };
  const setCond = (i: number, c: SmartCondition) => setRules({ ...rules, conditions: rules.conditions.map((x, j) => (j === i ? c : x)) });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide={smart}
      title={collection ? "Edit collection" : smart ? "New smart collection" : "New collection"}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={saving} onClick={save}>{collection ? "Save" : "Create"}</button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="col-name">Name</label>
        <input
          id="col-name"
          className="input"
          maxLength={80}
          value={name}
          aria-invalid={!!err}
          aria-describedby={err ? "col-err" : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setErr(null);
          }}
          data-autofocus
        />
        {err && <div id="col-err" className="field__error" role="alert">{err}</div>}
      </div>
      <div className="field">
        <label htmlFor="col-desc">Description (optional)</label>
        <input id="col-desc" className="input" maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </div>
      {smart && (
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          <legend className="field__label" style={{ marginBottom: 8 }}>
            Include games that match{" "}
            <Select className="input" style={{ width: 90, height: 30 }} aria-label="Match all or any rule" value={rules.match} onChange={(e) => setRules({ ...rules, match: e.target.value as "all" | "any" })}>
              <option value="all">all</option>
              <option value="any">any</option>
            </Select>{" "}
            of these rules
          </legend>
          {rules.conditions.map((c, i) => (
            <div key={i} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <Select className="input" aria-label={`Rule ${i + 1} field`} value={c.field} onChange={(e) => setCond(i, defaultCondition(e.target.value as SmartCondition["field"]))}>
                {Object.entries(FIELD_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
              <ConditionValue c={c} onChange={(v) => setCond(i, v)} index={i} />
              <IconButton label={`Remove rule ${i + 1}`} disabled={rules.conditions.length === 1} onClick={() => setRules({ ...rules, conditions: rules.conditions.filter((_, j) => j !== i) })}>
                <X size={16} />
              </IconButton>
            </div>
          ))}
          <button className="btn btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => setRules({ ...rules, conditions: [...rules.conditions, defaultCondition("platform")] })}>
            <Plus size={14} /> Add rule
          </button>
        </fieldset>
      )}
    </Dialog>
  );
}

function ConditionValue({ c, onChange, index }: { c: SmartCondition; onChange: (c: SmartCondition) => void; index: number }) {
  const label = `Rule ${index + 1} value`;
  switch (c.field) {
    case "installed":
    case "favorite":
    case "neverPlayed":
      return (
        <Select className="input" aria-label={label} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value === "true" })}>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </Select>
      );
    case "platform":
      return (
        <Select className="input" aria-label={label} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value as Platform })}>
          {ALL_PLATFORMS.map((p) => (
            <option key={p} value={p}>{platformName(p)}</option>
          ))}
        </Select>
      );
    case "genre":
      return <input className="input" aria-label={label} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />;
    default:
      return <input className="input" aria-label={label} type="number" min={0} value={c.value} onChange={(e) => onChange({ ...c, value: Number(e.target.value) } as SmartCondition)} />;
  }
}
