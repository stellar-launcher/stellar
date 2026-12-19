// Periods for the Stats overview: a calendar week, month or year (stepped back by an offset), or all time.
import type { Session } from "@/types";

export type Period = "week" | "month" | "year" | "all";

export interface Bucket {
  start: number;
  end: number;
  /** Under the column; empty to leave the column unlabelled. */
  axis: string;
  /** In the tooltip. */
  name: string;
}

export interface Range {
  start: number;
  /** Exclusive. */
  end: number;
  /** "This week", "December 2026", "2025"… */
  label: string;
  buckets: Bucket[];
  /** "last week", "the month before"… for comparisons; null when there is nothing to compare with. */
  prevName: string | null;
  /** Days of the range that have happened, for daily averages. */
  days: number;
}

export const DAY = 86_400_000;

export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const mondayIndex = (d: Date) => (d.getDay() + 6) % 7;
export const dayName = (i: number, style: "long" | "short" = "long") => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: style });

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayCount = (a: number, b: number) => Math.max(1, Math.round((b - a) / DAY));

function dayBuckets(from: Date, to: Date, axis: (d: Date, i: number) => string): Bucket[] {
  const out: Bucket[] = [];
  for (let d = from, i = 0; d < to; d = addDays(d, 1), i++) {
    out.push({
      start: d.getTime(),
      end: addDays(d, 1).getTime(),
      axis: axis(d, i),
      name: d.toLocaleDateString(undefined, {
        weekday: "long",
        day: "numeric",
        month: "long",
      }),
    });
  }
  return out;
}

function monthBuckets(from: Date, count: number, axis: (d: Date, i: number) => string): Bucket[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(from.getFullYear(), from.getMonth() + i, 1);
    return {
      start: d.getTime(),
      end: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(),
      axis: axis(d, i),
      name: d.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    };
  });
}

/** The range for a period, `offset` steps back; `oldest` is the first session and bounds "all time". */
export function rangeFor(period: Period, offset: number, now: number, oldest: number): Range {
  const today = midnight(new Date(now));
  const elapsed = (start: number, end: number) => dayCount(start, Math.min(end, today.getTime() + DAY));
  if (period === "week") {
    const start = addDays(today, -mondayIndex(today) - offset * 7);
    const end = addDays(start, 7);
    const short = (d: Date) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return {
      start: start.getTime(),
      end: end.getTime(),
      label: offset === 0 ? "This week" : offset === 1 ? "Last week" : `${short(start)} to ${short(addDays(end, -1))}`,
      buckets: dayBuckets(start, end, (_, i) => dayName(i, "short")),
      prevName: offset === 0 ? "last week" : "the week before",
      days: elapsed(start.getTime(), end.getTime()),
    };
  }
  if (period === "month") {
    const start = new Date(today.getFullYear(), today.getMonth() - offset, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    return {
      start: start.getTime(),
      end: end.getTime(),
      label:
        offset === 0
          ? "This month"
          : start.toLocaleDateString(undefined, {
              month: "long",
              year: "numeric",
            }),
      buckets: dayBuckets(start, end, (d) => (d.getDate() === 1 || d.getDate() % 7 === 1 ? String(d.getDate()) : "")),
      prevName: offset === 0 ? "last month" : "the month before",
      days: elapsed(start.getTime(), end.getTime()),
    };
  }
  if (period === "year") {
    const start = new Date(today.getFullYear() - offset, 0, 1);
    const end = new Date(start.getFullYear() + 1, 0, 1);
    return {
      start: start.getTime(),
      end: end.getTime(),
      label: offset === 0 ? "This year" : String(start.getFullYear()),
      buckets: monthBuckets(start, 12, (d) => d.toLocaleDateString(undefined, { month: "short" })),
      prevName: offset === 0 ? "last year" : "the year before",
      days: elapsed(start.getTime(), end.getTime()),
    };
  }
  // All time: by month, or by year once that would be more than three years of months.
  const first = new Date(Math.min(oldest, now));
  const months = (today.getFullYear() - first.getFullYear()) * 12 + today.getMonth() - first.getMonth() + 1;
  const start = new Date(first.getFullYear(), first.getMonth(), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 1);
  let buckets: Bucket[];
  if (months > 36) {
    buckets = Array.from({ length: today.getFullYear() - first.getFullYear() + 1 }, (_, i) => {
      const y = first.getFullYear() + i;
      return {
        start: new Date(y, 0, 1).getTime(),
        end: new Date(y + 1, 0, 1).getTime(),
        axis: String(y),
        name: String(y),
      };
    });
  } else {
    // At least six columns, so a new library doesn't draw one huge bar.
    const pad = Math.max(0, 6 - months);
    const from = new Date(start.getFullYear(), start.getMonth() - pad, 1);
    buckets = monthBuckets(from, months + pad, (d, i) => (d.getMonth() === 0 || i === 0 ? String(d.getFullYear()) : d.toLocaleDateString(undefined, { month: "short" })));
  }
  return {
    start: buckets[0].start,
    end: end.getTime(),
    label: "All time",
    buckets,
    prevName: null,
    days: elapsed(start.getTime(), end.getTime()),
  };
}

/** Splits a session into hour-sized slices, so a late-night session counts on both days. */
export function slices(s: Session, now = Date.now()): { t: number; sec: number }[] {
  const out: { t: number; sec: number }[] = [];
  let t = s.startedAt;
  const played = s.startedAt + s.durationSec * 1000;
  // One that ends before it starts had the clock put back while it ran.
  const end = s.endedAt == null ? Math.min(now, played) : s.endedAt > s.startedAt ? s.endedAt : played;
  const scale = s.durationSec / Math.max(1, (end - s.startedAt) / 1000);
  while (t < end) {
    const next = Math.min(end, Math.floor(t / 3_600_000) * 3_600_000 + 3_600_000);
    out.push({ t, sec: ((next - t) / 1000) * scale });
    t = next;
  }
  return out;
}

/** Tick values for a time axis: round steps, at most four of them above zero. */
export function timeTicks(maxSec: number): number[] {
  const steps = [15, 30, 60, 120, 180, 300, 600, 1200, 3000, 6000, 12000, 30000].map((m) => m * 60);
  const step = steps.find((s) => maxSec / s <= 4) ?? steps[steps.length - 1];
  const top = Math.max(step, Math.ceil(maxSec / step) * step);
  const out: number[] = [];
  for (let v = 0; v <= top + 1; v += step) out.push(v);
  return out;
}
