/** Play time, written one way everywhere: "45 min", "2 h 5 min", "9 h", "128 h". */
export function formatDuration(sec: number, _opts: { short?: boolean } = {}): string {
  if (!sec || sec < 60) return sec > 0 ? "< 1 min" : "0 min";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h === 0) return `${m} min`;
  if (h >= 100) return `${h.toLocaleString()} h`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatHours(sec: number): string {
  const h = sec / 3600;
  if (h < 0.1) return "0 h";
  if (h < 10) return `${h.toFixed(1)} h`;
  return `${Math.round(h).toLocaleString()} h`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function relativeTime(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "Never";
  const diff = ms - now;
  const abs = Math.abs(diff);
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (abs < min) return "Just now";
  if (abs < hour) return rtf.format(Math.round(diff / min), "minute");
  if (abs < day) return rtf.format(Math.round(diff / hour), "hour");
  if (abs < 30 * day) return rtf.format(Math.round(diff / day), "day");
  if (abs < 365 * day) return rtf.format(Math.round(diff / (30 * day)), "month");
  return rtf.format(Math.round(diff / (365 * day)), "year");
}

export function formatDate(ms: number | string | null | undefined, style: "medium" | "long" = "medium"): string {
  if (!ms) return "—";
  const d = typeof ms === "string" ? new Date(ms) : new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  return d.toLocaleDateString(undefined, { dateStyle: style });
}

export function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "Late night session";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

/** Total playtime in seconds, honouring whether imported platform stats should be included. */
export function totalPlaySec(g: { trackedPlaytimeSec: number; importedPlaytimeMin: number | null }, includeImported: boolean): number {
  const imported = includeImported ? (g.importedPlaytimeMin ?? 0) * 60 : 0;
  // Platform totals already include sessions Stellar tracked, so take the larger of the two (no double counting).
  return Math.max(imported, g.trackedPlaytimeSec);
}

export function contrastText(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#101010";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.55 ? "#101010" : "#ffffff";
}
