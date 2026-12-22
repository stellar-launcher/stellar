import { describe, expect, it } from "vitest";
import { planMove } from "@/app/nav";

describe("planMove", () => {
  it("carries the page out when the section changes", () => {
    expect(planMove("/home", "/gta6")).toEqual({ kind: "page", top: true });
    expect(planMove("/gta6/saves", "/settings")).toEqual({ kind: "page", top: true });
  });
  it("moves the whole hub to or from a build's page", () => {
    expect(planMove("/gta6/projects", "/gta6/projects/larpcity")).toEqual({ kind: "page", top: true });
    expect(planMove("/gta6/projects/larpcity", "/gta6/saves")).toEqual({ kind: "page", top: true });
  });
  it("changes hub tabs in place", () => {
    expect(planMove("/gta6", "/gta6/projects")).toEqual({ kind: "live", top: true });
    expect(planMove("/gta6/projects", "/gta6/saves")).toEqual({ kind: "live", top: true });
  });
  it("keeps the place inside other sections", () => {
    expect(planMove("/settings/general", "/settings/library")).toEqual({ kind: "tab", top: false });
    expect(planMove("/library", "/installed")).toEqual({ kind: "tab", top: false });
  });
  it("opens a store game as a page of its own", () => {
    expect(planMove("/store", "/store/game/12")).toEqual({ kind: "page", top: true });
    expect(planMove("/store/app/730", "/store")).toEqual({ kind: "page", top: true });
  });
});
