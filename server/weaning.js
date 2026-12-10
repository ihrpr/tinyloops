/**
 * Weaning view: the render-ready /api/weaning payload — a "first foods"
 * chart like the printed ones parents stick on the fridge. Every preset
 * food sits in its group with a row of tick boxes, one per time it was
 * eaten; foods the family typed themselves land in "Other foods". A solids
 * meal is an ordinary Log row (type 'solid') whose notes hold the
 * comma-separated foods and whose side holds how much was eaten.
 */

import { dayStart, MS_PER_DAY } from './time.js';
import { EATEN, enabledTypes, fmtDay } from './views.js';
import { FOOD_GROUPS, ALLERGENS, FALLBACK_EMOJI, allergensOf, foodHistory, isPreset } from './foods.js';

/** Tick boxes per food: the usual advice is to keep offering a food
 *  several times before deciding it's disliked. */
export const TRIES = 5;

/** events: the whole log (newest first). */
export function buildWeaning(events, settings, nowWall) {
  const foods = foodHistory(events);

  const row = (name, emoji) => {
    const f = foods.get(name.toLowerCase());
    const eaten = f ? f.meals : [];
    const when = (e) => fmtDay(e.startWall, nowWall);
    return {
      name: f ? f.name : name,
      emoji,
      count: eaten.length,
      ticks: eaten.slice(0, TRIES).map((e) => ({
        // a meal logged without an amount shows as the middle shade
        amount: EATEN[e.side] ? e.side : 'some',
        title: [when(e), EATEN[e.side]].filter(Boolean).join(' · '),
      })),
      more: Math.max(0, eaten.length - TRIES),
      detail: !eaten.length ? ''
        : eaten.length === 1 ? `tried ${when(eaten[0])}`
        : `first ${when(eaten[0])} · last ${when(eaten[eaten.length - 1])}`,
      allergen: (f ? f.allergens : allergensOf(name)).length > 0,
    };
  };
  const group = (key, label, rows) => ({
    key, label, foods: rows, tried: rows.filter((r) => r.count).length, total: rows.length,
  });

  const groups = FOOD_GROUPS.map((g) =>
    group(g.key, g.label, g.foods.map(([name, emoji]) => row(name, emoji))));
  // the family's own foods, in the order they were first tried
  const other = [...foods.keys()].filter((k) => !isPreset(k))
    .map((k) => row(foods.get(k).name, FALLBACK_EMOJI));
  if (other.length) groups.push(group('other', 'Other foods', other));

  // allergen families: introduced by which food, and in how many meals since
  const all = [...foods.values()];
  const allergens = ALLERGENS.map(([label, emoji]) => {
    const hits = all.filter((f) => f.allergens.includes(label));
    if (!hits.length) return { label, emoji, count: 0, detail: 'not yet' };
    const firstWall = Math.min(...hits.map((f) => f.meals[0].startWall));
    return {
      label, emoji,
      count: new Set(hits.flatMap((f) => f.meals)).size,
      detail: `${hits.map((f) => f.name).join(', ')} · first ${fmtDay(firstWall, nowWall)}`,
    };
  });

  let meals = 0;
  let firstMeal = null;
  for (const e of events) {
    if (e.type !== 'solid' || e.startWall == null) continue;
    meals++;
    firstMeal = e.startWall; // newest first, so the last one seen is the first meal
  }
  const today = dayStart(nowWall);
  const newThisWeek = all.filter((f) => f.meals[0].startWall >= today - 6 * MS_PER_DAY).length;
  const weeks = firstMeal == null ? 0 : Math.floor((today - dayStart(firstMeal)) / MS_PER_DAY / 7);
  return {
    enabled: enabledTypes(settings).has('solid'),
    meals,
    headline: foods.size === 1 ? '1 food tried' : `${foods.size} foods tried`,
    sub: firstMeal == null ? '' : [
      `${meals} meal${meals === 1 ? '' : 's'}`,
      `started ${fmtDay(firstMeal, nowWall)}` +
        (weeks ? ` (${weeks} week${weeks === 1 ? '' : 's'} ago)` : ''),
      newThisWeek ? `${newThisWeek} new this week` : '',
    ].filter(Boolean).join(' · '),
    allergensDone: allergens.filter((a) => a.count).length,
    allergens,
    tries: TRIES,
    groups,
  };
}
