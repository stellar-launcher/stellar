import { describe, expect, it } from "vitest";
import { aCard, allLines, codeNotes, profileSummary, tooBig } from "@/components/gta/profileWords";
import type { GtaCode, GtaProfileShared } from "@/types";

const shared: GtaProfileShared = { console: "series-s", resolution: "1920x1080", windowMode: "fullscreen", frameRate: "60", frameGen: "2x", upscale: "performance" };
const open: GtaProfileShared = { console: "series-s", resolution: "", windowMode: "", frameRate: "", frameGen: "", upscale: "" };
const line = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `L${i}`, value: "On" }));
const pc = { vendor: "nvidia", gpu: "NVIDIA GeForce RTX 4060 Ti", vramMb: 8188, ramMb: 32768, screen: { w: 2560, h: 1440 } };
const code = (x: Partial<GtaCode> = {}): GtaCode => ({ name: "Smooth", gpu: "RTX 4060 Ti", madeFor: "larpcity", build: "larpcity", shared, lines: [], missing: 0, ...x });
const notes = (x: Partial<GtaCode>) => codeNotes(code(x), pc, "RTX 4060 Ti", { here: "LarpCity", madeFor: "VODKA" });

describe("profile words", () => {
  it("says what a profile does in one line", () => {
    expect(profileSummary({ shared, lines: line(4) })).toBe("1920 × 1080, performance upscaling, 60 fps, frame generation and 4 more settings");
    expect(profileSummary({ shared: open, lines: line(1) })).toBe("1 changed setting");
    expect(profileSummary({ shared: { ...open, upscale: "quality" }, lines: [] })).toBe("Quality upscaling");
    expect(profileSummary({ shared: open, lines: [] })).toBe("Everything as the build comes");
  });

  it("lists every setting, and only the ones that are set", () => {
    expect(allLines({ shared, lines: line(2) }).map((l) => l.value)).toEqual(["1920 × 1080", "Performance", "60 fps", "2x", "Full screen", "Series S", "On", "On"]);
    expect(allLines({ shared: open, lines: [] }).map((l) => l.label)).toEqual(["Console profile"]);
  });

  it("says nothing when there's nothing to know", () => {
    expect(notes({})).toEqual([]);
    expect(notes({ gpu: null })).toEqual([]);
  });

  it("warns about another build, card or console and missing settings", () => {
    expect(notes({ madeFor: "vodka" })).toEqual(["Made for VODKA which you don't have so LarpCity takes what fits"]);
    expect(notes({ madeFor: null })[0]).toContain("doesn't know");
    expect(notes({ missing: 1 })).toEqual(["1 setting isn't in your LarpCity and stays out"]);
    expect(notes({ missing: 3 })).toEqual(["3 settings aren't in your LarpCity and stay out"]);
    expect(notes({ gpu: "RTX 4070" })).toEqual(["Made on an RTX 4070 so it can run differently on your RTX 4060 Ti"]);
    expect(notes({ gpu: "RX 7800 XT" })[0]).toContain("may do nothing");
    expect(notes({ shared: { ...shared, console: "series-x" } })[0]).toContain("your card has 8 GB");
  });

  it("knows when a resolution is bigger than the screen", () => {
    expect([tooBig("3840x2160", pc.screen), tooBig("2560x1440", pc.screen), tooBig("", pc.screen), tooBig("3840x2160", null)]).toEqual([true, false, false, false]);
    expect([aCard("GTX 1080"), aCard("RX 6600"), aCard("Arc B580")]).toEqual(["a GTX 1080", "an RX 6600", "an Arc B580"]);
  });
});
