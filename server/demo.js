/**
 * Demo mode: ?demo serves the same view endpoints from generated sample
 * data, with no sign-in and no sheet. Used for the public preview, design
 * review and headless screenshots. Read-only: the router rejects non-GET
 * requests.
 */

import { DEFAULT_SETTINGS } from './sheets.js';
import { referenceValue } from './growth.js';
import { dayStart, wallMsToDate, MS_PER_DAY } from './time.js';

export const DEMO_SETTINGS = {
  ...DEFAULT_SETTINGS,
  enabled_types: DEFAULT_SETTINGS.enabled_types + ',milestone',
  // the demo family keeps a plan, so the target band shows in demo mode
  target_naps: '09:30-11:00, 14:00-15:30',
  target_feeds: '01:00, 04:00, 07:00, 10:00, 13:00, 16:00, 19:00, 22:00',
  target_solids: '12:00',
};

// The sample set is fixed relative to the current day, so regenerating it on
// every ?demo request wastes CPU (a public, unauthenticated endpoint). Cache
// one generated set per day; the sub-day drift of "now" is irrelevant here.
let cache = null;

export function demoEvents(nowWall) {
  const day = dayStart(nowWall);
  if (cache && cache.day === day) return cache.events;
  const events = generateDemo(nowWall);
  cache = { day, events };
  return events;
}

/**
 * Sample growth data: a girl born ~4 months ago, measured every few weeks,
 * tracking just under the median and drifting gently up. Values are read off
 * the real WHO curves so the demo chart is honest about what the feature
 * shows.
 */
export function demoGrowth(nowWall) {
  const birth = dayStart(nowWall) - 130 * MS_PER_DAY;
  const days = [0, 4, 14, 28, 42, 61, 84, 112, 126];
  const measurements = days.map((d, i) => ({
    id: 'demo-g' + i,
    dateWall: birth + d * MS_PER_DAY,
    weightKg: Math.round(referenceValue('girl', 'weight', d, -0.5 + i * 0.07) * 100) / 100,
    heightCm: i % 2 === 0
      ? Math.round(referenceValue('girl', 'length', d, -0.3 + i * 0.05) * 10) / 10 : null,
    notes: '',
    loggedBy: 'demo@example.com',
  }));
  return {
    measurements,
    settings: { baby_birth_date: wallMsToDate(birth), baby_sex: 'girl' },
  };
}

const FOODS = ['baby rice', 'carrot', 'sweet potato', 'banana', 'porridge',
  'broccoli', 'avocado', 'apple', 'yoghurt', 'pear', 'egg', 'toast',
  'peanut butter', 'butternut squash', 'salmon'];

function generateDemo(nowWall) {
  const out = [];
  const h = 3600000;
  let id = 0;
  const add = (type, agoH, o = {}) => {
    const startWall = nowWall - agoH * h;
    const durationMin = o.durationMin != null ? o.durationMin : null;
    out.push({
      id: 'demo-' + (id++), type, startWall,
      endWall: o.open ? null : durationMin != null ? startWall + durationMin * 60000 : null,
      durationMin, side: o.side || '',
      amountMl: o.amountMl != null ? o.amountMl : null,
      notes: o.notes || '', loggedBy: 'demo@example.com',
      formulaMl: o.formulaMl != null ? o.formulaMl : null,
      leftoverMl: o.leftoverMl != null ? o.leftoverMl : null,
    });
  };
  add('feed', 0.3, { open: true, side: 'L' }); // running now
  for (let day = 0; day < 95; day++) {
    for (let t = 1; t < 24; t += 3) {
      const ago = day * 24 + t;
      add('feed', ago, { durationMin: 12 + ((t + day) % 4) * 6, side: t % 2 ? 'L' : 'R' });
      if (t % 6 === 1) add('wet', ago - 0.4);
      if (t % 9 === 4) add('dirty', ago - 0.6, { notes: day === 0 ? 'Mucus' : '' });
    }
    // every few days the bottle isn't finished
    add('bottle', day * 24 + 9.5,
      { amountMl: 60, formulaMl: 30, leftoverMl: day % 4 === 2 ? 30 : null });
    // weaning began ~6 weeks ago: one solids meal a day, a new food every
    // few days, sometimes paired with an old favourite. Anchored to the clock
    // (~12:10, near the planned noon), so the day bands never show a 3am lunch
    const lunch = dayStart(nowWall) - day * MS_PER_DAY + (12 + (day % 3) / 6) * h;
    if (day < 42 && lunch <= nowWall) {
      const tried = FOODS.slice(0, Math.min(FOODS.length, Math.ceil((42 - day) / 3)));
      const main = tried[(42 - day) % tried.length];
      const extra = tried[(44 - day) % tried.length];
      add('solid', (nowWall - lunch) / h, {
        side: ['taste', 'some', 'lots'][day % 3],
        notes: extra === main ? main : `${main}, ${extra}`,
      });
    }
    add('pump', day * 24 + 13, { amountMl: Math.max(20, 62 - day * 2) + (day % 3) * 6 });
    add('sleep', day * 24 + 4, { durationMin: 150 });
    add('play', day * 24 + 11, { durationMin: 25 });
    // daily vitamin D, plus infant paracetamol on the rough teething days
    add('med', day * 24 + 7.4, { notes: 'Vitamin D 1 drop' });
    if (day % 5 === 4) {
      add('med', day * 24 + 9.8, { notes: 'Calpol 2.5 ml' });
      add('med', day * 24 + 14.6, { notes: 'Calpol 2.5 ml' });
    }
  }
  // night sleeps anchored to day boundaries (not hours-ago), so the rhythm
  // views show the aligned night bars real families see: ~20:48 → ~06:08,
  // wobbling a few minutes per day
  const today = dayStart(nowWall);
  for (let day = 0; day < 95; day++) {
    const startWall = today - day * MS_PER_DAY - 3.2 * 3600000 + (day % 3) * 720000;
    add('sleep', (nowWall - startWall) / 3600000,
      { durationMin: 560 + (day % 4) * 15, side: 'night' });
    // an end-of-day mood for every finished day (today's isn't in yet)
    if (day > 0) {
      const moodWall = today - (day - 1) * MS_PER_DAY - 3 * 3600000; // ~21:00
      add('mood', (nowWall - moodWall) / 3600000, {
        side: ['good', 'good', 'mixed', 'good', 'bad'][day % 5],
        notes: day % 5 === 4 ? 'teething, grumpy afternoon' : '',
      });
    }
  }
  // the demo baby's milestones (born 130 days ago, see demoGrowth)
  const birth = today - 130 * MS_PER_DAY;
  const firsts = [
    [2, 'Came home'], [9, 'First bath'], [31, 'Held head up'], [43, 'First smile'],
    [47, 'Followed a toy with her eyes'], [62, 'Slept six hours straight'],
    [74, 'Found her hands'], [86, 'First laugh'], [88, 'First solid food'],
    [101, 'Cooing back at us'], [117, 'Rolled over'], [126, 'Grabbed her feet'],
  ];
  for (const [day, notes] of firsts) {
    const startWall = birth + day * MS_PER_DAY + 10.5 * h;
    add('milestone', (nowWall - startWall) / h, { notes });
  }
  out.sort((a, b) => b.startWall - a.startWall);
  return out;
}
