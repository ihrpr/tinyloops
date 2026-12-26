// Day-shape drawing. <Rhythm> is the stats section (stacked week bands +
// week-over-week trend tiles, fed by /api/stats); <DayBand> draws one day as
// a 24h line and is rendered by the home screen's Day summary widget (fed by
// /api/home). Everything numeric — spans, feed minutes, midnight splits, the
// tile maths — arrives precomputed from the server; this file is pure
// drawing (hand-rolled SVG: neither view is a chart Recharts can express).

const MIN_DAY = 1440;
// axis ticks every 3h — 6h steps were too coarse to place a nap against
const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

function fmtHm(min) {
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

const spanFill = (sp) => (sp.night ? 'var(--sleep-night)' : 'var(--accent)');
const spanName = (sp) => (sp.night ? 'Night sleep' : 'Sleep');

/** True when any day's spans carry night-marked sleep. */
export const hasNight = (days) =>
  days.some((day) => day.spans.some((sp) => sp.night));

/** True when any day has a solids meal to draw. */
export const hasSolids = (days) => days.some((day) => day.solids.length > 0);

// solids are diamonds, milk feeds are circles: told apart by shape as well as
// colour, and both stay visible when a meal and a feed share a time
function SolidMark({ x, y, r, strokeWidth, opacity, title }) {
  return (
    <path d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`}
      fill="var(--solid)" stroke="var(--card)" strokeWidth={strokeWidth}
      strokeLinejoin="round" opacity={opacity}>
      <title>{title}</title>
    </path>
  );
}

// ---- one day on a 24h line (the home summary widget) ----

/** The family's planned day as a slim ghost strip: same 24h geometry as
 *  DayBand (rendered directly below it), so planned naps, feeds and solids
 *  line up with the real ones. No axis text or now line — the band below carries
 *  those for both. */
export function TargetBand({ target }) {
  const W = 380, H = 12, y = 2, x0 = 10, x1 = W - 10, Ht = 16;
  const X = (min) => x0 + (min / MIN_DAY) * (x1 - x0);
  const naps = target.spans.filter((sp) => !sp.night).length;
  return (
    <svg className="target-band" viewBox={`0 0 ${W} ${Ht}`} role="img"
      aria-label={`The plan: ${naps} naps, ${target.feeds.length} feeds and ${target.solids.length} solids meals on the same 24-hour line`}>
      {TICK_HOURS.map((h) => (
        <line key={h} x1={X(h * 60)} y1={0} x2={X(h * 60)} y2={Ht}
          stroke="var(--line)" strokeWidth="1" />
      ))}
      <rect x={x0} y={y} width={x1 - x0} height={H} rx={4} fill="var(--chip)" />
      {target.spans.map((sp, i) => (
        <rect key={i} x={X(sp.a)} y={y + 1.5}
          width={Math.max(X(sp.b) - X(sp.a), 3)} height={H - 3}
          rx={2.5} fill={spanFill(sp)} opacity=".5">
          <title>{`Planned ${sp.night ? 'night' : 'nap'} ${fmtHm(sp.a)}–${fmtHm(sp.b)}`}</title>
        </rect>
      ))}
      {target.feeds.map((m, i) => (
        <circle key={i} cx={X(m)} cy={y + H / 2} r="3.4" fill="var(--warm)"
          opacity=".55" stroke="var(--card)" strokeWidth="1.2">
          <title>{`Planned feed ${fmtHm(m)}`}</title>
        </circle>
      ))}
      {target.solids.map((m, i) => (
        <SolidMark key={i} x={X(m)} y={y + H / 2} r={4.4} strokeWidth={1.2}
          opacity=".7" title={`Planned solids ${fmtHm(m)}`} />
      ))}
    </svg>
  );
}

export function DayBand({ day, nowMin, scrubMin, scrubText, onScrub }) {
  const W = 380, H = 26, y = 8, x0 = 10, x1 = W - 10, Ht = 58;
  const X = (min) => x0 + (min / MIN_DAY) * (x1 - x0);
  const text = day.spans.length || day.feeds.length || day.solids.length
    ? `${day.spans.length} sleeps, ${day.feeds.length} feeds and ${day.solids.length} solids meals on a 24-hour line`
    : 'nothing logged';
  // scrubbing is direct manipulation: tap or drag anywhere on the band.
  // Pointer x → minutes-of-day; the parent owns snapping and state. The
  // band doubles as the accessible slider (arrow keys step 15 minutes).
  const minAt = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(MIN_DAY, ((vx - x0) / (x1 - x0)) * MIN_DAY));
  };
  const scrubProps = onScrub && {
    tabIndex: 0,
    role: 'slider',
    'aria-label': 'Totals by this time of day — drag along the band',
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
    <svg className={'day-band' + (onScrub ? ' scrubbable' : '')}
      viewBox={`0 0 ${W} ${Ht}`} role="img"
      aria-label={`${day.name}: ${text}`} {...scrubProps}>
      {TICK_HOURS.map((h) => (
        <g key={h}>
          <line x1={X(h * 60)} y1={y - 4} x2={X(h * 60)} y2={y + H + 6}
            stroke="var(--line)" strokeWidth="1" />
          {/* bare hours: nine HH:00 labels collide at phone width */}
          <text x={X(h * 60)} y={Ht - 4} fontSize="10" fill="var(--muted)"
            textAnchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}>
            {h}
          </text>
        </g>
      ))}
      <rect x={x0} y={y} width={x1 - x0} height={H} rx={6} fill="var(--chip)" />
      {/* bars, not pills: a short nap must read as a sliver, never a circle */}
      {day.spans.map((sp, i) => (
        <rect key={i} x={X(sp.a)} y={y + 2}
          width={Math.max(X(sp.b) - X(sp.a), 4)} height={H - 4}
          rx={3} fill={spanFill(sp)}>
          <title>{`${spanName(sp)} ${fmtHm(sp.a)}–${fmtHm(sp.b)}`}</title>
        </rect>
      ))}
      {day.feeds.map((m, i) => (
        <circle key={i} cx={X(m)} cy={y + H / 2} r="5" fill="var(--warm)"
          stroke="var(--card)" strokeWidth="1.8">
          <title>{`Feed ${fmtHm(m)}`}</title>
        </circle>
      ))}
      {day.solids.map((m, i) => (
        <SolidMark key={i} x={X(m)} y={y + H / 2} r={6.4} strokeWidth={1.8}
          title={`Solids ${fmtHm(m)}`} />
      ))}
      {/* the scrub marker is the band's only line: it rides at Now until
          dragged (the readout below names its time) */}
      {scrubMin != null && (
        <line x1={X(scrubMin)} y1={y - 5} x2={X(scrubMin)} y2={y + H + 5}
          stroke="var(--ink)" strokeWidth="1.5" strokeDasharray="3 3"
          strokeLinecap="round" opacity=".65">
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
