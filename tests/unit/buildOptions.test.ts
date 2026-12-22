import { describe, expect, it } from "vitest";
import list from "../../src-tauri/gta_options.json";
import { SCHEMA, known } from "@/components/gta/BuildSettings";
import { pickOptions, untouched } from "@/components/gta/AllSettings";
import type { GtaBuildOption } from "@/types";

const all = Object.fromEntries(
  Object.entries(list as unknown as Record<string, Partial<GtaBuildOption>[]>).map(([id, l]) => [id, l.map((o) => ({ about: null, values: [], number: null, untested: false, default: null, value: null, shared: null, ...o }) as GtaBuildOption)]),
);

/** Read by the build but not one of the rows of its own menu. */
const ELSEWHERE = ["style", "text", "DARNER_MENU_DETAIL", "DARNER_REFLEX"];

describe("build settings", () => {
  it("only offers what the build has", () => {
    for (const [id, groups] of Object.entries(SCHEMA)) {
      for (const d of Object.values(groups).flat()) {
        if (!["settings", "menu", "justcity"].includes(d.file) || ELSEWHERE.includes(d.key)) continue;
        expect(all[id].some((o) => o.file === d.file && o.key === d.key), `${id} has no ${d.key}`).toBe(true);
        const k = known(d, all[id]);
        if (k.kind === "select") expect(k.options.length, `${id} ${d.key}`).toBeGreaterThan(2);
      }
    }
  });

  it("finds settings by name, by what they do and by their own key", () => {
    const l = all.larpcity;
    for (const q of ["vignette", "third person", "motion blur", "fov"]) expect(pickOptions(l, "frames", q).length, q).toBeGreaterThan(0);
    expect(pickOptions(l, "hdr", "").every((o) => o.group === "hdr")).toBe(true);
    const light = pickOptions(l, "light", "");
    expect(light.findIndex((o) => o.untested)).toBeGreaterThan(light.findLastIndex((o) => !o.untested));
  });

  it("says what an untouched setting follows", () => {
    const o = all.larpcity.find((x) => x.key === "frame_rate")!;
    expect(untouched({ ...o, shared: "60" })).toBe("Game settings (60)");
    expect(untouched(o)).toBe("Build's own");
    expect(untouched({ ...all["larp-more-better"].find((x) => x.key === "vsync")! })).toBe("Build's own (Off)");
  });
});
