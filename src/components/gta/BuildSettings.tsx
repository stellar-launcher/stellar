// GTA VI hub: per-build settings, written to the build's own files or passed as launch variables.
import { Chips } from "@/components/ui/Chips";
import { useMemo, useState, type ReactNode } from "react";
import { Select } from "@/components/ui/Select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { Dial, Segmented, Switch } from "@/components/ui/Controls";
import { CheckCircle, Desktop, GameController, Globe, ImageIcon, Layers, Lightning, Sparkles, Speedometer, TuningSquare, Users, VideoMemory, WindowMaximise, X, type AppIcon } from "@/components/icons";
import { Dialog } from "@/components/ui/Dialog";
import { Fold } from "@/components/ui/Fold";
import { useSettings } from "@/stores/settings";
import { GpuLogo } from "@/components/game/PlatformLogo";
import { SettingRow } from "@/components/ui/SettingRow";
import type { GtaHub, GtaProjectView } from "@/types";
import { ProjectArt, currentProject, gk, shortGpu, useSaveSettings } from "./shared";
import { SETTING_WHAT, STEP_NAMES, bareKey, buildKeys, buildValueLabel, changeRows, fitWhy, hubValues, pcStep, recommend, screenNote, stepBlocked, thisPc, type Rec } from "./recommend";
import { LaunchOptions } from "./Projects";

type File = "options" | "settings" | "menu" | "userenv" | "darner" | "justcity" | "env";
type Def =
  | { kind: "select"; file: File; key: string; label: string; desc?: string; options: [string, string][]; fallback?: string }
  | { kind: "toggle"; file: File; key: string; label: string; desc?: string; on?: string; off?: string | null; fallback?: boolean }
  | { kind: "amount"; file: File; key: string; label: string; desc?: string; min: number; max: number; step: number; unit: string; defaultAt?: number };
type Group = "display" | "frames" | "memory";

const DEFAULT = "";
const CNF: Record<Group, Def[]> = {
  display: [
    { kind: "select", file: "menu", key: "perf_overlay", label: "Performance overlay", options: [[DEFAULT, "Game default"], ["0", "Off"], ["mini", "Small"], ["1", "Full"]] },
    { kind: "select", file: "menu", key: "style", label: "Menu style", options: [[DEFAULT, "Game default"], ["new", "New"], ["classic", "Classic"]] },
    { kind: "select", file: "menu", key: "text", label: "Menu text size", options: [[DEFAULT, "Game default"], ["small", "Small"], ["medium", "Medium"], ["large", "Large"], ["xlarge", "Extra large"]] },
    { kind: "select", file: "menu", key: "controls", label: "Controls", options: [[DEFAULT, "Automatic"], ["mnk", "Mouse and keyboard"], ["pad", "Controller"]] },
    { kind: "select", file: "menu", key: "prompts", label: "Button prompts", options: [[DEFAULT, "Automatic"], ["xbox", "Xbox"], ["playstation", "PlayStation"], ["keys", "Keyboard"]] },
  ],
  frames: [
    { kind: "select", file: "settings", key: "frame_generator", label: "Frame generator", options: [[DEFAULT, "Automatic"], ["dlss", "DLSS"], ["fsr", "FSR"], ["xess", "XeSS"]] },
    { kind: "select", file: "settings", key: "reflex", label: "Low latency", options: [[DEFAULT, "Game default"], ["off", "Off"], ["on", "On"], ["boost", "On and boost"]] },
    { kind: "toggle", file: "userenv", key: "LARP_MFG_UNLOCKER", label: "Unlock multi frame generation", desc: "For cards that support 3x and 4x" },
    { kind: "toggle", file: "userenv", key: "LARP_HDR", label: "HDR" },
  ],
  memory: [
    { kind: "amount", file: "options", key: "stream_budget", label: "Streaming budget", desc: "Lower it if your card runs out of memory", min: 1000, max: 8000, step: 250, unit: "MB", defaultAt: 6236 },
    { kind: "amount", file: "menu", key: "card_budget", label: "Graphics memory budget", desc: "How much of your card's memory the game may use", min: 2048, max: 24576, step: 512, unit: "MB" },
  ],
};

const DARNER: Record<Group, Def[]> = {
  display: [],
  frames: [
    { kind: "select", file: "darner", key: "DARNER_REFLEX", label: "Reflex", options: [[DEFAULT, "Off"], ["on", "On"], ["boost", "On and boost"]] },
  ],
  memory: [
    { kind: "amount", file: "darner", key: "DARNER_VRAM_BUDGET_MB", label: "Graphics memory budget", desc: "Game default uses what Windows allows", min: 2048, max: 24576, step: 512, unit: "MB" },
    { kind: "select", file: "darner", key: "DARNER_TEXTURE_QUALITY", label: "Texture quality", options: [[DEFAULT, "Full"], ["high", "High"], ["medium", "Medium"], ["half", "Half"], ["low", "Low"]] },
  ],
};

const JUSTCITY: Record<Group, Def[]> = {
  display: [
    { kind: "select", file: "justcity", key: "DARNER_MENU_DETAIL", label: "Detail", options: [[DEFAULT, "Game default"], ["potato", "Lowest"], ["performance", "Performance"], ["balanced", "Balanced"], ["quality", "Quality"]] },
  ],
  frames: [
    { kind: "select", file: "justcity", key: "DARNER_REFLEX", label: "Reflex", options: [[DEFAULT, "Off"], ["1", "On"], ["2", "On and boost"]] },
  ],
  memory: [
    { kind: "amount", file: "justcity", key: "DARNER_VRAM_BUDGET_MB", label: "Graphics memory budget", desc: "Game default uses what Windows allows", min: 2048, max: 24576, step: 512, unit: "MB" },
    { kind: "select", file: "justcity", key: "DARNER_TEXTURE_QUALITY", label: "Texture quality", options: [[DEFAULT, "Full"], ["high", "High"], ["medium", "Medium"], ["half", "Half"], ["low", "Low"]] },
  ],
};

const VODKA: Record<Group, Def[]> = {
  display: [],
  frames: [{ kind: "toggle", file: "env", key: "LARP_MFG_UNLOCKER", label: "Unlock multi frame generation" }],
  memory: [],
};

const SCHEMA: Record<string, Record<Group, Def[]>> = { larpcity: CNF, "larp-amd": CNF, cnf: CNF, darner: DARNER, justcity: JUSTCITY, vodka: VODKA };
const GROUPS: { value: Group | "launch"; label: string }[] = [
  { value: "display", label: "Display" },
  { value: "frames", label: "Frames" },
  { value: "memory", label: "Memory" },
  { value: "launch", label: "Launch" },
];

/** Hint under a setting that doesn't fit this PC: what fits, with a Use it button. */
export function FitHint({ value, onUse }: { value: string; onUse: () => void }) {
  return (
    <span className="gfade" key={value}>
      {value} suits this PC better{" "}
      <button className="glink" onClick={onUse}>
        Use it
      </button>
    </span>
  );
}

function Row({ d, value: raw, set, fit }: { d: Def; value: string | undefined; set: (v: string | null) => void; fit?: string | null }) {
  // Builds write "default" for "use the game's own value"; that is the same as no line at all.
  const value = raw === undefined || raw.trim().toLowerCase() === "default" ? undefined : raw;
  let control: ReactNode;
  if (d.kind === "select") {
    control = (
      <Select className="input" aria-label={d.label} value={value ?? (d.options.some(([v]) => v === DEFAULT) ? DEFAULT : d.fallback ?? "")} onChange={(e) => set(e.target.value || null)}>
        {d.options.map(([v, l]) => (
          <option key={v || "default"} value={v}>{l}</option>
        ))}
      </Select>
    );
  } else if (d.kind === "toggle") {
    const on = value === undefined ? !!d.fallback : value !== (d.off ?? "0") && value !== "";
    control = <Switch checked={on} label={d.label} onChange={(v) => set(v ? d.on ?? "1" : d.off ?? null)} />;
  } else {
    const n = value !== undefined && /^\d+$/.test(value) ? Number(value) : null;
    control = <Dial value={n} min={d.min} max={d.max} step={d.step} unit={d.unit} defaultAt={d.defaultAt} label={d.label} defaultLabel="Game default" onChange={(v) => set(v === null ? null : String(v))} />;
  }
  // Recommended value when it differs (undefined: not set by the recommendation; null: left to the game).
  const differs = fit !== undefined && (value ?? null) !== fit;
  return (
    <SettingRow label={d.label} desc={differs ? <FitHint value={buildValueLabel(d.key, fit)} onUse={() => void set(fit ?? null)} /> : d.desc}>
      {control}
    </SettingRow>
  );
}


/** Applies a recommendation: the hub's game settings, then the memory settings of the build in view. */
function useApplyRec(hub: GtaHub) {
  const [busy, setBusy] = useState(false);
  const save = useSaveSettings(hub);
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const apply = async (p: GtaProjectView, rec: Rec, name: string) => {
    setBusy(true);
    try {
      // The hub settings first: if they didn't save (the toast already said so), stop there.
      if ((await save(hubValues(rec))) === null) return;
      for (const k of buildKeys(p.id, rec)) await api.gtaBuildConfigSet(p.id, k.file, k.key, k.value);
      toast({ title: `${name} settings applied`, body: "Every build uses them the next time it starts", tone: "ok" });
    } catch (e) {
      toast({ title: "Couldn't apply them", body: String((e as Error)?.message ?? e), tone: "danger" });
    } finally {
      await qc.invalidateQueries({ queryKey: ["gta", "config", p.id] });
      qc.invalidateQueries({ queryKey: ["gta", "health"] });
      setBusy(false);
    }
  };
  return { busy, apply };
}

const UPSCALES: Rec["upscale"][] = ["performance", "balanced", "quality"];

const friendly = (key: string) => {
  const s = key.replace(/[_.]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** What the profile that fits this PC would set on a build, using the build's advice for the upscaler mode. */
function useFit(hub: GtaHub, p: GtaProjectView | undefined) {
  const pc = useMemo(() => thisPc(hub), [hub]);
  const cfg = useQuery({ queryKey: ["gta", "config", p?.id], queryFn: () => api.gtaBuildConfig(p!.id), enabled: !!p?.installed });
  const advice = useQuery({ queryKey: ["gta", "advice", p?.id, p?.installed?.version], queryFn: () => api.gtaBuildAdvice(p!.id), enabled: !!p?.installed && ["larpcity", "larp-amd", "cnf"].includes(p.id), staleTime: 10 * 60_000 });
  const fit = pcStep(pc);
  const base = recommend(pc);
  if (!p?.installed || fit === null || !base || !cfg.isSuccess) return null;
  const told = advice.data?.changes ?? [];
  const upscale = told.find((c) => c.key === "upscaler_mode" && UPSCALES.includes(c.to as Rec["upscale"]));
  const rec: Rec = upscale ? { ...base, upscale: upscale.to as Rec["upscale"] } : base;
  const diff = changeRows(hub.settings, cfg.data, p.id, rec).filter((r) => !r.same);
  return { pc, fit, rec, diff, card: shortGpu(pc.gpu ?? undefined) ?? "graphics card" };
}

/** Each setting's picture on its tile, by its key without the build file. */
const SETTING_ICON: Record<string, AppIcon> = {
  console: GameController,
  resolution: Desktop,
  upscale: Sparkles,
  windowMode: WindowMaximise,
  frameRate: Speedometer,
  frameGen: Layers,
  stream_budget: Globe,
  card_budget: VideoMemory,
  DARNER_VRAM_BUDGET_MB: VideoMemory,
  DARNER_REFLEX: Lightning,
  DARNER_TEXTURE_QUALITY: ImageIcon,
};

/** Order of the tiles, four to a row. */
const TILE_ORDER = ["resolution", "upscale", "windowMode", "console", "frameRate", "frameGen", "DARNER_REFLEX", "stream_budget", "card_budget", "DARNER_VRAM_BUDGET_MB", "DARNER_TEXTURE_QUALITY"];
const order = (key: string) => {
  const i = TILE_ORDER.indexOf(bareKey(key));
  return i < 0 ? TILE_ORDER.length : i;
};

/** Shorter names where the full one doesn't fit a tile. */
const TILE_LABEL: Record<string, string> = { card_budget: "Graphics memory", DARNER_VRAM_BUDGET_MB: "Graphics memory" };

/** One setting tile: picture, name and the value the profile sets. */
function SetTile({ icon: Icon, label, value, what }: { icon: AppIcon; label: string; value: string; what?: string }) {
  return (
    <li className="grec-tile" data-tip={what} aria-description={what}>
      <span className="grec-tile__icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <span className="grec-tile__label">{label}</span>
      <span className="grec-tile__value">{value}</span>
    </li>
  );
}

/** The recommended settings window: profile picker, then every setting the profile sets as tiles. */
function RecDialog({ hub, p, open, onClose }: { hub: GtaHub; p: GtaProjectView; open: boolean; onClose: () => void }) {
  const pc = useMemo(() => thisPc(hub), [hub]);
  const fit = pcStep(pc);
  const [step, setStep] = useState<number | null>(null);
  const cfg = useQuery({ queryKey: ["gta", "config", p.id], queryFn: () => api.gtaBuildConfig(p.id), enabled: !!p.installed });
  const advice = useQuery({ queryKey: ["gta", "advice", p.id, p.installed?.version], queryFn: () => api.gtaBuildAdvice(p.id), enabled: !!p.installed && ["larpcity", "larp-amd", "cnf"].includes(p.id), staleTime: 10 * 60_000 });
  const { busy, apply } = useApplyRec(hub);
  if (fit === null) return null;
  const now = step ?? fit;
  const base = recommend(pc, now - fit);
  if (!base) return null;
  // The build's own advice from player reports wins where it covers the same setting.
  const told = advice.data?.changes ?? [];
  const upscale = told.find((c) => c.key === "upscaler_mode" && UPSCALES.includes(c.to as Rec["upscale"]));
  const rec: Rec = upscale && now === fit ? { ...base, upscale: upscale.to as Rec["upscale"] } : base;
  const rows = changeRows(hub.settings, cfg.data, p.id, rec);
  const diff = rows.filter((r) => !r.same);
  const card = shortGpu(pc.gpu ?? undefined) ?? "graphics card";
  const gb = (mb: number | null) => (mb ? `${Math.round(mb / 1024)} GB` : null);
  const why = now === fit ? fitWhy(pc, card) : now < fit ? `Lighter than ${STEP_NAMES[fit]} for a steadier frame rate` : `Sharper than ${STEP_NAMES[fit]} so expect a lower frame rate`;
  const screen = screenNote(rec);
  // Keep the note's line for all profiles when any has one, so the window height stays constant.
  const anyScreen = STEP_NAMES.some((_, i) => {
    const r = recommend(pc, i - fit);
    return !!r && !!screenNote(r);
  });
  const extra = told.filter((c) => c !== upscale).slice(0, 4);
  const facts = [
    [shortGpu(pc.gpu ?? undefined), ""],
    [gb(pc.vramMb), "graphics memory"],
    [gb(pc.ramMb), "memory"],
    [pc.screen ? `${pc.screen.w} × ${pc.screen.h}` : null, "screen"],
  ].filter(([v]) => v) as [string, string][];
  const close = () => {
    onClose();
    setStep(null);
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Recommended settings"
      className="grec-dlg"
      footer={
        <>
          <span className="gbar__spacer" />
          <button className="btn btn--ghost" onClick={close}>
            Close
          </button>
          {diff.length > 0 && (
            <button className="btn btn--primary" disabled={busy} onClick={() => apply(p, rec, STEP_NAMES[now]).then(close)}>
              Apply {diff.length} {diff.length === 1 ? "change" : "changes"}
            </button>
          )}
        </>
      }
    >
      <div className="grec-dlg__body">
        <div className="grec-dlg__head">
          {/* Every line keeps one height whichever profile is picked, so the window never resizes */}
          <p className="grec-dlg__eyebrow gpu-mark">
            {now === fit ? `Made for your ${card}` : `${STEP_NAMES[fit]} is made for your ${card}`}
            <GpuLogo vendor={pc.vendor} size={16} />
          </p>
          <div className="grec-dlg__step">{STEP_NAMES[now]}</div>
          <p className="grec-dlg__why" title={why ?? undefined}>{why}</p>
          {anyScreen && <p className="grec-dlg__screen">{screen ?? "\u00a0"}</p>}
          <ul className="grec-dlg__pc" aria-label="This PC">
            {facts.map(([v, k]) => (
              <li key={k || v} className={k ? undefined : "gpu-mark"}>
                {!k && <GpuLogo vendor={pc.vendor} size={15} />}
                <b>{v}</b> {k}
              </li>
            ))}
          </ul>
        </div>

        <Segmented
          label="Profile"
          value={String(now)}
          onChange={(v) => setStep(Number(v) === fit ? null : Number(v))}
          options={STEP_NAMES.map((name, i) => {
            const blocked = stepBlocked(pc, i);
            return { value: String(i), label: name, disabled: !!blocked, tip: blocked ?? (i === fit ? `Made for your ${card}` : undefined) };
          })}
        />

        <ul className="grec-tiles" aria-label={`What ${STEP_NAMES[now]} sets`}>
          {[...rows].sort((x, y) => order(x.key) - order(y.key)).map((r) => (
            <SetTile key={r.key} icon={SETTING_ICON[bareKey(r.key)] ?? TuningSquare} label={TILE_LABEL[bareKey(r.key)] ?? r.label} value={r.to} what={SETTING_WHAT[bareKey(r.key)]} />
          ))}
        </ul>

        {extra.length > 0 && (
          <section className="grec-dlg__sec" aria-labelledby="grec-extra">
            <h3 id="grec-extra" className="grec-dlg__h">{p.name}'s players also suggest</h3>
            <ul className="grec-tiles">
              {extra.map((c) => (
                <SetTile key={c.key} icon={Users} label={friendly(c.key)} value={c.to} what={c.why || undefined} />
              ))}
            </ul>
            <p className="grec-dlg__quiet">Set these in {p.name}'s F10 menu</p>
          </section>
        )}
      </div>
    </Dialog>
  );
}

/** Recommended settings row in This PC: shows the fitting profile and applies it in one click. */
export function RecommendRow({ hub, p }: { hub: GtaHub; p: GtaProjectView }) {
  const [open, setOpen] = useState(false);
  const f = useFit(hub, p);
  const { busy, apply } = useApplyRec(hub);
  if (!f) return null;
  const gb = f.pc.vramMb ? ` with ${Math.round(f.pc.vramMb / 1024)} GB` : "";
  return (
    <>
      <SettingRow id="recommended" label="Recommended settings" desc={`${STEP_NAMES[f.fit]} fits your ${f.card}${gb}`}>
        {f.diff.length ? (
          <span className="grec__count gfade" key={f.diff.length}>
            {f.diff.length} {f.diff.length === 1 ? "change" : "changes"}
          </span>
        ) : (
          <span className="gstate is-ok">
            <CheckCircle size={15} weight="fill" /> Set
          </span>
        )}
        <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)}>
          Details
        </button>
        {f.diff.length > 0 && (
          <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => apply(p, f.rec, STEP_NAMES[f.fit])}>
            Apply
          </button>
        )}
      </SettingRow>
      <RecDialog hub={hub} p={p} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Recommended settings under the hub's checks, until closed with the cross. */
export function RecommendLine({ hub, active }: { hub: GtaHub; active: boolean }) {
  const { current } = currentProject(hub);
  const [open, setOpen] = useState(false);
  const f = useFit(hub, current);
  const { busy, apply } = useApplyRec(hub);
  const hidden = useSettings((st) => st.s.gtaRecHidden);
  const setSetting = useSettings((st) => st.set);
  const toast = useUi((s) => s.toast);
  // The last reading stays on the line while it folds away, so it doesn't empty as it goes.
  const [last, setLast] = useState(f);
  if (f && f !== last && (f.diff.length !== last?.diff.length || f.fit !== last?.fit || f.card !== last?.card)) setLast(f);
  const shown = active && !hidden && !!current && !!f;
  const g = f ?? last;
  const n = g?.diff.length ?? 0;
  const hide = () => {
    setSetting("gtaRecHidden", true);
    toast({ title: "Recommended settings hidden", body: "They're kept in Settings under This PC", action: { label: "Undo", run: () => setSetting("gtaRecHidden", false) } });
  };
  return (
    <>
      {/* Play tab only; moves with the health line (GtaHub's bannerMove). */}
      {active && (
        <Fold open={shown} className="grecfold">
          {g && current && (
            <div className="grecline" data-set={n ? undefined : ""}>
              {n ? <TuningSquare size={18} className="grecline__mark" aria-hidden="true" /> : <CheckCircle size={18} weight="fill" className="grecline__mark is-ok" aria-hidden="true" />}
              <span className="grecline__say">{n ? "Recommended settings" : "Recommended settings are on"}</span>
              <span className="grecline__more">
                {n ? `${n} ${n === 1 ? "change" : "changes"} would suit your ${g.card}` : `${STEP_NAMES[g.fit]} made for your ${g.card}`}
              </span>
              {n > 0 && (
                <button className="grecline__act is-strong" disabled={busy} onClick={() => apply(current, g.rec, STEP_NAMES[g.fit])}>
                  Apply
                </button>
              )}
              <button className="grecline__act" onClick={() => setOpen(true)}>
                Options
              </button>
              <button className="grecline__x" aria-label="Hide recommended settings" data-tip="Hide" onClick={hide}>
                <X size={14} />
              </button>
            </div>
          )}
        </Fold>
      )}
      {current && <RecDialog hub={hub} p={current} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Per-build settings: pick a build, then its Display, Frames, Memory and Launch settings. */
export function BuildSettings({ hub }: { hub: GtaHub }) {
  const installed = hub.projects.filter((p) => p.installed);
  const [pick, setPick] = useState<string | null>(null);
  const p: GtaProjectView | undefined = installed.find((x) => x.id === pick) ?? installed.find((x) => x.id === hub.settings.defaultProject) ?? installed[0];
  const schema = p ? SCHEMA[p.id] : undefined;
  const groups = useMemo(() => GROUPS.filter((g) => g.value === "launch" || (schema && schema[g.value].length > 0)), [schema]);
  const [group, setGroup] = useState<Group | "launch">("display");
  const tab = groups.some((g) => g.value === group) ? group : groups[0].value;
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const cfg = useQuery({ queryKey: ["gta", "config", p?.id], queryFn: () => api.gtaBuildConfig(p!.id), enabled: !!p });

  if (!p) return <p className="gnote">Install a build to change its settings</p>;
  // What fits this PC for this build's own memory settings, shown as hints on their rows.
  const fitRec = recommend(thisPc(hub));
  const fits = new Map(fitRec ? buildKeys(p.id, fitRec).map((k) => [`${k.file}:${k.key}`, k.value] as const) : []);
  const key = ["gta", "config", p.id];
  const set = (d: Def) => (v: string | null) => {
    // Shown at once, so a switch or a list never flips back while the file is written.
    qc.setQueryData(key, (old: Record<string, Record<string, string>> | undefined) => {
      const file = { ...(old?.[d.file] ?? {}) };
      if (v === null) delete file[d.key];
      else file[d.key] = v;
      return { ...(old ?? {}), [d.file]: file };
    });
    return api
      .gtaBuildConfigSet(p.id, d.file, d.key, v)
      .catch((e) => toast({ title: "Couldn't change it", body: String((e as Error)?.message ?? e), tone: "danger" }))
      .finally(() => {
        qc.invalidateQueries({ queryKey: key });
        // Launch variables live in the hub's record of the build too (Launch options shows them).
        if (d.file === "env") qc.invalidateQueries({ queryKey: gk.hub });
      });
  };

  return (
    <div className="gbuildset">
      {installed.length > 1 && (
        <Chips
          label="Build"
          value={p.id}
          onChange={setPick}
          options={installed.map((x) => ({
            value: x.id,
            className: "gchip-build",
            label: (
              <>
                <ProjectArt p={x} name={false} className="gchip-build__icon" /> {x.name}
              </>
            ),
          }))}
        />
      )}
      {/* Another build: its settings fade in where they stand, as one piece. */}
      <div className="gbuildset__body gswap" key={p.id}>
        <Segmented<Group | "launch"> label={`${p.name} settings`} value={tab} onChange={setGroup} options={groups} />
        {tab === "launch" ? (
          <LaunchOptions key={p.id + (p.installed?.version ?? "")} p={p} />
        ) : (
          <div className="card">
            {schema![tab].map((d) => (
              <Row key={d.file + d.key} d={d} value={cfg.data?.[d.file]?.[d.key]} set={set(d)} fit={fits.has(`${d.file}:${d.key}`) ? fits.get(`${d.file}:${d.key}`) : undefined} />
            ))}
          </div>
        )}
        {tab !== "launch" && <p className="gnote">Saved to {p.name}'s own settings for its next start</p>}
      </div>
    </div>
  );
}
