import { nowUnixSeconds } from '../lib/time';
import { listPantryItems, type PantryItemRow } from './pantry';
import {
  getRecipe,
  listIngredientRowsForRecipes,
  listRecipeIngredientRows,
  listRecipes,
  type RecipeIngredientRow,
  type RecipeRow,
} from './recipe';
import { listShoppingListItems, rowVagueNote } from './shopping-list';
import { cleanName, keyOfRow, readRowAmount } from './ingredient-identity';
import { displayNameFor, quantityLabelFor, type LabelLang } from './banner-labels';
import {
  canonicalIngredientKey,
  canonicalUnit,
  convertQtyAcrossKinds,
  convertQtyBetweenItems,
  ingredientNameKey,
  roundDisplayQuantity,
  roundKitchenQuantity,
  isTapWater,
} from './units';

export type MealPlanRow = {
  id: string;
  user_id: string;
  meal_type: string;
  serving_date: string;
  recipe_id: string | null;
  meal_name: string;
  image: string | null;
  status: string;
  created_at: number | null;
  updated_at: number | null;
  /** Joined from recipes.image_url (list/get queries only). */
  recipe_image_url?: string | null;
};

export type MealPlanDto = {
  id: string;
  meal_type: string;
  serving_date: string;
  recipe_id: string;
  meal_name: string;
  image?: string | null;
  status?: string;
  /** Photo of the linked recipe (null when none) for calendar thumbnails. */
  recipe_image_url: string | null;
};

export type MealPlanInput = {
  meal_type: string;
  serving_date: string;
  recipe_id?: string;
  meal_name?: string;
  image?: string | null;
  status?: string;
};

export type MealPlanPatch = Partial<MealPlanInput>;

export type MealConfirmShortage = {
  ingredient_id?: string;
  name: string;
  needed: number;
  available: number;
  unit: string;
  /** Present when pantry matched by name/id but units differ — no silent convert. */
  reason?: 'unit_mismatch';
  /** Vague amount ("少許", "to taste"): `name` is clean, needed is 0, unit ''. */
  amount_note?: string;
  /** Server-computed against the user's UNCHECKED shopping rows (set by computeWeekAvailability). */
  onShoppingList?: boolean;
  shoppingListQuantity?: number;
  shoppingListUnit?: string;
  /** Numeric shortages: deficit minus what the unchecked shopping rows already cover (same unit as `unit`). */
  stillNeeded?: number;
  /** True for vague ("to taste") lines; they live in `toTaste`, never in `shortages`. */
  vague?: boolean;
  /** Canonical cross-language identity (set by computeWeekAvailability); clients must not re-derive it. */
  key?: string;
  /** Display strings in the request language (set by computeWeekAvailability); render verbatim. */
  displayName?: string;
  quantityLabel?: string;
};

export type MealConfirmDeducted = {
  ingredient_id?: string;
  name: string;
  deducted: number;
  previous_quantity: number;
  new_quantity: number;
  unit: string;
};

export type ConfirmMealPlanResult = {
  mealPlan: MealPlanDto;
  shortages: MealConfirmShortage[];
  deducted: MealConfirmDeducted[];
  alreadyConfirmed: boolean;
};

export type MealAvailabilityStatus = 'ok' | 'short' | 'unknown';

export type MealAvailabilityEntry = {
  meal_plan_id: string;
  serving_date: string;
  meal_name: string;
  meal_type: string;
  recipe_id: string | null;
  status: MealAvailabilityStatus;
  shortages: MealConfirmShortage[];
  /** Vague-only items ("salt a pinch"): never "missing", so they do not affect status / counts. */
  toTaste: MealConfirmShortage[];
};

function mealAvailabilityEntry(
  plan: MealPlanRow,
  status: MealAvailabilityStatus,
  shortages: MealConfirmShortage[],
  toTaste: MealConfirmShortage[] = [],
): MealAvailabilityEntry {
  return {
    meal_plan_id: plan.id,
    serving_date: plan.serving_date,
    meal_name: plan.meal_name,
    meal_type: plan.meal_type,
    recipe_id: plan.recipe_id,
    status,
    shortages,
    toTaste,
  };
}

export type UnresolvedMeal = {
  meal_name: string;
  serving_date: string;
  reason: 'no_linked_recipe' | 'recipe_has_no_ingredients';
};

export type WeekAvailabilityResult = {
  meals: MealAvailabilityEntry[];
  weekShortages: MealConfirmShortage[];
  /** Ingredient names the pantry fully covers (not in weekShortages). */
  coveredByPantry: string[];
  /** Tap-water ingredients of planned meals (ignored). */
  tapWater: string[];
  /** Active meals whose needs could not be computed (they add nothing to the shortages). */
  unresolvedMeals: UnresolvedMeal[];
  /** Distinct vague ("to taste") items of the range, deduped by canonical key, in meal order. */
  weekToTaste: MealConfirmShortage[];
  /** Number of distinct vague items (= weekToTaste.length). */
  toTasteCount: number;
  /** Display-ready week summary (single source of truth for the calendar banner). */
  banner: WeekBanner;
  /** Hash of the inputs (meal rows, shopping rows + versions, pantry rows); changes iff they change. */
  version: string;
};

/** Mutable pantry quantity used for week preview (never written to DB). */
export type PantryPoolEntry = {
  name: string;
  ingredient_id?: string;
  pantry_item_id?: string;
  quantity: number;
  unit: string;
  /** Other pantry rows sharing the same name key (e.g. milk in ml and in l). */
  siblings?: PantryPoolEntry[];
};

/** Soft-reserve view: on-hand unchanged in DB; reserved is virtual allocation. */
export type PantrySoftReserveEntry = {
  pantry_item_id: string;
  name: string;
  unit: string;
  on_hand: number;
  reserved: number;
  available: number;
  ingredient_id?: string;
};

export type AllocateAgainstPoolResult = {
  status: MealAvailabilityStatus;
  shortages: MealConfirmShortage[];
  /** Ingredient names fully covered by the pantry (nothing to buy). */
  covered?: string[];
  /** Tap-water ingredients (never short, never shopped for). */
  tapWater?: string[];
};

/**
 * Comparison key for dish names: case, surrounding/duplicate whitespace and punctuation
 * insensitive ("Green  salad!" == "green salad"), so a model-written dish name still finds
 * the saved recipe and the pantry check runs.
 */
export function normalizeRecipeName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function quantityFromRow(raw: string | null): number {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function nameKey(name: string): string {
  return `name:${ingredientNameKey(name) || name.trim().toLowerCase()}`;
}

/** Pool key of a stored row: its canonical_key (or the recomputed identity for legacy rows). */
function rowNameKey(row: { name: string; canonical_key?: string | null }): string {
  return `name:${keyOfRow(row) || row.name.trim().toLowerCase()}`;
}

function rowKey(pantryItemId: string): string {
  return `row:${pantryItemId}`;
}

function idKey(ingredientId: string): string {
  return `id:${ingredientId}`;
}

function shortageAggKey(s: MealConfirmShortage): string {
  const id = s.ingredient_id?.trim();
  if (id) return `${idKey(id)}|${normalizeUnitKey(s.unit)}`;
  return `${nameKey(s.name)}|${normalizeUnitKey(s.unit)}`;
}

/**
 * Build a pool map keyed by ingredient_id, by normalized name (case / plural /
 * filler-adjective insensitive) and by pantry row id. Rows that share a name key
 * (different units) are chained through `siblings` so none is dropped.
 */
export function buildPantryPool(
  rows: PantryItemRow[],
): Map<string, PantryPoolEntry> {
  const pool = new Map<string, PantryPoolEntry>();
  for (const row of rows) {
    const entry: PantryPoolEntry = {
      name: row.name,
      pantry_item_id: row.id,
      quantity: quantityFromRow(row.quantity),
      unit: row.unit ?? 'pcs',
      ...(row.ingredient_id ? { ingredient_id: row.ingredient_id } : {}),
    };
    pool.set(rowKey(row.id), entry);
    if (row.ingredient_id) {
      const k = idKey(row.ingredient_id);
      const first = pool.get(k);
      if (first) (first.siblings ??= []).push(entry);
      else pool.set(k, entry);
    }
    const nk = rowNameKey(row);
    const firstByName = pool.get(nk);
    if (firstByName && firstByName !== entry) {
      (firstByName.siblings ??= []).push(entry);
    } else {
      pool.set(nk, entry);
    }
  }
  return pool;
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Default soft-reserve window: from → from+14 days inclusive. */
export function defaultSoftReserveRange(fromYmd: string): {
  from: string;
  to: string;
} {
  return { from: fromYmd, to: addDaysYmd(fromYmd, 14) };
}

/**
 * Soft-reserve pantry against active meal plans in [from, to].
 * Does not write D1. reserved = allocated amount; available = remaining pool.
 */
export async function computePantrySoftReserve(
  db: D1Database,
  userId: string,
  from: string,
  to: string,
): Promise<PantrySoftReserveEntry[]> {
  const [rangePlans, pantryRows] = await Promise.all([
    listMealPlans(db, userId, undefined, { from, to }),
    listPantryItems(db, userId),
  ]);

  const plans = rangePlans
    .filter(
      (p) =>
        isDateInRange(p.serving_date, from, to) &&
        ACTIVE_PLAN_STATUSES.has(p.status),
    )
    .sort((a, b) => {
      const d = a.serving_date.localeCompare(b.serving_date);
      if (d !== 0) return d;
      return (a.created_at ?? 0) - (b.created_at ?? 0);
    });

  const pool = buildPantryPool(pantryRows);
  const resolved = await loadPlanRecipes(db, userId, plans);

  for (const plan of plans) {
    const hit = resolved.get(plan.id);
    if (!hit) continue;
    allocateIngredientsAgainstPool(hit.ingredients, pool, {
      hasRecipeId: true,
      recipeFound: true,
    });
  }

  return softReserveFromAllocatedPool(pantryRows, pool);
}

/** Map pantry rows to soft-reserve entries after pool allocation. */
export function softReserveFromAllocatedPool(
  pantryRows: PantryItemRow[],
  pool: Map<string, PantryPoolEntry>,
): PantrySoftReserveEntry[] {
  return pantryRows.map((row) => {
    const onHand = quantityFromRow(row.quantity);
    const entry =
      pool.get(rowKey(row.id)) ??
      (row.ingredient_id ? pool.get(idKey(row.ingredient_id)) : undefined) ??
      pool.get(nameKey(row.name));
    const available = entry ? Math.max(0, entry.quantity) : onHand;
    const reserved = Math.max(0, onHand - available);
    return {
      pantry_item_id: row.id,
      name: row.name,
      unit: row.unit ?? 'pcs',
      on_hand: onHand,
      reserved,
      available,
      ...(row.ingredient_id ? { ingredient_id: row.ingredient_id } : {}),
    };
  });
}

/** All pantry lots (rows) that match an ingredient by id or normalized name. */
function findPoolEntries(
  pool: Map<string, PantryPoolEntry>,
  ing: Pick<RecipeIngredientRow, 'ingredient_id' | 'name'> & { canonical_key?: string | null },
): PantryPoolEntry[] {
  const out: PantryPoolEntry[] = [];
  const add = (head: PantryPoolEntry | undefined) => {
    if (!head) return;
    for (const e of [head, ...(head.siblings ?? [])]) {
      if (!out.includes(e)) out.push(e);
    }
  };
  if (ing.ingredient_id) add(pool.get(idKey(ing.ingredient_id)));
  add(pool.get(rowNameKey(ing)));
  return out;
}

/** Normalize unit for comparison; empty → pcs. No conversion tables. */
export function normalizeUnitKey(unit: string | null | undefined): string {
  const t = unit?.trim();
  if (!t) return 'pcs';
  return canonicalUnit(t) ?? t.toLowerCase();
}

const EPS = 1e-6;

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function unitsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return normalizeUnitKey(a) === normalizeUnitKey(b);
}

/**
 * Allocate recipe ingredients against a mutable pantry pool (preview / week lights).
 * Mutates `pool` quantities. Does not touch D1.
 */
export function allocateIngredientsAgainstPool(
  ingredients: RecipeIngredientRow[] | null | undefined,
  pool: Map<string, PantryPoolEntry>,
  opts?: { hasRecipeId: boolean; recipeFound: boolean },
): AllocateAgainstPoolResult {
  const hasRecipeId = opts?.hasRecipeId ?? true;
  const recipeFound = opts?.recipeFound ?? true;
  if (!hasRecipeId || !recipeFound) {
    return { status: 'unknown', shortages: [] };
  }

  const shortages: MealConfirmShortage[] = [];
  const covered: string[] = [];
  const tapWater: string[] = [];
  for (const ing of ingredients ?? []) {
    if (isTapWater(ing.name)) {
      tapWater.push(ing.name);
      continue;
    }
    const needed = quantityFromRow(ing.quantity);
    const unit = ing.unit ?? 'pcs';
    const lots = findPoolEntries(pool, ing);
    // Vague lines ("蒜（少許）") report a CLEAN name + amount_note, never the stored suffix.
    const vague = needed === 0 ? readRowAmount(ing) : { name: ing.name, note: null };
    const shownName = vague.name;
    const notePart = vague.note ? { amount_note: vague.note, unit: '' } : {};
    const idPart = {
      ...(ing.ingredient_id ? { ingredient_id: ing.ingredient_id } : {}),
      key: keyOfRow(ing),
    };

    if (lots.length === 0) {
      shortages.push({ ...idPart, name: shownName, needed, available: 0, unit, ...notePart });
      continue;
    }

    // Same-unit lots first, then lots convertible within weight / volume.
    let remaining = needed;
    let compatible = false;
    const ordered = [
      ...lots.filter((l) => unitsMatch(unit, l.unit)),
      ...lots.filter((l) => !unitsMatch(unit, l.unit)),
    ];
    for (const lot of ordered) {
      // Unit conversion plus cooked <-> dry staple ratio (1 kg raw rice covers 600 g cooked).
      // Same conversion rule as the shopping list (incl. count <-> mass: 500 g tomato covers 3 pcs).
      const inNeedUnit = convertQtyAcrossKinds(lot.quantity, lot.unit, unit, lot.name, ing.name);
      if (inNeedUnit == null) continue;
      compatible = true;
      if (remaining <= EPS) continue;
      const take = Math.min(Math.max(0, inNeedUnit), remaining);
      if (take <= 0) continue;
      remaining -= take;
      const back = convertQtyAcrossKinds(take, unit, lot.unit, ing.name, lot.name);
      lot.quantity = Math.max(0, lot.quantity - (back ?? 0));
    }

    if (!compatible) {
      // available 0 so shopping deficit = full needed (count vs weight etc.)
      shortages.push({
        ...idPart,
        name: shownName,
        needed,
        available: 0,
        unit,
        reason: 'unit_mismatch',
        ...notePart,
      });
      continue;
    }

    if (remaining > EPS) {
      shortages.push({
        ...idPart,
        name: shownName,
        needed,
        available: roundQty(needed - remaining),
        unit,
        ...notePart,
      });
    } else {
      covered.push(ing.name);
    }
  }

  return {
    status: shortages.length > 0 ? 'short' : 'ok',
    shortages,
    covered,
    tapWater,
  };
}

/**
 * Sum per-meal shortfalls into a shopping-oriented week list (needed = deficit).
 * Same item (normalized name or ingredient id) in convertible units is merged
 * into the first unit seen, so "eggs 2 pcs" + "eggs 2 pcs" -> 4 pcs.
 */
type ShoppingLot = { name: string; unit: string | null; left: number; total: number; vague: boolean };

/** Unchecked shopping rows as a consumable pool, keyed by canonical key (vague rows have no quantity). */
function buildShoppingPool(
  rows: Array<{ name: string; quantity: string | null; unit: string | null; amount_note?: string | null; canonical_key?: string | null }>,
): Map<string, ShoppingLot[]> {
  const pool = new Map<string, ShoppingLot[]>();
  for (const row of rows) {
    const clean = readRowAmount(row, { legacyAnyQty: true }).name;
    const key = keyOfRow(row);
    const vague = rowVagueNote(row) != null;
    const qty = vague ? 0 : quantityFromRow(row.quantity);
    const list = pool.get(key) ?? [];
    list.push({ name: clean, unit: row.unit, left: qty, total: qty, vague });
    pool.set(key, list);
  }
  return pool;
}

/**
 * Shopping rows are bought with kitchen rounding and merged with display rounding, so a list
 * line can be a hair under the computed need (509 g vs 510 g). Within 2 % counts as covered.
 */
const COVER_TOLERANCE = 0.02;

/** Result of netting ONE week item against the shopping pool. */
export type ShoppingCoverage = {
  /** Fully covered by unchecked list rows (vague items: any row exists). */
  onList: boolean;
  /** In the item's unit; 0 when onList. */
  stillNeeded: number;
  /** Sum of the matching numeric list rows in the item's unit (0 if none / not convertible). */
  listedInItemUnit: number;
  /** First numeric list row (name / unit) and the sum of all convertible rows in ITS unit. */
  listRow?: { name: string; unit: string; quantity: number };
};

/**
 * THE one "is this on the shopping list?" rule (availability banner, per-meal flags and the
 * add-missing tool all use it): canonical cross-language key, any unit convertible via
 * weight/volume/density, cooked<->raw ratio or count<->mass. Numeric items CONSUME the pool,
 * so one list row is netted once.
 */
export function coverWithShoppingPool(
  item: { name: string; quantity: number; unit: string; vague?: boolean; key?: string },
  pool: Map<string, ShoppingLot[]>,
): ShoppingCoverage {
  const key = item.key || canonicalIngredientKey(cleanName(item.name));
  const lots = pool.get(key) ?? [];
  if (item.vague) {
    return { onList: lots.length > 0, stillNeeded: 0, listedInItemUnit: 0 };
  }
  const need = Math.max(0, item.quantity);
  let remaining = need;
  let found = false;
  let listed = 0;
  let listRow: ShoppingCoverage['listRow'];
  for (const lot of lots) {
    if (lot.vague) continue; // a "to taste" line never covers a real quantity
    const toItem = (q: number) =>
      unitsMatch(lot.unit, item.unit) ? q : convertQtyAcrossKinds(q, lot.unit, item.unit, lot.name, item.name);
    const full = toItem(lot.total);
    if (full == null) continue;
    found = true;
    listed += full;
    if (!listRow) listRow = { name: lot.name, unit: lot.unit ?? '', quantity: 0 };
    if (unitsMatch(lot.unit, listRow.unit)) listRow.quantity += lot.total;
    if (remaining <= EPS || lot.left <= EPS) continue;
    const avail = toItem(lot.left);
    if (avail == null || avail <= EPS) continue;
    const take = Math.min(avail, remaining);
    lot.left = Math.max(0, lot.left - lot.left * (take / avail));
    remaining -= take;
  }
  const onList = found && remaining <= Math.max(EPS, need * COVER_TOLERANCE);
  return {
    onList,
    stillNeeded: onList ? 0 : roundQty(Math.max(0, remaining)),
    listedInItemUnit: roundQty(listed),
    ...(listRow ? { listRow: { ...listRow, quantity: roundQty(listRow.quantity) } } : {}),
  };
}

function shortageSortKey(s: MealConfirmShortage): string {
  return `${s.key || canonicalIngredientKey(cleanName(s.name))}|${normalizeUnitKey(s.unit)}`;
}

function compareShortages(a: MealConfirmShortage, b: MealConfirmShortage): number {
  const ka = shortageSortKey(a);
  const kb = shortageSortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Sum per-meal shortfalls into a shopping-oriented week list (needed = deficit). The same item
 * (canonical cross-language key, or ingredient id) in convertible units (weight / volume /
 * count<->mass) is merged into the first unit seen, so "egg 2 pcs" + "雞蛋 2 pcs" -> 4 pcs.
 * Order = first appearance in `mealShortages` (callers pass meals in date order). Vague lines
 * (needed 0) never become week shortages.
 */
export function aggregateWeekShortages(
  mealShortages: MealConfirmShortage[][],
): MealConfirmShortage[] {
  const out: MealConfirmShortage[] = [];
  const outKeys: string[] = [];
  for (const list of mealShortages) {
    for (const s of list) {
      const deficit = Math.max(0, s.needed - s.available);
      if (deficit <= EPS || s.amount_note || s.vague) continue;
      const key = s.key || canonicalIngredientKey(cleanName(s.name));
      const id = s.ingredient_id?.trim();
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const existing = out[i]!;
        const sameItem = outKeys[i] === key || (!!id && existing.ingredient_id?.trim() === id);
        if (!sameItem) continue;
        const inExisting = unitsMatch(s.unit, existing.unit)
          ? deficit
          : convertQtyAcrossKinds(deficit, s.unit, existing.unit, s.name, existing.name);
        if (inExisting == null) continue;
        existing.needed = roundQty(existing.needed + inExisting);
        merged = true;
        break;
      }
      if (!merged) {
        outKeys.push(key);
        out.push({
          ...(s.ingredient_id ? { ingredient_id: s.ingredient_id } : {}),
          key,
          name: s.name,
          needed: roundQty(deficit),
          available: 0,
          unit: s.unit,
        });
      }
    }
  }
  return out;
}

/** Small sync string hash (FNV-1a, two lanes) for the availability `version`. */
function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    h2 ^= h2 >>> 13;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function isDateInRange(date: string, from: string, to: string): boolean {
  return date >= from && date <= to;
}

const ACTIVE_PLAN_STATUSES = new Set(['PLANNED', 'PENDING_CONFIRM']);

/**
 * Recipe backing a planned meal. Uses recipe_id when it resolves; otherwise
 * falls back to a case-insensitive meal_name match so meals saved without a
 * recipe id (e.g. by planMeals) are still checked against the pantry.
 */
export async function resolvePlanRecipe(
  db: D1Database,
  userId: string,
  plan: Pick<MealPlanRow, 'recipe_id' | 'meal_name'>,
  recipesCache?: { rows?: RecipeRow[] },
): Promise<RecipeRow | null> {
  if (recipesCache) {
    // Cached: load the user's recipes once and resolve entirely in memory.
    recipesCache.rows ??= await listRecipes(db, userId);
    return matchPlanRecipe(recipesCache.rows, plan);
  }
  if (plan.recipe_id) {
    const byId = await getRecipe(db, userId, plan.recipe_id);
    if (byId) return byId;
  }
  const name = normalizeRecipeName(plan.meal_name);
  if (!name) return null;
  const rows = await listRecipes(db, userId);
  return rows.find((r) => normalizeRecipeName(r.meal_name) === name) ?? null;
}

function matchPlanRecipe(
  rows: RecipeRow[],
  plan: Pick<MealPlanRow, 'recipe_id' | 'meal_name'>,
): RecipeRow | null {
  if (plan.recipe_id) {
    const byId = rows.find((r) => r.id === plan.recipe_id);
    if (byId) return byId;
  }
  const name = normalizeRecipeName(plan.meal_name);
  if (!name) return null;
  return rows.find((r) => normalizeRecipeName(r.meal_name) === name) ?? null;
}

/**
 * Resolve the recipe + ingredients for many plans with two queries total (all recipes, then
 * one chunked IN query for the ingredients of the recipes actually used), grouped in memory.
 */
async function loadPlanRecipes(
  db: D1Database,
  userId: string,
  plans: MealPlanRow[],
): Promise<Map<string, { recipe: RecipeRow; ingredients: RecipeIngredientRow[] }>> {
  const out = new Map<string, { recipe: RecipeRow; ingredients: RecipeIngredientRow[] }>();
  if (plans.length === 0) return out;
  const recipes = await listRecipes(db, userId);
  const matched = new Map<string, RecipeRow>();
  for (const plan of plans) {
    const recipe = matchPlanRecipe(recipes, plan);
    if (recipe) matched.set(plan.id, recipe);
  }
  const byRecipe = await listIngredientRowsForRecipes(db, [
    ...new Set([...matched.values()].map((r) => r.id)),
  ]);
  for (const [planId, recipe] of matched) {
    out.set(planId, { recipe, ingredients: byRecipe.get(recipe.id) ?? [] });
  }
  return out;
}

/**
 * SINGLE source of truth for the calendar banner / "add missing" / AI availability.
 *
 * - Inputs: CURRENT meal_plans rows in range (replaced meals are DELETEd, never joined), their
 *   recipes' CURRENT ingredient rows, the pantry, and the UNCHECKED shopping rows.
 * - Deterministic: every query is ORDER BY with an id tie-break; meals sort by (date, created,
 *   id); shortages inside a meal and the week list sort by (first meal date, canonical key, unit).
 * - Policy: vague-only items ("salt a pinch") are NEVER missing. They are listed per meal in
 *   `toTaste` (vague:true, onShoppingList computed), do not change meal status, and never appear
 *   in `weekShortages` (so "add missing" can never add them either).
 * - Every numeric shortage is in exactly one state: onShoppingList true (stillNeeded 0) or
 *   false (stillNeeded > 0). Shopping rows are netted ONCE (consumed across meals in date order;
 *   the week list is netted once against the merged total).
 */
export async function computeWeekAvailability(
  db: D1Database,
  userId: string,
  from: string,
  to: string,
  opts: { lang?: LabelLang } = {},
): Promise<WeekAvailabilityResult> {
  const lang: LabelLang = opts.lang ?? 'en';
  const [rangePlans, pantryRows, allShopping] = await Promise.all([
    listMealPlans(db, userId, undefined, { from, to }),
    listPantryItems(db, userId),
    listShoppingListItems(db, userId),
  ]);

  const plans = rangePlans
    .filter((p) => isDateInRange(p.serving_date, from, to))
    .sort((a, b) => {
      const d = a.serving_date.localeCompare(b.serving_date);
      if (d !== 0) return d;
      const c = (a.created_at ?? 0) - (b.created_at ?? 0);
      if (c !== 0) return c;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const pool = buildPantryPool(pantryRows);
  const meals: MealAvailabilityEntry[] = [];
  const resolved = await loadPlanRecipes(
    db,
    userId,
    plans.filter((p) => ACTIVE_PLAN_STATUSES.has(p.status)),
  );
  const shortfallLists: MealConfirmShortage[][] = [];
  const covered = new Map<string, string>();
  const tapWater = new Set<string>();
  const unresolvedMeals: UnresolvedMeal[] = [];

  for (const plan of plans) {
    if (!ACTIVE_PLAN_STATUSES.has(plan.status)) {
      meals.push(mealAvailabilityEntry(plan, 'ok', []));
      continue;
    }

    const hit = resolved.get(plan.id);
    if (!hit) {
      meals.push(mealAvailabilityEntry(plan, 'unknown', []));
      unresolvedMeals.push({
        meal_name: plan.meal_name,
        serving_date: plan.serving_date,
        reason: 'no_linked_recipe',
      });
      continue;
    }
    if (hit.ingredients.length === 0) {
      unresolvedMeals.push({
        meal_name: plan.meal_name,
        serving_date: plan.serving_date,
        reason: 'recipe_has_no_ingredients',
      });
    }

    const result = allocateIngredientsAgainstPool(hit.ingredients, pool, {
      hasRecipeId: true,
      recipeFound: true,
    });
    const isVague = (s: MealConfirmShortage) => !!s.amount_note || s.needed - (s.available ?? 0) <= EPS;
    const numeric = result.shortages.filter((s) => !isVague(s)).sort(compareShortages);
    const toTaste = result.shortages
      .filter(isVague)
      .map((s) => ({ ...s, vague: true }))
      .sort(compareShortages);
    meals.push(mealAvailabilityEntry(plan, numeric.length > 0 ? 'short' : 'ok', numeric, toTaste));
    if (numeric.length > 0) shortfallLists.push(numeric);
    for (const name of result.covered ?? []) covered.set(nameKey(name), name);
    for (const name of result.tapWater ?? []) tapWater.add(name);
  }

  // ONE netting pass at week level (the same rule the add-missing tool uses). Every
  // ingredient identity ends up in exactly one banner section; per-meal flags copy that state,
  // so a day line can never disagree with the banner.
  const weekShortages = aggregateWeekShortages(shortfallLists);
  const shoppingRows = allShopping.filter((r) => r.checked === 0);
  const banner = buildWeekBanner(meals, weekShortages, shoppingRows, lang);
  const stateByKey = new Map<string, BannerItem & { section: 'need' | 'onList' }>();
  for (const it of banner.need) stateByKey.set(it.key, { ...it, section: 'need' });
  for (const it of banner.onList) stateByKey.set(it.key, { ...it, section: 'onList' });
  const tastePool = buildShoppingPool(shoppingRows);
  for (const m of meals) {
    for (const sh of m.shortages) {
      const key = sh.key || canonicalIngredientKey(cleanName(sh.name));
      sh.key = key;
      const st = stateByKey.get(key);
      sh.onShoppingList = st?.section === 'onList';
      sh.stillNeeded = sh.onShoppingList ? 0 : roundQty(Math.max(0, sh.needed - sh.available));
      if (st?.listed) {
        sh.shoppingListQuantity = st.listed.quantity;
        sh.shoppingListUnit = st.listed.unit;
      }
      sh.displayName = displayNameFor(sh.name, key, lang);
      sh.quantityLabel = quantityLabelFor(sh.stillNeeded > 0 ? sh.stillNeeded : sh.needed - sh.available, sh.unit, null, lang);
    }
    for (const sh of m.toTaste) {
      sh.key = sh.key || canonicalIngredientKey(cleanName(sh.name));
      sh.onShoppingList = (tastePool.get(sh.key) ?? []).length > 0;
      sh.displayName = displayNameFor(sh.name, sh.key, lang);
      sh.quantityLabel = sh.amount_note ?? '';
    }
  }
  const weekToTaste: MealConfirmShortage[] = banner.toTaste.map((t) => ({
    key: t.key,
    name: t.name,
    needed: 0,
    available: 0,
    unit: '',
    vague: true,
    ...(t.amount_note ? { amount_note: t.amount_note } : {}),
    onShoppingList: !!t.listed,
    displayName: t.displayName,
    quantityLabel: t.quantityLabel,
  }));

  const short = new Set(weekShortages.map((s) => s.key || canonicalIngredientKey(cleanName(s.name))));
  const version = hashString(
    JSON.stringify([
      from,
      to,
      lang,
      plans.map((p) => [p.id, p.status, p.recipe_id, p.meal_name, p.serving_date, p.meal_type]),
      allShopping.map((r) => [r.id, r.version ?? 0, r.checked, r.quantity, r.unit, r.amount_note ?? null]),
      pantryRows.map((r) => [r.id, r.quantity, r.unit]),
    ]),
  );
  return {
    meals,
    weekShortages,
    coveredByPantry: [...covered]
      .filter(([k]) => !short.has(canonicalIngredientKey(k)))
      .map(([, n]) => n)
      .sort(),
    tapWater: [...tapWater].sort(),
    unresolvedMeals,
    weekToTaste,
    toTasteCount: weekToTaste.length,
    banner,
    version,
  };
}

/** One ingredient line of the calendar banner (already netted, rounded, display-ready). */
export type BannerItem = {
  /** Canonical cross-language identity ("egg" for Egg / 雞蛋). */
  key: string;
  /** Recipe-side name (first meal that uses it); the shopping row's own name is in `listed`. */
  name: string;
  /** need: still to buy (rounded up); onList: quantity on the list; toTaste: null. */
  quantity: number | null;
  unit: string;
  amount_note?: string;
  /** What is on the Shopping list for this item right now (numeric rows, in the row's unit). */
  listed?: { name: string; quantity: number; unit: string };
  /** Earliest serving date that uses the item, and the meals that use it (in order). */
  firstDate: string;
  mealIds: string[];
  /** Display strings in the request language: clients render these and format nothing. */
  displayName: string;
  /** need: "210 g"; onList: what is on the list; toTaste: the note ("a pinch"). */
  quantityLabel: string;
  /** "510 g" of the numeric list rows, when something is listed. */
  listedLabel?: string;
};

/**
 * Week summary every client renders verbatim: `need` (still to buy), `onList` (fully on the
 * shopping list) and `toTaste` (vague-only, never missing). Each canonical ingredient appears
 * in exactly one section. Order: first serving date, then key. Counts = array lengths.
 */
export type WeekBanner = {
  need: BannerItem[];
  onList: BannerItem[];
  toTaste: BannerItem[];
  needCount: number;
  onListCount: number;
  toTasteCount: number;
};

function bannerCompare(a: BannerItem, b: BannerItem): number {
  if (a.firstDate !== b.firstDate) return a.firstDate < b.firstDate ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * Net the aggregated week shortages ONCE against the unchecked shopping rows and classify.
 * Mutates `weekShortages` with the coverage fields (onShoppingList / stillNeeded /
 * shoppingListQuantity / shoppingListUnit, key) for older clients.
 */
export function buildWeekBanner(
  meals: MealAvailabilityEntry[],
  weekShortages: MealConfirmShortage[],
  shoppingRows: Array<{ name: string; quantity: string | null; unit: string | null; amount_note?: string | null; canonical_key?: string | null }>,
  lang: LabelLang = 'en',
): WeekBanner {
  const usage = new Map<string, { firstDate: string; mealIds: string[] }>();
  const use = (key: string, m: MealAvailabilityEntry) => {
    const u = usage.get(key);
    if (!u) usage.set(key, { firstDate: m.serving_date, mealIds: [m.meal_plan_id] });
    else if (!u.mealIds.includes(m.meal_plan_id)) u.mealIds.push(m.meal_plan_id);
  };
  for (const m of meals) {
    for (const s of m.shortages) use(s.key || canonicalIngredientKey(cleanName(s.name)), m);
    for (const s of m.toTaste) use(s.key || canonicalIngredientKey(cleanName(s.name)), m);
  }
  const pool = buildShoppingPool(shoppingRows);
  const need: BannerItem[] = [];
  const onList: BannerItem[] = [];
  const numericKeys = new Set<string>();
  // Several week lines can share a key (units that cannot be converted): one banner item each
  // key, "need" wins over "on list".
  const byKey = new Map<string, BannerItem & { section: 'need' | 'onList' }>();
  for (const s of weekShortages) {
    const key = s.key || canonicalIngredientKey(cleanName(s.name));
    s.key = key;
    numericKeys.add(key);
    const cov = coverWithShoppingPool({ name: s.name, quantity: s.needed, unit: s.unit, key }, pool);
    s.onShoppingList = cov.onList;
    s.stillNeeded = cov.stillNeeded;
    if (cov.listedInItemUnit > 0) {
      s.shoppingListQuantity = cov.listedInItemUnit;
      s.shoppingListUnit = s.unit;
    }
    const u = usage.get(key) ?? { firstDate: '', mealIds: [] };
    const listed = cov.listRow;
    let item: BannerItem & { section: 'need' | 'onList' };
    if (cov.onList) {
      item = {
        section: 'onList',
        key,
        name: s.name,
        quantity: listed ? roundDisplayQuantity(listed.quantity, listed.unit) : null,
        unit: listed?.unit ?? '',
        ...(listed ? { listed: { ...listed, quantity: roundDisplayQuantity(listed.quantity, listed.unit) } } : {}),
        firstDate: u.firstDate,
        mealIds: u.mealIds,
        displayName: '',
        quantityLabel: '',
      };
    } else {
      // Express what is still missing in the unit of the row already on the list (so the user
      // compares like with like: "tomato 210 g more, 510 g on the list", not "6 pcs vs 510 g").
      let qty = cov.stillNeeded;
      let unit = s.unit;
      if (listed && !unitsMatch(listed.unit, s.unit)) {
        const conv = convertQtyAcrossKinds(qty, s.unit, listed.unit, s.name, listed.name);
        if (conv != null) {
          qty = conv;
          unit = listed.unit;
        }
      }
      item = {
        section: 'need',
        key,
        name: s.name,
        quantity: roundKitchenQuantity(qty, unit, 'up'),
        unit,
        ...(listed ? { listed: { ...listed, quantity: roundDisplayQuantity(listed.quantity, listed.unit) } } : {}),
        firstDate: u.firstDate,
        mealIds: u.mealIds,
        displayName: '',
        quantityLabel: '',
      };
    }
    const prev = byKey.get(key);
    if (!prev || (prev.section === 'onList' && item.section === 'need')) byKey.set(key, item);
  }
  for (const it of byKey.values()) {
    const { section, ...clean } = it;
    (section === 'need' ? need : onList).push(clean);
  }
  const toTaste: BannerItem[] = [];
  const seen = new Set<string>();
  for (const m of meals) {
    for (const t of m.toTaste) {
      const key = t.key || canonicalIngredientKey(cleanName(t.name));
      if (numericKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      const u = usage.get(key)!;
      const anyRow = (pool.get(key) ?? [])[0];
      toTaste.push({
        key,
        name: t.name,
        quantity: null,
        unit: '',
        ...(t.amount_note ? { amount_note: t.amount_note } : {}),
        ...(anyRow ? { listed: { name: anyRow.name, quantity: anyRow.vague ? 0 : anyRow.total, unit: anyRow.vague ? '' : (anyRow.unit ?? '') } } : {}),
        firstDate: u.firstDate,
        mealIds: u.mealIds,
        displayName: '',
        quantityLabel: '',
      });
    }
  }
  need.sort(bannerCompare);
  onList.sort(bannerCompare);
  toTaste.sort(bannerCompare);
  for (const it of [...need, ...onList, ...toTaste]) {
    it.displayName = displayNameFor(it.name, it.key, lang);
    it.quantityLabel = quantityLabelFor(it.quantity, it.unit, it.amount_note, lang);
    const l = it.listed;
    if (l && l.quantity > 0) it.listedLabel = quantityLabelFor(l.quantity, l.unit, null, lang);
  }
  return { need, onList, toTaste, needCount: need.length, onListCount: onList.length, toTasteCount: toTaste.length };
}

/**
 * Heal legacy rows saved without a recipe_id (older planMeals runs): link them to the user's
 * recipe of the same (normalized) name, in memory and in the DB. Rows that match nothing stay
 * blank. Cheap no-op when every row is already linked.
 */
export async function backfillPlanRecipeIds(
  db: D1Database,
  userId: string,
  rows: MealPlanRow[],
): Promise<MealPlanRow[]> {
  const blank = rows.filter((r) => !r.recipe_id?.trim());
  if (blank.length === 0) return rows;
  const recipes = await listRecipes(db, userId);
  for (const row of blank) {
    const hit = matchPlanRecipe(recipes, { recipe_id: null, meal_name: row.meal_name });
    if (!hit) continue;
    row.recipe_id = hit.id;
    await db
      .prepare(
        `UPDATE meal_plans SET recipe_id = ? WHERE id = ? AND user_id = ? AND (recipe_id IS NULL OR recipe_id = '')`,
      )
      .bind(hit.id, row.id, userId)
      .run();
  }
  return rows;
}

export function toMealPlanDto(row: MealPlanRow): MealPlanDto {
  return {
    id: row.id,
    meal_type: row.meal_type,
    serving_date: row.serving_date,
    recipe_id: row.recipe_id ?? '',
    meal_name: row.meal_name,
    image: row.image,
    status: row.status,
    recipe_image_url: row.recipe_image_url ?? null,
  };
}

export async function listMealPlans(
  db: D1Database,
  userId: string,
  query?: string,
  /** Optional inclusive serving_date range, applied in SQL (uses idx_meal_plans_user_date). */
  range?: { from?: string; to?: string },
): Promise<MealPlanRow[]> {
  const where = ['mp.user_id = ?'];
  const binds: unknown[] = [userId];
  const q = query?.trim();
  if (q) {
    where.push('INSTR(LOWER(mp.meal_name), LOWER(?)) > 0');
    binds.push(q);
  }
  if (range?.from) {
    where.push('mp.serving_date >= ?');
    binds.push(range.from);
  }
  if (range?.to) {
    where.push('mp.serving_date <= ?');
    binds.push(range.to);
  }
  const result = await db
    .prepare(
      `SELECT mp.*, r.image_url AS recipe_image_url
       FROM meal_plans mp
       LEFT JOIN recipes r ON mp.recipe_id = r.id AND r.user_id = mp.user_id
       WHERE ${where.join(' AND ')}
       ORDER BY mp.serving_date ASC, mp.created_at ASC, mp.id ASC`,
    )
    .bind(...binds)
    .all<MealPlanRow>();
  return result.results ?? [];
}

export async function listPendingConfirmMealPlans(
  db: D1Database,
  userId: string,
): Promise<MealPlanRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM meal_plans
       WHERE user_id = ? AND status IN ('PLANNED', 'PENDING_CONFIRM')
       ORDER BY serving_date ASC, created_at ASC, id ASC`,
    )
    .bind(userId)
    .all<MealPlanRow>();
  return result.results ?? [];
}

export async function getMealPlan(
  db: D1Database,
  userId: string,
  id: string,
): Promise<MealPlanRow | null> {
  return db
    .prepare(
      `SELECT mp.*, r.image_url AS recipe_image_url
       FROM meal_plans mp
       LEFT JOIN recipes r ON mp.recipe_id = r.id AND r.user_id = mp.user_id
       WHERE mp.id = ? AND mp.user_id = ? LIMIT 1`,
    )
    .bind(id, userId)
    .first<MealPlanRow>();
}

/** A meal-plan write that would leave the row without a usable name. */
export class MealPlanValidationError extends Error {
  readonly code = 'validation_error';
  constructor(message: string) {
    super(message);
    this.name = 'MealPlanValidationError';
  }
}

export const MEAL_NAME_REQUIRED_MESSAGE =
  'meal_name is required (or pass the recipe_id of one of your recipes)';

/**
 * Never store a nameless meal plan: when the given name is empty/whitespace,
 * take the name of the user's own recipe (user-scoped lookup). Throws
 * MealPlanValidationError when no name can be resolved.
 */
export async function resolveMealPlanName(
  db: D1Database,
  userId: string,
  mealName: string | null | undefined,
  recipeId: string | null | undefined,
): Promise<string> {
  if (typeof mealName === 'string' && mealName.trim()) return mealName;
  const rid = typeof recipeId === 'string' ? recipeId.trim() : '';
  if (rid) {
    const recipe = await getRecipe(db, userId, rid);
    const fromRecipe = recipe?.meal_name?.trim();
    if (fromRecipe) return fromRecipe;
  }
  throw new EmptyMealNameError();
}

/** Kept for callers/tests that match on the specific empty-name failure. */
export class EmptyMealNameError extends MealPlanValidationError {
  constructor() {
    super(MEAL_NAME_REQUIRED_MESSAGE);
    this.name = 'EmptyMealNameError';
  }
}

export async function createMealPlan(
  db: D1Database,
  userId: string,
  input: MealPlanInput,
): Promise<MealPlanRow> {
  const mealName = await resolveMealPlanName(
    db,
    userId,
    input.meal_name,
    input.recipe_id,
  );
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  await db
    .prepare(
      `INSERT INTO meal_plans
        (id, user_id, meal_type, serving_date, recipe_id, meal_name, image, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.meal_type,
      input.serving_date,
      input.recipe_id ?? null,
      mealName,
      input.image ?? null,
      input.status ?? 'PLANNED',
      now,
      now,
    )
    .run();

  const row = await getMealPlan(db, userId, id);
  if (!row) throw new Error('Failed to load created meal plan');
  return row;
}

export async function updateMealPlan(
  db: D1Database,
  userId: string,
  id: string,
  patch: MealPlanPatch,
): Promise<MealPlanRow | null> {
  const existing = await getMealPlan(db, userId, id);
  if (!existing) return null;

  const mealType = patch.meal_type ?? existing.meal_type;
  const servingDate = patch.serving_date ?? existing.serving_date;
  const recipeId =
    patch.recipe_id !== undefined
      ? (patch.recipe_id ?? null)
      : existing.recipe_id;
  // An explicit (blank) meal_name is resolved from the recipe or rejected. A legacy row that is
  // already blank and not being renamed is healed from its recipe when possible, but never
  // blocks unrelated edits (cancel / confirm / move) on old data.
  let mealName: string;
  if (patch.meal_name !== undefined) {
    mealName = await resolveMealPlanName(db, userId, patch.meal_name, recipeId);
  } else if (existing.meal_name.trim()) {
    mealName = existing.meal_name;
  } else {
    mealName = await resolveMealPlanName(db, userId, '', recipeId).catch(
      () => existing.meal_name,
    );
  }
  const image = patch.image !== undefined ? patch.image : existing.image;
  const status = patch.status !== undefined ? patch.status : existing.status;
  const now = nowUnixSeconds();

  await db
    .prepare(
      `UPDATE meal_plans
       SET meal_type = ?, serving_date = ?, recipe_id = ?, meal_name = ?,
           image = ?, status = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
      mealType,
      servingDate,
      recipeId,
      mealName,
      image,
      status,
      now,
      id,
      userId,
    )
    .run();

  return getMealPlan(db, userId, id);
}

export async function deleteMealPlan(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare(`DELETE FROM meal_plans WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * In-memory twin of the old per-ingredient lookups: by ingredient_id, then exact
 * case-insensitive name, then loose name match ("Eggs" ~ "egg"). `rows` is created_at ordered.
 */
function findPantryInRows(
  rows: PantryItemRow[],
  ing: RecipeIngredientRow,
): PantryItemRow | null {
  if (ing.ingredient_id) {
    const byId = rows.find((r) => r.ingredient_id === ing.ingredient_id);
    if (byId) return byId;
  }
  const lower = ing.name.toLowerCase();
  const exact = rows.find((r) => r.name.toLowerCase() === lower);
  if (exact) return exact;
  const key = keyOfRow(ing);
  return rows.find((r) => key !== '' && keyOfRow(r) === key) ?? null;
}

export async function confirmMealPlan(
  db: D1Database,
  userId: string,
  id: string,
): Promise<ConfirmMealPlanResult | null> {
  const plan = await getMealPlan(db, userId, id);
  if (!plan) return null;

  if (plan.status === 'CONFIRMED') {
    return {
      mealPlan: toMealPlanDto(plan),
      shortages: [],
      deducted: [],
      alreadyConfirmed: true,
    };
  }

  const shortages: MealConfirmShortage[] = [];
  const deducted: MealConfirmDeducted[] = [];
  const now = nowUnixSeconds();
  const writes: D1PreparedStatement[] = [];

  const recipe = await resolvePlanRecipe(db, userId, plan);
  if (recipe) {
    const [ingredients, pantryRows] = await Promise.all([
      listRecipeIngredientRows(db, recipe.id),
      listPantryItems(db, userId),
    ]);
    // Working copy so two recipe lines hitting the same pantry row see each other's deduction.
    const pantryList = pantryRows.map((r) => ({ ...r }));

    for (const ing of ingredients) {
      const needed = quantityFromRow(ing.quantity);
      const unit = ing.unit ?? 'pcs';
      const pantry = findPantryInRows(pantryList, ing);

      if (!pantry) {
        shortages.push({
          ...(ing.ingredient_id ? { ingredient_id: ing.ingredient_id } : {}),
          name: ing.name,
          needed,
          available: 0,
          unit,
        });
        continue;
      }

      const available = quantityFromRow(pantry.quantity);
      let needInPantryUnit = needed;
      let convertible = true;
      if (!unitsMatch(unit, pantry.unit)) {
        const conv = convertQtyBetweenItems(needed, unit, pantry.unit, ing.name, pantry.name);
        if (conv == null) convertible = false;
        else needInPantryUnit = conv;
      } else {
        needInPantryUnit = convertQtyBetweenItems(needed, unit, pantry.unit, ing.name, pantry.name) ?? needed;
      }
      if (!convertible) {
        shortages.push({
          ...(ing.ingredient_id ? { ingredient_id: ing.ingredient_id } : {}),
          name: ing.name,
          needed,
          available: 0,
          unit,
          reason: 'unit_mismatch',
        });
        continue;
      }

      const deductQty = Math.min(available, needInPantryUnit);
      const newQty = available - deductQty;

      if (newQty <= 0) {
        writes.push(
          db
            .prepare(`DELETE FROM pantry_items WHERE id = ? AND user_id = ?`)
            .bind(pantry.id, userId),
        );
        pantryList.splice(pantryList.indexOf(pantry), 1);
      } else {
        writes.push(
          db
            .prepare(
              `UPDATE pantry_items SET quantity = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
            )
            .bind(String(newQty), now, pantry.id, userId),
        );
        pantry.quantity = String(newQty);
      }

      if (deductQty > 0) {
        deducted.push({
          ...(ing.ingredient_id ? { ingredient_id: ing.ingredient_id } : {}),
          name: ing.name,
          deducted: deductQty,
          previous_quantity: available,
          new_quantity: Math.max(0, newQty),
          unit: pantry.unit ?? unit,
        });
      }

      if (deductQty < needInPantryUnit) {
        shortages.push({
          ...(ing.ingredient_id ? { ingredient_id: ing.ingredient_id } : {}),
          name: ing.name,
          needed: needInPantryUnit,
          available,
          unit: pantry.unit ?? unit,
        });
      }
    }
  }

  // Pantry deductions + status flip commit together (or not at all).
  writes.push(
    db
      .prepare(`UPDATE meal_plans SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
      .bind('CONFIRMED', now, id, userId),
  );
  await db.batch(writes);

  return {
    mealPlan: toMealPlanDto({ ...plan, status: 'CONFIRMED', updated_at: now }),
    shortages,
    deducted,
    alreadyConfirmed: false,
  };
}

export async function skipMealPlan(
  db: D1Database,
  userId: string,
  id: string,
): Promise<{ mealPlan: MealPlanDto; alreadySkipped: boolean } | null> {
  const plan = await getMealPlan(db, userId, id);
  if (!plan) return null;

  if (plan.status === 'SKIPPED') {
    return { mealPlan: toMealPlanDto(plan), alreadySkipped: true };
  }

  const updated = await updateMealPlan(db, userId, id, { status: 'SKIPPED' });
  if (!updated) return null;

  return { mealPlan: toMealPlanDto(updated), alreadySkipped: false };
}

export function shortageDeficit(s: MealConfirmShortage): number {
  return roundQty(Math.max(0, s.needed - (s.available ?? 0)));
}

export type SlotRow = { id: string; serving_date: string; meal_type: string; meal_name: string; status: string; recipe_id?: string | null };

/** PLANNED rows in the (date, meal_type) slots a planMeals call touches (replace candidates). */
export async function plannedRowsInSlots(
  db: D1Database,
  userId: string,
  entries: unknown[],
): Promise<Map<string, SlotRow[]>> {
  const out = new Map<string, SlotRow[]>();
  const dates: string[] = [];
  const slots = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const date = String(obj.serving_date ?? '').trim();
    const type = String(obj.meal_type ?? '').trim();
    if (!date || !type) continue;
    slots.add(`${date}|${type}`);
    dates.push(date);
  }
  if (dates.length === 0) return out;
  dates.sort();
  const rows = await listMealPlans(db, userId, undefined, { from: dates[0], to: dates[dates.length - 1] });
  for (const row of rows) {
    const key = `${row.serving_date}|${row.meal_type}`;
    if (row.status !== 'PLANNED' || !slots.has(key)) continue;
    out.set(key, [...(out.get(key) ?? []), row as SlotRow]);
  }
  return out;
}
