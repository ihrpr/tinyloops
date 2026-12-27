// Day-shape drawing. <Rhythm> is the stats section (stacked week bands +
// week-over-week trend tiles, fed by /api/stats); <DayBand> draws one day as
// a 24h line and is rendered by the home screen's Day summary widget (fed by
// /api/home). Everything numeric — spans, feed minutes, midnight splits, the
// tile maths — arrives precomputed from the server; this file is pure
// drawing (hand-rolled SVG: neither view is a chart Recharts can express).

const MIN_DAY = 1440;
// the week's axis ticks every 3h — 6h steps were too coarse to place a nap against
const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

export function fmtHm(min) {
  const m = min % MIN_DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// `night`: whether night-marked sleep appears in the accompanying chart —
// families who never mark nights keep the single Sleep swatch. `now` is
// off for the day summary, whose only line is the scrub marker.
// `solids` likewise: no swatch until a meal is logged or planned.
export function Legend({ night, solids, now = true }) {
  return (
    <div className="rhythm-legend">
      {night ? (
        <>
          <span><i className="sw night" />Night</span>
          <span><i className="sw sleep" />Nap</span>
        </>
      ) : (
        <span><i className="sw sleep" />Sleep</span>
      )}
      <span><i className="sw feed" />Feed</span>
      {solids && <span><i className="sw solid" />Solids</span>}
      {now && <span><i className="sw now" />Now</span>}
    </div>
  );
}

const spanFill = (sp) => (sp.night ? 'var(--sleep-night)' : 'var(--sleep)');
const spanName = (sp) => (sp.night ? 'Night sleep' : 'Sleep');

/** True when any day's spans carry night-marked sleep. */
export const hasNight = (days) =>
  days.some((day) => day.spans.some((sp) => sp.night));

/** True when any day has a solids meal to draw. */
export const hasSolids = (days) => days.some((day) => day.solids.length > 0);

// in the week's rows solids are diamonds, milk feeds are circles: told apart by shape as well as
// colour, and both stay visible when a meal and a feed share a time
function SolidMark({ x, y, r, strokeWidth, title }) {
  return (
    <path d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`}
      fill="var(--solid)" stroke="var(--card)" strokeWidth={strokeWidth}
      strokeLinejoin="round">
      <title>{title}</title>
    </path>
  );
}

// ---- one day on a 24h line (the home summary widget) ----

// the plan strip and the day share this width, so their hours line up
const DAY_W = 326;
const dayX = (min) => (min / MIN_DAY) * DAY_W;

/** The family's planned day as a slim ghost strip: same 24h geometry as
 *  DayBand (rendered directly below it), so planned naps,
 *  feeds and solids line up with the real ones. */
export function TargetBand({ target }) {
  const H = 12;
  const naps = target.spans.filter((sp) => !sp.night).length;
  return (
    <svg className="target-band" viewBox={`0 0 ${DAY_W} ${H}`} role="img"
      aria-label={`The plan: ${naps} naps, ${target.feeds.length} feeds and ${target.solids.length} solids meals on the same 24-hour line`}>
      <rect width={DAY_W} height={H} rx={3} fill="var(--track)" />
      {target.spans.map((sp, i) => (
        <rect key={i} x={dayX(sp.a)}
          width={Math.max(dayX(sp.b) - dayX(sp.a), 3)} height={H}
          rx={2} fill={spanFill(sp)} opacity=".4">
          <title>{`Planned ${sp.night ? 'night' : 'nap'} ${fmtHm(sp.a)}–${fmtHm(sp.b)}`}</title>
        </rect>
      ))}
      {target.feeds.map((m, i) => (
        <circle key={i} cx={dayX(m)} cy={H / 2} r="3.2" fill="var(--warm)"
          stroke="var(--card)" strokeWidth="1">
          <title>{`Planned feed ${fmtHm(m)}`}</title>
        </circle>
      ))}
      {target.solids.map((m, i) => (
        <rect key={i} x={dayX(m) - 3.2} y={H / 2 - 3.2} width="6.4" height="6.4" rx="1.5"
          fill="var(--solid)" stroke="var(--card)" strokeWidth="1">
          <title>{`Planned solids ${fmtHm(m)}`}</title>
        </rect>
      ))}
    </svg>
  );
}

export function DayBand({ day, nowMin, scrubMin, scrubText, onScrub }) {
  const H = 32, y = 6, Ht = 60;
  // scrubbing is direct manipulation: tap or drag anywhere on the band.
  // Pointer x → minutes-of-day; the parent owns snapping and state. The
  // band doubles as the accessible slider (arrow keys step 15 minutes).
  const minAt = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(MIN_DAY, ((e.clientX - r.left) / r.width) * MIN_DAY));
  };
  const slider = {
    tabIndex: 0,
    'aria-valuemin': 0,
    'aria-valuemax': MIN_DAY,
    'aria-valuenow': scrubMin ?? nowMin,
    'aria-valuetext': scrubText,
    onPointerDown: (e) => { e.currentTarget.setPointerCapture(e.pointerId); onScrub(minAt(e)); },
    onPointerMove: (e) => { if (e.buttons) onScrub(minAt(e)); },
    onKeyDown: (e) => {
      const cur = scrubMin ?? nowMin;
      if (e.key === 'ArrowLeft') { e.preventDefault(); onScrub(cur - 15); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); onScrub(cur + 15); }
      else if (e.key === 'Home') { e.preventDefault(); onScrub(0); }
      else if (e.key === 'End') { e.preventDefault(); onScrub(MIN_DAY); }
    },
  };
  return (
    <svg className="day-band"
      viewBox={`0 0 ${DAY_W} ${Ht}`} role="slider"
      aria-label="Totals by this time of day — drag along the band" {...slider}>
      {[0, 6, 12, 18, 24].map((h) => (
        <text key={h} x={dayX(h * 60)} y={Ht - 5} fontSize="12" fill="var(--muted)"
          textAnchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}>{h}</text>
      ))}
      <rect y={y} width={DAY_W} height={H} rx={6} fill="var(--track)" />
      {/* bars, not pills: a short nap must read as a sliver, never a circle */}
      {day.spans.map((sp, i) => (
        <rect key={i} x={dayX(sp.a)} y={y}
          width={Math.max(dayX(sp.b) - dayX(sp.a), 3)} height={H}
          rx={2} fill={spanFill(sp)}>
          <title>{`${spanName(sp)} ${fmtHm(sp.a)}–${fmtHm(sp.b)}`}</title>
        </rect>
      ))}
      {day.feeds.map((m, i) => (
        <circle key={i} cx={dayX(m)} cy={y + H / 2} r="4.6" fill="var(--warm)"
          stroke="var(--card)" strokeWidth="1.5">
          <title>{`Feed ${fmtHm(m)}`}</title>
        </circle>
      ))}
      {day.solids.map((m, i) => (
        <rect key={i} x={dayX(m) - 4.5} y={y + H / 2 - 4.5} width="9" height="9" rx="2"
          fill="var(--solid)" stroke="var(--card)" strokeWidth="1.5">
          <title>{`Solids ${fmtHm(m)}`}</title>
        </rect>
      ))}
      {/* the scrub marker is the band's only line: it rides at Now until
          dragged (the caption above names its time) */}
      {scrubMin != null && (
        <line x1={dayX(scrubMin)} y1={y - 4} x2={dayX(scrubMin)} y2={y + H + 4}
          stroke="var(--ink)" strokeWidth="2" strokeLinecap="round">
          <title>{`By ${fmtHm(scrubMin)}`}</title>
        </line>
      )}
    </svg>
  );
}

// ---- the week, one 24h band per day ----

function WeekBands({ days, nowMin, labelStep = 1 }) {
  // rows shrink as the picked range grows, so 92 days still fit on a phone
  const nDays = days.length;
  const rowH = nDays <= 7 ? 15 : nDays <= 21 ? 11 : 8;
  const gap = nDays <= 7 ? 12 : nDays <= 21 ? 6 : 3;
  const dotR = nDays <= 7 ? 3.4 : nDays <= 21 ? 2.7 : 2.1;
  // day-mood emoji sit to the right of the rows; reserve the gutter only
  // when at least one day has a verdict
  const anyMood = days.some((day) => day.mood);
  const W = 380, x0 = 44, x1 = W - (anyMood ? 26 : 8);
  const H = 20 + nDays * (rowH + gap);
  const X = (min) => x0 + (min / MIN_DAY) * (x1 - x0);
  return (
    <svg className="rhythm-week" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`Sleeps, feeds and solids, one row per day, ${nDays} days`}>
      {TICK_HOURS.map((h) => (
        <g key={h}>
          <line x1={X(h * 60)} y1={14} x2={X(h * 60)} y2={H - 8}
            stroke="var(--line)" strokeWidth="1" />
          <text x={X(h * 60)} y={10} textAnchor="middle" fontSize="10"
            fill="var(--muted)">{h % 24}</text>
        </g>
      ))}
      {days.map((day, i) => {
        const y = 20 + i * (rowH + gap);
        return (
          <g key={day.date}>
            {(day.today || i % labelStep === 0) && (
              <text x={x0 - 7} y={y + rowH / 2 + 3.5} textAnchor="end" fontSize="10"
                fill={day.today ? 'var(--ink)' : 'var(--muted)'}
                fontWeight={day.today ? 700 : 400}>{day.name}</text>
            )}
            <rect x={x0} y={y} width={x1 - x0} height={rowH} rx={Math.min(4, rowH / 2)}
              fill="var(--chip)" />
            {day.spans.map((sp, j) => (
              <rect key={j} x={X(sp.a)} y={y + 1.5}
                width={Math.max(X(sp.b) - X(sp.a), 3)} height={rowH - 3}
                rx={Math.min(2.5, (rowH - 3) / 2)} fill={spanFill(sp)}>
                <title>{`${spanName(sp)} ${fmtHm(sp.a)}–${fmtHm(sp.b)}`}</title>
              </rect>
            ))}
            {day.feeds.map((m, j) => (
              <circle key={j} cx={X(m)} cy={y + rowH / 2} r={dotR} fill="var(--warm)"
                stroke="var(--card)" strokeWidth={dotR / 2.4}>
                <title>{`Feed ${fmtHm(m)}`}</title>
              </circle>
            ))}
            {day.solids.map((m, j) => (
              <SolidMark key={j} x={X(m)} y={y + rowH / 2} r={dotR * 1.3}
                strokeWidth={dotR / 2.4} title={`Solids ${fmtHm(m)}`} />
            ))}
            {day.today && (
              <line x1={X(nowMin)} y1={y - 3} x2={X(nowMin)} y2={y + rowH + 3}
                stroke="var(--warm)" strokeWidth="2" strokeLinecap="round" />
            )}
            {day.mood && (
              <text x={x1 + 6} y={y + rowH / 2 + Math.min(rowH, 12) / 2.4}
                fontSize={Math.min(rowH + 2, 13)}>{day.mood}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---- the section Stats renders ----

export function Rhythm({ rhythm }) {
  if (!rhythm?.any) return null;
  return (
    <>
      <div className="card">
        <h3>Day by day</h3>
        <WeekBands days={rhythm.days} nowMin={rhythm.nowMin}
          labelStep={rhythm.labelStep} />
        <Legend night={hasNight(rhythm.days)} solids={hasSolids(rhythm.days)} />
      </div>
      {rhythm.tiles.length > 0 && (
        <div className="rhythm-tiles">
          {rhythm.tiles.map((t) => (
            <div className="tile" key={t.label}>
              <div className="tile-k">{t.label}</div>
              <div className="tile-v">{t.value}</div>
              {t.delta && <div className="tile-d">{t.delta}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
