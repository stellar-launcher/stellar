import { describe, expect, it } from "vitest";
import { planMove } from "@/app/nav";

describe("planMove", () => {
  it("carries the page out when the section changes", () => {
    expect(planMove("/home", "/gta6", false)).toEqual({ kind: "page", top: true });
    expect(planMove("/gta6/saves", "/settings", true)).toEqual({ kind: "page", top: true });
  });
  it("moves the whole hub to or from a build's page", () => {
    expect(planMove("/gta6/projects", "/gta6/projects/larpcity", false)).toEqual({ kind: "page", top: true });
    expect(planMove("/gta6/projects/larpcity", "/gta6/saves", false)).toEqual({ kind: "page", top: true });
  });
  it("changes hub tabs in place, gliding up to the top first when scrolled down", () => {
    expect(planMove("/gta6", "/gta6/projects", false)).toEqual({ kind: "live", top: true, glide: false });
    expect(planMove("/gta6/projects", "/gta6/saves", false)).toEqual({ kind: "live", top: true, glide: false });
    expect(planMove("/gta6", "/gta6/projects", true)).toEqual({ kind: "live", top: true, glide: true });
  });
  it("keeps the place inside other sections", () => {
    expect(planMove("/settings/general", "/settings/library", true)).toEqual({ kind: "tab", top: false });
    expect(planMove("/library", "/installed", false)).toEqual({ kind: "tab", top: false });
  });
  it("opens a store game as a page of its own", () => {
    expect(planMove("/store", "/store/game/12", false)).toEqual({ kind: "page", top: true });
    expect(planMove("/store/app/730", "/store", true)).toEqual({ kind: "page", top: true });
  });
});
