import { describe, expect, it } from "vitest";
import { nearest } from "@/hooks/useGamepadNav";

const r = (left: number, top: number, w = 100, h = 40) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h }) as DOMRect;

describe("controller navigation", () => {
  const from = r(200, 200);
  it("goes to the control in that direction", () => {
    const rects = [r(200, 100), r(200, 300), r(40, 200), r(360, 200)];
    expect(nearest(from, rects, "up")).toBe(0);
    expect(nearest(from, rects, "down")).toBe(1);
    expect(nearest(from, rects, "left")).toBe(2);
    expect(nearest(from, rects, "right")).toBe(3);
  });
  it("prefers one in the same row over a nearer one off to the side", () => {
    expect(nearest(from, [r(330, 120), r(480, 205)], "right")).toBe(1);
  });
  it("stays put when nothing lies that way", () => {
    expect(nearest(from, [r(200, 300)], "up")).toBe(-1);
  });
});
