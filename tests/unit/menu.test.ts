import { describe, expect, it } from "vitest";
import { tidyEntries } from "@/components/ui/Menu";

describe("tidyEntries", () => {
  const a = { label: "A" };
  const b = { label: "B" };
  it("drops falsy entries and spaces at the ends or twice in a row", () => {
    expect(tidyEntries(["separator", a, false, "separator", null, "separator", undefined, b, "separator"])).toEqual([a, "separator", b]);
  });
  it("leaves nothing when there is nothing to show", () => {
    expect(tidyEntries([false, "separator", null])).toEqual([]);
  });
});
