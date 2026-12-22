// GTA VI hub: every setting a build has of its own, under Build settings. Rust reads and writes them (gta/options.rs).
import { useDeferredValue, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, MagnifyingGlass } from "@/components/icons";
import { Chips } from "@/components/ui/Chips";
import { Dial } from "@/components/ui/Controls";
import { Fold } from "@/components/ui/Fold";
import { Select } from "@/components/ui/Select";
import { SettingRow, matchesSearch } from "@/components/ui/SettingRow";
import { Swap } from "@/components/ui/Swap";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import type { GtaBuildOption, GtaHub, GtaProjectView } from "@/types";
import { gk } from "./shared";

const GROUPS: [GtaBuildOption["group"], string][] = [
  ["frames", "Upscaling and frames"],
  ["picture", "Picture"],
  ["detail", "Detail"],
  ["light", "Light and shadows"],
  ["hdr", "HDR"],
  ["camera", "Camera"],
  ["controls", "Controls"],
  ["overlay", "Menu and overlay"],
  ["memory", "Speed and memory"],
  ["other", "More"],
];
type View = GtaBuildOption["group"] | "changed";
/** One change after the other, in the order they were made. */
let line: Promise<unknown> = Promise.resolve();

/** More rows than this at once is a wall nobody reads. */
const MOST = 40;

const nameOf = (o: GtaBuildOption, v: string) => o.values.find(([x]) => x === v)?.[1] ?? v;
const idOf = (o: GtaBuildOption) => `${o.file}:${o.key}`;

/** What an untouched setting does: follows the hub's game settings, or stays the build's own. */
export function untouched(o: GtaBuildOption) {
  if (o.shared !== null) return `Game settings (${nameOf(o, o.shared)})`;
  return o.default && nameOf(o, o.default).toLowerCase() !== "default" ? `Build's own (${nameOf(o, o.default)})` : "Build's own";
}

/** Tested ones first; the order the build lists them in otherwise. */
export function pickOptions(all: GtaBuildOption[], view: View, q: string) {
  const found = q
    ? all.filter((o) => matchesSearch(q, `${o.label} ${o.about ?? ""} ${o.key.replace(/_/g, " ")}`))
    : all.filter((o) => (view === "changed" ? o.value !== null : o.group === view));
  return [...found.filter((o) => !o.untested), ...found.filter((o) => o.untested)];
}

function Option({ o, set }: { o: GtaBuildOption; set: (v: string | null) => void }) {
  if (o.number) {
    const [min, max, step, unit] = o.number;
    return (
      <SettingRow label={o.label} desc={o.about ?? undefined}>
        <Dial value={o.value === null ? null : Number(o.value)} min={min} max={max} step={step} unit={unit} label={o.label} defaultLabel={untouched(o)} defaultAt={(o.shared ?? o.default) === null ? undefined : Number(o.shared ?? o.default)} onChange={(v) => set(v === null ? null : String(v))} />
      </SettingRow>
    );
  }
  return (
    <SettingRow label={o.label} desc={o.about ?? undefined}>
      <Select className="input" aria-label={o.label} value={o.value === null ? "own" : `v${o.value}`} onChange={(e) => set(e.target.value === "own" ? null : e.target.value.slice(1))}>
        <option value="own">{untouched(o)}</option>
        {o.values
          .filter(([v]) => v.toLowerCase() !== "default")
          .map(([v, l]) => (
            <option key={v} value={`v${v}`}>{l}</option>
          ))}
      </Select>
    </SettingRow>
  );
}

/** The key of a build's settings: the hub's own few are part of what it shows. */
export const optionsKey = (hub: GtaHub, p: GtaProjectView | undefined) => {
  const s = hub.settings;
  return ["gta", "options", p?.id, p?.installed?.version, s.resolution, s.frameRate, s.frameGen, s.upscale, s.windowMode, s.console, s.gpu];
};

export function useBuildOptions(hub: GtaHub, p: GtaProjectView | undefined) {
  return useQuery({ queryKey: optionsKey(hub, p), queryFn: () => api.gtaBuildOptions(p!.id), enabled: !!p?.installed, placeholderData: keepPreviousData });
}

export function AllSettings({ hub, p }: { hub: GtaHub; p: GtaProjectView }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("frames");
  const [typed, setTyped] = useState("");
  const [more, setMore] = useState(false);
  const q = useDeferredValue(typed.trim());
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const key = optionsKey(hub, p);
  const { data } = useBuildOptions(hub, p);
  const all = useMemo(() => data ?? [], [data]);
  const changed = all.filter((o) => o.value !== null).length;
  const chips = useMemo(
    () => [
      ...(changed ? [{ value: "changed" as View, label: "Changed", n: changed }] : []),
      ...GROUPS.map(([value, label]) => ({ value: value as View, label, n: all.filter((o) => o.group === value).length })).filter((c) => c.n > 0),
    ],
    [all, changed],
  );
  if (!data) return null;
  const none = !all.length;
  const now = chips.some((c) => c.value === view) ? view : (chips.find((c) => c.value !== "changed")?.value ?? view);
  const found = pickOptions(all, now, q);
  const shown = more ? found : found.slice(0, MOST);
  const tested = shown.filter((o) => !o.untested);
  const untested = shown.filter((o) => o.untested);
  const set = (o: GtaBuildOption) => (value: string | null) => {
    // Shown at once, so a list never flips back while the file is written.
    void qc.cancelQueries({ queryKey: ["gta", "options", p.id] });
    qc.setQueryData<GtaBuildOption[]>(key, (old) => old?.map((x) => (idOf(x) === idOf(o) ? { ...x, value } : x)));
    const mine = line.then(() => api.gtaBuildOptionSet(p.id, o.file, o.key, value));
    const last = mine.catch(() => {});
    line = last;
    mine
      .catch((e) => toast({ title: "Couldn't change it", body: String((e as Error)?.message ?? e), tone: "danger" }))
      .finally(() => {
        // Another change is waiting: it reads everything again once it's written.
        if (line !== last) return;
        qc.invalidateQueries({ queryKey: ["gta", "options", p.id] });
        qc.invalidateQueries({ queryKey: ["gta", "config", p.id] });
        qc.invalidateQueries({ queryKey: gk.hub });
      });
  };
  const rows = (list: GtaBuildOption[]) => list.map((o) => <Option key={idOf(o)} o={o} set={set(o)} />);
  // Named after the settings in it, so builds that share them only change their values.
  const kind = q ? "search" : now === "changed" ? `changed ${p.id}` : `${now} ${all.filter((o) => o.group === now).map(idOf).join(" ")}`;

  return (
    <div className="gall" data-open={(open && !none) || undefined}>
      {none ? (
        <p className="gall__head gall__head--none">{p.name} keeps the rest of its settings in its own window</p>
      ) : (
        <button className="gall__head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="gall__title">All settings</span>
          <span className="gall__n">
            {all.length} from {p.name}
            {changed > 0 && ` with ${changed} changed`}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
      <Fold open={open && !none}>
        <div className="gall__body">
          <div className="search gall__search">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <input
              className="input"
              type="search"
              placeholder={`Search ${all.length} settings`}
              aria-label={`Search ${p.name}'s settings`}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setMore(false);
              }}
            />
          </div>
          {!q && (
            <Chips<View>
              label="Kind of setting"
              value={now}
              onChange={(v) => {
                setView(v);
                setMore(false);
              }}
              options={chips}
            />
          )}
          <div className="card gbuildset__card">
            <Swap id={kind} at={q ? undefined : chips.findIndex((c) => c.value === now)} glide>
              <div data-morph="height">
                {!found.length && <p className="gnote gall__note">Nothing called that in {p.name}</p>}
                {tested.length > 0 && rows(tested)}
                {untested.length > 0 && (
                  <>
                    <p className="gnote gall__note">{p.name}'s makers don't know yet what these change</p>
                    {rows(untested)}
                  </>
                )}
                {found.length > shown.length && (
                  <button className="btn btn--ghost gall__more" onClick={() => setMore(true)}>
                    Show {found.length - shown.length} more
                  </button>
                )}
              </div>
            </Swap>
          </div>
        </div>
      </Fold>
    </div>
  );
}
