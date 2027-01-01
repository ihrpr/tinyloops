import { describe, it, expect } from 'vitest';
import { buildHome, buildStats, buildDay, buildRhythm, buildExplore } from '../server/views.js';
import { isoToWallMs } from '../server/time.js';
import { buildMilestones } from '../server/milestones.js';
import { buildWeaning } from '../server/weaning.js';
import { eventParams } from '../server/validate.js';

const NOW = isoToWallMs('2026-08-29T14:00');
const SETTINGS = { breastfeed_ml: 60, enabled_types: 'feed,bottle,sleep,play,pump,wet,dirty' };

let seq = 0;
function ev(type, startIso, o = {}) {
  const startWall = isoToWallMs(startIso);
  const durationMin = o.durationMin ?? null;
  return {
    id: 'e' + (seq++), type, startWall,
    endWall: o.open ? null : durationMin != null ? startWall + durationMin * 60000 : null,
    durationMin, side: o.side || '', amountMl: o.amountMl ?? null,
    notes: o.notes || '', loggedBy: o.by || 'partner@example.com',
    formulaMl: o.formulaMl ?? null, leftoverMl: o.leftoverMl ?? null,
  };
}

const newestFirst = (events) => [...events].sort((a, b) => b.startWall - a.startWall);

describe('buildHome', () => {
  const events = newestFirst([
    ev('feed', '2026-08-29T13:30', { open: true, side: 'L' }),
    ev('feed', '2026-08-29T09:00', { durationMin: 20, side: 'R' }),
    ev('bottle', '2026-08-29T11:00', { amountMl: 80, formulaMl: 40 }),
    ev('pump', '2026-08-29T08:00', { amountMl: 90 }),
    ev('sleep', '2026-08-29T10:00', { durationMin: 60 }),
    ev('wet', '2026-08-29T07:00'),
    ev('dirty', '2026-08-28T22:00'),
    ev('feed', '2026-08-28T20:00', { durationMin: 15, side: 'both' }),
    ev('feed', '2026-08-20T12:00', { durationMin: 10, side: 'L' }), // outside the list window
  ]);
  const home = buildHome(events, SETTINGS, NOW);

  it('names the day', () => {
    expect(home.topDate).toBe('Saturday 29 August');
  });

  it('shows the open feed as a running timer', () => {
    expect(home.open).toHaveLength(1);
    expect(home.open[0].label).toBe('Breastfeed · L');
    expect(home.open[0].elapsed).toBe('30m');
    expect(home.open[0].stale).toBe(false);
    expect(home.open[0].raw.start).toBe('2026-08-29T13:30');
  });

  it('flags forgotten timers as stale', () => {
    const stale = buildHome(
      newestFirst([ev('feed', '2026-08-29T10:00', { open: true })]), SETTINGS, NOW);
    expect(stale.open[0].stale).toBe(true); // 4h feed > 120min threshold
    expect(stale.open[0].sub).toContain('forgot to stop?');
  });

  it('computes today’s milk with the assumed breastfeed amount', () => {
    const milk = home.summary.rows.find((r) => r.label === 'Milk today');
    // 2 feeds today (one open) ×60 + 80 bottle + 40 formula = 240
    expect(milk.value).toBe('≈240ml');
    const subs = home.summary.rows.filter((r) => r.kind === 'sub');
    expect(subs.map((s) => `${s.label}: ${s.value}`)).toEqual([
      'Breastfed: 2× · ≈120ml', 'Bottle milk: 80ml', 'Formula: 40ml',
    ]);
  });

  it('reports feeding-now on the milk row while a feed runs', () => {
    // recency rides on the type rows — no standalone "Last ate" row
    expect(home.summary.rows.find((r) => r.label === 'Last ate')).toBeUndefined();
    expect(home.summary.rows.find((r) => r.label === 'Milk today').ago).toBe('feeding now');
  });

  it('names the last source on the milk row once nothing is running', () => {
    const h = buildHome(newestFirst([
      ev('bottle', '2026-08-29T11:00', { amountMl: 80 }),
      ev('feed', '2026-08-29T09:00', { durationMin: 20, side: 'R' }),
    ]), SETTINGS, NOW);
    expect(h.summary.rows.find((r) => r.label === 'Milk today').ago).toBe('3h ago (bottle)');
  });

  it('counts nappies and sleep', () => {
    expect(home.summary.rows.find((r) => r.label === 'Nappies').value).toBe('1 wet · 0 dirty');
    const sleep = home.summary.rows.find((r) => r.label === 'Sleep');
    expect(sleep.value).toBe('1h');
    expect(sleep.ago).toBe('awake for 3h');  // slept 10:00–11:00, now 14:00
  });

  it('ships each day’s entries on its summary day, newest first', () => {
    const days = home.summary.days;
    const today = days[days.length - 1];
    expect(today.entries.map((e) => e.time)).toEqual(
      ['13:30', '11:00', '10:00', '09:00', '08:00', '07:00']);
    expect(days[days.length - 2].name).toBe('Yesterday');
    expect(days[days.length - 2].entries).toHaveLength(2);
  });

  it('pages by server-computed pointers, back to the first logged day', () => {
    const days = home.summary.days;
    expect(days).toHaveLength(7); // data (20 Aug) predates the shipped window
    expect(home.summary.firstDate).toBe('2026-08-20');
    expect(days[0].prev).toBe('2026-08-22'); // older days come from /api/days
    expect(days[1].prev).toBe(days[0].date);
    expect(days[days.length - 1].next).toBe(null); // today is the far edge
    expect(days[days.length - 2].next).toBe(days[days.length - 1].date);
  });

  it('suggests the opposite side from the last recorded feed', () => {
    // newest feed with a side is the open one (L) → suggest R
    expect(home.sideHint.suggest).toBe('R');
    expect(home.sideHint.text).toContain('left');
  });

  it('hides disabled types from the grid but keeps their data', () => {
    const h = buildHome(events, { ...SETTINGS, enabled_types: 'feed,wet' }, NOW);
    expect(h.settings.enabledTypes).toEqual(['feed', 'wet']);
  });

  it('handles the empty sheet', () => {
    const h = buildHome([], SETTINGS, NOW);
    expect(h.summary.empty).toBe(true);
    expect(h.open).toEqual([]);
  });
});

describe('buildStats', () => {
  const from = isoToWallMs('2026-08-23');
  const to = isoToWallMs('2026-08-29');
  const events = newestFirst([
    ev('feed', '2026-08-29T09:00', { durationMin: 20 }),
    ev('feed', '2026-08-29T12:00', { durationMin: 20 }),
    ev('bottle', '2026-08-29T11:00', { amountMl: 80, formulaMl: 40 }),
    ev('bottle', '2026-08-25T11:00', { amountMl: 100 }),
    ev('pump', '2026-08-23T08:00', { amountMl: 10 }),
    ev('pump', '2026-08-26T08:00', { amountMl: 40 }),
    ev('pump', '2026-08-29T08:00', { amountMl: 70 }),
  ]);
  const s = buildStats(events, SETTINGS, from, to);

  it('covers the inclusive range', () => {
    expect(s.days).toHaveLength(7);
    expect(s.from).toBe('2026-08-23');
    expect(s.to).toBe('2026-08-29');
    expect(s.showVals).toBe(true);
    expect(s.labelStep).toBe(1);
  });

  it('aggregates each day', () => {
    const last = s.days[6];
    expect(last.date).toBe('2026-08-29');
    expect(last.feedCount).toBe(3); // 2 feeds + 1 bottle
    expect(last.bfMl).toBe(120);
    expect(last.bmMl).toBe(80);
    expect(last.fMl).toBe(40);
    expect(last.totalMl).toBe(240);
    expect(s.days[2].totalMl).toBe(100); // the lone 25th bottle
    expect(s.milk.max).toBe(240);
    expect(s.days[0].pumpMl).toBe(10);
  });

  it('fits the pump trend (10ml/day slope here)', () => {
    // pump totals 10,0,0,40,0,0,70 → least squares slope = 5.7ml/day…
    // verify against an independent computation instead of magic numbers
    const ys = [10, 0, 0, 40, 0, 0, 70];
    const meanY = ys.reduce((a, b) => a + b) / 7;
    const slope = ys.reduce((a, y, i) => a + (i - 3) * (y - meanY), 0) /
      ys.reduce((a, _, i) => a + (i - 3) ** 2, 0);
    expect(s.pump.trend.y0).toBeCloseTo(Math.max(0, meanY - 3 * slope), 6);
    expect(s.pump.trend.y1).toBeCloseTo(Math.min(70, meanY + 3 * slope), 6);
    expect(s.pump.note).toContain('avg ' + Math.round(meanY) + 'ml/day');
  });

  it('labels denser ranges more sparsely', () => {
    const wide = buildStats([], SETTINGS, isoToWallMs('2026-06-01'), isoToWallMs('2026-08-29'));
    expect(wide.days.length).toBe(90);
    expect(wide.labelStep).toBe(10);
    expect(wide.showVals).toBe(false);
    expect(wide.milk.any).toBe(false);
  });
});

describe('free text travels as raw data (client is the single escape boundary)', () => {
  it('passes notes through verbatim — no server-side escaping (avoids double-escape)', () => {
    const events = newestFirst([
      ev('feed', '2026-08-25T09:00', { notes: 'a & b <c>', by: 'p@x.com' }),
    ]);
    const day = buildDay(events, isoToWallMs('2026-08-25'), NOW, SETTINGS);
    // the server must NOT HTML-escape: it would compound with the client's
    // esc() and render "a &amp; b" to the user
    expect(day.entries[0].details).toContain('a & b <c>');
    expect(day.entries[0].details).not.toContain('&amp;');
    // the edit modal needs the true text too (set via .value, not innerHTML)
    expect(day.entries[0].raw.notes).toBe('a & b <c>');
  });
});

describe('buildDay', () => {
  const events = newestFirst([
    ev('feed', '2026-08-25T09:00', { durationMin: 20, side: 'L' }),
    ev('wet', '2026-08-25T10:00'),
    ev('feed', '2026-08-26T09:00', { durationMin: 20 }),
  ]);

  it('returns the full day payload: entries, rows, band and paging pointers', () => {
    const day = buildDay(events, isoToWallMs('2026-08-25'), NOW, SETTINGS);
    expect(day.name).toBe('Tue 25 Aug');
    expect(day.date).toBe('2026-08-25');
    expect(day.today).toBe(false);
    expect(day.entries).toHaveLength(2);
    expect(day.entries.map((e) => e.time)).toEqual(['10:00', '09:00']);
    expect(day.entries[1].details).toBe('Left · 20m');
    // the same summary layout the home widget shows, minus now-statuses
    expect(day.rows.find((r) => r.label === 'Milk').value).toBe('≈60ml');
    expect(day.rows.find((r) => r.label === 'Nappies').value).toBe('1 wet · 0 dirty');
    expect(day.rows.every((r) => !r.ago)).toBe(true);
    expect(day.feeds).toEqual([9 * 60]);
    // 25 Aug is the first logged day: nowhere earlier to page to
    expect(day.prev).toBe(null);
    expect(day.next).toBe('2026-08-26');
  });

  it('names other years explicitly and clamps future dates to today', () => {
    const old = buildDay(events, isoToWallMs('2025-08-25'), NOW, SETTINGS);
    expect(old.name).toBe('Mon 25 Aug 2025');
    const future = buildDay(events, isoToWallMs('2026-09-10'), NOW, SETTINGS);
    expect(future.date).toBe('2026-08-29');
    expect(future.today).toBe(true);
    expect(future.next).toBe(null);
  });
});

describe('solids', () => {
  const SOLID_SETTINGS = { ...SETTINGS, enabled_types: SETTINGS.enabled_types + ',solid' };
  const events = newestFirst([
    ev('solid', '2026-08-29T12:30', { side: 'some', notes: 'carrot, porridge' }),
    ev('solid', '2026-08-29T08:00', { side: 'taste', notes: 'Carrot' }),
    ev('solid', '2026-08-27T12:00', { side: 'lots', notes: 'baby rice' }),
    ev('feed', '2026-08-29T09:00', { durationMin: 20, side: 'L' }),
  ]);

  it('renders eaten amount, not a nursing side, in the entry details', () => {
    const day = buildDay(events, isoToWallMs('2026-08-29'), NOW, SOLID_SETTINGS);
    const solid = day.entries.find((e) => e.type === 'solid' && e.time === '12:30');
    expect(solid.details).toContain('ate some');
    expect(solid.details).toContain('carrot, porridge');
    expect(solid.details).not.toContain('left'); // 'some' never parsed as a side
  });

  it('summarizes today: count, last-ago, and deduped foods', () => {
    const home = buildHome(events, SOLID_SETTINGS, NOW);
    const row = home.summary.rows.find((r) => r.label === 'Solids');
    expect(row.ago).toBe('1h 30m ago');
    expect(row.value).toContain('2×');
    // 'carrot' appears in both meals but with different casing — listed once
    expect(row.value.toLowerCase().match(/carrot/g)).toHaveLength(1);
  });

  it('hides the summary row when solids are disabled and none are logged', () => {
    const home = buildHome(
      newestFirst([ev('feed', '2026-08-29T09:00', { durationMin: 10, side: 'L' })]),
      SETTINGS, NOW);
    expect(home.summary.rows.find((r) => r.label === 'Solids')).toBeUndefined();
  });

  it('builds the all-time foods-tried list: grouped, counted, newest first taste on top', () => {
    const from = isoToWallMs('2026-08-28'); // range EXCLUDES the baby-rice day
    const { foods } = buildStats(events, SOLID_SETTINGS, from, isoToWallMs('2026-08-29'));
    expect(foods.map((f) => f.food)).toEqual(['porridge', 'Carrot', 'baby rice']);
    const carrot = foods.find((f) => f.food === 'Carrot');
    expect(carrot.count).toBe(2);        // case-insensitive grouping
    expect(carrot.first).toBe('Today');  // first-typed casing, earliest date
    expect(foods.find((f) => f.food === 'baby rice').count).toBe(1); // all-time despite range
  });

  it('ignores blank tokens and non-solid notes in the foods list', () => {
    const { foods } = buildStats(newestFirst([
      ev('solid', '2026-08-29T12:00', { notes: ' pear ,, ' }),
      ev('feed', '2026-08-29T09:00', { notes: 'carrot', durationMin: 5 }),
      ev('solid', '2026-08-29T08:00', { notes: '' }), // meal logged without food
    ]), SOLID_SETTINGS, isoToWallMs('2026-08-29'), isoToWallMs('2026-08-29'));
    expect(foods).toEqual([{ food: 'pear', first: 'Today', count: 1 }]);
  });
});

describe('solids food chips (home payload)', () => {
  const SOLID_SETTINGS = { ...SETTINGS, enabled_types: SETTINGS.enabled_types + ',solid' };

  it('puts tried foods first, most recently eaten first, then untried presets', () => {
    const home = buildHome(newestFirst([
      ev('solid', '2026-08-29T12:00', { notes: 'dragon fruit, banana' }),
      ev('solid', '2026-08-27T12:00', { notes: 'carrot' }),
    ]), SOLID_SETTINGS, NOW);
    const chips = home.solidFoods;
    expect(chips.slice(0, 3).map((c) => c.name)).toEqual(['dragon fruit', 'banana', 'carrot']);
    expect(chips.slice(0, 3).every((c) => c.tried)).toBe(true);
    // presets follow, minus the already-tried ones
    expect(chips.filter((c) => c.name === 'banana')).toHaveLength(1);
    expect(chips.some((c) => c.name === 'apple' && !c.tried)).toBe(true);
    // preset foods keep their emoji; unknown custom food gets the fallback
    expect(chips.find((c) => c.name === 'banana').emoji).toBe('🍌');
    expect(chips.find((c) => c.name === 'carrot').emoji).toBe('🥕');
    expect(chips.find((c) => c.name === 'dragon fruit').emoji).toBe('🍽️');
  });

  it('sends no chips when solids are disabled', () => {
    const home = buildHome([], SETTINGS, NOW);
    expect(home.solidFoods).toEqual([]);
  });
});

describe('medicines', () => {
  const MED_SETTINGS = { ...SETTINGS, enabled_types: SETTINGS.enabled_types + ',med' };
  const events = newestFirst([
    ev('med', '2026-08-29T12:00', { notes: 'Calpol 2.5 ml' }),
    ev('med', '2026-08-29T08:00', { notes: 'calpol 2.5 ml' }), // same med, lowercased
    ev('med', '2026-08-29T07:30', { notes: 'Vitamin D 1 drop' }),
    ev('med', '2026-08-27T09:00', { notes: 'Vitamin D 1 drop' }),
  ]);

  it('sums the day: count, deduped names, last dose ago', () => {
    const home = buildHome(events, MED_SETTINGS, NOW);
    const row = home.summary.rows.find((r) => r.label === 'Medicine');
    expect(row.value).toBe('3× · Calpol 2.5 ml, Vitamin D 1 drop');
    expect(row.ago).toBe('2h ago'); // 12:00 dose, now 14:00
    expect(row.k).toBe('med');
  });

  it('shows the last dose EVER on a day without doses — the next-dose question', () => {
    const home = buildHome(newestFirst([
      ev('med', '2026-08-28T22:00', { notes: 'Calpol 2.5 ml' }),
    ]), MED_SETTINGS, NOW);
    const row = home.summary.rows.find((r) => r.label === 'Medicine');
    expect(row.value).toBe(''); // nothing given today…
    expect(row.ago).toBe('16h ago'); // …but the spacing clock still shows
  });

  it('keeps past days self-contained: their row has no ago', () => {
    const home = buildHome(events, MED_SETTINGS, NOW);
    const yesterday = home.summary.days[home.summary.days.length - 3]; // 27 Aug
    const row = yesterday.rows.find((r) => r.label === 'Medicine');
    expect(row.value).toBe('1× · Vitamin D 1 drop');
    expect(row.ago).toBe('');
  });

  it('lists the entry under its name + dose text', () => {
    const home = buildHome(events, MED_SETTINGS, NOW);
    const today = home.summary.days[home.summary.days.length - 1];
    const entry = today.entries.find((e) => e.type === 'med');
    expect(entry.label).toBe('Medicine');
    expect(entry.details).toContain('Calpol 2.5 ml');
  });

  it('chips the recent medicines, newest first, deduped case-insensitively', () => {
    const home = buildHome(events, MED_SETTINGS, NOW);
    expect(home.medChips.map((c) => c.name)).toEqual(['Calpol 2.5 ml', 'Vitamin D 1 drop']);
  });

  it('hides the row and sends no chips when meds are disabled and unused', () => {
    const home = buildHome(events, SETTINGS, NOW);
    expect(home.medChips).toEqual([]);
    // data exists → the row still shows (disabling hides logging, not history)
    expect(home.summary.rows.find((r) => r.label === 'Medicine')).toBeDefined();
    const none = buildHome(newestFirst([ev('wet', '2026-08-29T07:00')]), SETTINGS, NOW);
    expect(none.summary.rows.find((r) => r.label === 'Medicine')).toBeUndefined();
  });
});

describe('scrubber — cumulative readouts by time of day', () => {
  const events = newestFirst([
    ev('sleep', '2026-08-29T13:30', { open: true }),        // asleep right now
    ev('sleep', '2026-08-29T08:40', { durationMin: 70 }),
    ev('bottle', '2026-08-29T10:10', { amountMl: 120 }),
    ev('feed', '2026-08-29T07:05', { durationMin: 15, side: 'L' }),
  ]);
  const scrubOf = (h) => h.summary.days[h.summary.days.length - 1].scrub;

  it('ships 97 ready-made strings (one per 15 min) and the now position', () => {
    const h = buildHome(events, SETTINGS, NOW);
    expect(scrubOf(h)).toHaveLength(97);
    expect(h.summary.scrubNow).toBe(56); // 14:00 / 15min
  });

  it('accumulates milk, feed count and sleep up to each step', () => {
    const scrub = scrubOf(buildHome(events, SETTINGS, NOW));
    expect(scrub[0]).toBe('By 00:00 · nothing yet');
    // 09:00 — one breastfeed (≈60), 20 minutes into the first nap
    expect(scrub[36]).toBe('By 09:00 · ≈60ml · 1 feed · 20m asleep');
    // 10:30 — the bottle landed, the nap finished
    expect(scrub[42]).toBe('By 10:30 · ≈180ml · 2 feeds · 1h 10m asleep');
    // 14:00 (= now) — the open sleep counts up to the clock and no further
    expect(scrub[56]).toBe('By 14:00 · ≈180ml · 2 feeds · 1h 40m asleep');
    expect(scrub[96]).toBe('By 24:00 · ≈180ml · 2 feeds · 1h 40m asleep');
  });

  it('bottle-only totals are exact (no ≈) and honor leftovers', () => {
    const scrub = scrubOf(buildHome([ev('bottle', '2026-08-29T11:00',
      { amountMl: 80, formulaMl: 40, leftoverMl: 30 })], SETTINGS, NOW));
    expect(scrub[48]).toBe('By 12:00 · 90ml · 1 feed');
  });

  it('days fetched from /api/days scrub too', () => {
    const d = buildDay(events, isoToWallMs('2026-08-29'), NOW, SETTINGS);
    expect(d.scrub).toHaveLength(97);
    expect(d.scrub[42]).toBe('By 10:30 · ≈180ml · 2 feeds · 1h 10m asleep');
  });
});

describe('target day — the plan from settings', () => {
  const PLAN = { ...SETTINGS,
    target_naps: '08:30-10:00, 11:45-13:15, 15:00-16:00',
    target_feeds: '07:00, 10:00, 13:15, 16:00, 19:10, 22:30' };
  const events = newestFirst([
    ev('sleep', '2026-08-29T08:40', { durationMin: 70 }),
    ev('sleep', '2026-08-29T12:00', { durationMin: 60 }),
    ev('feed', '2026-08-29T07:05', { durationMin: 15, side: 'L' }),
    ev('bottle', '2026-08-29T10:10', { amountMl: 120 }),
  ]);

  it('ships the plan once, in band shape, night from the night window', () => {
    const target = buildHome(events, PLAN, NOW).summary.target;
    // the 19:30–07:30 night window becomes the night target at the edges …
    expect(target.spans[0]).toEqual({ a: 0, b: 450, night: true });
    expect(target.spans[target.spans.length - 1]).toEqual({ a: 1170, b: 1440, night: true });
    // … with the planned naps between, sorted, as plain spans
    expect(target.spans.slice(1, -1)).toEqual([
      { a: 510, b: 600 }, { a: 705, b: 795 }, { a: 900, b: 960 },
    ]);
    expect(target.feeds).toEqual([420, 600, 795, 960, 1150, 1350]);
  });

  it('holds each day against the plan', () => {
    const h = buildHome(events, PLAN, NOW);
    const today = h.summary.days[h.summary.days.length - 1];
    expect(today.plan).toBe('Plan: 2 of 3 naps, 2 of 6 feeds');
  });

  it('pages fetched from /api/days carry the plan line too', () => {
    const d = buildDay(events, isoToWallMs('2026-08-29'), NOW, PLAN);
    expect(d.plan).toBe('Plan: 2 of 3 naps, 2 of 6 feeds');
  });

  it('skips junk tokens in a hand-edited cell instead of breaking', () => {
    const h = buildHome(events, { ...PLAN, target_naps: 'about 9ish, 15:00-16:00' }, NOW);
    expect(h.summary.target.spans.filter((sp) => !sp.night)).toEqual([{ a: 900, b: 960 }]);
  });

  it('no plan configured → no target band, no plan lines', () => {
    const h = buildHome(events, SETTINGS, NOW);
    expect(h.summary.target).toBeNull();
    expect(h.summary.days[h.summary.days.length - 1].plan).toBeNull();
  });

  it('a feeds-only plan skips the naps part', () => {
    const h = buildHome(events, { ...SETTINGS, target_feeds: '07:00, 19:00' }, NOW);
    expect(h.summary.days[h.summary.days.length - 1].plan).toBe('Plan: 2 of 2 feeds');
  });

  it('echoes the stored plan strings for the settings form', () => {
    const s = buildHome(events, PLAN, NOW).settings;
    expect(s.targetNaps).toBe('08:30-10:00, 11:45-13:15, 15:00-16:00');
    expect(s.targetFeeds).toBe('07:00, 10:00, 13:15, 16:00, 19:10, 22:30');
    // and the sizes, which seed the builder's count boxes
    expect(s.targetNapCount).toBe(3);
    expect(s.targetFeedCount).toBe(6);
  });

  it('no plan → zero counts, so the builder falls back to its defaults', () => {
    const s = buildHome(events, SETTINGS, NOW).settings;
    expect(s.targetNapCount).toBe(0);
    expect(s.targetFeedCount).toBe(0);
  });
});

describe('up next — the plan suggesting today’s next sleep or feed', () => {
  const PLAN = { ...SETTINGS,
    target_naps: '08:30-10:00, 11:45-13:15, 15:00-16:00',
    target_feeds: '07:00, 10:00, 13:15, 16:00, 19:10, 22:30' };
  const today = (events, settings = PLAN, now = NOW) =>
    buildHome(newestFirst(events), settings, now).summary.days.at(-1).upNext;
  const base = [
    ev('sleep', '2026-08-29T08:40', { durationMin: 70 }), // wakes 09:50
    ev('sleep', '2026-08-29T12:00', { durationMin: 60 }), // wakes 13:00
    ev('feed', '2026-08-29T07:05', { durationMin: 15, side: 'L' }),
    ev('bottle', '2026-08-29T10:10', { amountMl: 120 }),
  ];

  it('no plan → no suggestion', () => {
    expect(today(base, SETTINGS)).toBeNull();
  });

  it('suggests whichever of the coming feed and sleep is nearer', () => {
    // last feed 10:10 + the plan’s gap at that hour (10:00→13:15) = 13:25,
    // not the plan’s own 13:15 — by 14:00 already due; woke 13:00 + the
    // plan’s third wake window (13:15→15:00) puts the nap at 14:45. The
    // feed is nearer, so it is the one suggested
    expect(today(base)).toEqual({ type: 'feed', title: 'Next feed around 13:25',
      details: 'Any time now' });
  });

  it('anchors the plan’s wake window to the real last wake-up', () => {
    const fed = [...base, ev('feed', '2026-08-29T13:10', { durationMin: 10, side: 'R' })];
    // the next feed moves out to 15:55, so the 14:45 nap is now the closer one
    expect(today(fed)).toEqual({ type: 'sleep', title: 'Next nap around 14:45',
      details: 'Third of three planned', action: 'Start nap', side: '' });
  });

  it('suggests no sleep while one is running', () => {
    const asleep = [...base,
      ev('feed', '2026-08-29T13:10', { durationMin: 10, side: 'R' }),
      ev('sleep', '2026-08-29T13:40', { open: true })];
    expect(today(asleep)).toEqual({ type: 'feed', title: 'Next feed around 15:55',
      details: 'In 1h 55m' });
  });

  it('after the last planned nap, the night is the next sleep', () => {
    const evening = [...base,
      ev('sleep', '2026-08-29T15:05', { durationMin: 55 }),
      ev('feed', '2026-08-29T13:10', { durationMin: 10, side: 'R' }),
      ev('bottle', '2026-08-29T16:10', { amountMl: 120 }),
      ev('feed', '2026-08-29T19:15', { durationMin: 10, side: 'L' })];
    expect(today(evening, PLAN, isoToWallMs('2026-08-29T19:25'))).toEqual({ type: 'sleep', title: 'Night sleep around 19:30',
      details: 'In 5m', action: 'Start night', side: 'night' });
  });

  it('goes quiet when the plan is spent and the night has begun', () => {
    const night = [...base,
      ev('feed', '2026-08-29T13:10', { durationMin: 10 }),
      ev('feed', '2026-08-29T16:10', { durationMin: 10 }),
      ev('feed', '2026-08-29T18:00', { durationMin: 10 }),
      ev('feed', '2026-08-29T19:00', { durationMin: 10 }),
      ev('sleep', '2026-08-29T19:40', { open: true, side: 'night' })];
    expect(today(night, PLAN, isoToWallMs('2026-08-29T23:00'))).toBeNull();
  });

  it('a fresh day suggests the plan’s own first feed and nap', () => {
    expect(today([ev('wet', '2026-08-28T10:00')], PLAN, isoToWallMs('2026-08-29T06:30')))
      .toEqual({ type: 'feed', title: 'Next feed around 07:00',
      details: 'In 30m' });
  });

  it('past days carry no suggestion', () => {
    const d = buildDay(newestFirst(base), isoToWallMs('2026-08-28T00:00'), NOW, PLAN);
    expect(d.upNext).toBeNull();
  });

  it('a disabled type is never suggested', () => {
    const fed = [...base, ev('feed', '2026-08-29T13:10', { durationMin: 10, side: 'R' })];
    // sleep hidden → only the feed remains
    const upNext = today(fed, { ...PLAN, enabled_types: 'feed,bottle' });
    expect(upNext.type).toBe('feed');
  });
});

describe('solids in the day band and the plan', () => {
  const PLAN = { ...SETTINGS, enabled_types: SETTINGS.enabled_types + ',solid',
    target_solids: '17:00, 08:00, 12:00' };
  const breakfast = ev('solid', '2026-08-29T08:20', { notes: 'porridge' });
  const lunch = ev('solid', '2026-08-29T12:30', { notes: 'carrot' });
  const today = (events, settings = PLAN, now = NOW) =>
    buildHome(newestFirst(events), settings, now).summary.days.at(-1);
  const at = (hm) => isoToWallMs(`2026-08-29T${hm}`);
  const wet = ev('wet', '2026-08-28T10:00');

  it('draws meals apart from milk feeds, on the day and in stats', () => {
    const events = newestFirst([breakfast, lunch, ev('bottle', '2026-08-29T10:00', { amountMl: 90 })]);
    const day = today(events);
    expect(day.solids).toEqual([500, 750]);
    expect(day.feeds).toEqual([600]);
    const r = buildRhythm([lunch], PLAN, NOW, at('00:00'), at('00:00'));
    expect(r.any).toBe(true); // a solids-only day still draws
    expect(r.days[0].solids).toEqual([750]);
  });

  it('the scrubber counts meals', () => {
    const { scrub } = today([breakfast, lunch]);
    expect(scrub[36]).toBe('By 09:00 · 1 meal');
    expect(scrub[56]).toBe('By 14:00 · 2 meals');
  });

  it('a solids-only plan ships a target, a count and the settings echo', () => {
    const h = buildHome([lunch], PLAN, NOW);
    expect(h.summary.target.solids).toEqual([480, 720, 1020]);
    expect(h.summary.days.at(-1).plan).toBe('Plan: 1 of 3 meals');
    expect(h.settings.targetSolids).toBe('17:00, 08:00, 12:00');
    expect(h.settings.targetSolidCount).toBe(3);
  });

  const nextMeal = (...args) => {
    const { upNext } = today(...args);
    return upNext?.type === 'solid' ? upNext : undefined;
  };

  it('suggests the next meal from the last real one', () => {
    // lunch 12:30 + the plan's 5h gap to dinner
    expect(nextMeal([breakfast, lunch])).toEqual({ type: 'solid', title: 'Next solids around 17:30',
      details: 'In 3h 30m' });
  });

  it('with no meal yet, suggests the first — or the latest one due', () => {
    expect(nextMeal([wet], PLAN, at('07:00')).title).toBe('Next solids around 08:00');
    expect(nextMeal([wet], PLAN, at('12:10')).title).toBe('Next solids around 12:00');
  });

  it('goes quiet after dinner, after bedtime, and when solids are hidden', () => {
    const dinner = ev('solid', '2026-08-29T17:10');
    expect(nextMeal([lunch, dinner], PLAN, at('18:00'))).toBeUndefined();
    expect(nextMeal([lunch], PLAN, at('21:00'))).toBeUndefined();
    expect(nextMeal([lunch], { ...PLAN, enabled_types: 'feed,sleep' })).toBeUndefined();
  });
});

describe('unfinished bottles (leftover_ml column)', () => {
  const bottle = ev('bottle', '2026-08-29T11:00',
    { amountMl: 80, formulaMl: 40, leftoverMl: 30 });

  it('totals deduct the leftover pro-rata — the bottle was mixed', () => {
    const h = buildHome([bottle], SETTINGS, NOW);
    // offered 120, left 30 → took 90: milk 80→60, formula 40→30
    expect(h.summary.rows.find((r) => r.label === 'Milk today').value).toBe('90ml');
    const subs = h.summary.rows.filter((r) => r.kind === 'sub');
    expect(subs.map((s) => `${s.label}: ${s.value}`)).toEqual([
      'Bottle milk: 60ml', 'Formula: 30ml',
    ]);
  });

  it('parts still sum to what was taken when the split rounds', () => {
    const h = buildHome([ev('bottle', '2026-08-29T11:00',
      { amountMl: 50, formulaMl: 25, leftoverMl: 20 })], SETTINGS, NOW);
    // took 55 of 75 → milk rounds to 37, formula absorbs the rest (18)
    expect(h.summary.rows.find((r) => r.label === 'Milk today').value).toBe('55ml');
    const subs = h.summary.rows.filter((r) => r.kind === 'sub');
    expect(subs.map((s) => s.value)).toEqual(['37ml', '18ml']);
  });

  it('the log entry says what the baby actually took', () => {
    const h = buildHome([bottle], SETTINGS, NOW);
    const today = h.summary.days[h.summary.days.length - 1];
    expect(today.entries[0].details).toBe('took 90ml of 120ml');
    // the edit modal still sees the offered amounts plus the leftover
    expect(today.entries[0].raw).toMatchObject(
      { amountMl: 80, formulaMl: 40, leftoverMl: 30 });
  });

  it('a finished bottle shows its milk and formula amounts', () => {
    const h = buildHome([ev('bottle', '2026-08-29T11:00',
      { amountMl: 80, formulaMl: 40 })], SETTINGS, NOW);
    const today = h.summary.days[h.summary.days.length - 1];
    expect(today.entries[0].details).toBe('80ml milk · 40ml formula');
    expect(today.entries[0].raw.leftoverMl).toBeNull();
    expect(h.summary.rows.find((r) => r.label === 'Milk today').value).toBe('120ml');
  });

  it('a hand-edited leftover beyond the bottle counts as nothing taken', () => {
    const s = buildStats([ev('bottle', '2026-08-29T11:00',
      { amountMl: 80, leftoverMl: 500 })], SETTINGS,
    isoToWallMs('2026-08-29'), isoToWallMs('2026-08-29'));
    expect(s.days[0].bmMl).toBe(0);
    expect(s.days[0].totalMl).toBe(0);
  });

  it('the stats chart counts what was taken too', () => {
    const s = buildStats([bottle], SETTINGS,
      isoToWallMs('2026-08-29'), isoToWallMs('2026-08-29'));
    expect(s.days[0].bmMl).toBe(60);
    expect(s.days[0].fMl).toBe(30);
    expect(s.days[0].totalMl).toBe(90);
  });
});

// buildRhythm draws whatever range the stats date picker holds
const FROM7 = isoToWallMs('2026-08-23');
const TO7 = isoToWallMs('2026-08-29');

describe('buildRhythm', () => {
  it('hides the section when the picked range has nothing to draw', () => {
    expect(buildRhythm([], SETTINGS, NOW, FROM7, TO7).any).toBe(false);
    expect(buildRhythm(newestFirst([ev('wet', '2026-08-29T09:00')]),
      SETTINGS, NOW, FROM7, TO7).any).toBe(false);
    expect(buildRhythm(newestFirst([ev('sleep', '2026-08-01T20:00', { durationMin: 60 })]),
      SETTINGS, NOW, FROM7, TO7).any).toBe(false); // outside the range
  });

  it('splits sleeps at midnight and clips open sleeps to now', () => {
    const r = buildRhythm(newestFirst([
      ev('sleep', '2026-08-28T22:00', { durationMin: 240 }), // 22:00 → 02:00
      ev('sleep', '2026-08-29T13:00', { open: true }),       // running, now = 14:00
      ev('feed', '2026-08-29T09:00', { durationMin: 10 }),
    ]), SETTINGS, NOW, FROM7, TO7);
    expect(r.any).toBe(true);
    expect(r.nowMin).toBe(14 * 60);
    const fri = r.days[5], sat = r.days[6];
    expect(fri.name).toBe('Fri');
    expect(fri.spans).toEqual([{ a: 22 * 60, b: 24 * 60 }]);
    expect(sat.name).toBe('Today');
    expect(sat.today).toBe(true);
    expect(sat.spans).toEqual([{ a: 0, b: 2 * 60 }, { a: 13 * 60, b: 14 * 60 }]);
    expect(sat.feeds).toEqual([9 * 60]);
  });

  it('follows the picker: one band per day of the range, labels stepped', () => {
    const r = buildRhythm(newestFirst([
      ev('sleep', '2026-08-10T13:00', { durationMin: 60 }),
    ]), SETTINGS, NOW, isoToWallMs('2026-08-01'), isoToWallMs('2026-08-29'));
    expect(r.days).toHaveLength(29);
    expect(r.labelStep).toBe(2);
    expect(r.days[0].name).toBe('1/8'); // long ranges label by date, not weekday
    expect(r.days[9].spans).toEqual([{ a: 13 * 60, b: 14 * 60 }]);
    expect(r.days[28].name).toBe('Today');
  });

  it('ships pageable day strips in the home summary, starting at the first data', () => {
    const { summary } = buildHome(newestFirst([
      ev('sleep', '2026-08-28T22:00', { durationMin: 240 }), // night tail → 02:00
      ev('sleep', '2026-08-29T13:00', { open: true }),       // running, now = 14:00
      ev('feed', '2026-08-29T09:00', { durationMin: 10 }),
      ev('bottle', '2026-08-29T11:00', { amountMl: 80, formulaMl: 40 }),
      ev('pump', '2026-08-29T08:00', { amountMl: 90 }),
      ev('feed', '2026-08-26T10:00', { durationMin: 15 }),   // three days back
    ]), SETTINGS, NOW);
    // tracking began 26 Aug — the pager never shows blank days before that
    expect(summary.days).toHaveLength(4);
    expect(summary.firstDate).toBe('2026-08-26');
    expect(summary.days[0].prev).toBe(null);
    expect(summary.nowMin).toBe(14 * 60);

    const today = summary.days[3];
    expect(today.name).toBe('Today');
    expect(today.today).toBe(true);
    expect(today.spans).toEqual([{ a: 0, b: 2 * 60 }, { a: 13 * 60, b: 14 * 60 }]);
    expect(today.feeds).toEqual([9 * 60, 11 * 60]);
    expect(today.rows).toBeUndefined(); // today's rows are summary.rows

    // paging back: past days carry the SAME row layout as today, minus the
    // now-statuses. Yesterday holds the pre-midnight half of the night sleep.
    const yesterday = summary.days[2];
    expect(yesterday.name).toBe('Yesterday');
    expect(yesterday.spans).toEqual([{ a: 22 * 60, b: 24 * 60 }]);
    const ySleep = yesterday.rows.find((r) => r.label === 'Sleep');
    expect(ySleep.value).toBe('2h');
    expect(ySleep.ago).toBe(''); // no awake-for on a past day
    expect(yesterday.rows.every((r) => !r.ago)).toBe(true); // no recency on past days

    const wed = summary.days[0];
    expect(wed.name).toBe('Wed 26 Aug');
    expect(wed.rows.find((r) => r.label === 'Milk').value).toBe('≈60ml');
    expect(wed.rows.find((r) => r.kind === 'sub').value).toBe('1× · ≈60ml');

    // an untouched day pages to an empty row list
    expect(summary.days[1].rows).toEqual([]);
    expect(summary.days[1].entries).toEqual([]);
  });

  it('ships the night window with the home settings', () => {
    // defaults when the sheet has no night rows yet
    const bare = buildHome([], SETTINGS, NOW);
    expect(bare.settings.nightStartMin).toBe(19 * 60 + 30);
    expect(bare.settings.nightEndMin).toBe(7 * 60 + 30);
    // configured values parse; junk falls back to the default
    const h = buildHome([], { ...SETTINGS, night_start: '20:00', night_end: 'bogus' }, NOW);
    expect(h.settings.nightStartMin).toBe(20 * 60);
    expect(h.settings.nightEndMin).toBe(7 * 60 + 30);
  });

  it('splits sleep into night (attributed to its morning) and naps', () => {
    const { summary } = buildHome(newestFirst([
      // last night, 20:30 → 06:00 — crosses midnight, marked night
      ev('sleep', '2026-08-28T20:30', { durationMin: 570, side: 'night' }),
      ev('sleep', '2026-08-29T09:00', { durationMin: 60 }),  // naps: unmarked
      ev('sleep', '2026-08-29T12:30', { durationMin: 90 }),
    ]), SETTINGS, NOW);
    const sleep = summary.rows.find((r) => r.label === 'Sleep');
    expect(sleep.value).toBe('12h'); // 9h30 night + 2h30 naps
    const subs = summary.rows.filter((r) => r.kind === 'sub')
      .map((s) => `${s.label}: ${s.value}`);
    // the night total includes its pre-midnight part from the previous day
    expect(subs).toEqual(['Night: 9h 30m', 'Naps: 2× · 2h 30m']);

    // the band paints night spans in their own colour via the flag
    // (tracking began 28 Aug, so the window is two days: yesterday + today)
    expect(summary.days).toHaveLength(2);
    expect(summary.days[1].spans).toEqual([
      { a: 0, b: 6 * 60, night: true },
      { a: 9 * 60, b: 10 * 60 },
      { a: 12.5 * 60, b: 14 * 60 },
    ]);

    // that night belongs to today's morning — yesterday's summary must not
    // count it, and without night-marking in a day there are no subs
    const yesterday = summary.days[0];
    expect(yesterday.rows.find((r) => r.label === 'Sleep')).toBeUndefined();
  });

  it('drops the ≈ when no breastfeeds contribute to the milk total', () => {
    const { summary } = buildHome(newestFirst([
      ev('bottle', '2026-08-29T11:00', { amountMl: 80 }),
    ]), SETTINGS, NOW);
    expect(summary.rows.find((r) => r.label === 'Milk today').value).toBe('80ml');
  });

  it('reaches data older than the shipped window through the prev pointer', () => {
    const { summary } = buildHome(newestFirst([
      ev('wet', '2026-08-29T09:00'),
      ev('sleep', '2026-08-10T20:00', { durationMin: 600 }), // beyond the week
    ]), SETTINGS, NOW);
    expect(summary.empty).toBe(false);
    expect(summary.days).toHaveLength(7);
    expect(summary.firstDate).toBe('2026-08-10');
    // the oldest shipped day still points further back — /api/days serves it
    expect(summary.days[0].prev).toBe('2026-08-22');
  });

  it('computes trend tiles over complete days, ignoring days before tracking began', () => {
    // 15–28 Aug: night 20:00→06:00, naps 09:00 and 12:00, a feed and a bottle
    const evs = [];
    for (let day = 15; day <= 28; day++) {
      const dd = String(day).padStart(2, '0');
      evs.push(ev('sleep', `2026-08-${dd}T20:00`, { durationMin: 600 }));
      evs.push(ev('sleep', `2026-08-${dd}T09:00`, { durationMin: 60 }));
      evs.push(ev('sleep', `2026-08-${dd}T12:00`, { durationMin: 60 }));
      evs.push(ev('feed', `2026-08-${dd}T08:00`, { durationMin: 10 }));
      evs.push(ev('bottle', `2026-08-${dd}T15:00`, { amountMl: 100 }));
    }
    const r = buildRhythm(newestFirst(evs), SETTINGS, NOW, FROM7, TO7);
    const tile = (label) => r.tiles.find((t) => t.label === label);

    // current window (22–28 Aug) has 12h/day; the previous window's first day
    // (15 Aug) misses its inbound night, so last week averaged lower
    expect(tile('Sleep per day').value).toBe('12h');
    expect(tile('Sleep per day').delta).toBe('▲ 51m vs last week');

    // every tracked night is one unbroken 20:00→06:00 stretch
    expect(tile('Longest night stretch').value).toBe('10h');
    expect(tile('Longest night stretch').delta).toBe('≈ same as last week');

    expect(tile('Feeds per day').value).toBe('2');
    expect(tile('Feeds per day').delta).toBe('≈ same as last week');

    // the only daytime gap between sleeps is 10:00 → 12:00
    expect(tile('Typical wake window').value).toBe('2h');
    expect(tile('Typical wake window').delta).toBe('≈ same as last week');
  });
});

describe('buildExplore', () => {
  const two = (n) => String(n).padStart(2, '0');
  const FROM = isoToWallMs('2026-08-16');
  const TO = isoToWallMs('2026-08-29');

  it('stays quiet below four nights', () => {
    const r = buildExplore(newestFirst([
      ev('sleep', '2026-08-28T20:00', { durationMin: 600, side: 'night' }),
    ]), SETTINGS, NOW, FROM, TO);
    expect(r.any).toBe(false);
  });

  it('builds one point per night with the previous day’s facts', () => {
    // 12 days: the later the last nap ends, the shorter that night — a
    // planted strong negative correlation
    const evs = [];
    for (let day = 16; day <= 27; day++) {
      const i = day - 16;
      const napEndH = 14 + i * 0.5;                       // 14:00 → 19:30… capped by window
      evs.push(ev('sleep', `2026-08-${two(day)}T${two(Math.floor(napEndH - 1))}:00`,
        { durationMin: 60 }));                            // 1h nap ending at napEndH-ish
      evs.push(ev('sleep', `2026-08-${two(day)}T20:00`,
        { durationMin: 600 - i * 25, side: 'night' }));   // night shrinks as naps go later
      evs.push(ev('feed', `2026-08-${two(day)}T10:00`, { durationMin: 10 }));
    }
    const r = buildExplore(newestFirst(evs), SETTINGS, NOW, FROM, TO);
    expect(r.any).toBe(true);

    // night ending morning of the 17th: led into by the 16th (nap 13:00–14:00)
    const first = r.nights[0];
    expect(first.date).toBe('2026-08-17');
    expect(first.y).toBe(600);            // 20:00 → 06:00 unbroken
    expect(first.lastNap).toBe(14 * 60);  // minutes-of-day
    expect(first.napMin).toBe(60);
    expect(first.milkMl).toBe(60);        // one breastfeed at the assumed 60ml
    expect(first.bedMin).toBe(8 * 60);    // 20:00 = 8h after noon

    // the planted pattern reads out in words, direction included
    expect(r.verdicts.lastNap).toBe(
      'A clear lean: earlier last naps went with longer nights here.');
  });
});

describe('buildExplore empty state', () => {
  it('explains itself to sleep-tracking families instead of vanishing', () => {
    const r = buildExplore([], SETTINGS, NOW,
      isoToWallMs('2026-08-23'), isoToWallMs('2026-08-29'));
    expect(r.any).toBe(false);
    expect(r.note).toContain('at least 4 nights');
    // sleep disabled → no nagging
    const off = buildExplore([], { ...SETTINGS, enabled_types: 'feed,wet' }, NOW,
      isoToWallMs('2026-08-23'), isoToWallMs('2026-08-29'));
    expect(off.note).toBe(null);
  });
});

describe('day mood', () => {
  it('validates its own vocabulary', async () => {
    const { eventParams } = await import('../server/validate.js');
    expect(eventParams({ type: 'mood', start: '2026-08-29T21:00', side: 'good' }).side).toBe('good');
    expect(eventParams({ type: 'mood', start: '2026-08-29T21:00', side: 'L' }).side).toBe('');
  });

  it('shows in the summary rows and marks band days with its emoji', () => {
    const { summary } = buildHome(newestFirst([
      ev('mood', '2026-08-29T13:50', { side: 'mixed', notes: 'teething' }),
      ev('mood', '2026-08-29T13:00', { side: 'good' }), // corrected → newest wins
      ev('mood', '2026-08-28T21:00', { side: 'bad' }),
      ev('sleep', '2026-08-29T10:00', { durationMin: 60 }),
    ]), SETTINGS, NOW);
    const row = summary.rows.find((r) => r.label === 'Day mood');
    expect(row.value).toBe('😐 a mixed day · teething');
    // tracking began 28 Aug → a two-day window: yesterday + today
    expect(summary.days).toHaveLength(2);
    expect(summary.days[1].mood).toBe('😐');   // today
    expect(summary.days[0].mood).toBe('😞');   // yesterday
    // paging back shows the same row layout, mood included
    expect(summary.days[0].rows.find((r) => r.label === 'Day mood').value)
      .toBe('😞 a hard day');
  });

  it('rides on the rhythm days for the stats bands', () => {
    const r = buildRhythm(newestFirst([
      ev('sleep', '2026-08-28T20:00', { durationMin: 600, side: 'night' }),
      ev('mood', '2026-08-28T21:00', { side: 'good' }),
    ]), SETTINGS, NOW, isoToWallMs('2026-08-23'), isoToWallMs('2026-08-29'));
    expect(r.days.find((d) => d.date === '2026-08-28').mood).toBe('😊');
  });
});

describe('milestones', () => {
  it('requires a description and stores no side', () => {
    const at = '2026-08-29T10:00';
    expect(eventParams({ type: 'milestone', start: at, notes: 'First smile', side: 'L' }).side)
      .toBe('');
    expect(() => eventParams({ type: 'milestone', start: at, notes: '  ' })).toThrow(/What happened/);
  });

  const events = newestFirst([
    ev('milestone', '2026-08-29T09:00', { notes: 'Rolled over' }),
    ev('milestone', '2026-08-28T09:00', { notes: 'Found her feet' }),
    ev('milestone', '2026-06-12T09:00', { notes: 'First smile' }),
    ev('feed', '2026-08-29T08:00', { durationMin: 10, side: 'L' }),
  ]);

  it('groups the timeline by month of age, newest first', () => {
    const m = buildMilestones(events, { baby_birth_date: '2026-05-01' }, NOW);
    expect(m.total).toBe(3);
    expect(m.headline).toBe('3 milestones');
    expect(m.needsBirth).toBe(false);
    expect(m.groups.map((g) => g.label)).toEqual(['3 months old', '1 month old']);
    expect(m.groups[0].items.map((i) => i.title)).toEqual(['Rolled over', 'Found her feet']);
    expect(m.groups[1].items[0]).toMatchObject({ title: 'First smile', age: 'at 6 weeks' });
  });

  it('shows the baby\'s age in weeks', () => {
    const age = (birth) => buildMilestones(events, { baby_birth_date: birth }, NOW).ageLabel;
    expect(age('2026-05-01')).toBe('3 months old · 17 weeks 1 day'); // 120 days
    expect(age('2026-02-28')).toBe('6 months old · 26 weeks');       // 182 days
    expect(age('2026-07-15')).toBe('6 weeks 3 days old');            // 45 days
    expect(age('2026-08-20')).toBe('9 days old · 1 week 2 days');
    expect(age('2026-08-25')).toBe('4 days old');
  });

  it('falls back to calendar months without a birth date', () => {
    const m = buildMilestones(events, {}, NOW);
    expect(m.needsBirth).toBe(true);
    expect(m.ageLabel).toBe('');
    expect(m.groups.map((g) => g.label)).toEqual(['August 2026', 'June 2026']);
    expect(m.groups[0].items[0].age).toBe('');
  });

  it('shows on the day summary and stays out of the grid until enabled', () => {
    const h = buildHome(events, SETTINGS, NOW);
    expect(h.settings.enabledTypes).not.toContain('milestone');
    expect(h.summary.rows.find((r) => r.label === 'Milestone').value).toBe('Rolled over');
    const on = buildHome(events, { ...SETTINGS, enabled_types: 'feed,milestone' }, NOW);
    expect(on.settings.enabledTypes).toContain('milestone');
  });
});

describe('weaning chart', () => {
  const events = newestFirst([
    ev('solid', '2026-08-29T12:00', { notes: 'carrot, scrambled eggs', side: 'lots' }),
    ev('solid', '2026-08-28T12:00', { notes: 'Carrot, carrot, dragon fruit', side: 'taste' }),
    ...[1, 2, 3, 4, 5, 6].map((n) => ev('solid', `2026-08-1${n}T12:00`, { notes: 'banana', side: 'some' })),
    ev('feed', '2026-08-29T09:00', { notes: 'carrot', durationMin: 5 }),
  ]);
  const w = buildWeaning(events, { enabled_types: 'feed,solid' }, NOW);
  const food = (name) => w.groups.flatMap((g) => g.foods).find((f) => f.name.toLowerCase() === name);

  it('ticks each preset food once per meal, oldest first', () => {
    expect(w.enabled).toBe(true);
    expect(w.meals).toBe(8);
    expect(w.headline).toBe('4 foods tried');
    const carrot = food('carrot');
    expect(carrot.count).toBe(2); // "Carrot, carrot" in one meal is one taste
    expect(carrot.ticks.map((t) => t.amount)).toEqual(['taste', 'lots']);
    expect(carrot.detail).toBe('first Yesterday · last Today');
    const banana = food('banana');
    expect(banana.ticks).toHaveLength(5);
    expect(banana.more).toBe(1);
    expect(food('pear').count).toBe(0);
    expect(w.groups.find((g) => g.key === 'veg')).toMatchObject({ tried: 1 });
  });

  it('puts typed foods in "Other foods" and spots allergens by word', () => {
    const other = w.groups.find((g) => g.key === 'other');
    expect(other.foods.map((f) => f.name)).toEqual(['dragon fruit', 'scrambled eggs']);
    expect(food('scrambled eggs').allergen).toBe(true);
    const egg = w.allergens.find((a) => a.label === 'Egg');
    expect(egg.count).toBe(1);
    expect(egg.detail).toBe('scrambled eggs · first Today');
    expect(w.allergens.find((a) => a.label === 'Peanut').count).toBe(0);
    expect(w.allergensDone).toBe(1);
  });

  it('does not count plant-based yoghurt or cheese as cow\'s milk', () => {
    const introduced = (notes) => buildWeaning(
      [ev('solid', '2026-08-29T12:00', { notes })], { enabled_types: 'solid' }, NOW,
    ).allergens.filter((a) => a.count).map((a) => a.label);
    expect(introduced('soya yoghurt')).toEqual(['Soy']);
    expect(introduced('Soy yogurt')).toEqual(['Soy']);
    expect(introduced('coconut yoghurt')).toEqual([]);
    expect(introduced('dairy-free cheese')).toEqual([]);
    expect(introduced('yoghurt')).toEqual(['Cow’s milk']);
    expect(introduced('goat cheese')).toEqual(['Cow’s milk']);
    expect(introduced('soya yoghurt, cheese')).toEqual(['Cow’s milk', 'Soy']);
    expect(introduced('soya mince with cheese')).toEqual(['Cow’s milk', 'Soy']);
  });

  it('is an empty chart before the first meal', () => {
    const empty = buildWeaning([], { enabled_types: 'feed' }, NOW);
    expect(empty).toMatchObject({ enabled: false, meals: 0, headline: '0 foods tried', sub: '' });
    expect(empty.groups.some((g) => g.key === 'other')).toBe(false);
  });
});

describe('quick log shortcuts', () => {
  it('offers the last bottle as it was made, without the leftover', () => {
    const h = buildHome(newestFirst([
      ev('bottle', '2026-08-29T12:00', { amountMl: 150, formulaMl: 60, leftoverMl: 20 }),
      ev('bottle', '2026-08-29T09:00', { amountMl: 90 }),
    ]), SETTINGS, NOW);
    expect(h.lastBottle).toEqual({ label: 'Last: 150ml milk + 60ml formula', amountMl: 150, formulaMl: 60 });
    expect(buildHome([], SETTINGS, NOW).lastBottle).toBeNull();
  });

  it('gives each button its status, and tucks the less used ones away', () => {
    const h = buildHome(newestFirst([
      ev('feed', '2026-08-29T12:00', { side: 'L', durationMin: 10 }),
      ev('bottle', '2026-08-27T09:00', { amountMl: 90 }),
      ev('dirty', '2026-08-29T13:00'),
      ev('sleep', '2026-08-29T09:00', { durationMin: 60 }),
    ]), SETTINGS, NOW);
    expect(h.dock.main.map((b) => [b.key, b.label, b.sub])).toEqual([
      ['feed', 'Breast', 'Right next'], ['bottle', 'Bottle', '2d'],
      ['sleep', 'Nap', '4h'], ['nappies', 'Nappy', '1h'],
    ]);
    expect(h.status.map((x) => `${x.label} ${x.value} ${x.sub}`)).toEqual([
      'Awake 4h since 10:00', 'Last feed 2h Left, 12:00',
    ]);
    const few = buildHome([], { enabled_types: 'feed,wet,play' }, NOW).dock;
    expect(few.main.map((b) => b.key)).toEqual(['feed', 'wet', 'play']);
    expect(few.more).toEqual([]);
  });

  it('names who logged an entry only when more than one person did', () => {
    const details = (by) => buildHome(newestFirst([
      ev('wet', '2026-08-29T12:00', { by }), ev('wet', '2026-08-29T11:00'),
    ]), SETTINGS, NOW).summary.days.at(-1).entries.map((e) => e.details);
    expect(details('partner@example.com')).toEqual(['', '']);
    expect(details('nan@example.com')).toEqual(['by nan', 'by partner']);
  });

  it('totals follow the time of day', () => {
    const { totals } = buildHome(newestFirst([
      ev('feed', '2026-08-29T08:00', { side: 'L', durationMin: 10 }),
      ev('sleep', '2026-08-29T09:00', { durationMin: 60 }),
      ev('dirty', '2026-08-29T13:00'),
    ]), SETTINGS, NOW).summary.days.at(-1);
    expect(totals[0]).toEqual([['0 ml', 'in 0 feeds'], ['0m', 'asleep'], ['0 nappies', '0 dirty']]);
    expect(totals[96]).toEqual([['≈60 ml', 'in 1 feed'], ['1h', 'asleep, 1 nap'], ['1 nappy', '1 dirty']]);
  });
});
