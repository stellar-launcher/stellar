import { describe, expect, it } from "vitest";
import { bezier, pixelSteps } from "@/utils/viewTransition";

const offsets = (frames: Keyframe[]) =>
  frames.map((f) => String(f.translate).split(" ").map((v) => parseFloat(v)));

describe("pixelSteps", () => {
  it("follows the curve from the start offset to rest", () => {
    const ease = bezier(0.32, 0.72, 0, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeGreaterThan(0.85);
  });
  it("lands on whole screen pixels at every step and ends at rest", () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      Object.defineProperty(window, "devicePixelRatio", { value: dpr, configurable: true });
      const frames = pixelSteps({ x: 30, y: -22 }, undefined, "translate");
      const xy = offsets(frames);
      for (const [x, y] of xy) {
        expect(Math.abs(x * dpr - Math.round(x * dpr))).toBeLessThan(1e-6);
        expect(Math.abs(y * dpr - Math.round(y * dpr))).toBeLessThan(1e-6);
      }
      expect(xy[0][0]).toBeCloseTo(30, 0);
      expect(xy[xy.length - 1]).toEqual([0, 0]);
      expect(frames[frames.length - 1].offset).toBe(1);
      // No in-between values: each position holds until the next.
      expect(frames.every((f) => f.easing === "step-end")).toBe(true);
    }
  });
});
