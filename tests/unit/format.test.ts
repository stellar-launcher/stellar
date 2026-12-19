import { describe, expect, it } from "vitest";
import { contrastText, formatBytes, formatDuration, formatHours, totalPlaySec } from "@/utils/format";

describe("totalPlaySec", () => {
  it("never adds imported and tracked time together", () => {
    expect(totalPlaySec({ trackedPlaytimeSec: 3600, importedPlaytimeMin: 90 }, true)).toBe(5400);
    expect(totalPlaySec({ trackedPlaytimeSec: 7200, importedPlaytimeMin: 90 }, true)).toBe(7200);
  });
  it("ignores imported time when disabled", () => {
    expect(totalPlaySec({ trackedPlaytimeSec: 60, importedPlaytimeMin: 900 }, false)).toBe(60);
  });
  it("handles missing imported data", () => {
    expect(totalPlaySec({ trackedPlaytimeSec: 0, importedPlaytimeMin: null }, true)).toBe(0);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(30)).toBe("< 1 min");
    expect(formatDuration(5 * 60)).toBe("5 min");
    expect(formatDuration(3600 + 120)).toBe("1 h 2 min");
    expect(formatDuration(3600 * 2 + 300, { short: true })).toBe("2 h 5 min");
    expect(formatDuration(3600 * 128)).toBe("128 h");
  });
  it("formats hours", () => {
    expect(formatHours(0)).toBe("0 h");
    expect(formatHours(5400)).toBe("1.5 h");
  });
  it("formats bytes", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(50 * 1024 ** 3)).toBe("50.0 GB");
  });
  it("picks readable text for accent colours", () => {
    expect(contrastText("#e5e5e5")).toBe("#101010");
    expect(contrastText("#18181b")).toBe("#ffffff");
    expect(contrastText("nonsense")).toBe("#101010");
  });
});
