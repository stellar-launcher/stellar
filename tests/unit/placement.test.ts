import { describe, expect, it } from "vitest";
import { clamp, placeAtPoint, placeSubmenu, placeTip } from "@/utils/placement";

const view = { width: 1000, height: 700 };

describe("clamp", () => {
  it("keeps a value inside the edges", () => {
    expect(clamp(5, 8, 100)).toBe(8);
    expect(clamp(120, 8, 100)).toBe(100);
    expect(clamp(50, 8, 100)).toBe(50);
  });
  it("sits at the start when there is no room at all", () => {
    expect(clamp(50, 8, 2)).toBe(8);
  });
});

describe("placeTip", () => {
  const tip = { width: 80, height: 28 };
  it("sits centred above the element", () => {
    const p = placeTip({ left: 400, top: 300, width: 40, height: 40 }, tip, view);
    expect(p).toEqual({ left: 380, top: 264, side: "top" });
  });
  it("flips below when there is no room above", () => {
    const p = placeTip({ left: 400, top: 10, width: 40, height: 30 }, tip, view);
    expect(p.side).toBe("bottom");
    expect(p.top).toBe(48);
  });
  it("stays above when neither side has room", () => {
    const p = placeTip({ left: 400, top: 10, width: 40, height: 680 }, tip, view);
    expect(p.side).toBe("top");
    expect(p.top).toBe(8);
  });
  it("is pulled back inside the window at the edges", () => {
    expect(placeTip({ left: 0, top: 300, width: 20, height: 20 }, tip, view).left).toBe(8);
    expect(placeTip({ left: 990, top: 300, width: 10, height: 20 }, tip, view).left).toBe(1000 - 80 - 8);
  });
  it("goes to the right and flips left when asked for a side", () => {
    expect(placeTip({ left: 10, top: 300, width: 40, height: 40 }, tip, view, "right")).toMatchObject({ left: 58, side: "right" });
    expect(placeTip({ left: 950, top: 300, width: 40, height: 40 }, tip, view, "right")).toMatchObject({ left: 862, side: "left" });
  });
  it("rounds to whole pixels", () => {
    const p = placeTip({ left: 100.3, top: 300.7, width: 33.3, height: 20 }, { width: 61.1, height: 27.5 }, view);
    expect(Number.isInteger(p.left) && Number.isInteger(p.top)).toBe(true);
  });
});

describe("placeAtPoint", () => {
  const menu = { width: 220, height: 300 };
  it("opens down and to the right of the pointer", () => {
    expect(placeAtPoint(100, 100, menu, view)).toEqual({ left: 100, top: 100 });
  });
  it("opens to the left near the right edge", () => {
    expect(placeAtPoint(900, 100, menu, view)).toEqual({ left: 680, top: 100 });
  });
  it("opens upwards near the bottom", () => {
    expect(placeAtPoint(100, 600, menu, view)).toEqual({ left: 100, top: 300 });
  });
  it("never leaves the window, even when it is taller than the room", () => {
    expect(placeAtPoint(100, 200, { width: 220, height: 690 }, view).top).toBe(8);
    expect(placeAtPoint(5, 5, menu, view)).toEqual({ left: 8, top: 8 });
  });
});

describe("placeSubmenu", () => {
  const sub = { width: 200, height: 150 };
  it("opens to the right of its parent, level with the row", () => {
    const p = placeSubmenu({ left: 110, top: 200, width: 200, height: 34 }, { left: 100, top: 150, width: 220, height: 300 }, sub, view);
    expect(p).toEqual({ left: 318, top: 194 });
  });
  it("opens to the left when the right has no room", () => {
    const p = placeSubmenu({ left: 760, top: 200, width: 200, height: 34 }, { left: 750, top: 150, width: 220, height: 300 }, sub, view);
    expect(p.left).toBe(552);
  });
  it("moves up to stay on screen near the bottom", () => {
    const p = placeSubmenu({ left: 110, top: 650, width: 200, height: 34 }, { left: 100, top: 400, width: 220, height: 300 }, sub, view);
    expect(p.top).toBe(700 - 150 - 8);
  });
});
