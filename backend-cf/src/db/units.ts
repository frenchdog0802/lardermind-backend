/**
 * App unit list (mirrors the web app's src/utils/units.ts), alias mapping,
 * standard conversions, and ingredient-name matching helpers.
 *
 * Kept dependency-free so db/meal-plan.ts and the agent tools can share it.
 */

import { INGREDIENT_ALIAS_LINES } from './ingredient-aliases';

export const WEIGHT_UNITS = ['g', 'kg', 'oz', 'lb'] as const;
export const VOLUME_UNITS = ['ml', 'l', 'tsp', 'tbsp', 'cup'] as const;
export const COUNT_UNITS = [
  'pcs',
  'clove',
  'can',
  'slice',
  'stalk',
  'bunch',
] as const;
export const APP_UNITS: readonly string[] = [
  ...WEIGHT_UNITS,
  ...VOLUME_UNITS,
  ...COUNT_UNITS,
];

export type UnitKind = 'weight' | 'volume' | 'count';

const ALIASES: Record<string, string> = {
  gram: 'g', grams: 'g', gr: 'g',
  kilogram: 'kg', kilograms: 'kg', kgs: 'kg',
  ounce: 'oz', ounces: 'oz',
  pound: 'lb', pounds: 'lb', lbs: 'lb',
  milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml', mls: 'ml',
  liter: 'l', liters: 'l', litre: 'l', litres: 'l',
  teaspoon: 'tsp', teaspoons: 'tsp', tsps: 'tsp',
  tablespoon: 'tbsp', tablespoons: 'tbsp', tbsps: 'tbsp', tb: 'tbsp',
  cups: 'cup',
  pc: 'pcs', piece: 'pcs', pieces: 'pcs', ea: 'pcs', each: 'pcs', unit: 'pcs', units: 'pcs',
  cloves: 'clove', cans: 'can', slices: 'slice', stalks: 'stalk', bunches: 'bunch',
  '大匙': 'tbsp', '湯匙': 'tbsp', '汤匙': 'tbsp',
  '小匙': 'tsp', '茶匙': 'tsp',
  '杯': 'cup',
  '克': 'g', '公克': 'g',
  '公斤': 'kg',
  '毫升': 'ml',
  '升': 'l', '公升': 'l',
  '顆': 'pcs', '颗': 'pcs', '個': 'pcs', '个': 'pcs', '塊': 'pcs', '块': 'pcs',
  '條': 'pcs', '条': 'pcs', '根': 'pcs',
  '片': 'slice',
  '瓣': 'clove',
  '罐': 'can',
  '把': 'bunch', '束': 'bunch',
};

/** Alias-resolved unit when it is one of the app's units; otherwise null. */
export function canonicalUnit(raw: string | null | undefined): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  const mapped = ALIASES[key] ?? key;
  return APP_UNITS.includes(mapped) ? mapped : null;
}

export function unitKind(unit: string | null | undefined): UnitKind | null {
  const u = canonicalUnit(unit);
  if (!u) return null;
  if ((WEIGHT_UNITS as readonly string[]).includes(u)) return 'weight';
  if ((VOLUME_UNITS as readonly string[]).includes(u)) return 'volume';
  return 'count';
}

const TO_BASE: Record<string, number> = {
  g: 1, kg: 1000, oz: 28.3495, lb: 453.592,
  ml: 1, l: 1000, tsp: 5, tbsp: 15, cup: 240,
};

/**
 * Convert within one measurement family (weight <-> weight, volume <-> volume).
 * Count units only convert to themselves. Returns null when not convertible.
 */
export function standardConvert(
  qty: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
): number | null {
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(toUnit);
  if (!from || !to || !Number.isFinite(qty)) return null;
  if (from === to) return qty;
  const kind = unitKind(from);
  if (kind === 'count' || kind !== unitKind(to)) return null;
  return (qty * TO_BASE[from]!) / TO_BASE[to]!;
}

// ---------------------------------------------------------------------------
// Density (volume <-> weight) for common kitchen ingredients
// ---------------------------------------------------------------------------

/** Approx. grams per millilitre, matched against the ingredient name. */
const DENSITY_G_PER_ML: Array<[RegExp, number]> = [
  [/\b(salt)\b|鹽|盐/, 1.2],
  [/\b(brown sugar)\b/, 0.93],
  [/\b(icing sugar|powdered sugar|confectioners)\b/, 0.56],
  [/\b(sugar)\b|糖/, 0.85],
  [/\b(flour|cornflour|cornstarch|starch)\b|麵粉|面粉|澱粉|淀粉/, 0.53],
  [/\b(rice)\b|米/, 0.85],
  [/\b(butter)\b|奶油|牛油/, 0.96],
  [/\b(oats?)\b/, 0.4],
  [/\b(cocoa)\b/, 0.5],
  [/\b(baking powder|baking soda|yeast)\b/, 0.9],
  [/\b(honey|maple syrup)\b|蜂蜜/, 1.4],
  [/\b(oil)\b|油/, 0.92],
  [/\b(milk|cream)\b|牛奶|鮮奶|鲜奶/, 1.03],
  [/\b(water)\b|水/, 1],
  [
    /\b(spice|spices|pepper|cinnamon|paprika|cumin|turmeric|chili powder|curry powder|powder|seasoning)\b|胡椒|香料/,
    0.5,
  ],
];

/** Dry staples that should be weighed (g) rather than measured by volume. */
const DRY_GOOD_HINT =
  /\b(salt|sugar|flour|cornflour|cornstarch|starch|rice|butter|oats?|cocoa|baking powder|baking soda|yeast|spice|spices|pepper|cinnamon|paprika|cumin|turmeric|chili powder|curry powder|seasoning)\b|鹽|盐|糖|麵粉|面粉|澱粉|淀粉|奶油|牛油|胡椒|香料/;
const NOT_DRY_HINT = /\b(syrup|sauce|oil|vinegar|milk|juice)\b|醬油|酱油|油|醋/;

export function densityForName(name: string | null | undefined): number | null {
  const n = (name ?? '').toLowerCase();
  if (!n) return null;
  for (const [re, d] of DENSITY_G_PER_ML) if (re.test(n)) return d;
  return null;
}

export function isDryGood(name: string | null | undefined): boolean {
  const n = (name ?? '').toLowerCase();
  return DRY_GOOD_HINT.test(n) && !NOT_DRY_HINT.test(n);
}

/**
 * standardConvert, plus weight <-> volume via a small density table when the
 * ingredient name is known. Returns null when the pair is not convertible.
 */
export function convertQty(
  qty: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
  name?: string | null,
): number | null {
  const direct = standardConvert(qty, fromUnit, toUnit);
  if (direct != null) return direct;
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(toUnit);
  if (!from || !to || !Number.isFinite(qty)) return null;
  const kf = unitKind(from);
  const kt = unitKind(to);
  const density = densityForName(name);
  if (density == null) return null;
  if (kf === 'volume' && kt === 'weight') {
    return (qty * TO_BASE[from]! * density) / TO_BASE[to]!;
  }
  if (kf === 'weight' && kt === 'volume') {
    return (qty * TO_BASE[from]!) / density / TO_BASE[to]!;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Name matching
// ---------------------------------------------------------------------------

const NAME_NOISE = new Set([
  'fresh', 'large', 'small', 'medium', 'whole', 'organic', 'ripe', 'raw',
  'extra', 'virgin', 'pure', 'plain', 'free-range', 'freerange', 'big',
]);

function singularToken(t: string): string {
  if (t.length <= 3 || /[^a-z]/.test(t)) return t;
  if (t.endsWith('ies') && t.length > 4) return `${t.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(t)) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us')) {
    return t.slice(0, -1);
  }
  return t;
}

/** Legacy English-only key: lowercase, no parentheticals / filler adjectives, singular tokens. */
function legacyNameKey(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[,;]+/g, ' ')
    .trim();
  let tokens = base
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !NAME_NOISE.has(t))
    .map(singularToken);
  // "cooked rice" / "dry pasta" are the same staple as "rice" / "pasta".
  if (stapleOf(tokens) != null) {
    tokens = tokens.filter((t) => !COOK_STATE_TOKENS.has(t));
  }
  return tokens.join(' ');
}

// ---------------------------------------------------------------------------
// Canonical (cross-language) ingredient keys
// ---------------------------------------------------------------------------

const CJK_CHAR = /[\u3400-\u9fff]/;
const CUT_EN = new Set(['fillet', 'filet', 'slice', 'piece', 'chunk', 'cube', 'strip', 'steak', 'cut', 'diced', 'sliced', 'minced', 'chopped', 'boneless', 'skinless', 'frozen', 'fresh']);
const CUT_ZH_SUFFIX = /[片塊块條条絲丝末粒段丁碎]$/;
const CUT_ZH_PREFIX = /^(?:新鮮|新鲜|有機|有机|去皮|去骨|無骨|无骨|冷凍|冷冻|生|熟|切)/;

function aliasText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function singularPhrase(text: string): string {
  return text.split(' ').map(singularToken).join(' ');
}

let aliasMap: Map<string, string> | null = null;
function aliases(): Map<string, string> {
  if (aliasMap) return aliasMap;
  const m = new Map<string, string>();
  const put = (alias: string, canon: string) => {
    const t = aliasText(alias);
    if (t && !m.has(t)) m.set(t, canon);
    const sg = singularPhrase(t);
    if (sg && !m.has(sg)) m.set(sg, canon);
  };
  // Canonical words first so an alias of another entry can never steal them.
  for (const [canon] of INGREDIENT_ALIAS_LINES) put(canon, canon);
  for (const [canon, list] of INGREDIENT_ALIAS_LINES) for (const a of list) put(a, canon);
  aliasMap = m;
  return m;
}

function lookupAlias(text: string): string | null {
  const m = aliases();
  return m.get(text) ?? m.get(singularPhrase(text)) ?? null;
}

/** Resolve a (cleaned) name to its canonical english key, trying cut-word / prefix stripping. */
function resolveCanonical(raw: string): string | null {
  let text = aliasText(raw);
  if (!text) return null;
  for (let i = 0; i < 4; i++) {
    const hit = lookupAlias(text);
    if (hit) return hit;
    let next = text;
    if (CJK_CHAR.test(text)) {
      next = text.replace(CUT_ZH_SUFFIX, '').replace(CUT_ZH_PREFIX, '').replace(/\s+/g, '');
    } else {
      const toks = text.split(' ');
      while (toks.length > 1 && CUT_EN.has(singularToken(toks[toks.length - 1]!))) toks.pop();
      while (toks.length > 1 && (CUT_EN.has(toks[0]!) || NAME_NOISE.has(toks[0]!))) toks.shift();
      next = toks.join(' ');
    }
    if (next === text || !next) return null;
    text = next;
  }
  return null;
}

/** Canonical key of a KNOWN ingredient name/alias ("番茄" -> "tomato"); null for unknown text. */
export function knownIngredientKey(raw: string): string | null {
  return resolveCanonical(raw);
}

/**
 * Cross-language identity of an ingredient: "Eggs" == "雞蛋" == "egg", "Salmon Fillets" ==
 * "鮭魚", "白飯（冷飯）" == "cooked rice" == "rice". `canonicalEn` (the model's english
 * singular key, optional) takes precedence when given. Unknown names fall back to their
 * normalized (singular, noise-free) text, so unrelated items never merge.
 */
export function canonicalIngredientKey(
  name: string | null | undefined,
  canonicalEn?: string | null,
): string {
  const hint = canonicalEn?.trim();
  if (hint) {
    const k = resolveCanonical(hint) ?? legacyNameKey(hint);
    if (k) return k;
  }
  const n = name ?? '';
  const hit = resolveCanonical(n);
  if (hit) return hit;
  const legacy = legacyNameKey(n);
  if (CJK_CHAR.test(legacy)) return aliasText(legacy).replace(/\s+/g, '');
  return legacy;
}

/**
 * Comparison key for an ingredient / pantry name: the canonical cross-language key
 * (singular english for known ingredients, normalized text otherwise).
 */
export function ingredientNameKey(name: string | null | undefined): string {
  return canonicalIngredientKey(name);
}

// ---------------------------------------------------------------------------
// Cooked vs dry staples (rice, pasta, ...): one item, converted by weight ratio
// ---------------------------------------------------------------------------

const COOKED_RICE_ZH = /^(?:白飯|米飯|熟飯|冷飯|剩飯|隔夜飯|白饭|米饭|熟饭|冷饭|飯|饭)$/;
const COOKED_TOKENS = new Set(['cooked']);
const DRY_TOKENS = new Set(['dry', 'dried', 'uncooked', 'raw']);
const COOK_STATE_TOKENS = new Set([...COOKED_TOKENS, ...DRY_TOKENS]);

/** dry weight per 1 unit of cooked weight (200 g dry rice ~ 600 g cooked => 1/3). */
const COOKED_TO_DRY: Array<[string, number]> = [
  ['rice', 1 / 3],
  ['quinoa', 1 / 3],
  ['pasta', 1 / 2.25],
  ['spaghetti', 1 / 2.25],
  ['macaroni', 1 / 2.25],
  ['penne', 1 / 2.25],
  ['noodle', 1 / 2.25],
  ['couscous', 1 / 2.5],
  ['oat', 1 / 2.5],
  ['oatmeal', 1 / 2.5],
  ['bean', 1 / 2.5],
  ['lentil', 1 / 2.5],
  ['chickpea', 1 / 2.5],
  ['barley', 1 / 3],
];

function stapleOf(tokens: string[]): number | null {
  for (const t of tokens) {
    const hit = COOKED_TO_DRY.find(([w]) => w === singularToken(t));
    if (hit) return hit[1];
  }
  return null;
}

/** 'cooked' | 'dry' for a staple name; null when the name is not a staple or has no state word. */
export function cookState(name: string | null | undefined): 'cooked' | 'dry' | null {
  // Chinese cooked rice (白飯 / 米飯 / 冷飯 …, any parenthetical note ignored).
  const zh = (name ?? '').normalize('NFKC').replace(/\([^)]*\)/g, '').trim();
  if (COOKED_RICE_ZH.test(zh)) return 'cooked';
  const tokens = (name ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[\s,;]+/)
    .filter(Boolean);
  if (stapleOf(tokens.map(singularToken)) == null) return null;
  if (tokens.some((t) => COOKED_TOKENS.has(t))) return 'cooked';
  if (tokens.some((t) => DRY_TOKENS.has(t))) return 'dry';
  return null;
}

/**
 * Multiplier turning a quantity of `fromName` into the same food measured as `toName`
 * (weight/volume only). Unstated state counts as dry/raw. 1 when states agree or the
 * item is not a known staple. 200 g "rice" -> 600 g "cooked rice" (x3).
 */
export function cookedStateFactor(
  fromName: string | null | undefined,
  toName: string | null | undefined,
): number {
  const f = cookState(fromName) ?? 'dry';
  const t = cookState(toName) ?? 'dry';
  if (f === t) return 1;
  if (COOKED_RICE_ZH.test((fromName ?? '').normalize('NFKC').replace(/\([^)]*\)/g, '').trim()) ||
      COOKED_RICE_ZH.test((toName ?? '').normalize('NFKC').replace(/\([^)]*\)/g, '').trim())) {
    return f === 'dry' ? 3 : 1 / 3;
  }
  const tokens = `${fromName ?? ''} ${toName ?? ''}`
    .toLowerCase()
    .split(/[\s,;]+/)
    .map(singularToken);
  const dryPerCooked = stapleOf(tokens);
  if (dryPerCooked == null) return 1;
  return f === 'dry' ? 1 / dryPerCooked : dryPerCooked;
}

// ---------------------------------------------------------------------------
// Count <-> mass: default per-piece weights (grams) by canonical ingredient key
// ---------------------------------------------------------------------------

const PIECE_GRAMS: Record<string, number> = {
  tomato: 120, potato: 170, 'sweet potato': 200, carrot: 80, 'bell pepper': 150, zucchini: 200,
  onion: 150, 'red onion': 150, lemon: 60, lime: 45, egg: 50, salmon: 150, 'chicken breast': 200,
  'chicken thigh': 150, 'pork chop': 150, 'beef steak': 250, eggplant: 250, cucumber: 200,
  mushroom: 20, shiitake: 15, avocado: 170, apple: 180, orange: 180, banana: 120, pear: 180,
  broccoli: 300, cauliflower: 600, cabbage: 900, 'napa cabbage': 900, 'bok choy': 100,
  corn: 250, ginger: 30, chili: 10, 'green onion': 15, garlic: 40, celery: 40, leek: 150,
  shallot: 30, radish: 400, 'tofu': 300, sausage: 80, bacon: 15, ham: 20, bread: 30,
  tortilla: 40, 'canned tomato': 400, 'canned tuna': 150, 'coconut milk': 400,
  'shrimp': 15, 'lamb': 150,
};
/** Unit-specific weights: "garlic" is a bulb per piece but 5 g per clove. */
const UNIT_GRAMS: Record<string, number> = {
  'garlic|clove': 5, 'green onion|stalk': 15, 'celery|stalk': 40, 'bread|slice': 30,
  'bacon|slice': 15, 'ham|slice': 20, 'ginger|slice': 3, 'lemon|slice': 10, 'tofu|slice': 30,
  'broccoli|bunch': 300, 'green onion|bunch': 100, 'cilantro|bunch': 50, 'parsley|bunch': 50,
  'bok choy|bunch': 300, 'spinach|bunch': 300, 'canned tomato|can': 400, 'canned tuna|can': 150,
  'coconut milk|can': 400, 'corn|can': 400, 'chickpea|can': 400, 'black bean|can': 400,
};

/** Grams for ONE `unit` (a count unit) of the named ingredient; null when unknown. */
export function gramsPerCountUnit(name: string | null | undefined, unit: string | null | undefined): number | null {
  const u = canonicalUnit(unit);
  if (!u || unitKind(u) !== 'count') return null;
  const key = canonicalIngredientKey(name);
  const specific = UNIT_GRAMS[`${key}|${u}`];
  if (specific != null) return specific;
  // Only a bare piece (pcs) falls back to the per-piece table; clove/can/slice/... must be listed.
  return u === 'pcs' ? (PIECE_GRAMS[key] ?? null) : null;
}

/**
 * Sum two amounts of the SAME ingredient. Convertible units (weight/volume/density, cooked rice)
 * sum in a's unit. When one side is a count and the other a mass, the count is converted with
 * the default weight table and the sum is in the mass unit (display-rounded). Null when
 * unknown (e.g. no per-piece weight): callers keep the rows separate.
 */
export function combineQuantities(
  a: { qty: number; unit: string | null | undefined; name: string },
  b: { qty: number; unit: string | null | undefined; name: string },
): { qty: number; unit: string } | null {
  const direct = convertQtyBetweenItems(b.qty, b.unit, a.unit, b.name, a.name);
  if (direct != null) return { qty: a.qty + direct, unit: a.unit?.trim() || 'pcs' };
  const ka = unitKind(a.unit);
  const kb = unitKind(b.unit);
  const mass = ka === 'weight' ? a : kb === 'weight' ? b : null;
  const count = ka === 'count' ? a : kb === 'count' ? b : null;
  if (!mass || !count || mass === count) return null;
  const per = gramsPerCountUnit(count.name, count.unit);
  const massUnit = canonicalUnit(mass.unit)!;
  if (per == null) return null;
  const countInMass = standardConvert(count.qty * per, 'g', massUnit);
  if (countInMass == null) return null;
  return { qty: roundDisplayQuantity(mass.qty + countInMass, massUnit), unit: massUnit };
}

/**
 * How much of `from` (qty + unit, named) is that in `toUnit` (a row of `toName`)? Like
 * convertQtyBetweenItems, plus count <-> mass via the default per-piece weights (3 pcs tomato
 * -> 450 g and 450 g -> 3 pcs). Null when unknown.
 */
export function convertQtyAcrossKinds(
  qty: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
  fromName: string,
  toName: string,
): number | null {
  const direct = convertQtyBetweenItems(qty, fromUnit, toUnit, fromName, toName);
  if (direct != null) return direct;
  const kf = unitKind(fromUnit);
  const kt = unitKind(toUnit);
  if (kf === 'count' && kt === 'weight') {
    const per = gramsPerCountUnit(fromName, fromUnit);
    return per == null ? null : standardConvert(qty * per, 'g', toUnit);
  }
  if (kf === 'weight' && kt === 'count') {
    const per = gramsPerCountUnit(toName, toUnit);
    const grams = standardConvert(qty, fromUnit, 'g');
    return per == null || grams == null ? null : grams / per;
  }
  return null;
}

/**
 * convertQty between two *named* items: unit conversion plus the cooked <-> dry ratio.
 * Count units do not take the cooked factor. Null when not convertible.
 */
export function convertQtyBetweenItems(
  qty: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
  fromName: string | null | undefined,
  toName: string | null | undefined,
): number | null {
  const factor = cookedStateFactor(fromName, toName);
  const same = canonicalUnit(fromUnit) === canonicalUnit(toUnit);
  const base = same ? qty : convertQty(qty, fromUnit, toUnit, toName ?? fromName);
  if (base == null) return null;
  return unitKind(toUnit) === 'count' ? base : base * factor;
}

export function namesMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const ka = ingredientNameKey(a);
  return ka !== '' && ka === ingredientNameKey(b);
}

// ---------------------------------------------------------------------------
// Tool-side unit constraint (the assistant must only use app units)
// ---------------------------------------------------------------------------

const LIQUID_HINT =
  /\b(milk|juice|oil|water|vinegar|broth|stock|cream|wine|sauce|syrup|soda|beer|coffee|tea|yogurt drink)\b|牛奶|鮮奶|鲜奶|果汁|油|醋|醬油|酱油|高湯|高汤|水/;
const WEIGHT_HINT =
  /\b(flour|sugar|rice|salt|butter|cheese|beef|pork|chicken|lamb|fish|salmon|shrimp|pasta|noodle|noodles|oats|lentil|lentils|beans|nuts|powder|mince|meat|tofu)\b|麵粉|面粉|糖|米|鹽|盐|奶油|起司|牛肉|豬肉|猪肉|雞肉|鸡肉/;

/** Reasonable app unit for a name + quantity when no usable unit was supplied. */
export function defaultUnitForItem(
  name: string | null | undefined,
  quantity?: number,
  context: 'stock' | 'recipe' = 'stock',
): string {
  const n = (name ?? '').toLowerCase();
  const qty = typeof quantity === 'number' && Number.isFinite(quantity) ? quantity : 1;
  if (LIQUID_HINT.test(n)) {
    if (qty >= 20) return 'ml';
    // Recipe lines like "2 oil" are spoonfuls; pantry / shopping lines are litres.
    return context === 'recipe' ? 'tbsp' : 'l';
  }
  if (WEIGHT_HINT.test(n)) return qty >= 20 ? 'g' : 'pcs';
  return 'pcs';
}

/**
 * Map whatever unit the model produced onto the app unit list.
 * - Known unit / alias -> canonical app unit.
 * - Invented container units (bottle, carton, loaf, pack, ...) or empty ->
 *   a sensible app unit for that item (milk -> l/ml, bread -> pcs, ...).
 */
export function normalizeToolUnit(
  name: string | null | undefined,
  rawUnit: string | null | undefined,
  quantity?: number,
  context: 'stock' | 'recipe' = 'stock',
): string {
  const canon = canonicalUnit(rawUnit);
  if (canon) return canon;
  const raw = rawUnit?.trim().toLowerCase() ?? '';
  const n = (name ?? '').toLowerCase();
  // A bottle / carton / jug of a liquid is roughly a litre.
  if (
    /^(bottles?|cartons?|jugs?|gallons?|pints?|quarts?|glass(es)?)$/.test(raw) &&
    LIQUID_HINT.test(n)
  ) {
    return 'l';
  }
  return defaultUnitForItem(name, quantity, context);
}

/**
 * Normalize a model-supplied quantity + unit into stored app units: dry goods
 * measured by volume (tsp / tbsp / cup / ml) become grams, so the model cannot
 * persist odd values such as "Sugar 10 ml". Liquids keep their volume unit.
 */
export function normalizeToolQuantity(
  name: string | null | undefined,
  rawQuantity: number,
  rawUnit: string | null | undefined,
  context: 'stock' | 'recipe' = 'stock',
): { quantity: number; unit: string } {
  const unit = normalizeToolUnit(name, rawUnit, rawQuantity, context);
  if (unitKind(unit) === 'volume' && isDryGood(name)) {
    const grams = convertQty(rawQuantity, unit, 'g', name);
    if (grams != null) {
      return { quantity: Math.round(grams * 10) / 10, unit: 'g' };
    }
  }
  return { quantity: rawQuantity, unit };
}

// ---------------------------------------------------------------------------
// Vague amounts ("少許", "to taste"): never given an invented number
// ---------------------------------------------------------------------------

const VAGUE_RE =
  /^(?:少許|少许|適量|适量|適當|适当|適度|适度|一點點?|一点点?|些許|些许|少少|少量|一小撮|一撮|依個人喜好|依个人喜好|依個人口味|依个人口味|依喜好|依口味|隨意|随意|a\s+(?:pinch|dash|splash|bit|little|touch|handful|sprinkle|drizzle)(?:\s+of)?|(?:a\s+)?(?:pinch|dash|splash|handful)(?:\s+of)?|to\s+taste|as\s+needed|as\s+desired|some|a\s+little|a\s+bit|a\s+touch|little|bit|taste)$/i;

/** The vague-amount phrase ("少許", "to taste", "a pinch"…) when `text` is one, else null. */
export function vagueAmountNote(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const t = text.normalize('NFKC').trim().replace(/^[（(]|[)）]$/g, '').trim();
  return t && VAGUE_RE.test(t) ? t : null;
}

const TRAILING_PAREN = /\s*[（(]([^()（）]*)[)）]\s*$/;

/**
 * "黑胡椒（少許）（少許）" -> { base: "黑胡椒", note: "少許" }. Strips ALL trailing vague-note
 * suffixes (repeated, full/half-width); non-vague parentheticals ("Tofu (firm)") are kept.
 * Idempotent; null when the name has no vague suffix.
 */
export function splitVagueName(name: string): { base: string; note: string } | null {
  let base = name;
  let note: string | null = null;
  for (let i = 0; i < 20; i++) {
    const m = TRAILING_PAREN.exec(base);
    if (!m) break;
    const n = vagueAmountNote(m[1]);
    if (!n) break;
    note = n; // the first (innermost) note wins
    base = base.slice(0, m.index).trim();
  }
  return note ? { base, note } : null;
}

/** Clean name + optional vague note, safe to call on any (already suffixed) name. */
export function cleanVagueName(name: string): { name: string; note?: string } {
  const v = splitVagueName(name);
  return v ? { name: v.base || name, note: v.note } : { name };
}

/** "黑胡椒（少許）" / "black pepper (to taste)". */
export function nameWithAmountNote(name: string, note: string): string {
  name = splitVagueName(name)?.base || name; // never stack suffixes
  const cjk = CJK_CHAR.test(name) || CJK_CHAR.test(note);
  return cjk ? `${name}（${note}）` : `${name} (${note})`;
}

/**
 * Detects a vague-amount ingredient line from model arguments: an explicit `amount_note`, a
 * vague word in `unit` / `quantity`, or a vague "(少許)" suffix on the name. Returns the name
 * carrying the note; callers store quantity 0 and an empty unit (no fabricated numbers).
 */
export function vagueIngredient(raw: {
  name?: unknown;
  quantity?: unknown;
  unit?: unknown;
  amount_note?: unknown;
}): { name: string; note: string } | null {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  const split = splitVagueName(name);
  const base = split?.base || name;
  const hasQty = typeof raw.quantity === 'number' && Number.isFinite(raw.quantity) && raw.quantity > 0;
  const explicit = typeof raw.amount_note === 'string' ? raw.amount_note.trim() : '';
  const note =
    split?.note ??
    // An explicit amount_note wins over any quantity/unit that came with it.
    (explicit || null) ??
    vagueAmountNote(raw.unit) ??
    vagueAmountNote(raw.quantity) ??
    vagueAmountNote(explicit) ??
    (explicit && !hasQty ? explicit : null);
  return note ? { name: nameWithAmountNote(base, note), note } : null;
}

// ---------------------------------------------------------------------------
// Shopping hygiene: tap water is never shopped for; cooked rice is bought raw
// ---------------------------------------------------------------------------

const TAP_WATER_EN =
  /^(?:(?:plain|tap|cold|cool|hot|warm|lukewarm|boiling|boiled|ice|iced|iced-cold|filtered|fresh|drinking)\s+)*water$/;
const TAP_WATER_ZH = /^(?:冷|熱|热|溫|温|冰|開|开|清|自來|自来)?水$/;

/** Plain tap water (water, cold water, ice water, boiling water, 水…); NOT coconut / sparkling water. */
export function isTapWater(name: string | null | undefined): boolean {
  const n = (name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[,;.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return n !== '' && (TAP_WATER_EN.test(n) || TAP_WATER_ZH.test(n));
}

const RICE_ALIASES = [
  '米', '白米', '白米飯', '白米饭', '白飯', '白饭', '米飯', '米饭', '飯', '饭', 'rice', 'white rice',
  'plain rice', 'steamed rice', 'cooked rice', 'uncooked rice', 'raw rice',
];
const RICE_ALIAS_SET = new Set(RICE_ALIASES);

/** One shopping name for plain white rice: "米" for Chinese names, "rice" otherwise. Other rices stay. */
export function canonicalRiceName(name: string): string {
  const n = name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!RICE_ALIAS_SET.has(n)) return name;
  return /[\u3400-\u9fff]/.test(n) ? '米' : 'rice';
}

/** Every stored spelling that canonicalRiceName folds into `canonical` ('米' / 'rice'). */
export function riceAliasesFor(canonical: string): string[] {
  const zh = canonical === '米';
  return RICE_ALIASES.filter((a) => /[\u3400-\u9fff]/.test(a) === zh);
}


/**
 * A cooked-rice / cooked-staple shopping line becomes the raw staple using the cooked/dry
 * ratio (600 g cooked rice -> 200 g rice). Returns null when the item is not cooked, or the
 * unit is a count unit (no safe conversion).
 */
export function cookedToRawItem(
  name: string,
  quantity: number,
  unit: string,
): { name: string; quantity: number; unit: string } | null {
  const zhRice = COOKED_RICE_ZH.test(name.normalize('NFKC').replace(/\([^)]*\)/g, '').trim());
  if (!zhRice && cookState(name) !== 'cooked') return null;
  const kind = unitKind(unit);
  if (kind !== 'weight' && kind !== 'volume') return null;
  const rawName = zhRice
    ? '米'
    : name
        .replace(/\([^)]*\)/g, ' ')
        .split(/\s+/)
        .filter((t) => t && !COOKED_TOKENS.has(t.toLowerCase().replace(/[,;]/g, '')))
        .join(' ')
        .trim();
  const factor = zhRice ? 1 / 3 : cookedStateFactor(name, rawName);
  if (kind === 'weight') return { name: rawName, quantity: Math.round(quantity * factor * 10) / 10, unit };
  const grams = convertQty(quantity, unit, 'g', 'rice');
  if (grams == null) return null;
  return { name: rawName, quantity: Math.round(grams * factor * 10) / 10, unit: 'g' };
}

const ROUND_UP_COUNT_UNITS = new Set(['pcs', 'clove', 'can', 'slice', 'stalk', 'bunch']);

function clean(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Round a quantity to something a person can measure or buy. 'nearest' for recipe
 * amounts, 'up' for shopping (never under-buy). Unknown units / non-positive or
 * non-finite quantities are returned unchanged.
 */
export function roundKitchenQuantity(
  qty: number,
  unit: string | null | undefined,
  mode: 'nearest' | 'up' = 'nearest',
): number {
  if (!Number.isFinite(qty) || qty <= 0) return qty;
  const u = (unit ?? '').trim().toLowerCase();
  const to = (step: number, min: number): number => {
    const steps = qty / step;
    const n = mode === 'up' ? Math.ceil(steps - 1e-9) : Math.round(steps);
    return clean(Math.max(min, n * step));
  };
  if (u === 'g' || u === 'ml') {
    // Small amounts stay exact (whole numbers: a scaled 12 g stays 12 g); coarser steps only
    // where precision is meaningless: 5 above 50, 10 above 200.
    const step = qty <= 50 ? 1 : qty <= 200 ? 5 : 10;
    return to(step, 1);
  }
  if (u === 'kg' || u === 'l' || u === 'oz' || u === 'lb') return to(0.25, 0.25);
  if (ROUND_UP_COUNT_UNITS.has(u)) return Math.max(1, Math.ceil(qty - 1e-9));
  if (u === 'tsp' || u === 'tbsp' || u === 'cup') return to(0.25, 0.25);
  return qty;
}

/**
 * Display precision for quantities shown to the model / user (never used for stored pantry
 * accounting): tbsp/tsp/cup → nearest 1/4, g/ml and count units → whole, kg/l/oz/lb → 2
 * decimals. A positive value that would round to 0 keeps 2 decimals instead. Unknown units
 * and non-finite / non-positive values: 2-decimal cleanup only.
 */
export function roundDisplayQuantity(qty: number, unit: string | null | undefined): number {
  if (!Number.isFinite(qty) || qty <= 0) return qty;
  const u = (unit ?? '').trim().toLowerCase();
  let out: number;
  if (u === 'tsp' || u === 'tbsp' || u === 'cup') out = Math.round(qty * 4) / 4;
  else if (u === 'g' || u === 'ml' || u === 'pcs' || ROUND_UP_COUNT_UNITS.has(u)) out = Math.round(qty);
  else out = clean(qty);
  return out > 0 ? out : clean(qty);
}

/** Household size (1-12) found in free-text household notes, else null. */
export function parseHouseholdSize(notes: string | null | undefined): number | null {
  const text = (notes ?? '').trim();
  if (!text) return null;
  const zhDigits: Record<string, number> = {
    一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  };
  const patterns: Array<[RegExp, (m: RegExpMatchArray) => number]> = [
    [/(?:family|household|party|group|table) of (\d{1,2})\b/i, (m) => Number(m[1])],
    [/\b(\d{1,2})\s*(?:people|persons?|adults?|members?|servings?|of us|diners)\b/i, (m) => Number(m[1])],
    [/\bwe are (\d{1,2})\b/i, (m) => Number(m[1])],
    [/(\d{1,2})\s*(?:人|口|位|個人|个人)/, (m) => Number(m[1])],
    [/([一二兩两三四五六七八九十])\s*(?:人|口|位|個人|个人)/, (m) => zhDigits[m[1]!]!],
  ];
  for (const [re, pick] of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const n = pick(m);
    if (Number.isInteger(n) && n >= 1 && n <= 12) return n;
  }
  return null;
}
