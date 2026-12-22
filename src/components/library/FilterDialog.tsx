import { useState } from "react";
import { Dialog, useFresh } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/Controls";
import { X } from "@/components/icons";
import { ALL_PLATFORMS, DEFAULT_FILTERS, type LibraryFilters, type SavedView, type SortKey } from "@/stores/settings";
import { SORT_LABELS } from "@/utils/library";
import { platformName } from "@/utils/platforms";
import type { Platform } from "@/types";

interface Props {
  open: boolean;
  onClose: () => void;
  sort: SortKey;
  filters: LibraryFilters;
  genres: string[];
  onApply: (sort: SortKey, filters: LibraryFilters) => void;
  onSaveView: (name: string, sort: SortKey, filters: LibraryFilters) => void;
  /** Views saved earlier: picking one fills in its sort and filters. */
  views?: SavedView[];
  onDeleteView?: (id: string) => void;
  lockStatus?: boolean;
}

export function FilterDialog({ open, onClose, sort, filters, genres, onApply, onSaveView, views = [], onDeleteView, lockStatus }: Props) {
  const [s, setS] = useState(sort);
  const [f, setF] = useState(filters);
  const [viewName, setViewName] = useState("");
  useFresh(open, () => {
    setS(sort);
    setF(filters);
    setViewName("");
  });

  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const apply = () => {
    onApply(s, f);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Filter and sort"
      wide
      footer={
        <>
          <button className="btn btn--ghost" onClick={() => { setS("alpha"); setF(DEFAULT_FILTERS); }}>
            Clear all
          </button>
          <button className="btn btn--primary" onClick={apply} data-autofocus>
            Show results
          </button>
        </>
      }
    >
      {views.length > 0 && (
        <fieldset className="lib-views">
          <legend className="card__title">Saved views</legend>
          <div className="lib-views__list">
            {views.map((v) => (
              <span key={v.id} className="lib-views__item">
                <button
                  type="button"
                  className="chip"
                  aria-pressed={v.sort === s && JSON.stringify(v.filters) === JSON.stringify(f)}
                  onClick={() => {
                    setS(v.sort);
                    setF(v.filters);
                  }}
                >
                  {v.name}
                </button>
                {onDeleteView && (
                  <IconButton size="sm" label={`Delete the view ${v.name}`} onClick={() => onDeleteView(v.id)}>
                    <X size={14} />
                  </IconButton>
                )}
              </span>
            ))}
          </div>
        </fieldset>
      )}
      <div className="split" style={{ gap: 32 }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="card__title">Sort</legend>
          {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
            <label key={k} className="check" style={{ display: "flex" }}>
              <input type="radio" name="sort" checked={s === k} onChange={() => setS(k)} />
              {SORT_LABELS[k]}
            </label>
          ))}
        </fieldset>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {!lockStatus && (
            <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="card__title">Status</legend>
              {(
                [
                  ["all", "All games"],
                  ["installed", "Installed"],
                  ["notInstalled", "Not installed"],
                ] as const
              ).map(([v, label]) => (
                <label key={v} className="check" style={{ display: "flex" }}>
                  <input type="radio" name="status" checked={f.status === v} onChange={() => setF({ ...f, status: v })} />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="card__title">Activity</legend>
            {(
              [
                ["any", "Any"],
                ["recent", "Played in the last 2 weeks"],
                ["never", "Never played"],
              ] as const
            ).map(([v, label]) => (
              <label key={v} className="check" style={{ display: "flex" }}>
                <input type="radio" name="played" checked={f.played === v} onChange={() => setF({ ...f, played: v })} />
                {label}
              </label>
            ))}
            <label className="check" style={{ display: "flex", marginTop: 6 }}>
              <input type="checkbox" checked={f.favoritesOnly} onChange={(e) => setF({ ...f, favoritesOnly: e.target.checked })} />
              Favourites only
            </label>
          </fieldset>
        </div>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="card__title">Platform</legend>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
          {ALL_PLATFORMS.map((p) => (
            <label key={p} className="check">
              <input type="checkbox" checked={f.platforms.includes(p)} onChange={() => setF({ ...f, platforms: toggle<Platform>(f.platforms, p) })} />
              {platformName(p)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="card__title">Genre</legend>
        {genres.length === 0 ? (
          <p className="faint">Genres show up once game details are downloaded</p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
            {genres.map((g) => (
              <label key={g} className="check">
                <input type="checkbox" checked={f.genres.includes(g)} onChange={() => setF({ ...f, genres: toggle(f.genres, g) })} />
                {g}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="field">
        <label htmlFor="save-view">Save these settings as a view</label>
        <div style={{ display: "flex", gap: 8 }}>
          <input id="save-view" className="input" placeholder="Unplayed RPGs" value={viewName} maxLength={40} onChange={(e) => setViewName(e.target.value)} />
          <button
            className="btn"
            disabled={!viewName.trim()}
            onClick={() => {
              onSaveView(viewName.trim(), s, f);
              setViewName("");
            }}
          >
            Save view
          </button>
        </div>
      </div>
    </Dialog>
  );
}
