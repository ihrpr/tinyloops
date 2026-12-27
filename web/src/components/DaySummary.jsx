import { useState } from 'react';
import { IconChip } from './icons.jsx';
import { DayBand, TargetBand, Legend, fmtHm, hasNight, hasSolids } from './charts/Rhythm.jsx';

// The day card: what is going on right now, the day as a 24h line, and its
// totals — the same layout for every day, minus the "now" parts on past ones.
// Which day shows is owned by the parent (useDay), so the entry list follows
// the same selection. All values and labels arrive formatted from the
// server; this only lays them out. `r.k` is the server's icon key.
export function DaySummary({ home, day, error, onEditNursing }) {
  const { summary, status } = home;
  // the by-time scrubber: null = follow the clock (or the whole of a past
  // day). The position survives paging, so other days compare at the same
  // time — day.scrub/day.totals[slot] are the server's ready-made readouts.
  const [scrub, setScrub] = useState(null);
  const [all, setAll] = useState(false);
  if (summary.empty) {
    return <div className="card" id="summary"><div className="empty-note">{summary.note}</div></div>;
  }
  if (!day) {
    return <div className="card" id="summary"><div className="empty-note">{error || 'Loading that day…'}</div></div>;
  }
  const rest = day.today ? summary.scrubNow : 96;
  // dragging onto the resting position hands the marker back
  const onScrub = (min) => {
    const s = Math.max(0, Math.min(96, Math.round(min / 15)));
    setScrub(s === rest ? null : s);
  };
  const slot = scrub ?? rest;
  const days = [...summary.days, day]; // so the legend holds still while paging
  const rows = day.today ? summary.rows : day.rows;
  const following = day.today && scrub == null;
  return (
    <div className="card" id="summary">
      {day.today && status.length > 0 && (
        <div className="now-row">
          {status.map((x) => (
            <div key={x.k}>
              <span>{x.label}</span><b>{x.value}</b><span>{x.sub}</span>
            </div>
          ))}
        </div>
      )}
      <div className="band-cap">
        <span className="plan-cap">{day.plan}</span>
        <span>{following ? `Now, ${fmtHm(summary.nowMin)}` : scrub != null ? `By ${fmtHm(slot * 15)}` : ''}</span>
      </div>
      {summary.target && <TargetBand target={summary.target} />}
      {/* the marker IS the scrubber — tap or drag anywhere on the band */}
      <DayBand day={day} nowMin={summary.nowMin}
        scrubMin={following ? summary.nowMin : scrub == null ? null : slot * 15}
        scrubText={day.scrub[slot]} onScrub={onScrub} />
      <Legend now={false} night={hasNight(days) || !!summary.target}
        solids={hasSolids(days) || !!summary.target?.solids.length} />

      {/* the totals open the full list for the day */}
      <button className="totals" aria-expanded={all} aria-label="All totals" onClick={() => setAll(!all)}>
        {day.totals[slot].map(([value, cap], i) => (
          <span key={i}><b>{value}</b><span>{cap}</span></span>
        ))}
      </button>
      {all && (
        <div className="sum-rows">
          {rows.length === 0 && <div className="empty-note">Nothing logged this day.</div>}
          {rows.map((r, i) => r.kind === 'sub' ? (
            <div className="sum-row sub" key={i}>
              <span className="lbl">{r.label}</span>
              <span className="v">{r.value}</span>
            </div>
          ) : (
            <div className="sum-row" key={i}>
              <IconChip k={r.k} small />
              <span className="lbl">{r.label}{r.ago && <span className="ago"> · {r.ago}</span>}</span>
              <span className="v">{r.value}</span>
            </div>
          ))}
          {day.today && summary.note && (
            <div className="sum-note" onClick={onEditNursing}>{summary.note}</div>
          )}
        </div>
      )}
    </div>
  );
}
