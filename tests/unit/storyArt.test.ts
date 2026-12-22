import { describe, expect, it } from "vitest";
import { MISSION, storyArt } from "@/components/gta/storyArt";
import { MISSIONS } from "@/components/gta/storyline";

const shots = ["25809", "21354", "11573", "27413", "4870", "62684", "19338", "50264"].map((n) => `https://store/image/apps.${n}.1?w=1920`);

describe("pictures in the mission guide", () => {
  it("names only missions there are", () => {
    for (const title of Object.keys(MISSION)) expect(MISSIONS.some((m) => m.title === title), title).toBe(true);
  });
  it("has a picture for every mission and never the hub's cover", () => {
    const art = storyArt(shots, "cover");
    for (const m of MISSIONS) expect(shots).toContain(art.mission(m));
  });
  it("never shows the mission's own picture in the banner above it", () => {
    const art = storyArt(shots, "cover");
    MISSIONS.forEach((_, i) => {
      const under = MISSIONS.slice(i, i + 3).map(art.mission);
      const banner = art.banner(MISSIONS[i].chapter, under);
      expect(under).not.toContain(banner);
      expect(banner).not.toBe("cover");
    });
  });
  it("makes do with other pictures or none", () => {
    expect(storyArt(["x"], "cover").chapter(3)).toBe("x");
    expect(storyArt([], "cover").mission(MISSIONS[0])).toBe("cover");
    expect(storyArt([], null).banner(1, [])).toBeNull();
  });
});
