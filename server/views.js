/**
 * Builds the render-ready payload for each view (home, stats, one day).
 * Pure functions: (events, settings, nowWall) → JSON the client renders
 * verbatim, computing nothing itself.
 *
 * Every time here is a wall ms (see time.js); `nowWall` comes from the
 * phone's clock via the request, so "today", elapsed times and day
 * boundaries follow the user's local time, not the server's.
 */

import { dayStart, wallMsToIso, wallMsToDate, MS_PER_DAY, MS_PER_MIN } from './time.js';
import { foodTokens, foodChips, foodHistory, FALLBACK_EMOJI } from './foods.js';

export const TYPES = {
  feed:   { label: 'Breastfeed',        short: 'Breast',  emoji: '🤱', timed: true },
  bottle: { label: 'Bottle',            short: 'Bottle',  emoji: '🍼', timed: false },
  solid:  { label: 'Solids',            short: 'Solids',  emoji: '🥣', timed: false },
  sleep:  { label: 'Sleep',             short: 'Sleep',   emoji: '😴', timed: true },
  play:   { label: 'Play / tummy time', short: 'Play',    emoji: '🧸', timed: true },
  pump:   { label: 'Pump',              short: 'Pump',    emoji: '🥛', timed: false },
  wet:    { label: 'Wet nappy',         short: 'Wet',     emoji: '💧', timed: false },
  dirty:  { label: 'Dirty nappy',       short: 'Dirty',   emoji: '💩', timed: false },
  med:    { label: 'Medicine',          short: 'Meds',    emoji: '💊', timed: false },
  mood:   { label: 'Day mood',          short: 'Mood',    emoji: '😊', timed: false },
  milestone: { label: 'Milestone',      short: 'Milestone', emoji: '⭐', timed: false },
};

// how the day went, entered once towards bedtime; side carries the verdict
export const MOODS = {
  good:  { emoji: '😊', word: 'a good day' },
  mixed: { emoji: '😐', word: 'a mixed day' },
  bad:   { emoji: '😞', word: 'a hard day' },
};
const ALL_TYPES = Object.keys(TYPES);

// ---------- formatting (en labels; wall ms in, strings out) ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const d = (wallMs) => new Date(wallMs);

function fmtMin(min) {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

const pad = (n) => String(n).padStart(2, '0');
// null start_time can only come from a human blanking the cell in the sheet
const fmtTime = (w) => (w == null ? '—' : `${pad(d(w).getUTCHours())}:${pad(d(w).getUTCMinutes())}`);

export function fmtDay(w, nowWall) {
  const today = dayStart(nowWall);
  if (w >= today) return 'Today';
  if (w >= today - MS_PER_DAY) return 'Yesterday';
  // the day pager spans years, so a bare "Sat 20 Sep" would be ambiguous
  const year = d(w).getUTCFullYear() !== d(nowWall).getUTCFullYear()
    ? ` ${d(w).getUTCFullYear()}` : '';
  return `${DAYS[d(w).getUTCDay()]} ${d(w).getUTCDate()} ${MONTHS[d(w).getUTCMonth()]}${year}`;
}

const agoDur = (w, nowWall) => {
  const m = Math.floor((nowWall - w) / MS_PER_MIN);
  return m < 1 ? 'just now' : `${fmtMin(m)} ago`;
};

/** Minutes of an event elapsed so far (open events count to now). A blanked
 *  start cell (hand-edited sheet) counts as 0, not as "since 1899". */
const elapsedMin = (e, nowWall) => (e.startWall == null ? 0
  : Math.max(0, Math.round(((e.endWall || nowWall) - e.startWall) / MS_PER_MIN)));

// ---------- shared pieces ----------

/** 'Saturday 12 December' */
const fmtDayLong = (w) =>
  `${DAYS_LONG[d(w).getUTCDay()]} ${d(w).getUTCDate()} ${MONTHS_LONG[d(w).getUTCMonth()]}`;

export function enabledTypes(settings) {
  const raw = String(settings.enabled_types || '').trim();
  if (!raw) return new Set(ALL_TYPES);
  const set = new Set(raw.split(',').map((s) => s.trim()).filter((k) => TYPES[k]));
  return set.size ? set : new Set(ALL_TYPES);
}

const sideName = (s) => (s === 'L' ? 'left' : s === 'R' ? 'right' : 'both sides');
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** Whole minutes gone by since `w`. */
const minSince = (w, nowWall) => Math.max(0, Math.floor((nowWall - w) / MS_PER_MIN));

/** Sleep segments overlapping [start, end), as minutes from `start`, clipped
 *  to the window and to now (open sleeps run to now). Sorted by start. Feeds
 *  the day-strip widget on the home screen and the rhythm view on stats.
 *  `cat` narrows to one category: 'night' (side === 'night') or 'nap' (the
 *  default — any sleep not marked night). */
function sleepSegments(events, start, end, nowWall, cat) {
  const segs = [];
  for (const e of events) {
    if (e.type !== 'sleep' || e.startWall == null) continue;
    if (cat === 'night' && e.side !== 'night') continue;
    if (cat === 'nap' && e.side === 'night') continue;
    const s = Math.max(e.startWall, start);
    const en = Math.min(e.endWall || nowWall, end);
    if (en <= s) continue;
    segs.push({ a: Math.round((s - start) / MS_PER_MIN),
      b: Math.round((en - start) / MS_PER_MIN),
      // the flag lets the bands paint night sleep in its own colour
      ...(e.side === 'night' && { night: true }) });
  }
  return segs.sort((x, y) => x.a - y.a);
}

/** Start minutes-of-day of the given event types inside [start, end). */
function startMinutes(events, types, start, end) {
  return events
    .filter((e) => types.includes(e.type) &&
      e.startWall != null && e.startWall >= start && e.startWall < end)
    .map((e) => Math.round((e.startWall - start) / MS_PER_MIN))
    .sort((x, y) => x - y);
}

/** Milk feeds (breast + bottle) and solids meals, as minutes-of-day. */
const feedMinutes = (events, start, end) => startMinutes(events, ['feed', 'bottle'], start, end);
const solidMinutes = (events, start, end) => startMinutes(events, ['solid'], start, end);

/** The drawable 24h shape of one day: sleep spans + feed and solids minutes. */
function dayShape(events, s, nowWall) {
  return {
    spans: sleepSegments(events, s, s + MS_PER_DAY, nowWall),
    feeds: feedMinutes(events, s, s + MS_PER_DAY),
    solids: solidMinutes(events, s, s + MS_PER_DAY),
  };
}

/**
 * The family's target day, from the plan stored in Settings: planned naps
 * ("08:30-10:00, 11:45-13:15"), planned feed and solids times ("07:00,
 * 10:00, …") and the existing night window as the night target. Same
 * {spans, feeds, solids} shape the bands draw, so the plan renders with the day-band code. Null when no
 * plan is set. The cells are hand-editable text, so parsing is lenient:
 * junk tokens drop out rather than break the band.
 */
export function targetDay(settings) {
  const naps = [];
  for (const t of String(settings.target_naps || '').split(',')) {
    const m = /^\s*(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\s*$/.exec(t);
    if (!m) continue;
    const a = parseHm(m[1], null);
    const b = parseHm(m[2], null);
    if (a != null && b != null && b > a) naps.push({ a, b });
    if (naps.length >= 8) break;
  }
  const times = (cell, max) => String(cell || '').split(',')
    .map((t) => parseHm(t.trim(), null))
    .filter((min) => min != null)
    .slice(0, max)
    .sort((x, y) => x - y);
  const feeds = times(settings.target_feeds, 16);
  const solids = times(settings.target_solids, 6);
  if (!naps.length && !feeds.length && !solids.length) return null;
  const nw = nightWindow(settings);
  const night = nw.startMin > nw.endMin // the usual: night crosses midnight
    ? [{ a: 0, b: nw.endMin, night: true }, { a: nw.startMin, b: 1440, night: true }]
    : [{ a: nw.startMin, b: nw.endMin, night: true }];
  return {
    spans: [...night, ...naps].sort((x, y) => x.a - y.a),
    feeds,
    solids,
    napCount: naps.length,
    feedCount: feeds.length,
    solidCount: solids.length,
  };
}

// one readout per 15 minutes: fine enough for "by half past two", coarse
// enough that a week of days adds only a few KB gzipped to the home payload
const SCRUB_STEP = 15;

const hm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; // 1440 → "24:00"

/**
 * The scrubber's data, one entry per 15-minute step from 00:00 to 24:00 —
 * what had gone down by that time of this day. The slider position IS the
 * index, so dragging is pure lookup on the client: all sums happen here,
 * once, and paging to another day compares the same clock time.
 * - `scrub`: one line of text ("By 14:30 · ≈420ml · 5 feeds").
 * - `totals`: the same moment as [value, caption] pairs. A figure whose
 *   activity is hidden and unused is left out.
 */
function scrubPoints(events, s, assumedMl, nowWall, en) {
  const feeds = events
    .filter((e) => (e.type === 'feed' || e.type === 'bottle') &&
      e.startWall != null && e.startWall >= s && e.startWall < s + MS_PER_DAY)
    .map((e) => ({
      min: Math.round((e.startWall - s) / MS_PER_MIN),
      ml: e.type === 'feed' ? assumedMl : bottleTaken(e).taken,
      est: e.type === 'feed', // breastfeeds make the total an estimate
    }))
    .sort((x, y) => x.min - y.min);
  const solids = solidMinutes(events, s, s + MS_PER_DAY);
  const segs = sleepSegments(events, s, s + MS_PER_DAY, nowWall);

  const wet = startMinutes(events, ['wet'], s, s + MS_PER_DAY);
  const dirty = startMinutes(events, ['dirty'], s, s + MS_PER_DAY);
  const show = {
    milk: en.has('feed') || en.has('bottle') || feeds.length > 0,
    sleep: en.has('sleep') || segs.length > 0,
    nappies: en.has('wet') || en.has('dirty') || wet.length + dirty.length > 0,
  };

  const out = [];
  const totals = [];
  for (let i = 0; i <= 96; i++) {
    const m = i * SCRUB_STEP;
    let ml = 0, n = 0, est = false;
    for (const f of feeds) {
      if (f.min > m) break;
      ml += f.ml; n += 1; est = est || f.est;
    }
    const sleepMin = segs.reduce(
      (a, g) => a + Math.max(0, Math.min(g.b, m) - g.a), 0);
    const parts = [];
    if (ml) parts.push(`${est ? '≈' : ''}${ml}ml`);
    if (n) parts.push(plural(n, 'feed'));
    const meals = solids.filter((min) => min <= m).length;
    if (meals) parts.push(plural(meals, 'meal'));
    if (sleepMin) parts.push(`${fmtMin(sleepMin)} asleep`);
    out.push(`By ${hm(m)} · ${parts.length ? parts.join(' · ') : 'nothing yet'}`);
    const naps = segs.filter((g) => !g.night && g.a <= m).length;
    const soiled = dirty.filter((min) => min <= m).length;
    const nappies = soiled + wet.filter((min) => min <= m).length;
    totals.push([
      ...(show.milk ? [[`${est ? '≈' : ''}${ml} ml`, `in ${plural(n, 'feed')}`]] : []),
      ...(show.sleep ? [[fmtMin(sleepMin), naps ? `asleep, ${plural(naps, 'nap')}` : 'asleep']] : []),
      ...(show.nappies ? [[plural(nappies, 'nappy', 'nappies'), `${soiled} dirty`]] : []),
    ]);
  }
  return { scrub: out, totals };
}

/** 'Plan: 2 of 4 naps, 5 of 7 feeds, 1 of 2 meals' — one day held against the plan.
 *  Counts come from the drawn shape, so an open nap counts the moment it
 *  starts, exactly like the band shows it. */
function planLine(shape, target) {
  const parts = [];
  if (target.napCount) {
    parts.push(`${shape.spans.filter((sp) => !sp.night).length} of ${target.napCount} naps`);
  }
  if (target.feedCount) parts.push(`${shape.feeds.length} of ${target.feedCount} feeds`);
  if (target.solidCount) parts.push(`${shape.solids.length} of ${target.solidCount} meal${target.solidCount === 1 ? '' : 's'}`);
  return 'Plan: ' + parts.join(', ');
}

// For solids the side column stores how much was eaten (a shared sheet is a
// readable contract — 'taste'/'some'/'lots' make sense to a human in a cell).
export const EATEN = { taste: 'just a taste', some: 'ate some', lots: 'ate lots' };

/** What a bottle actually delivered — leftoverMl is the sheet's leftover_ml
 *  column. The milk and formula were mixed, so an unfinished bottle's
 *  leftover comes off both pro-rata; the milk share is rounded and formula
 *  absorbs the remainder, so the parts always sum to what was taken. A
 *  hand-edited leftover beyond the bottle clamps to it. */
function bottleTaken(e) {
  const offered = (e.amountMl || 0) + (e.formulaMl || 0);
  const left = Math.min(e.leftoverMl || 0, offered);
  const taken = offered - left;
  const milk = offered ? Math.round((e.amountMl || 0) * (taken / offered)) : 0;
  return { milk, formula: taken - milk, taken, offered, left };
}

// A medicine entry keeps "name + dose" as one free-text string in the notes
// column ("Calpol 2.5 ml") — doses come in ml, drops, sachets, so a number
// column can't hold them, and the sheet cell stays human-readable. NOT
// comma-split like foods: a European dose is written "2,5 ml".
const medName = (e) => String(e.notes || '').trim();

/** Chips for the quick log: the family's recent medicines, newest first —
 *  the next dose is usually a repeat of name AND dose, so one tap refills
 *  both. Deduped case-insensitively, first-typed casing wins. */
function medChips(events) {
  const chips = [];
  const seen = new Set();
  for (const e of events) { // newest first
    if (e.type !== 'med') continue;
    const name = medName(e).slice(0, 60);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    chips.push({ name });
    if (chips.length >= 8) break;
  }
  return chips;
}

/** The last bottle as offered (what was left over belongs to that feed, not
 *  the next one) — the quick log's one-tap preset. Null before the first. */
function lastBottle(events) {
  const e = events.find((x) => x.type === 'bottle' && (x.amountMl || x.formulaMl));
  if (!e) return null;
  const what = [e.amountMl && `${e.amountMl}ml milk`, e.formulaMl && `${e.formulaMl}ml formula`];
  return { label: `Last: ${what.filter(Boolean).join(' + ')}`,
    amountMl: e.amountMl || null, formulaMl: e.formulaMl || null };
}

/** The newest event of each type that has already started, newest first. */
function newestOfEach(events, nowWall) {
  const found = new Map();
  for (const e of events) {
    if (!found.has(e.type) && e.startWall != null && e.startWall <= nowWall) found.set(e.type, e);
  }
  return [...found.values()];
}

/** The two facts worth reading first: asleep or awake and for how long, and
 *  when the baby last ate. Either is absent until there is data for it. */
function nowStatus(events, newest, en, nowWall) {
  const out = [];
  const push = (k, label, w, sub) =>
    out.push({ k, label, value: fmtMin(minSince(w, nowWall)), sub });
  if (en.has('sleep')) {
    let asleep = null, woke = 0;
    for (const e of events) {
      if (e.type !== 'sleep' || e.startWall == null || e.startWall > nowWall) continue;
      if (!e.endWall) { asleep = e; break; }
      if (e.endWall <= nowWall) woke = Math.max(woke, e.endWall);
    }
    const from = asleep ? asleep.startWall : woke;
    if (from) push('sleep', asleep ? 'Asleep' : 'Awake', from, `since ${fmtTime(from)}`);
  }
  const last = newest.find((e) => e.type === 'feed' || e.type === 'bottle');
  if (last && (en.has('feed') || en.has('bottle'))) {
    const how = last.type === 'bottle' ? 'Bottle' : last.side ? cap(sideName(last.side)) : 'Breast';
    push('feed', last.type === 'feed' && !last.endWall ? 'Feeding' : 'Last feed',
      last.startWall, `${how}, ${fmtTime(last.startWall)}`);
  }
  return out;
}

/** Is `nowWall` inside the family's night window? */
function inNight(settings, nowWall) {
  const { startMin: a, endMin: b } = nightWindow(settings);
  const m = Math.floor((nowWall - dayStart(nowWall)) / MS_PER_MIN);
  return a > b ? m >= a || m < b : m >= a && m < b;
}

/**
 * The logging buttons: `main` is what everyone reaches for (up to five), `more`
 * the rest (behind one button on a phone, all in view on a laptop). Wet and
 * dirty share a button. `sub` is its own status: the next side, or the time
 * since the last one. `nextSide` is the breast to offer next, if known.
 */
function buildDock(newest, nextSide, settings, en, nowWall) {
  const since = (...types) => {
    const e = newest.find((x) => types.includes(x.type));
    if (!e) return '';
    if ((TYPES[e.type] || {}).timed && !e.endWall) return 'Running';
    const min = minSince(e.type === 'sleep' ? e.endWall : e.startWall, nowWall);
    return min < 1440 ? fmtMin(min) : `${Math.floor(min / 1440)}d`;
  };
  const nappies = ['wet', 'dirty'].filter((k) => en.has(k));
  const all = [
    { key: 'feed', label: 'Breast',
      sub: nextSide ? `${cap(sideName(nextSide))} next` : since('feed') },
    { key: 'bottle', label: 'Bottle' },
    { key: 'sleep', label: inNight(settings, nowWall) ? 'Night' : 'Nap' },
    ...(nappies.length ? [{ key: nappies.length === 2 ? 'nappies' : nappies[0],
      label: 'Nappy', sub: since(...nappies) }] : []),
    ...['solid', 'pump', 'play', 'med', 'milestone', 'mood']
      .map((key) => ({ key, label: key === 'med' ? 'Medicine' : TYPES[key].short })),
  ].filter((b) => b.key === 'nappies' || en.has(b.key))
    .map((b) => ({ sub: since(b.key), ...b }));
  // five fit across a phone; a lone leftover isn't worth a "More" button
  return all.length <= 5 ? { main: all, more: [] } : { main: all.slice(0, 4), more: all.slice(4) };
}

// Free-text fields (notes, the email local-part of loggedBy) travel as raw
// data; the client HTML-escapes at its single render boundary. Escaping here
// too would double-escape (a note "a & b" would display as "a &amp; b"), so
// the server deliberately does not escape display strings.

/** The raw fields the edit modal needs, ISO-encoded. */
export function rawEvent(e) {
  return {
    id: e.id,
    type: e.type,
    start: e.startWall != null ? wallMsToIso(e.startWall) : '',
    durationMin: e.durationMin,
    side: e.side || '',
    amountMl: e.amountMl,
    formulaMl: e.formulaMl,
    leftoverMl: e.leftoverMl ?? null,
    notes: e.notes || '',
  };
}

function eventDetails(e, { dur = '', showBy = false } = {}) {
  const parts = [];
  if (e.type === 'solid') {
    // notes already carry the food, so only the eaten amount is added here
    if (e.notes) parts.push(e.notes);
    if (EATEN[e.side]) parts.push(EATEN[e.side]);
  } else if (e.type === 'sleep') {
    // naps are the unmarked default — only 'night' is worth a word
    if (e.side === 'night') parts.push('night');
  } else if (e.type === 'mood') {
    if (MOODS[e.side]) parts.push(`${MOODS[e.side].emoji} ${MOODS[e.side].word}`);
  } else if (e.side && e.type !== 'bottle') parts.push(cap(sideName(e.side)));
  if (e.type === 'bottle') {
    // an unfinished bottle logs what actually went down, not the recipe
    const b = bottleTaken(e);
    if (b.left) parts.push(`took ${b.taken}ml of ${b.offered}ml`);
    else {
      if (e.amountMl) parts.push(`${e.amountMl}ml milk`);
      if (e.formulaMl) parts.push(`${e.formulaMl}ml formula`);
    }
  } else if (e.amountMl) {
    parts.push(`${e.amountMl}ml`);
  }
  if (dur) parts.push(dur);
  if (e.notes && e.type !== 'solid') parts.push(e.notes);
  if (showBy && e.loggedBy) parts.push('by ' + e.loggedBy.split('@')[0]);
  return parts.join(' · ');
}

// a running timer this old was probably just forgotten — nudge to fix it
const STALE_MIN = { feed: 120, play: 180, sleep: 840 };

/** Midnight of the earliest logged day, clamped to today — the floor the
 *  day pager can reach. Today when nothing is logged yet. */
function firstDayOf(events, today) {
  let first = Infinity;
  for (const e of events) {
    if (e.startWall != null && e.startWall < first) first = e.startWall;
  }
  return first === Infinity ? today : Math.min(dayStart(first), today);
}

/** One day's entries, newest first — what the entry list renders. An event
 *  belongs to the day it STARTED (a sleep crossing midnight stays on its
 *  bedtime day; the running copy is on the open-timers card anyway). */
function dayEntries(events, s, nowWall) {
  const end = s + MS_PER_DAY;
  const list = events.filter((e) => e.startWall != null && e.startWall >= s && e.startWall < end);
  // who logged it only matters on a day more than one person did
  const showBy = new Set(list.map((e) => e.loggedBy).filter(Boolean)).size > 1;
  return list
    .map((e) => {
      const t = TYPES[e.type] || { label: e.type, emoji: '❓', timed: false };
      const running = t.timed && !e.endWall;
      return {
        id: e.id, type: e.type, emoji: t.emoji, label: t.label,
        details: eventDetails(e, { showBy, dur: running ? `${fmtMin(elapsedMin(e, nowWall))} so far`
          : e.durationMin != null ? fmtMin(e.durationMin) : '' }),
        time: fmtTime(e.startWall),
        raw: rawEvent(e),
      };
    });
}

const NTH = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'];
const COUNT = ['', 'one', 'two', 'three', 'four', 'five', 'six'];

/**
 * What today's "up next" card suggests: whichever comes first of the next
 * feed, the next solids meal and the next sleep, worked out from the plan's RHYTHM anchored to the day as it
 * actually went. Babies rarely follow the clock, so the plan's wake window
 * is measured from the real last wake-up and the plan's feed gap from the
 * real last feed — the suggestions drift with the day instead of nagging
 * about a timetable the morning already broke. Null without
 * a plan, or when nothing sensible is left to suggest today.
 */
function upNext(events, s, en, target, nw, nowWall) {
  if (!target) return null;
  const nowMin = Math.round((nowWall - s) / MS_PER_MIN);
  const cands = [];

  // feeds: the real last feed + the plan's gap at that point of the day
  // (the gap after the planned feed nearest to it); quiet once the day has
  // had as many feeds as the plan
  const plan = target.feeds;
  if ((en.has('feed') || en.has('bottle')) && plan.length) {
    const had = events.filter((e) => (e.type === 'feed' || e.type === 'bottle') &&
      e.startWall != null && e.startWall >= s && e.startWall <= nowWall);
    if (!had.length) {
      cands.push({ type: 'feed', title: 'Next feed', min: plan[0] });
    } else if (had.length < plan.length) {
      const last = Math.round((Math.max(...had.map((e) => e.startWall)) - s) / MS_PER_MIN);
      let i = 0;
      for (let j = 1; j < plan.length; j++) {
        if (Math.abs(plan[j] - last) < Math.abs(plan[i] - last)) i = j;
      }
      const gap = plan[i + 1] != null ? plan[i + 1] - plan[i] : plan[i] - plan[i - 1];
      cands.push({ type: 'feed', title: 'Next feed', min: last + gap });
    }
  }

  // solids: like feeds, the real last meal + the plan's gap to the next one.
  // Meals belong to the daytime, so an overdue one goes quiet after bedtime
  // (or after the last planned meal, should that be later); with none logged
  // yet, a missed breakfast gives way to lunch once lunch is due
  const meals = target.solids;
  const bedtime = nw.startMin > nw.endMin ? nw.startMin : 1440;
  const lastCall = Math.max(bedtime, ...meals);
  if (en.has('solid') && meals.length && nowMin <= lastCall) {
    const had = solidMinutes(events, s, nowWall + 1);
    if (!had.length) {
      const due = meals.filter((min) => min <= nowMin);
      cands.push({ type: 'solid', title: 'Next solids', min: due.length ? due[due.length - 1] : meals[0] });
    } else if (had.length < meals.length) {
      const last = had[had.length - 1];
      let i = 0;
      for (let j = 1; j < meals.length; j++) {
        if (Math.abs(meals[j] - last) < Math.abs(meals[i] - last)) i = j;
      }
      // the last planned meal is already eaten → nothing more to suggest
      if (meals[i + 1] != null) {
        cands.push({ type: 'solid', title: 'Next solids',
          min: Math.min(last + meals[i + 1] - meals[i], lastCall) });
      }
    }
  }

  // sleeps: the real last wake-up + the plan's wake window before the next
  // unmet nap; nothing while asleep, and once the naps are done (or the
  // next would land past bedtime) the night itself is the suggestion
  const sleeps = events.filter((e) => e.type === 'sleep' && e.startWall != null &&
    e.startWall >= s - MS_PER_DAY && e.startWall <= nowWall);
  if (en.has('sleep') && !sleeps.some((e) => e.endWall == null)) {
    const naps = target.spans.filter((sp) => !sp.night);
    const done = sleeps.filter((e) => e.side !== 'night' && e.startWall >= s).length;
    // never earlier than the planned morning: a night waking is not a wake-up
    let wake = nw.endMin;
    for (const e of sleeps) {
      if (e.endWall != null && e.endWall >= s && e.endWall <= nowWall) {
        wake = Math.max(wake, Math.round((e.endWall - s) / MS_PER_MIN));
      }
    }
    const next = done < naps.length
      ? wake + Math.max(0, naps[done].a - (done ? naps[done - 1].b : nw.endMin))
      : Infinity;
    if (next < nw.startMin) cands.push({ type: 'sleep', title: 'Next nap', side: '', action: 'Start nap', min: next,
      note: `${NTH[done] || `Number ${done + 1}`} of ${COUNT[naps.length] || naps.length} planned` });
    else cands.push({ type: 'sleep', title: 'Night sleep', side: 'night', action: 'Start night',
      min: nw.startMin });
  }

  const tieRank = { feed: 0, solid: 1, sleep: 2 };
  const [c] = cands
    .filter((x) => x.min < 1440) // past midnight — tomorrow's business
    .sort((a, b) => a.min - b.min || tieRank[a.type] - tieRank[b.type]);
  return c ? {
    type: c.type,
    title: `${c.title} around ${hm(c.min)}`,
    details: c.min <= nowMin ? 'Any time now' : c.note || `In ${fmtMin(c.min - nowMin)}`,
    // a sleep can be started from the card
    ...(c.action && { action: c.action, side: c.side }),
  } : null;
}

/**
 * Everything the client shows for one selected day: the 24h band, the
 * summary rows, the entry list — plus `prev`/`next` date pointers so paging
 * is pure link-following. `prev` stops at the first day with data, `next`
 * at today; the client never does date arithmetic.
 */
function dayPayload(events, s, { en, assumedMl, nowWall, today, firstDay, target, nw }) {
  const isToday = s === today;
  // the builders below walk their events many times: give them this day's
  // (and sleeps reaching into it), not the whole history
  const near = events.filter((e) => e.startWall != null && e.startWall < s + MS_PER_DAY &&
    (e.startWall >= s || (e.type === 'sleep' && (e.endWall || nowWall) > s)));
  const shape = dayShape(near, s, nowWall);
  return {
    date: wallMsToDate(s),
    name: fmtDay(s, nowWall),
    long: fmtDayLong(s),
    today: isToday,
    ...shape,
    mood: dayMood(near, s),
    rows: summaryRows(events, s, en, assumedMl, nowWall, isToday),
    entries: dayEntries(near, s, nowWall),
    ...scrubPoints(near, s, assumedMl, nowWall, en),
    plan: target ? planLine(shape, target) : null,
    upNext: isToday ? upNext(events, s, en, target, nw, nowWall) : null,
    prev: s > firstDay ? wallMsToDate(s - MS_PER_DAY) : null,
    next: s < today ? wallMsToDate(s + MS_PER_DAY) : null,
  };
}

// ---------- the home payload (log tab: form meta, open timers, summary, list) ----------

export function buildHome(events, settings, nowWall) {
  const en = enabledTypes(settings);
  const isTimed = (e) => (TYPES[e.type] || {}).timed;
  const topDate = fmtDayLong(nowWall);

  // form metadata: the type grid and the side suggestion
  const types = Object.entries(TYPES).map(([key, t]) => ({
    key, label: t.label, short: t.short, emoji: t.emoji, timed: t.timed,
  }));
  let sideHint = null;
  const lastSide = events.find((e) => e.type === 'feed' && e.side);
  if (!lastSide) {
    sideHint = { text: 'Which side?', suggest: '' };
  } else {
    const suggest = lastSide.side === 'L' ? 'R' : lastSide.side === 'R' ? 'L' : '';
    sideHint = {
      text: `Last time: ${sideName(lastSide.side)} · ${agoDur(lastSide.startWall, nowWall)}` +
        (suggest ? ` — try ${sideName(suggest)}` : ''),
      suggest,
    };
  }

  // open timers
  const open = events
    .filter((e) => isTimed(e) && !e.endWall)
    .map((e) => {
      const min = elapsedMin(e, nowWall);
      const stale = min > (STALE_MIN[e.type] || 180);
      const t = TYPES[e.type] || { label: e.type, emoji: '❓' };
      return {
        id: e.id, type: e.type, emoji: t.emoji,
        label: t.label + (e.side ? ' · ' + e.side : ''),
        sub: stale ? `running ${fmtMin(min)} — forgot to stop? Tap to fix`
          : `${fmtTime(e.startWall)} · tap to edit`,
        stale, elapsed: fmtMin(min), raw: rawEvent(e),
      };
    });

  const newest = newestOfEach(events, nowWall);
  const plan = targetDay(settings);
  return {
    topDate,
    types,
    settings: {
      breastfeedMl: Number(settings.breastfeed_ml) || 60,
      enabledTypes: ALL_TYPES.filter((k) => en.has(k)),
      // minutes-of-day; the client preselects Night for sleeps started inside
      nightStartMin: nightWindow(settings).startMin,
      nightEndMin: nightWindow(settings).endMin,
      // the stored plan strings, echoed for the settings form, and their
      // sizes — the builder's count boxes start from the current plan
      targetNaps: String(settings.target_naps || ''),
      targetFeeds: String(settings.target_feeds || ''),
      targetSolids: String(settings.target_solids || ''),
      targetNapCount: plan ? plan.napCount : 0,
      targetFeedCount: plan ? plan.feedCount : 0,
      targetSolidCount: plan ? plan.solidCount : 0,
    },
    sideHint,
    solidFoods: en.has('solid') ? foodChips(events) : [],
    foodFallbackEmoji: FALLBACK_EMOJI, // for foods typed into the quick-log
    medChips: en.has('med') ? medChips(events) : [],
    lastBottle: lastBottle(events),
    status: nowStatus(events, newest, en, nowWall),
    dock: buildDock(newest, sideHint.suggest, settings, en, nowWall),
    open,
    summary: buildSummary(events, settings, nowWall),
  };
}

// ---------- day summary ----------

/**
 * The summary rows for one day [s, s+DAY) — the SAME layout for every day,
 * so paging back reads exactly like today. `isToday` adds what only makes
 * sense in the present: the recency rows (breasts emptied, last ate), the
 * ago-strings, and open events counting toward the day.
 */
function summaryRows(events, s, en, assumedMl, nowWall, isToday) {
  const dayEnd = s + MS_PER_DAY;
  const isTimed = (e) => (TYPES[e.type] || {}).timed;
  const inDay = (e) => e.startWall != null && ((e.startWall >= s && e.startWall < dayEnd) ||
    (isToday && ((e.endWall && e.endWall >= s) || (isTimed(e) && !e.endWall))));
  const of = (t) => events.filter((e) => e.type === t && inDay(e));
  const allOf = (t) => events.filter((e) => e.type === t); // newest first
  const openFeed = isToday && events.some((e) => e.type === 'feed' && !e.endWall);
  // minutes of a timed event inside this day (open events run to now)
  const overlap = (e) => (e.startWall == null ? 0 : Math.max(0, Math.round(
    (Math.min(e.endWall || nowWall, dayEnd, nowWall) - Math.max(e.startWall, s)) / MS_PER_MIN)));

  const rows = [];
  // `k` is the icon key the client maps to its SVG set; `emoji` is the
  // plain-text fallback.
  const pushRow = (k, emoji, label, ago, parts) => {
    const value = parts.filter(Boolean).join(' · ');
    if (!value && !ago) return;
    rows.push({ kind: 'row', k, emoji, label, ago, value });
  };
  const pushSub = (label, value) => rows.push({ kind: 'sub', label, value });

  // milk taken that day, breastfeeds counted at the assumed amount
  // (≈ only when they contribute; a bottles-only day is exact). Today's ago
  // is when the baby last ate — breastfeed or bottle, whichever is later.
  const feeds = of('feed');
  const bottles = of('bottle');
  // unfinished bottles count what was taken, split pro-rata (bottleTaken)
  const bmMl = bottles.reduce((a, e) => a + bottleTaken(e).milk, 0);
  const formulaMl = bottles.reduce((a, e) => a + bottleTaken(e).formula, 0);
  const breastfedMl = feeds.length * assumedMl;
  const totalMl = bmMl + formulaMl + breastfedMl;
  const lastAte = isToday ? events.find((e) => e.type === 'feed' || e.type === 'bottle') : null;
  pushRow('milk', '🍽️', isToday ? 'Milk today' : 'Milk',
    openFeed ? 'feeding now'
      : lastAte ? agoDur(lastAte.startWall, nowWall) + (lastAte.type === 'bottle' ? ' (bottle)' : ' (breast)')
      : '',
    [totalMl ? `${breastfedMl ? '≈' : ''}${totalMl}ml` : '']);
  if (feeds.length) pushSub('Breastfed', `${feeds.length}× · ≈${breastfedMl}ml`);
  if (bmMl) pushSub('Bottle milk', `${bmMl}ml`);
  if (formulaMl) pushSub('Formula', `${formulaMl}ml`);

  const solids = of('solid');
  if (en.has('solid') || solids.length) {
    const lastSolid = allOf('solid')[0];
    // dedupe case-insensitively, keeping the first-typed casing
    const seen = new Set();
    const foodsThatDay = solids.flatMap((e) => foodTokens(e)).filter((t) => {
      if (seen.has(t.toLowerCase())) return false;
      seen.add(t.toLowerCase());
      return true;
    });
    pushRow('solid', '🥣', 'Solids',
      isToday && lastSolid ? agoDur(lastSolid.startWall, nowWall) : '',
      [solids.length ? `${solids.length}×` : '', foodsThatDay.join(', ')]);
  }

  // sleep splits into two categories. Naps (the unmarked default) belong to
  // the calendar day. Night-marked sleep belongs to the MORNING it ends on:
  // it's counted over a noon-to-noon window, so "Night" on day D is the
  // whole night that led into D — including its pre-midnight part from the
  // previous day. Tonight's sleep, still running at bedtime, counts toward
  // tomorrow. Subs appear only once night-marking is in use.
  const napSegs = sleepSegments(events, s, dayEnd, nowWall, 'nap');
  const napMin = napSegs.reduce((a, g) => a + (g.b - g.a), 0);
  const nightMin = sleepSegments(events,
    s - MS_PER_DAY / 2, s + MS_PER_DAY / 2, nowWall, 'night')
    .reduce((a, g) => a + (g.b - g.a), 0);
  const sleepMin = napMin + nightMin;
  if (en.has('sleep') || sleepMin) {
    const sleepsAll = allOf('sleep');
    const sleepingNow = sleepsAll.some((e) => !e.endWall);
    const lastWake = sleepsAll.find((e) => e.endWall);
    pushRow('sleep', '😴', 'Sleep',
      !isToday ? ''
        : sleepingNow ? 'sleeping now'
        : lastWake ? 'awake for ' + fmtMin(minSince(lastWake.endWall, nowWall)) : '',
      [sleepMin ? fmtMin(sleepMin) : '']);
    if (nightMin) {
      pushSub('Night', fmtMin(nightMin));
      if (napMin) pushSub('Naps', `${napSegs.length}× · ${fmtMin(napMin)}`);
    }
  }

  const playMin = events.filter((e) => e.type === 'play')
    .reduce((a, e) => a + overlap(e), 0);
  if (en.has('play') || playMin) {
    const lastPlay = allOf('play')[0];
    pushRow('play', '🧸', 'Play',
      isToday && lastPlay ? (!lastPlay.endWall ? 'playing now' : agoDur(lastPlay.startWall, nowWall)) : '',
      [playMin ? fmtMin(playMin) : '']);
  }

  const pumps = of('pump');
  if (en.has('pump') || pumps.length) {
    const lastPump = allOf('pump')[0];
    const pumpMl = pumps.reduce((a, e) => a + (e.amountMl || 0), 0);
    pushRow('pump', '🥛', 'Pumped',
      isToday && lastPump ? agoDur(lastPump.startWall, nowWall) : '',
      [pumps.length ? `${pumps.length}×` : '', pumpMl ? `${pumpMl}ml` : '']);
  }

  const wet = of('wet').length;
  const dirty = of('dirty').length;
  if (en.has('wet') || en.has('dirty') || wet || dirty) {
    const lastNappy = events.find((e) => e.type === 'wet' || e.type === 'dirty');
    pushRow('nappies', '💧💩', 'Nappies',
      isToday && lastNappy ? agoDur(lastNappy.startWall, nowWall) : '',
      [(wet || dirty) ? `${wet} wet · ${dirty} dirty` : '']);
  }

  // medicines given that day; today's ago is the last dose EVER (that's the
  // "can she have more Calpol yet?" number, even when today has none yet)
  const meds = of('med');
  if (en.has('med') || meds.length) {
    const lastMed = allOf('med')[0];
    const seen = new Set();
    const names = meds.map((e) => medName(e)).filter((n) => {
      if (!n || seen.has(n.toLowerCase())) return false;
      seen.add(n.toLowerCase());
      return true;
    });
    pushRow('med', '💊', 'Medicine',
      isToday && lastMed ? agoDur(lastMed.startWall, nowWall) : '',
      [meds.length ? `${meds.length}×` : '', names.join(', ')]);
  }

  // how the day went — newest mood entry of the day wins (events are
  // newest-first), so a corrected verdict overrides the earlier one
  const mood = of('mood').find((e) => MOODS[e.side]);
  if (mood) {
    pushRow('mood', '😊', 'Day mood', '',
      [`${MOODS[mood.side].emoji} ${MOODS[mood.side].word}`, mood.notes || '']);
  }

  // a milestone reached that day — rare, so the row only shows when it has one
  const firsts = of('milestone').map((e) => String(e.notes || '').trim()).filter(Boolean);
  if (firsts.length) pushRow('milestone', '⭐', 'Milestone', '', [firsts.reverse().join(', ')]);

  return rows;
}

/** The newest mood verdict logged for the day starting at `s`, as its
 *  emoji — what the band rows show at their right edge. */
function dayMood(events, s) {
  const e = events.find((x) => x.type === 'mood' && MOODS[x.side] &&
    x.startWall != null && x.startWall >= s && x.startWall < s + MS_PER_DAY);
  return e ? MOODS[e.side].emoji : null;
}

function buildSummary(events, settings, nowWall) {
  const dayStartMs = dayStart(nowWall);
  const assumedMl = Number(settings.breastfeed_ml) || 60;
  const en = enabledTypes(settings);

  if (!events.length) {
    return {
      empty: true,
      note: 'Nothing here yet. Pick an activity above and tap the green button — ' +
        'your day builds up here, and every entry can be edited later by tapping it in the list.',
      rows: [],
    };
  }

  const rows = summaryRows(events, dayStartMs, en, assumedMl, nowWall, true);

  // The recent days ship with the home payload — paging within them costs
  // no extra sheet reads; older days are fetched one at a time from
  // /api/days/:date, back to `firstDate` (as far as the data goes). The
  // window starts at the first logged day, so a young tracker never pages
  // into blank days. Past days carry their own rows (same layout as today,
  // minus the now-statuses); today's rows are the top-level `rows` so they
  // aren't shipped twice.
  const firstDay = firstDayOf(events, dayStartMs);
  const target = targetDay(settings);
  const ctx = { en, assumedMl, nowWall, today: dayStartMs, firstDay, target,
    nw: nightWindow(settings) };
  const days = [];
  for (let s = Math.max(dayStartMs - 6 * MS_PER_DAY, firstDay); s <= dayStartMs; s += MS_PER_DAY) {
    const day = dayPayload(events, s, ctx);
    if (day.today) delete day.rows;
    days.push(day);
  }

  return {
    empty: false,
    days,
    firstDate: wallMsToDate(firstDay), // the date picker's lower bound
    nowMin: Math.round((nowWall - dayStartMs) / MS_PER_MIN),
    // the scrubber's default position (the current 15-min step), so the
    // client needs no clock arithmetic of its own
    scrubNow: Math.min(96, Math.round((nowWall - dayStartMs) / MS_PER_MIN / SCRUB_STEP)),
    // the plan is the same every day — shipped once, drawn above each day
    target: target && { spans: target.spans, feeds: target.feeds, solids: target.solids },
    rows,
    note: en.has('feed') ? `1 breastfeed ≈ ${assumedMl}ml — tap to change` : null,
  };
}

// ---------- stats (charts + table over an arbitrary date range) ----------

export const MAX_STATS_DAYS = 92;

/**
 * fromWall/toWall are day-start wall ms, inclusive. The caller validates
 * the range; this builds per-day aggregates plus everything the charts
 * and table print.
 */
export function buildStats(events, settings, fromWall, toWall) {
  const assumedMl = Number(settings.breastfeed_ml) || 60;
  const n = Math.round((toWall - fromWall) / MS_PER_DAY) + 1;

  const days = [];
  for (let i = 0; i < n; i++) {
    const start = fromWall + i * MS_PER_DAY;
    const end = start + MS_PER_DAY;
    const dd = d(start);
    days.push({
      date: wallMsToDate(start),
      start, end,
      label: n <= 7 ? DAYS[dd.getUTCDay()] : String(dd.getUTCDate()),
      full: `${DAYS[dd.getUTCDay()]} ${dd.getUTCDate()} ${MONTHS[dd.getUTCMonth()]}`,
      brief: `${DAYS[dd.getUTCDay()]} ${dd.getUTCDate()}`,
    });
  }
  days.forEach((day) => {
    const started = (t) => events.filter((e) =>
      e.type === t && e.startWall >= day.start && e.startWall < day.end);
    const feeds = started('feed');
    const bottles = started('bottle');
    day.bfCount = feeds.length;
    day.feedCount = feeds.length + bottles.length;
    day.bfMl = feeds.length * assumedMl;
    day.bmMl = bottles.reduce((a, e) => a + bottleTaken(e).milk, 0);
    day.fMl = bottles.reduce((a, e) => a + bottleTaken(e).formula, 0);
    day.totalMl = day.bfMl + day.bmMl + day.fMl;
    const pumps = started('pump');
    day.pumpCount = pumps.length;
    day.pumpMl = pumps.reduce((a, e) => a + (e.amountMl || 0), 0);
    day.milkDetail = `${day.full}: ≈${day.totalMl}ml — breastfed ${day.bfCount}× ≈${day.bfMl}ml, ` +
      `bottle milk ${day.bmMl}ml, formula ${day.fMl}ml`;
    day.pumpDetail = `${day.full}: ${day.pumpMl}ml pumped` +
      (day.pumpCount ? ` (${day.pumpCount}×)` : '');
    delete day.start; delete day.end;
  });

  // least-squares fit over daily pump totals (days with no pumping count as 0)
  const meanX = (n - 1) / 2;
  const meanY = days.reduce((a, day) => a + day.pumpMl, 0) / n;
  let num = 0, den = 0;
  days.forEach((day, i) => { num += (i - meanX) * (day.pumpMl - meanY); den += (i - meanX) ** 2; });
  const slope = den ? num / den : 0; // ml per day
  const pumpMax = Math.max(...days.map((day) => day.pumpMl), 1);
  const yAt = (i) => Math.min(pumpMax, Math.max(0, meanY + slope * (i - meanX)));
  const weekly = Math.round(slope * 7);
  const anyPump = days.some((day) => day.pumpMl > 0);

  // label crowding control for arbitrary spans
  const labelStep = n <= 7 ? 1 : n <= 16 ? 2 : n <= 45 ? 5 : 10;

  // First-tastes diary — deliberately ALL-TIME, not range-bound: "has she
  // had egg before?" needs the full history. Grouped case-insensitively on
  // the comma-separated food tokens; first-typed casing wins the display.
  const foods = [...foodHistory(events).values()]
    .sort((a, b) => b.meals[0].startWall - a.meals[0].startWall)
    .slice(0, 200)
    .map((f) => ({ food: f.name, first: fmtDay(f.meals[0].startWall, toWall), count: f.meals.length }));

  return {
    foods,
    from: days[0].date,
    to: days[n - 1].date,
    days,
    labelStep,
    showVals: n <= 7,
    milk: {
      max: Math.max(...days.map((day) => day.totalMl), 1),
      any: days.some((day) => day.totalMl > 0),
    },
    pump: {
      max: pumpMax,
      any: anyPump,
      note: anyPump
        ? `avg ${Math.round(meanY)}ml/day · trend ${weekly > 0 ? '↗ +' : weekly < 0 ? '↘ ' : '→ '}` +
          `${weekly ? weekly + 'ml/week' : 'steady'}`
        : 'No pumping logged in this range',
      trend: { y0: yAt(0), y1: yAt(n - 1) },
    },
  };
}

// ---------- rhythm (today's loop, stacked week bands, trend tiles) ----------

const parseHm = (v, dflt) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return dflt;
  const min = Number(m[1]) * 60 + Number(m[2]);
  return min < 1440 && Number(m[2]) < 60 ? min : dflt;
};

/** The family's configured night window as minutes-of-day; defaults to
 *  19:30 → 07:30. Drives the Night default when logging a sleep and bounds
 *  the night-stretch / wake-window stats. */
export function nightWindow(settings) {
  return {
    startMin: parseHm(settings.night_start, 19 * 60 + 30),
    endMin: parseHm(settings.night_end, 7 * 60 + 30),
  };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Averages over the 7 complete days starting at w0 (w0 = a day start).
 *  Days before the family's first-ever entry don't dilute the averages. */
function rhythmWindow(events, w0, firstDay, nowWall, nw) {
  const covered = [];
  for (let i = 0; i < 7; i++) {
    const s = w0 + i * MS_PER_DAY;
    if (s >= firstDay) covered.push(s);
  }
  if (!covered.length) return null;

  let sleepMin = 0, feedCount = 0;
  const stretches = []; // longest unbroken night sleep, one per night with data
  const wakes = [];     // daytime gaps between sleeps
  for (const s of covered) {
    const segs = sleepSegments(events, s, s + MS_PER_DAY, nowWall);
    sleepMin += segs.reduce((a, g) => a + (g.b - g.a), 0);
    feedCount += feedMinutes(events, s, s + MS_PER_DAY).length;

    // the night that *ends* this morning, over the configured night window
    // (default yesterday 19:30 → today 07:30)
    const night = sleepSegments(events,
      s - MS_PER_DAY + nw.startMin * MS_PER_MIN,
      s + nw.endMin * MS_PER_MIN, nowWall);
    const longest = Math.max(0, ...night.map((g) => g.b - g.a));
    if (longest > 0) stretches.push(longest);

    // wake windows: gaps between consecutive sleeps, entirely inside the
    // configured daytime; 10min–6h keeps double-logs and missing-data holes
    // out of the median
    for (let i = 1; i < segs.length; i++) {
      const gap = segs[i].a - segs[i - 1].b;
      if (gap >= 10 && gap <= 360 &&
        segs[i - 1].b >= nw.endMin && segs[i].a <= nw.startMin) {
        wakes.push(gap);
      }
    }
  }
  return {
    sleepPerDay: Math.round(sleepMin / covered.length),
    feedsPerDay: feedCount / covered.length,
    nightStretch: stretches.length
      ? Math.round(stretches.reduce((a, x) => a + x, 0) / stretches.length) : null,
    wakeWindow: median(wakes),
  };
}

/** '▲ 35m vs last week' — deltas under ~5min (or 0.3 feeds) read as noise. */
function minDelta(cur, prev) {
  if (cur == null || prev == null) return null;
  const diff = cur - prev;
  if (Math.abs(diff) < 5) return '≈ same as last week';
  return `${diff > 0 ? '▲' : '▼'} ${fmtMin(Math.abs(diff))} vs last week`;
}

const fmtPerDay = (x) => (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, '');

/**
 * The rhythm payload for stats: every day of the PICKED range [fromWall,
 * toWall] as a stacked band, plus week-over-week trend tiles. All
 * minutes-of-day and all clipping happen here — the client only draws.
 * Tiles stay anchored to the last 7 COMPLETE days vs the 7 before (their
 * deltas literally say "vs last week"), so only the bands follow the picker.
 */
export function buildRhythm(events, settings, nowWall, fromWall, toWall) {
  const today = dayStart(nowWall);
  const nowMin = Math.round((nowWall - today) / MS_PER_MIN);
  const n = Math.round((toWall - fromWall) / MS_PER_DAY) + 1;

  const days = [];
  for (let i = 0; i < n; i++) {
    const s = fromWall + i * MS_PER_DAY;
    const dd = d(s);
    days.push({
      date: wallMsToDate(s),
      name: s === today ? 'Today'
        : n <= 7 ? DAYS[dd.getUTCDay()]
        : `${dd.getUTCDate()}/${dd.getUTCMonth() + 1}`,
      ...dayShape(events, s, nowWall),
      today: s === today,
      mood: dayMood(events, s),
    });
  }
  // hide the bands when the picked range holds nothing to draw
  const any = days.some((day) => day.spans.length || day.feeds.length || day.solids.length);
  if (!any) return { any: false };
  // label crowding control, same steps as the milk chart
  const labelStep = n <= 14 ? 1 : n <= 31 ? 2 : n <= 45 ? 5 : 10;

  const firstDay = firstDayOf(events, today);
  const nw = nightWindow(settings);
  const cur = rhythmWindow(events, today - 7 * MS_PER_DAY, firstDay, nowWall, nw);
  const prev = rhythmWindow(events, today - 14 * MS_PER_DAY, firstDay, nowWall, nw);

  const tiles = [];
  if (cur) {
    tiles.push({ label: 'Sleep per day', value: fmtMin(cur.sleepPerDay),
      delta: minDelta(cur.sleepPerDay, prev?.sleepPerDay) });
    if (cur.nightStretch != null) {
      tiles.push({ label: 'Longest night stretch', value: fmtMin(cur.nightStretch),
        delta: minDelta(cur.nightStretch, prev?.nightStretch) });
    }
    const fDiff = prev ? cur.feedsPerDay - prev.feedsPerDay : null;
    tiles.push({ label: 'Feeds per day', value: fmtPerDay(cur.feedsPerDay),
      delta: fDiff == null ? null : Math.abs(fDiff) < 0.3 ? '≈ same as last week'
        : `${fDiff > 0 ? '▲' : '▼'} ${fmtPerDay(Math.abs(fDiff))} vs last week` });
    if (cur.wakeWindow != null) {
      tiles.push({ label: 'Typical wake window', value: fmtMin(cur.wakeWindow),
        delta: minDelta(cur.wakeWindow, prev?.wakeWindow) });
    }
  }

  return { any: true, nowMin, days, labelStep, tiles };
}

// ---------- night explorer (scatter: night stretch vs the previous day) ----------

// `kind` tells the client how to format axis ticks: clock = minutes-of-day,
// clock12 = minutes-after-noon (bedtimes cross midnight), dur = minutes,
// ml = millilitres. `less`/`more` word the verdict's direction.
const EXPLORE_VARS = [
  { key: 'lastNap', label: 'Last nap ended', kind: 'clock',
    less: 'earlier last naps', more: 'later last naps' },
  { key: 'napMin', label: 'Daytime sleep', kind: 'dur',
    less: 'less daytime sleep', more: 'more daytime sleep' },
  { key: 'milkMl', label: 'Milk taken', kind: 'ml',
    less: 'less milk', more: 'more milk' },
  { key: 'bedMin', label: 'Bedtime', kind: 'clock12',
    less: 'earlier bedtimes', more: 'later bedtimes' },
];

function pearson(pairs) {
  const n = pairs.length;
  const mx = pairs.reduce((a, p) => a + p[0], 0) / n;
  const my = pairs.reduce((a, p) => a + p[1], 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my);
    dx += (x - mx) ** 2;
    dy += (y - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

/** One worded verdict per variable — deliberately correlational language,
 *  never causal, and silent below 8 nights (too few to lean on). */
function exploreVerdict(v, pairs) {
  if (pairs.length < 8) return 'Not enough nights in this range to say.';
  const r = pearson(pairs);
  if (Math.abs(r) < 0.25) {
    return `No clear link between ${v.label.toLowerCase()} and the night here.`;
  }
  const lean = Math.abs(r) >= 0.5 ? 'A clear lean' : 'A slight lean';
  return `${lean}: ${r > 0 ? v.more : v.less} went with longer nights here.`;
}

/**
 * The scatter payload: one point per night of the picked range — y is that
 * night's longest unbroken stretch, the x variables describe the day that
 * LED INTO the night (its last nap, daytime sleep, milk, bedtime). Verdicts
 * arrive as sentences; the client only draws and formats ticks.
 */
export function buildExplore(events, settings, nowWall, fromWall, toWall) {
  const nw = nightWindow(settings);
  const assumedMl = Number(settings.breastfeed_ml) || 60;
  const today = dayStart(nowWall);
  const nights = [];
  for (let s = fromWall; s <= Math.min(toWall, today); s += MS_PER_DAY) {
    // the night that ends on morning `s`, over the configured night window
    const segs = sleepSegments(events,
      s - MS_PER_DAY + nw.startMin * MS_PER_MIN,
      s + nw.endMin * MS_PER_MIN, nowWall);
    if (!segs.length) continue;
    const y = Math.max(...segs.map((g) => g.b - g.a));

    // the previous day's daytime, bounded by the same window
    const prev = s - MS_PER_DAY;
    const daySegs = sleepSegments(events,
      prev + nw.endMin * MS_PER_MIN,
      prev + nw.startMin * MS_PER_MIN, nowWall);
    const started = (t) => events.filter((e) => e.type === t &&
      e.startWall != null && e.startWall >= prev && e.startWall < s);
    const bottles = started('bottle');
    const dd = d(s);
    nights.push({
      date: wallMsToDate(s),
      label: `${DAYS[dd.getUTCDay()]} ${dd.getUTCDate()} ${MONTHS[dd.getUTCMonth()]}`,
      y,
      // minutes-of-day; day segments are relative to the daytime window start
      lastNap: daySegs.length ? nw.endMin + daySegs[daySegs.length - 1].b : null,
      napMin: daySegs.reduce((a, g) => a + (g.b - g.a), 0),
      milkMl: started('feed').length * assumedMl
        + bottles.reduce((a, e) => a + bottleTaken(e).taken, 0),
      // minutes after the previous noon, so a post-midnight bedtime still sorts late
      bedMin: nw.startMin - 720 + segs[0].a,
    });
  }

  const verdicts = {};
  for (const v of EXPLORE_VARS) {
    const pairs = nights.filter((nt) => nt[v.key] != null)
      .map((nt) => [nt[v.key], nt.y]);
    verdicts[v.key] = exploreVerdict(v, pairs);
  }
  const any = nights.length >= 4; // fewer dots than this reads as noise
  return {
    any,
    // families who track sleep get told WHY the card is empty instead of a
    // silent no-show; families with sleep disabled aren't nagged
    note: !any && enabledTypes(settings).has('sleep')
      ? `The explorer needs at least 4 nights with sleep logged in the picked
         range (${nights.length} so far). Widen the dates, or log the night
         sleeps — from bedtime to morning — to fill it in.`
        .replace(/\s+/g, ' ')
      : null,
    nights,
    vars: EXPLORE_VARS.map(({ key, label, kind }) => ({ key, label, kind })),
    verdicts,
  };
}

/**
 * One selected day (the /api/days/:date endpoint) — the same payload shape
 * the home summary ships for the recent days, so the client pages further
 * back with one small fetch per day. Dates are clamped to today.
 */
export function buildDay(events, date, nowWall, settings) {
  const today = dayStart(nowWall);
  const s = Math.min(dayStart(date), today);
  return dayPayload(events, s, {
    en: enabledTypes(settings),
    assumedMl: Number(settings.breastfeed_ml) || 60,
    nowWall,
    today,
    firstDay: firstDayOf(events, today),
    target: targetDay(settings),
    nw: nightWindow(settings),
  });
}
