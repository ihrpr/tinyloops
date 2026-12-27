import { IconChip } from './icons.jsx';

// What the plan suggests next.
export function UpNext({ next, onStart }) {
  if (!next) return null;
  return (
    <div className="up-next">
      <div>
        <b>{next.title}</b>
        <span>{next.details}</span>
      </div>
      {next.action && (
        <button className="primary" onClick={() => onStart(next.side)}>{next.action}</button>
      )}
    </div>
  );
}

// The entry list for the selected day (default today) — it follows the day
// card's selection. Tapping an entry opens the edit modal. Content is
// server-formatted; React escapes it.
export function EntryList({ day, onEdit }) {
  if (!day) return null; // loading an older day — the day card says so
  return (
    <div className="card" id="todayList">
      {day.entries.length === 0 && (
        <div className="empty-note">Nothing logged this day.</div>
      )}
      {day.entries.map((e) => (
        <button className="evt" key={e.id} onClick={() => onEdit(e.raw)}>
          <IconChip k={e.type} />
          <span className="evt-main">
            <span className="grow">
              <span className="e-label">{e.label}</span>
              {e.details && <span className="e-sub">{e.details}</span>}
            </span>
            <span className="e-time">{e.time}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
