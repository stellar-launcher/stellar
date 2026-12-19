// Time played per day or month, as columns on a time axis. Hover or focus a column for its value.
import { fmtDur, type Tip } from "./shared";
import { timeTicks, type Bucket } from "./period";

const tickLabel = (sec: number) => (sec === 0 ? "0" : sec < 3600 ? `${Math.round(sec / 60)} min` : `${+(sec / 3600).toFixed(1)} h`);

/** Columns rise from the baseline for new days; for the same days each grows or shrinks to its new value. */
export function PlayChart({ buckets, values, now, tip, label }: { buckets: Bucket[]; values: number[]; now: number; tip: Tip; label: string }) {
  const ticks = timeTicks(Math.max(...values, 0));
  const top = ticks[ticks.length - 1] || 1;
  const total = values.reduce((a, b) => a + b, 0);
  return (
    <div className="st-chart" data-many={buckets.length > 16 || undefined}>
      <div className="st-chart__plot">
        {ticks.map((t) => (
          <div key={t} className="st-chart__grid" style={{ bottom: `${(t / top) * 100}%` }} aria-hidden="true">
            <span>{tickLabel(t)}</span>
          </div>
        ))}
        <div className="st-chart__cols" role="list" aria-label={`${label}: ${fmtDur(total)}`} onMouseLeave={tip.hide}>
          {buckets.map((b, i) => {
            const v = values[i];
            const future = b.start > now;
            const current = b.start <= now && now < b.end;
            const text = (
              <>
                <strong>{future ? "Not yet" : v ? fmtDur(v) : "No play"}</strong>
                <span>{b.name}</span>
              </>
            );
            return (
              <div
                key={b.start}
                role="listitem"
                className={`st-chart__col ${current ? "is-current" : ""}`}
                tabIndex={future ? -1 : 0}
                aria-label={`${b.name}: ${v ? fmtDur(v) : "no play"}`}
                onMouseEnter={(e) => tip.show(e.currentTarget.querySelector(".st-chart__bar") ?? e.currentTarget, text)}
                onFocus={(e) => tip.show(e.currentTarget.querySelector(".st-chart__bar") ?? e.currentTarget, text)}
                onBlur={tip.hide}
              >
                <i
                  className="st-chart__bar"
                  style={{
                    height: `${(v / top) * 100}%`,
                    animationDelay: `${Math.min(i * 14, 360)}ms`,
                  }}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="st-chart__axis" aria-hidden="true">
        {buckets.map((b) => (
          <span key={b.start} className={b.start > now ? "is-future" : ""}>
            {b.axis}
          </span>
        ))}
      </div>
    </div>
  );
}
