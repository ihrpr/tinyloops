/**
 * The solids food catalog and the chip list for the quick-log picker.
 *
 * Presets cover the common first-weaning foods in a rough introduction
 * order (veg → fruit → grains → protein → dairy → common allergens). The
 * picker is chips-first, typing-last: foods the baby has already tried come
 * first (most recently eaten first), then untried presets. Selected chips
 * are stored as the same comma-separated text in the notes column that a
 * typed entry produces — the sheet format doesn't know chips exist.
 */

// Grouped like a printed weaning chart; the order within a group is the
// rough introduction order and stays fixed, so the chart reads like a poster.
export const FOOD_GROUPS = [
  { key: 'veg', label: 'Vegetables', foods: [
    ['carrot', '🥕'], ['sweet potato', '🍠'], ['broccoli', '🥦'],
    ['avocado', '🥑'], ['pumpkin', '🎃'], ['courgette', '🥒'],
    ['peas', '🫛'], ['cauliflower', '🥬'], ['potato', '🥔'],
    ['spinach', '🥬'], ['tomato', '🍅'], ['sweetcorn', '🌽'],
  ] },
  { key: 'fruit', label: 'Fruit', foods: [
    ['banana', '🍌'], ['apple', '🍎'], ['pear', '🍐'],
    ['mango', '🥭'], ['peach', '🍑'], ['strawberry', '🍓'],
    ['blueberry', '🫐'], ['melon', '🍈'], ['orange', '🍊'],
    ['kiwi', '🥝'], ['plum', '🍑'],
  ] },
  { key: 'grains', label: 'Grains', foods: [
    ['baby rice', '🍚'], ['porridge', '🥣'], ['toast', '🍞'],
    ['pasta', '🍝'], ['rice', '🍚'], ['oats', '🌾'],
  ] },
  { key: 'protein', label: 'Protein', foods: [
    ['egg', '🥚'], ['chicken', '🍗'], ['beef', '🥩'],
    ['salmon', '🐟'], ['white fish', '🐟'], ['lentils', '🫘'],
    ['beans', '🫘'], ['tofu', '🧊'], ['hummus', '🧆'],
  ] },
  { key: 'dairy', label: 'Dairy', foods: [
    ['yoghurt', '🥛'], ['cheese', '🧀'],
  ] },
  { key: 'nuts', label: 'Nuts & seeds', foods: [
    ['peanut butter', '🥜'], ['almond butter', '🥜'], ['tahini', '🧆'],
  ] },
];

export const PRESET_FOODS = FOOD_GROUPS.flatMap((g) => g.foods);

/**
 * The common allergens worth introducing early, matched by whole words in
 * a food's name — so a typed "scrambled eggs" or "cod fishcake" counts,
 * not just the presets. "milk" is deliberately absent: breast milk and
 * formula aren't a dairy introduction.
 */
export const ALLERGENS = [
  ['Egg', '🥚', ['egg', 'eggs', 'omelette']],
  ['Cow’s milk', '🥛', ['yoghurt', 'yogurt', 'cheese', 'kefir', 'cows', 'cow’s', "cow's"]],
  ['Peanut', '🥜', ['peanut', 'peanuts']],
  ['Tree nuts', '🌰', ['almond', 'cashew', 'walnut', 'hazelnut', 'pecan', 'pistachio']],
  ['Sesame', '🧆', ['sesame', 'tahini', 'hummus']],
  ['Fish', '🐟', ['fish', 'salmon', 'cod', 'tuna', 'mackerel', 'haddock', 'sardine', 'sardines']],
  ['Wheat', '🍞', ['wheat', 'toast', 'bread', 'pasta', 'couscous', 'weetabix']],
  ['Soy', '🫘', ['soy', 'soya', 'tofu', 'edamame']],
];

// Dairy words that also name plant-based versions ("soya yoghurt", "vegan
// cheese"), and the words that mark a food as one of those.
const DAIRY_STYLE = new Set(['yoghurt', 'yogurt', 'cheese', 'kefir']);
const PLANT_BASED = /\b(soy|soya|oat|coconut|almond|cashew|vegan|plant|(dairy|milk)[ -]free|non[ -]dairy)\b/;

/**
 * Allergen families a food name belongs to (usually none or one). A
 * plant-based yoghurt or cheese isn't a cow's milk introduction, but each
 * side of a "with"/"and" is judged alone: "soya mince with cheese" is both.
 */
export function allergensOf(name) {
  const words = new Set();
  for (const part of String(name).toLowerCase().split(/\b(?:and|with)\b|[&+]/)) {
    const plant = PLANT_BASED.test(part);
    for (const w of part.split(/[^a-z’']+/)) {
      if (w && !(plant && DAIRY_STYLE.has(w))) words.add(w);
    }
  }
  return ALLERGENS.filter(([, , keys]) => keys.some((k) => words.has(k))).map(([label]) => label);
}

const EMOJI = new Map(PRESET_FOODS.map(([name, emoji]) => [name, emoji]));
export const FALLBACK_EMOJI = '🍽️';

/** Is this (lower-case) name one of the preset foods? */
export const isPreset = (key) => EMOJI.has(key);

/** Food tokens of a solid event: the notes field, comma-separated. */
export const foodTokens = (e) => String(e.notes || '').split(',')
  .map((s) => s.trim()).filter(Boolean);

/**
 * Every food ever eaten, keyed case-insensitively: the first-typed name
 * and the solids meals it was in, oldest first. A food repeated within one
 * meal ("carrot, Carrot") counts once. events: the whole log, newest first.
 */
export function foodHistory(events) {
  const foods = new Map();
  for (let i = events.length - 1; i >= 0; i--) { // oldest first
    const e = events[i];
    if (e.type !== 'solid' || e.startWall == null) continue;
    for (const t of foodTokens(e)) {
      const key = t.toLowerCase();
      let f = foods.get(key);
      if (!f) foods.set(key, f = { name: t.slice(0, 40), allergens: allergensOf(t), meals: [] });
      if (f.meals[f.meals.length - 1] !== e) f.meals.push(e);
    }
  }
  return foods;
}

/**
 * Chip list for the picker: the baby's own foods first (most recently
 * eaten first — the next meal is usually a repeat), then untried presets.
 * Custom foods keep the name the parent typed, with a generic emoji.
 */
export function foodChips(events) {
  const chips = [];
  const seen = new Set();
  const push = (name, tried) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({ name, emoji: EMOJI.get(key) || FALLBACK_EMOJI, tried });
  };
  for (const e of events) { // newest first
    if (e.type !== 'solid') continue;
    for (const t of foodTokens(e)) push(t.slice(0, 40), true);
    if (chips.length >= 16) break; // enough recents; presets cover the rest
  }
  for (const [name] of PRESET_FOODS) push(name, false);
  return chips;
}
