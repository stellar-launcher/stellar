import { describe, expect, it } from "vitest";
import facts from "@/components/gta/missionFacts.json";
import { MISSIONS, chapterFill, storyDone, storyPercent, whereIn } from "@/components/gta/storyline";
import type { GtaStory } from "@/types";

const at = (percent: number, mission: string | null): GtaStory => ({ percent, mission, autosave: false, at: 0 });
const next = (percent: number, mission: string | null) => MISSIONS[whereIn(at(percent, mission)).next]?.title;

describe("storyline", () => {
  it("has a fact sheet for every mission, each mission once", () => {
    expect(new Set(MISSIONS.map((m) => m.title)).size).toBe(MISSIONS.length);
    expect(MISSIONS.map((m) => m.title).filter((t) => !(t in facts))).toEqual([]);
    expect(Object.keys(facts).length).toBe(MISSIONS.length);
  });

  // What real saves say, from the start of the story to its end.
  it("knows the next mission from a save", () => {
    expect(next(2.97, "Gone Fishing")).toBe("Gear Up");
    expect(next(16.83, "Building a Life")).toBe("Day Release");
    expect(next(20.79, "Bye bye Don")).toBe("Recalibration");
    expect(next(20.79, "Recalibration")).toBe("Tourist Trap");
    expect(next(26.73, "What's in the Bag?")).toBe("Ambulance Chaser");
    expect(next(34.65, "Coffee Break")).toBe("Thrillbillies");
  });

  it("goes by the game's count where missions come in any order", () => {
    const w = whereIn(at(49.5, "Dubious Provenance"));
    expect(w.sure).toBe(false);
    expect(w.chapter).toBe(3);
    // Fifty steps in, so not the one right after it in the list.
    expect(w.next).toBeGreaterThan(MISSIONS.findIndex((m) => m.title === "Mami Knows Best"));
    expect(whereIn(at(70.29, "Company Cars")).chapter).toBe(4);
  });

  it("doesn't go back into a finished chapter", () => {
    expect(next(93.07, "Fully Catered")).toBe("Bird in the Hand");
    expect(whereIn(at(93.07, "Fully Catered")).chapter).toBe(5);
  });

  it("still knows the chapter in another language or before the first mission", () => {
    expect(whereIn(at(45.54, "Мама знает лучше")).chapter).toBe(3);
    expect(whereIn(at(0, null))).toMatchObject({ last: null, next: 0, chapter: 1 });
  });

  it("is finished only at the very end", () => {
    expect([storyPercent(at(49.5, null)), storyPercent(at(99.01, null)), storyPercent(at(100, null))]).toEqual([49, 99, 100]);
    expect(storyDone(at(99.01, null))).toBe(false);
    expect(whereIn(at(100, "The End of the Road")).next).toBe(MISSIONS.length);
    expect(chapterFill(at(100, null))).toEqual([1, 1, 1, 1, 1]);
    const f = chapterFill(at(45.54, null));
    expect([f[0], f[1], f[3]]).toEqual([1, 1, 0]);
    expect(f[2]).toBeGreaterThan(0.1);
  });
});
