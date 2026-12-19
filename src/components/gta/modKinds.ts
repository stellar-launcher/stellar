// The kinds the mod market sorts mods into. Portwatch has no vehicle kind, so Stellar spots those by name or first line.
import type { PwMod } from "@/types";

export const KINDS: Record<string, string> = {
  vehicles: "Vehicles",
  menus: "Menus",
  graphics: "Graphics",
  fun: "Fun",
  fixes: "Fixes",
  hooks: "Hooks",
  multiplayer: "Multiplayer",
  other: "Other",
};
/** One of a kind, for a card's line: "Menu", "Vehicle". */
export const KIND_ONE: Record<string, string> = {
  vehicles: "Vehicle",
  menus: "Menu",
  graphics: "Graphics",
  fun: "Fun",
  fixes: "Fix",
  hooks: "Hook",
  multiplayer: "Multiplayer",
  other: "Other",
};

const VEHICLE = /\b(vehicles?|cars?|motorcycles?|motorbikes?|bikes?|racing wheel|steering wheel|speedometer|traction|drift(ing)?|handling|street races?|drag ?strip|livery|liveries|supercars?|flying cars?)\b/i;
const NOT = /\b(radio|music|spotify|deezer|playlist|station|phone|app|trainer|menu|editor|saves?)\b/i;
const KEEP = new Set(["menus", "multiplayer", "hooks"]);

/** The first sentence of a summary: what the mod is, before the details. */
const lead = (s: string) => s.split(/(?<=[.!?:])\s/)[0] ?? s;

export function kindOf(m: Pick<PwMod, "name" | "summary" | "category">): string {
  if (KEEP.has(m.category)) return m.category;
  const name = m.name.replace(/([a-z])([A-Z])/g, "$1 $2");
  const text = `${name} ${lead(m.summary)}`;
  if (VEHICLE.test(text) && !NOT.test(text)) return "vehicles";
  return KINDS[m.category] ? m.category : "other";
}
