// Left/Right/Both segmented control. Controlled: value is '' | 'L' | 'R' | 'both'.
const SIDES = [['L', 'Left'], ['R', 'Right'], ['both', 'Both']];

function Seg({ options, value, onChange }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button
          key={v}
          className={value === v ? 'on' : ''}
          aria-pressed={value === v}
          onClick={() => onChange(value === v ? '' : v)}
        >{label}</button>
      ))}
    </div>
  );
}

export function SideSeg({ value, onChange }) {
  return <Seg options={SIDES} value={value} onChange={onChange} />;
}

// How much of the solids meal went down. Same column as the nursing side —
// the server accepts each vocabulary only for its own type.
const EATEN = [['taste', 'Just a taste'], ['some', 'Some'], ['lots', 'Lots']];

export function EatenSeg({ value, onChange }) {
  return <Seg options={EATEN} value={value} onChange={onChange} />;
}

// Nap or night sleep. '' is the nap default (costs nothing in the sheet), so
// the summary can total the night — across midnight — apart from the naps.
const SLEEP_KIND = [['', 'Nap'], ['night', 'Night']];

export function SleepSeg({ value, onChange }) {
  return <Seg options={SLEEP_KIND} value={value} onChange={onChange} />;
}

// How the day went, entered towards bedtime. Same column again — the server
// accepts good/mixed/bad only for mood entries.
const MOOD_OPTS = [['good', '😊 Good'], ['mixed', '😐 Mixed'], ['bad', '😞 Hard']];

export function MoodSeg({ value, onChange }) {
  return <Seg options={MOOD_OPTS} value={value} onChange={onChange} />;
}

// Which nappy to log: these are two activities, so one is always picked.
const NAPPY = [['wet', 'Wet'], ['dirty', 'Dirty']];

export function NappySeg({ value, onChange }) {
  return <Seg options={NAPPY} value={value} onChange={(v) => v && onChange(v)} />;
}
