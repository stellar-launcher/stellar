import { describe, expect, it } from "vitest";

// The build adds -webkit-backdrop-filter itself, so the source may only write the plain property.
const styles = import.meta.glob<string>("../../src/styles/*.css", { query: "?raw", import: "default", eager: true });

describe("styles", () => {
  it("never write -webkit-backdrop-filter by hand", () => {
    expect(Object.keys(styles).length).toBeGreaterThan(5);
    const found = Object.entries(styles)
      .filter(([, css]) => /-webkit-backdrop-filter\s*:/.test(css))
      .map(([file]) => file);
    expect(found).toEqual([]);
  });
});
