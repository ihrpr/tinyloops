import { useState } from 'react';

// Running-timer cards (open feeds/sleep/play) from /api/home. Tap the card to
// edit/discard; tap Stop to close it. All labels are server-formatted.
export function OpenTimers({ open, onEdit, onStop }) {
  // Stopping writes to the sheet and refetches home — a second or two on a
  // phone. Grey out and label the pressed button (and hold the others) so
  // the tap visibly landed and can't double-fire.
  const [stopping, setStopping] = useState(null); // event id mid-flight
  return (
    <div id="openList">
      {open.map((e) => (
        <div className={'open-card' + (e.stale ? ' is-stale' : '')} key={e.id}
          onClick={() => { if (stopping == null) onEdit(e.raw); }}>
          <div className="grow">
            <div className="t-label">{e.label}</div>
            <div className="t-sub">
              {e.stale
                ? <span className="stale">{e.sub}</span>
                : e.sub}
            </div>
          </div>
          <div className="t-elapsed">{e.elapsed}</div>
          <button
            className="stop-btn"
            disabled={stopping != null}
            onClick={async (ev) => {
              ev.stopPropagation();
              setStopping(e.id);
              await onStop(e.id); // failures surface as a toast; re-enable
              setStopping(null);
            }}
          >{stopping === e.id ? 'Stopping…' : 'Stop'}</button>
        </div>
      ))}
    </div>
  );
}
