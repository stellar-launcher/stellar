import { describe, expect, it } from "vitest";
import { LEGAL_DOCS } from "@/legal/documents";

describe("legal documents", () => {
  it("has the pages Stellar links to, with nothing left to fill in", () => {
    const ids = LEGAL_DOCS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["privacy", "terms", "third-party", "open-source", "security"]) expect(ids).toContain(id);
    for (const d of LEGAL_DOCS) {
      expect(d.body).not.toMatch(/\[[A-Z][^\]]*\]|TODO|undefined/);
      expect(d.body).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    }
  });
});
