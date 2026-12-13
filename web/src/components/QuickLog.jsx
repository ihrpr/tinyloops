import { useEffect, useState } from 'react';
import { api, localNowIso } from '../api.js';
import { SideSeg, EatenSeg, SleepSeg, MoodSeg } from './SideSeg.jsx';
import { IconChip } from './icons.jsx';

const numOrNull = (v) => (v.trim() === '' ? null : Number(v));
// the client twin of foodTokens in server/foods.js (web can't import server/)
const splitFoods = (text) => text.split(',').map((t) => t.trim()).filter(Boolean);

// The quick-log card: pick an activity, optionally set side/amounts/earlier,
// and log it. The type grid, labels, and side suggestion come from the server
// (home.types / home.sideHint); this only collects input and posts.
export function QuickLog({ home, run, onError, onLogged }) {
  const types = home.types.filter((t) => t.enabled);
  const [type, setType] = useState(() => {
    const cur = types.find((t) => t.key === 'feed') || types[0];
    return cur.key;
  });
  const [side, setSide] = useState('');
  const [sideTouched, setSideTouched] = useState(false);
  const [eaten, setEaten] = useState('');
  const [sleepKind, setSleepKind] = useState(''); // '' = nap
  const [sleepKindTouched, setSleepKindTouched] = useState(false);
  const [mood, setMood] = useState('');
  const [foods, setFoods] = useState(() => new Set());
  const [allFoods, setAllFoods] = useState(false);
  const [bottleBm, setBottleBm] = useState('');
  const [bottleF, setBottleF] = useState('');
  const [bottleLeft, setBottleLeft] = useState('');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [earlier, setEarlier] = useState(false);
  const [startInput, setStartInput] = useState('');
  const [durInput, setDurInput] = useState('');
  const [busy, setBusy] = useState(false);

  const meta = home.types.find((t) => t.key === type) || { timed: false, label: type };

  // If the current type gets disabled in settings, fall back to the first.
  useEffect(() => {
    if (!types.some((t) => t.key === type)) setType(types[0].key);
  }, [types, type]);

  // Default a sleep to Night when its start falls in the family's night
  // window (from settings), until the user picks a kind themselves. The
  // reference time is "now", or the chosen start for an earlier entry.
  useEffect(() => {
    if (type !== 'sleep' || sleepKindTouched) return;
    let ref = earlier && startInput ? new Date(startInput) : new Date();
    if (isNaN(ref)) ref = new Date();
    const min = ref.getHours() * 60 + ref.getMinutes();
    const a = home.settings.nightStartMin ?? 1170; // 19:30
    const b = home.settings.nightEndMin ?? 450;    // 07:30
    const night = a > b ? min >= a || min < b : min >= a && min < b;
    setSleepKind(night ? 'night' : '');
  }, [type, earlier, startInput, sleepKindTouched, home.settings]);

  // Suggest the opposite side from the last feed, until the user picks one.
  useEffect(() => {
    if (type === 'feed' && !sideTouched && !side && home.sideHint?.suggest) {
      setSide(home.sideHint.suggest);
    }
  }, [type, sideTouched, side, home.sideHint]);

  function toggleFood(name) {
    setFoods((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  }

  // A typed food joins the meal like a tapped chip. A name matching a chip
  // (any casing) selects that chip, so "Egg" and the egg chip are one food.
  // For solids the notes box is the draft of a typed food not yet added.
  const chipByKey = new Map(home.solidFoods.map((f) => [f.name.toLowerCase(), f]));
  const emojiOf = (name) => chipByKey.get(name.toLowerCase())?.emoji || home.foodFallbackEmoji;
  function withFoods(prev, typed) {
    const next = new Set(prev);
    const keys = new Set([...prev].map((n) => n.toLowerCase()));
    for (const t of typed) {
      const key = t.toLowerCase();
      if (!keys.has(key)) { keys.add(key); next.add(chipByKey.get(key)?.name || t); }
    }
    return next;
  }
  function addFoods(text) {
    const typed = splitFoods(text);
    if (typed.length) setFoods((prev) => withFoods(prev, typed));
  }
  function commitDraft() { addFoods(notes); setNotes(''); }
  function onDraftChange(value) {
    // typing (or pasting) a comma commits everything before it
    const cut = value.lastIndexOf(',');
    if (cut < 0) return setNotes(value);
    addFoods(value.slice(0, cut));
    setNotes(value.slice(cut + 1).trimStart());
  }
  // the meal as it would be logged: chips + typed foods (incl. the draft)
  const meal = type === 'solid' ? withFoods(foods, splitFoods(notes)) : foods;

  function reset() {
    setSide(''); setSideTouched(false); setEaten('');
    setSleepKind(''); setSleepKindTouched(false); setMood('');
    setFoods(new Set()); setAllFoods(false);
    setBottleBm(''); setBottleF(''); setBottleLeft(''); setAmount(''); setNotes('');
    setEarlier(false); setStartInput(''); setDurInput('');
  }

  async function submit() {
    const p = { type, notes: notes.trim() };
    if (type === 'feed') p.side = side;
    if (type === 'sleep') p.side = sleepKind;
    if (type === 'mood') {
      if (!mood) return onError('How was the day — good, mixed or hard?');
      p.side = mood;
    }
    if (type === 'solid') {
      p.side = eaten;
      // → the same comma-separated food string a hand-typed entry produces
      p.notes = [...meal].join(', ');
    }
    if (type === 'bottle') {
      p.amountMl = numOrNull(bottleBm);
      p.formulaMl = numOrNull(bottleF);
      p.leftoverMl = numOrNull(bottleLeft);
    }
    if (type === 'pump') p.amountMl = numOrNull(amount);
    if (type === 'med' && !p.notes) {
      return onError('Which medicine? Tap a recent one or type it, e.g. Calpol 2.5 ml.');
    }
    if (type === 'milestone' && !p.notes) {
      return onError('What happened? Describe the milestone, e.g. First smile.');
    }

    // an earlier entry without a duration stays open — the timer runs from
    // the given start (forgot to press Start, baby still asleep)
    const dur = earlier ? numOrNull(durInput) : null;
    const startsTimer = meta.timed && dur == null;
    if (earlier) {
      if (!startInput) return onError('Please pick when it happened.');
      p.start = startInput;
      if (dur != null) {
        if (!(dur > 0)) return onError('Duration must be at least a minute.');
        p.durationMin = dur;
      }
    } else {
      p.start = localNowIso();
    }
    if (startsTimer && home.open.some((e) => e.type === type) &&
        !confirm(`A ${meta.label.toLowerCase()} is already running. Start another?`)) return;

    setBusy(true);
    const resp = await run(() => api('/api/events', { method: 'POST', body: p }), onError);
    setBusy(false);
    if (resp) {
      const newId = resp.id;
      reset();
      onLogged(`${meta.label} ${startsTimer ? 'started' : 'logged'} ✓`, async () => {
        const r = await run(() => api(`/api/events/${newId}`, { method: 'DELETE' }), onError);
        if (r) onLogged('Entry removed.');
      });
    }
  }

  const goLabel = earlier ? 'Save'
    : meta.timed ? 'Start ' + meta.label.toLowerCase()
    : type === 'solid' && meal.size > 1 ? `Log meal · ${meal.size} foods`
    : 'Log now';

  return (
    <div className="card">
      <div className="type-grid">
        {types.map((t) => (
          <button
            key={t.key}
            className={'type-btn' + (t.key === type ? ' on' : '')}
            onClick={() => setType(t.key)}
          >
            <IconChip k={t.key} />
            <span>{t.short}</span>
          </button>
        ))}
      </div>

      {type === 'feed' && (
        <>
          <div className="side-hint">{home.sideHint?.text}</div>
          <SideSeg value={side} onChange={(v) => { setSide(v); setSideTouched(true); }} />
        </>
      )}

      {type === 'sleep' && (
        <>
          <div className="side-hint">Nap or night sleep?</div>
          <SleepSeg value={sleepKind}
            onChange={(v) => { setSleepKind(v); setSleepKindTouched(true); }} />
        </>
      )}

      {type === 'mood' && (
        <>
          <div className="side-hint">How was the baby’s day?</div>
          <MoodSeg value={mood} onChange={setMood} />
        </>
      )}

      {type === 'bottle' && (
        <div>
          <label className="f">Breast milk (ml)
            <input type="number" inputMode="numeric" min="0" value={bottleBm}
              onChange={(e) => setBottleBm(e.target.value)} /></label>
          <label className="f">Formula (ml)
            <input type="number" inputMode="numeric" min="0" value={bottleF}
              onChange={(e) => setBottleF(e.target.value)} /></label>
          <label className="f">Left in the bottle (ml) — if not finished
            <input type="number" inputMode="numeric" min="0" value={bottleLeft}
              onChange={(e) => setBottleLeft(e.target.value)} /></label>
        </div>
      )}

      {type === 'pump' && (
        <label className="f">Amount pumped (ml)
          <input type="number" inputMode="numeric" min="0" value={amount}
            onChange={(e) => setAmount(e.target.value)} /></label>
      )}

      {type === 'med' && (home.medChips || []).length > 0 && (
        /* the next dose is usually a repeat — one tap refills name + dose
           into the text box below, still editable before logging */
        <div className="food-chips">
          {home.medChips.map((m) => {
            const on = notes.trim().toLowerCase() === m.name.toLowerCase();
            return (
              <button key={m.name} type="button"
                className={'food-chip' + (on ? ' on' : '')}
                aria-pressed={on}
                onClick={() => setNotes(on ? '' : m.name)}>
                {m.name}
              </button>
            );
          })}
        </div>
      )}

      {type === 'solid' && (
        <>
          {foods.size ? (
            <div className="meal-tray" aria-label="Foods in this meal">
              {[...foods].map((name) => (
                <button key={name} type="button" className="food-chip on"
                  title={`Remove ${name}`} onClick={() => toggleFood(name)}>
                  <span aria-hidden="true">{emojiOf(name)}</span> {name}
                  <span className="meal-x" aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="side-hint">Tap every food in the meal — or type your own below.</div>
          )}
          <div className="food-chips">
            {(allFoods ? home.solidFoods : home.solidFoods.slice(0, 12))
              .map((f) => (
                <button key={f.name} type="button"
                  className={'food-chip' + (foods.has(f.name) ? ' on' : '')}
                  aria-pressed={foods.has(f.name)}
                  onClick={() => toggleFood(f.name)}>
                  <span aria-hidden="true">{f.emoji}</span> {f.name}
                </button>
              ))}
            {home.solidFoods.length > 12 && (
              <button type="button" className="food-chip more"
                onClick={() => setAllFoods(!allFoods)}>
                {allFoods ? 'less −' : 'more foods +'}
              </button>
            )}
          </div>
          <div className="food-add">
            <input type="text" value={notes} enterKeyHint="done"
              placeholder="Another food? e.g. hummus, oatcake"
              aria-label="Add a food not in the list"
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitDraft(); } }} />
            <button type="button" className="secondary" disabled={!notes.trim()}
              onClick={commitDraft}>Add</button>
          </div>
          <div className="side-hint">How much went down?</div>
          <EatenSeg value={eaten} onChange={setEaten} />
        </>
      )}

      <label className="toggle">
        <input type="checkbox" checked={earlier}
          onChange={(e) => {
            setEarlier(e.target.checked);
            if (e.target.checked && !startInput) setStartInput(localNowIso());
          }} /> Happened earlier
      </label>

      {earlier && (
        <div>
          <label className="f">When it started
            <input type="datetime-local" value={startInput}
              onChange={(e) => setStartInput(e.target.value)} /></label>
          {meta.timed && (
            <label className="f">Duration (minutes — empty = still running)
              <input type="number" inputMode="numeric" min="1" value={durInput}
                onChange={(e) => setDurInput(e.target.value)} /></label>
          )}
        </div>
      )}

      {type !== 'solid' && <input type="text" value={notes}
        placeholder={type === 'mood' ? 'What made it so? (optional)'
          : type === 'med' ? 'Medicine & dose — e.g. Calpol 2.5 ml'
          : type === 'milestone' ? 'What happened? e.g. First smile'
          : 'Notes (optional)'}
        onChange={(e) => setNotes(e.target.value)} />}
      <button id="goBtn" className="primary" disabled={busy} onClick={submit}>
        {busy ? 'Saving…' : goLabel}
      </button>
    </div>
  );
}
