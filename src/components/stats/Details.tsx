// The detail under "More stats": when you play, the past year day by day, and disk space.
import { CachedImage } from "@/components/game/CachedImage";
import { formatBytes } from "@/utils/format";
import type { Game } from "@/types";
import { fmtDur, type Tip } from "./shared";
import { dayName, localDay, mondayIndex } from "./period";

export const BLOCKS = [
  { name: "Night", hours: "00:00 to 06:00" },
  { name: "Morning", hours: "06:00 to 12:00" },
  { name: "Afternoon", hours: "12:00 to 18:00" },
  { name: "Evening", hours: "18:00 to 24:00" },
];

const level = (v: number, max: number) => (v <= 0 ? 0 : v < max * 0.2 ? 1 : v < max * 0.45 ? 2 : v < max * 0.75 ? 3 : 4);

/** Weekday by part of the day. */
export function WhenYouPlay({ grid, tip }: { grid: number[][]; tip: Tip }) {
  const max = Math.max(1, ...grid.flat());
  return (
    <div className="st-habits" onMouseLeave={tip.hide} role="table" aria-label="Play time by weekday and part of the day">
      <div className="st-habits__row" role="row">
        <span role="columnheader" />
        {grid.map((_, di) => (
          <span key={di} className="st-habits__day" role="columnheader">
            {dayName(di, "short")}
          </span>
        ))}
      </div>
      {BLOCKS.map((b, bi) => (
        <div key={b.name} className="st-habits__row" role="row">
          <span className="st-habits__label" role="rowheader">
            {b.name}
          </span>
          {grid.map((day, di) => (
            <i
              key={di}
              role="cell"
              aria-label={`${dayName(di)} ${b.name.toLowerCase()}: ${day[bi] ? fmtDur(day[bi]) : "no play"}`}
              className={`st-heat st-heat--${level(day[bi], max)}`}
              onMouseEnter={(e) =>
                tip.show(
                  e.currentTarget,
                  <>
                    <strong>{day[bi] ? fmtDur(day[bi]) : "No play"}</strong>
                    <span>
                      {dayName(di)} {b.name.toLowerCase()}, {b.hours}
                    </span>
                  </>,
                )
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The last 53 weeks, one square a day. */
export function YearCalendar({ byDay, tip }: { byDay: Map<string, number>; tip: Tip }) {
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setDate(start.getDate() - mondayIndex(end) - 52 * 7);
  const cells: { day: string; sec: number; date: Date; future: boolean }[] = [];
  for (let d = new Date(start); cells.length < 53 * 7; d.setDate(d.getDate() + 1)) {
    cells.push({
      day: localDay(d),
      sec: byDay.get(localDay(d)) ?? 0,
      date: new Date(d),
      future: d > end,
    });
  }
  const max = Math.max(1, ...cells.map((c) => c.sec));
  const months: { label: string; col: number }[] = [];
  cells.forEach((c, i) => {
    if (i % 7 === 0 && c.date.getDate() <= 7)
      months.push({
        label: c.date.toLocaleDateString(undefined, { month: "short" }),
        col: i / 7,
      });
  });
  const active = cells.filter((c) => c.sec > 0).length;
  return (
    <div className="st-cal">
      <div className="st-cal__inner">
        <div className="st-cal__months" aria-hidden="true">
          {months.map((m) => (
            <span key={`${m.label}-${m.col}`} style={{ gridColumn: m.col + 1 }}>
              {m.label}
            </span>
          ))}
        </div>
        <div className="st-cal__body">
          <div className="st-cal__days" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <span key={i}>{i % 2 === 0 && i < 6 ? dayName(i, "short") : ""}</span>
            ))}
          </div>
          <div className="st-cal__grid" role="img" aria-label={`Played on ${active} days in the past year`} onMouseLeave={tip.hide}>
            {cells.map((c) => (
              <i
                key={c.day}
                className={`st-heat st-heat--${c.future ? "future" : level(c.sec, max)}`}
                onMouseEnter={(e) =>
                  !c.future &&
                  tip.show(
                    e.currentTarget,
                    <>
                      <strong>{c.sec ? fmtDur(c.sec) : "No play"}</strong>
                      <span>
                        {c.date.toLocaleDateString(undefined, {
                          weekday: "long",
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                        })}
                      </span>
                    </>,
                  )
                }
              />
            ))}
          </div>
        </div>
      </div>
      <div className="st-cal__legend" aria-hidden="true">
        <span>Less</span>
        {[0, 1, 2, 3, 4].map((l) => (
          <i key={l} className={`st-heat st-heat--${l}`} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}

/** Installed games by size on disk. */
export function Storage({ games, onOpen }: { games: Game[]; onOpen: (g: Game) => void }) {
  const sized = games.filter((g) => g.installed && (g.installSize ?? 0) > 0).sort((a, b) => (b.installSize ?? 0) - (a.installSize ?? 0));
  if (sized.length === 0) return <p className="st-empty">No install sizes known yet</p>;
  const total = sized.reduce((a, g) => a + (g.installSize ?? 0), 0);
  const top = sized.slice(0, 5);
  const rest = total - top.reduce((a, g) => a + (g.installSize ?? 0), 0);
  const max = top[0].installSize ?? 1;
  return (
    <>
      <p className="st-panel__lead">
        <strong>{formatBytes(total)}</strong> across {sized.length} installed {sized.length === 1 ? "game" : "games"}
      </p>
      <ul className="st-rank">
        {top.map((g) => (
          <li key={g.id}>
            <button type="button" className="st-rank__row" onClick={() => onOpen(g)}>
              <span className="st-rank__art">
                <CachedImage url={g.coverUrl ?? g.heroUrl} alt="" />
              </span>
              <span className="st-rank__main">
                <span className="st-rank__name">{g.title}</span>
                <span className="st-rank__track" aria-hidden="true">
                  <i style={{ width: `${((g.installSize ?? 0) / max) * 100}%` }} />
                </span>
              </span>
              <span className="st-rank__val">{formatBytes(g.installSize)}</span>
            </button>
          </li>
        ))}
        {rest > 0 && (
          <li>
            <div className="st-rank__row st-rank__row--static">
              <span className="st-rank__art st-rank__art--none" />
              <span className="st-rank__main">
                <span className="st-rank__name">
                  {sized.length - top.length} more {sized.length - top.length === 1 ? "game" : "games"}
                </span>
              </span>
              <span className="st-rank__val">{formatBytes(rest)}</span>
            </div>
          </li>
        )}
      </ul>
    </>
  );
}
