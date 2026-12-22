// Recommended build settings: a step from 0 (lightest) to 4, by graphics memory, class and RAM.
import type { GtaHub, GtaProfileLine, GtaProfileShared, GtaSettings } from "@/types";

export interface Pc {
  /** The GPU games run on: maker, name and memory, plus the PC's RAM, in MB. */
  vendor: string;
  gpu: string | null;
  vramMb: number | null;
  ramMb: number | null;
  /** The screen's real size in pixels. */
  screen: { w: number; h: number } | null;
}

export interface Rec {
  step: number;
  /** Always Series S: it runs smoother with these builds on every card. */
  console: "series-s";
  resolution: string;
  frameRate: 30 | 60;
  /** What the upscaler renders at. */
  upscale: "performance" | "balanced" | "quality";
  /** How much the game streams in at once, in MB; null leaves the game's own. */
  streamBudget: number | null;
  /** How much of the card's memory the game may use, in MB. */
  cardBudget: number;
  /** Frames made between the game's own: always 2x, which every maker's cards can do. */
  frameGen: 2;
  vendor: string;
}

const STEPS: Pick<Rec, "resolution" | "frameRate" | "upscale" | "streamBudget">[] = [
  { resolution: "1280x720", frameRate: 30, upscale: "performance", streamBudget: 2000 },
  { resolution: "1920x1080", frameRate: 30, upscale: "performance", streamBudget: 2500 },
  { resolution: "1920x1080", frameRate: 60, upscale: "balanced", streamBudget: 3000 },
  { resolution: "2560x1440", frameRate: 60, upscale: "quality", streamBudget: null },
  { resolution: "3840x2160", frameRate: 60, upscale: "quality", streamBudget: null },
];
const SIZES = ["1280x720", "1920x1080", "2560x1440", "3840x2160"];

/** The highest step a card's class allows, from its name; unknown names aren't held back below 1440p. */
function classCap(gpu: string | null): number {
  const n = (gpu ?? "").toUpperCase();
  const rtx = n.match(/(?:RTX|GTX)\s*(\d{1,2})(\d)0/);
  // Radeon: RX 6600, RX 7900 XTX, and the newer RX 9060 and RX 9070.
  const rx = n.match(/\bRX\s*90(\d)0/) ?? n.match(/\bRX\s*\d(\d)00/);
  const arc = n.match(/\bARC.*?\b[AB](\d)\d0/);
  const cls = rtx ? Number(rtx[2]) : rx ? Number(rx[1]) : arc ? Number(arc[1]) : null;
  if (cls === null) return 3;
  return cls <= 5 ? 2 : cls >= 8 ? 4 : 3;
}

/** The step the card's own memory has room for. */
function memoryStep(vramMb: number) {
  const gb = vramMb / 1024;
  return gb < 5.5 ? 0 : gb < 9 ? 1 : gb < 11 ? 2 : gb < 15 ? 3 : 4;
}

/** The step that fits this PC, or null when the card's memory isn't known. */
export function pcStep(pc: Pc): number | null {
  if (!pc.vramMb) return null;
  let step = memoryStep(pc.vramMb);
  step = Math.min(step, classCap(pc.gpu));
  // 1440p and up need room in RAM as well.
  if (pc.ramMb && pc.ramMb < 24 * 1024) step = Math.min(step, 2);
  return step;
}

/** What to set, `level` steps above or below what fits. */
export function recommend(pc: Pc, level = 0): Rec | null {
  const fit = pcStep(pc);
  if (fit === null || !pc.vramMb) return null;
  const step = Math.max(0, Math.min(STEPS.length - 1, fit + level));
  const s = STEPS[step];
  // Never more pixels than the screen has.
  const fits = (size: string) => {
    const [w, h] = size.split("x").map(Number);
    return !pc.screen || (w <= pc.screen.w && h <= pc.screen.h);
  };
  const resolution = [...SIZES].reverse().find((size) => SIZES.indexOf(size) <= SIZES.indexOf(s.resolution) && fits(size)) ?? SIZES[0];
  // Most of the card, leaving some for Windows and whatever else is open.
  const cardBudget = Math.max(2048, Math.min(24576, Math.floor((pc.vramMb * 0.85) / 512) * 512));
  return { ...s, step, console: "series-s", resolution, cardBudget, frameGen: 2, vendor: pc.vendor };
}

export type BuildKey = { file: string; key: string; value: string | null };

/** The hub's game settings a recommendation sets, written into whichever build starts. */
export function hubValues(rec: Rec): Partial<GtaSettings> {
  return { console: rec.console, resolution: rec.resolution, frameRate: String(rec.frameRate) as GtaSettings["frameRate"], frameGen: "2x", upscale: rec.upscale, windowMode: "fullscreen" };
}

/** What a recommendation sets that only one build family has: how much memory it may use. */
export function buildKeys(buildId: string, rec: Rec): BuildKey[] {
  // LarpCity and its family (larp-amd is the Radeon one): the same files and names.
  if (buildId === "larpcity" || buildId === "larp-amd" || buildId === "cnf") {
    return [
      { file: "options", key: "stream_budget", value: rec.streamBudget === null ? null : String(rec.streamBudget) },
      { file: "menu", key: "card_budget", value: String(rec.cardBudget) },
    ];
  }
  // Darner runs on GeForce cards only, so Reflex is there.
  if (buildId === "darner") {
    return [
      { file: "darner", key: "DARNER_REFLEX", value: "on" },
      { file: "darner", key: "DARNER_TEXTURE_QUALITY", value: rec.step === 0 ? "low" : rec.step === 1 ? "medium" : rec.step === 2 ? "high" : null },
      { file: "darner", key: "DARNER_VRAM_BUDGET_MB", value: String(rec.cardBudget) },
    ];
  }
  return [];
}

const UPSCALE_NAMES: Record<string, string> = { native: "Native", quality: "Quality", balanced: "Balanced", performance: "Performance", "ultra performance": "Ultra performance" };
export const upscaleName = (v: string) => UPSCALE_NAMES[v] ?? v;


/** This PC as the hub and the window see it. */
export function thisPc(hub: GtaHub): Pc {
  const scale = window.devicePixelRatio || 1;
  return {
    // The card the hub goes by: the player's own choice on a PC with two.
    vendor: hub.effectiveGpu,
    gpu: hub.gpu.names[0] ?? null,
    vramMb: hub.gpu.vramMb ?? null,
    ramMb: hub.ramMb ?? null,
    screen: window.screen?.width ? { w: Math.round(window.screen.width * scale), h: Math.round(window.screen.height * scale) } : null,
  };
}

/** Why the step that fits is the one it is, in a few words: what on this PC decides it. */
export function fitWhy(pc: Pc, card: string): string | null {
  const fit = pcStep(pc);
  if (fit === null || !pc.vramMb) return null;
  const gb = Math.round(pc.vramMb / 1024);
  const byMemory = memoryStep(pc.vramMb);
  if (fit === byMemory) return `${gb} GB of graphics memory has room for ${STEP_NAMES[fit]}`;
  const ram = pc.ramMb ? Math.round(pc.ramMb / 1024) : null;
  if (ram !== null && ram < 24 && fit === 2 && classCap(pc.gpu) > 2) return `${STEP_NAMES[byMemory]} needs 24 GB of memory and this PC has ${ram} GB`;
  return `${STEP_NAMES[fit]} keeps the ${card} at a steady frame rate`;
}

/** When the screen holds the resolution below what the step would use. */
export function screenNote(rec: Rec): string | null {
  const wanted = STEPS[rec.step]?.resolution;
  if (!wanted || wanted === rec.resolution) return null;
  return `Kept to ${rec.resolution.replace("x", " × ")} since that's your screen`;
}

// ------------------------------------------------------------------ the card's slider and change list

/** The steps by what they feel like, lightest first. */
export const STEP_NAMES = ["Smoothest", "Smoother", "Balanced", "Sharper", "Sharpest"] as const;
/** About how much of the card's own memory each step wants, in GB. */
export const STEP_VRAM_GB = [0, 5.5, 9, 11, 15] as const;

/** What can go wrong when a step wants more than this PC has. Only ever a note: every step can be picked. */
export function stepNote(pc: Pc, step: number): string | null {
  const need = STEP_VRAM_GB[step] ?? 0;
  const have = (pc.vramMb ?? 0) / 1024;
  if (pc.vramMb && need > have + 0.25) return `Wants about ${need} GB of graphics memory and your card has ${Math.round(have)} GB so it can stutter or crash`;
  const ram = pc.ramMb ? Math.round(pc.ramMb / 1024) : null;
  if (step >= 3 && ram !== null && ram < 24) return `Wants 24 GB of memory and this PC has ${ram} GB so it can stutter or crash`;
  return null;
}

export interface ChangeRow {
  key: string;
  label: string;
  now: string;
  to: string;
  same: boolean;
}

const CONSOLE_NAMES: Record<string, string> = { "series-s": "Series S", "series-x": "Series X" };
const WINDOW_NAMES: Record<string, string> = { fullscreen: "Full screen", windowed: "Window" };
const OWN = "Build's own";
const GAME = "Game default";
const size = (r: string) => (r ? r.replace("x", " × ") : OWN);
const mb = (v: string | null | undefined, unit: "MB" | "GB") => (v == null || v === "" ? GAME : unit === "GB" ? `${(Number(v) / 1024).toFixed(1).replace(/\.0$/, "")} GB` : `${v} MB`);
const BUILD_LABELS: Record<string, [string, (v: string | null | undefined) => string]> = {
  stream_budget: ["Streaming budget", (v) => mb(v, "MB")],
  card_budget: ["Graphics memory budget", (v) => mb(v, "GB")],
  DARNER_VRAM_BUDGET_MB: ["Graphics memory budget", (v) => mb(v, "GB")],
  DARNER_REFLEX: ["Reflex", (v) => (v ? (v === "boost" ? "On and boost" : "On") : "Off")],
  DARNER_TEXTURE_QUALITY: ["Texture quality", (v) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : "Full")],
};

/** The hub's game settings that are set, in words; the ones left to the build aren't in it. */
export function sharedRows(s: GtaProfileShared): GtaProfileLine[] {
  return [
    { key: "resolution", label: "Resolution", value: s.resolution && size(s.resolution) },
    { key: "upscale", label: "Upscaling", value: s.upscale && upscaleName(s.upscale) },
    { key: "frameRate", label: "Frame rate cap", value: s.frameRate && `${s.frameRate} fps` },
    { key: "frameGen", label: "Frame generation", value: s.frameGen && (s.frameGen === "off" ? "Off" : s.frameGen) },
    { key: "windowMode", label: "Window", value: s.windowMode && WINDOW_NAMES[s.windowMode] },
    { key: "console", label: "Console profile", value: CONSOLE_NAMES[s.console] ?? "" },
  ].filter((r) => r.value);
}

/** A build setting's value the way people read it: "13.5 GB", "On", "Game default". */
export function buildValueLabel(key: string, value: string | null | undefined) {
  const entry = BUILD_LABELS[key];
  return entry ? entry[1](value) : value ?? GAME;
}

/** The hub settings that fit this PC, read as people say them: what a row's hint shows. */
export function fitLabels(rec: Rec): Partial<Record<"console" | "windowMode" | "resolution" | "frameRate" | "frameGen" | "upscale", string>> {
  return {
    console: CONSOLE_NAMES[rec.console],
    windowMode: WINDOW_NAMES.fullscreen,
    resolution: size(rec.resolution),
    frameRate: `${rec.frameRate} fps`,
    frameGen: "2x",
    upscale: upscaleName(rec.upscale),
  };
}

/** What each setting does, in a few words; build settings go by their own key, without the file. */
export const SETTING_WHAT: Record<string, string> = {
  console: "Which console the game copies, Series S is the lighter one",
  resolution: "The size the game shows at on your screen",
  upscale: "Draws fewer pixels then sharpens them, Performance is the fastest",
  windowMode: "Full screen gives the game your whole screen and the best frame rate",
  frameRate: "The most frames the game makes each second",
  frameGen: "Adds a made up frame between each real one so motion looks smoother",
  stream_budget: "How much of the world loads in at once, lower it if the game stutters",
  card_budget: "How much of your card's memory the game may use",
  DARNER_VRAM_BUDGET_MB: "How much of your card's memory the game may use",
  DARNER_REFLEX: "Cuts the delay between your mouse or controller and the screen",
  DARNER_TEXTURE_QUALITY: "How sharp surfaces look, lower uses less graphics memory",
  frame_generator: "Which maker's frame generation the build uses",
  reflex: "Cuts the delay between your mouse or controller and the screen",
  LARP_MFG_UNLOCKER: "Lets cards that can do 3x and 4x frame generation use it",
  LARP_HDR: "Brighter highlights and deeper colour on an HDR screen",
  DARNER_MENU_DETAIL: "How much detail the world is drawn with",
};

/** A change row's key without the build file in front: "menu:card_budget" is "card_budget". */
export const bareKey = (key: string) => key.split(":").pop()!;

type Config = Record<string, Record<string, string>> | undefined;

/** Each setting a recommendation touches: what it is now and what it would be. */
export function changeRows(settings: GtaSettings, config: Config, buildId: string, rec: Rec): ChangeRow[] {
  const hub = hubValues(rec);
  const rows: ChangeRow[] = [
    { key: "console", label: "Console profile", now: CONSOLE_NAMES[settings.console] ?? settings.console, to: CONSOLE_NAMES[hub.console!], same: settings.console === hub.console },
    { key: "resolution", label: "Resolution", now: size(settings.resolution), to: size(hub.resolution!), same: settings.resolution === hub.resolution },
    { key: "frameRate", label: "Frame rate cap", now: settings.frameRate ? `${settings.frameRate} fps` : OWN, to: `${hub.frameRate} fps`, same: settings.frameRate === hub.frameRate },
    { key: "frameGen", label: "Frame generation", now: settings.frameGen === "2x" ? "2x" : settings.frameGen === "off" ? "Off" : OWN, to: "2x", same: settings.frameGen === hub.frameGen },
    { key: "upscale", label: "Upscaling", now: settings.upscale ? upscaleName(settings.upscale) : OWN, to: upscaleName(hub.upscale!), same: settings.upscale === hub.upscale },
    { key: "windowMode", label: "Window", now: WINDOW_NAMES[settings.windowMode ?? ""] ?? OWN, to: WINDOW_NAMES[hub.windowMode!], same: settings.windowMode === hub.windowMode },
  ];
  for (const k of buildKeys(buildId, rec)) {
    const raw = config?.[k.file]?.[k.key];
    const now = raw === undefined || raw.trim().toLowerCase() === "default" ? null : raw.trim();
    const [label, show] = BUILD_LABELS[k.key] ?? [k.key, (v: string | null | undefined) => v ?? GAME];
    rows.push({ key: `${k.file}:${k.key}`, label, now: show(now), to: show(k.value), same: now === k.value });
  }
  return rows;
}

// ------------------------------------------------------------------ how a build suits this PC

export interface Verdict {
  tone: "good" | "fair" | "bad" | "unknown";
  label: string;
  /** At most two, most telling first. */
  reasons: string[];
}

export interface VerdictInput {
  supported: boolean;
  gpus: string[];
  vendor: string;
  vramMb: number | null;
  port?: { score: number | null; testers: number; vramGb: number | null; crashesPerHour: number | null } | null;
  /** The player's own last session with it. */
  last?: { avgFps: number | null; outcome: string } | null;
}

const MAKERS: Record<string, string> = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel Arc" };
const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");

/** One line on whether a build suits this PC, with the reasons behind it. */
export function buildVerdict(v: VerdictInput): Verdict {
  const own: string[] = [];
  if (v.last?.avgFps) own.push(`${Math.round(v.last.avgFps)} fps on your PC last time`);
  if (!v.supported) {
    return { tone: "bad", label: "Not for your card", reasons: [`Made for ${andList(v.gpus.map((g) => MAKERS[g] ?? g))} cards`, "It may not start or may crash"] };
  }
  if (v.last && (v.last.outcome === "crashed" || v.last.outcome === "failed")) {
    return { tone: "fair", label: "Crashed last time", reasons: ["Play shows what happened and the fixes", ...own].slice(0, 2) };
  }
  const p = v.port;
  const vram = v.vramMb ? v.vramMb / 1024 : null;
  if (p?.vramGb && vram && p.vramGb > vram + 0.5) {
    return { tone: "fair", label: "Tight on graphics memory", reasons: [`Testers used about ${p.vramGb} GB and your card has ${Math.round(vram)} GB`, ...own].slice(0, 2) };
  }
  if (p?.score != null) {
    const score = `Score ${Math.round(p.score)} from ${p.testers.toLocaleString()} ${p.testers === 1 ? "tester" : "testers"}`;
    const steady = p.crashesPerHour != null && p.crashesPerHour < 0.5 ? "Rarely crashes in tests" : null;
    const reasons = [...own, score, ...(steady ? [steady] : [])].slice(0, 2);
    if (p.score >= 70) return { tone: "good", label: "Runs well on your PC", reasons };
    if (p.score >= 40) return { tone: "fair", label: "Playable with rough edges", reasons };
    return { tone: "fair", label: "Early days", reasons };
  }
  return { tone: own.length ? "good" : "unknown", label: own.length ? "Runs on your PC" : "No results yet", reasons: [...own, `Made for ${MAKERS[v.vendor] ?? "your"} cards`].slice(0, 2) };
}
