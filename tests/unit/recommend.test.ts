import { describe, expect, it } from "vitest";
import { STEP_NAMES, buildKeys, buildVerdict, changeRows, hubValues, pcStep, recommend, stepNote, type Pc } from "@/components/gta/recommend";
import type { GtaSettings } from "@/types";

const pc = (gpu: string, vramGb: number, ramGb = 32, screen: [number, number] = [3840, 2160]): Pc => ({ vendor: /radeon|amd/i.test(gpu) ? "amd" : /intel|arc/i.test(gpu) ? "intel" : "nvidia", gpu, vramMb: vramGb * 1024, ramMb: ramGb * 1024, screen: { w: screen[0], h: screen[1] } });

describe("recommended settings", () => {
  it("goes by the card's memory, held back by its class and by RAM", () => {
    expect(pcStep(pc("NVIDIA GeForce GTX 1650", 4))).toBe(0);
    expect(pcStep(pc("NVIDIA GeForce RTX 4060", 8))).toBe(1);
    expect(pcStep(pc("NVIDIA GeForce RTX 3080", 10))).toBe(2);
    expect(pcStep(pc("NVIDIA GeForce RTX 4070", 12))).toBe(3);
    // 16 GB on a 60 class card isn't a 4K card.
    expect(pcStep(pc("NVIDIA GeForce RTX 4060 Ti", 16))).toBe(3);
    expect(pcStep(pc("NVIDIA GeForce RTX 4090", 24))).toBe(4);
    expect(pcStep(pc("AMD Radeon RX 7900 XTX", 24))).toBe(4);
    expect(pcStep(pc("AMD Radeon RX 6600", 8))).toBe(1);
    // Radeon and Arc are read the same way as GeForce: memory first, then the card's class.
    expect(pcStep(pc("AMD Radeon RX 7800 XT", 16))).toBe(4);
    expect(pcStep(pc("AMD Radeon RX 7700 XT", 12))).toBe(3);
    expect(pcStep(pc("AMD Radeon RX 9070 XT", 16))).toBe(3);
    expect(pcStep(pc("AMD Radeon RX 9060 XT", 16))).toBe(3);
    expect(pcStep(pc("AMD Radeon RX 7600 XT", 16))).toBe(3);
    expect(pcStep(pc("Intel(R) Arc(TM) A770 Graphics", 16))).toBe(3);
    expect(pcStep(pc("Intel(R) Arc(TM) B580 Graphics", 12))).toBe(2);
    expect(pcStep(pc("AMD Radeon(TM) Graphics", 0.5))).toBe(0);
    // 16 GB of RAM keeps it on the Series S profile.
    expect(pcStep(pc("NVIDIA GeForce RTX 4080", 16, 16))).toBe(2);
    expect(pcStep({ vendor: "unknown", gpu: "Something", vramMb: null, ramMb: null, screen: null })).toBeNull();
  });

  it("never recommends more pixels than the screen has", () => {
    const r = recommend(pc("NVIDIA GeForce RTX 4060 Ti", 16, 32, [1920, 1080]))!;
    expect(r).toMatchObject({ console: "series-s", resolution: "1920x1080", frameRate: 60, upscale: "quality", streamBudget: null, cardBudget: 13824 });
    expect(recommend(pc("NVIDIA GeForce RTX 4090", 24))!.resolution).toBe("3840x2160");
  });

  it("is always Series S, big cards included", () => {
    for (const [gpu, gb] of [["NVIDIA GeForce RTX 4090", 24], ["AMD Radeon RX 7800 XT", 16], ["AMD Radeon RX 6600", 8], ["NVIDIA GeForce GTX 1650", 4]] as const) {
      for (const level of [-2, 0, 2]) expect(recommend(pc(gpu, gb), level)!.console).toBe("series-s");
    }
  });

  it("moves with the slider and stops at the ends", () => {
    const p = pc("NVIDIA GeForce RTX 4070", 12);
    expect(recommend(p, -1)).toMatchObject({ resolution: "1920x1080", frameRate: 60, upscale: "balanced", streamBudget: 3000 });
    expect(recommend(p, -2)).toMatchObject({ frameRate: 30, upscale: "performance", streamBudget: 2500 });
    expect(recommend(p, 1)).toMatchObject({ step: 4, resolution: "3840x2160" });
    expect(recommend(p, 2)!.step).toBe(4);
    expect(recommend(pc("NVIDIA GeForce GTX 1650", 4), -2)!.step).toBe(0);
  });

  it("sets the hub's game settings, the same for every build", () => {
    const r = recommend(pc("AMD Radeon RX 6800", 10))!;
    expect(hubValues(r)).toEqual({ console: "series-s", resolution: "1920x1080", frameRate: "60", frameGen: "2x", upscale: "balanced", windowMode: "fullscreen" });
  });

  it("adds each build family's memory settings", () => {
    const r = recommend(pc("NVIDIA GeForce RTX 3080", 10))!;
    const larp = [
      { file: "options", key: "stream_budget", value: "3000" },
      { file: "menu", key: "card_budget", value: "8704" },
    ];
    expect(buildKeys("larpcity", r)).toEqual(larp);
    // The Radeon build of the same family takes the same settings.
    expect(buildKeys("larp-amd", recommend(pc("AMD Radeon RX 6800", 10))!)).toEqual(larp);
    const darner = Object.fromEntries(buildKeys("darner", r).map((k) => [k.key, k.value]));
    expect(darner).toMatchObject({ DARNER_TEXTURE_QUALITY: "high", DARNER_REFLEX: "on" });
    expect(buildKeys("revive", r)).toEqual([]);
  });

});

describe("the recommended settings card", () => {
  it("names steps by how they feel and only warns about the ones this PC may struggle with", () => {
    const small = pc("NVIDIA GeForce RTX 4060", 8);
    expect(stepNote(small, 1)).toBeNull();
    expect(stepNote(small, 2)).toBe("Wants about 9 GB of graphics memory and your card has 8 GB so it can stutter or crash");
    expect(stepNote(pc("NVIDIA GeForce RTX 4080", 16, 16), 3)).toBe("Wants 24 GB of memory and this PC has 16 GB so it can stutter or crash");
    expect(stepNote(pc("NVIDIA GeForce RTX 4090", 24), 4)).toBeNull();
    expect(STEP_NAMES[pcStep(small)!]).toBe("Smoother");
  });

  it("lists every setting with what it is now and what it would be", () => {
    const r = recommend(pc("NVIDIA GeForce RTX 3080", 10))!;
    const now = { console: "series-x", resolution: "", frameRate: "", frameGen: "2x", upscale: "balanced", windowMode: "fullscreen" } as GtaSettings;
    const rows = changeRows(now, { options: { stream_budget: "3000" } }, "larpcity", r);
    const diff = rows.filter((x) => !x.same).map((x) => [x.label, x.now, x.to]);
    expect(diff).toEqual([
      ["Console profile", "Series X", "Series S"],
      ["Resolution", "Build's own", "1920 × 1080"],
      ["Frame rate cap", "Build's own", "60 fps"],
      ["Graphics memory budget", "Game default", "8.5 GB"],
    ]);
    expect(rows.find((x) => x.key === "options:stream_budget")).toMatchObject({ same: true, now: "3000 MB" });
  });
});

describe("how a build suits this PC", () => {
  const base = { supported: true, gpus: ["nvidia"], vendor: "nvidia", vramMb: 8192 };
  it("says no to builds made for other cards", () => {
    expect(buildVerdict({ ...base, supported: false, gpus: ["nvidia", "amd"] })).toEqual({ tone: "bad", label: "Not for your card", reasons: ["Made for NVIDIA and AMD cards", "It may not start or may crash"] });
  });
  it("goes by community results, memory and the player's own sessions", () => {
    expect(buildVerdict({ ...base, port: { score: 84, testers: 1204, vramGb: 6, crashesPerHour: 0.2 } })).toEqual({ tone: "good", label: "Runs well on your PC", reasons: ["Score 84 from 1,204 testers", "Rarely crashes in tests"] });
    expect(buildVerdict({ ...base, port: { score: 84, testers: 10, vramGb: 12, crashesPerHour: null } }).label).toBe("Tight on graphics memory");
    expect(buildVerdict({ ...base, port: { score: 55, testers: 3, vramGb: null, crashesPerHour: 2 }, last: { avgFps: 47.6, outcome: "played" } }).reasons).toEqual(["48 fps on your PC last time", "Score 55 from 3 testers"]);
    expect(buildVerdict({ ...base, last: { avgFps: 30, outcome: "crashed" } }).label).toBe("Crashed last time");
    expect(buildVerdict(base)).toEqual({ tone: "unknown", label: "No results yet", reasons: ["Made for NVIDIA cards"] });
  });
});
