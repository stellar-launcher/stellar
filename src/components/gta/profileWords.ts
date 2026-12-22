// Setting profiles in words: what a card says it does, and what to know before using a friend's code.
import type { GtaCode, GtaProfile } from "@/types";
import { sharedRows, type Pc } from "./recommend";

const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

/** One line for a card: the settings people look for first, then how many more there are. */
export function profileSummary(p: Pick<GtaProfile, "shared" | "lines">) {
  const { resolution, upscale, frameRate, frameGen } = p.shared;
  const said = [
    resolution && resolution.replace("x", " × "),
    upscale && `${upscale} upscaling`,
    frameRate && `${frameRate} fps`,
    frameGen === "2x" && "frame generation",
  ].filter((x): x is string => !!x);
  if (p.lines.length) said.push(`${p.lines.length} ${said.length ? "more" : "changed"} ${p.lines.length === 1 ? "setting" : "settings"}`);
  const text = list(said) || "Everything as the build comes";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const maker = (gpu: string | null | undefined) => (/RTX|GTX|GeForce|Quadro/i.test(gpu ?? "") ? "nvidia" : /\bRX\b|Radeon/i.test(gpu ?? "") ? "amd" : /\bArc\b|Intel/i.test(gpu ?? "") ? "intel" : null);
/** "an RTX 4070", "a GTX 1080": as it's said. */
export const aCard = (gpu: string) => `${/^(RTX|RX|[AEIO])/i.test(gpu) ? "an" : "a"} ${gpu}`;

/** The code asks for more pixels than this screen has. */
export function tooBig(resolution: string, screen: Pc["screen"]) {
  const [w, h] = resolution.split("x").map(Number);
  return !!screen && !!w && !!h && (w > screen.w || h > screen.h);
}

/** What's good to know before using a code here. Nothing in it stops anyone. */
export function codeNotes(c: GtaCode, pc: Pc, card: string | null, names: { here: string; madeFor: string | null }) {
  const out: string[] = [];
  if (c.madeFor === null) out.push(`Made for a build Stellar doesn't know so ${names.here} takes what fits`);
  else if (c.madeFor !== c.build) out.push(`Made for ${names.madeFor} which you don't have so ${names.here} takes what fits`);
  if (c.missing) out.push(`${c.missing} ${c.missing === 1 ? "setting isn't" : "settings aren't"} in your ${names.here} and ${c.missing === 1 ? "stays" : "stay"} out`);
  if (c.gpu && card && c.gpu !== card) {
    const other = maker(c.gpu) && maker(card) && maker(c.gpu) !== maker(card);
    out.push(other ? `Made on ${aCard(c.gpu)} so some of it may do nothing on your ${card}` : `Made on ${aCard(c.gpu)} so it can run differently on your ${card}`);
  }
  if (c.shared.console === "series-x" && pc.vramMb && pc.vramMb < 11 * 1024) out.push(`Series X wants about 11 GB of graphics memory and your card has ${Math.round(pc.vramMb / 1024)} GB`);
  return out;
}

/** Everything a profile or code sets, the hub's game settings first. */
export const allLines = (p: Pick<GtaProfile, "shared" | "lines">) => [...sharedRows(p.shared), ...p.lines];
