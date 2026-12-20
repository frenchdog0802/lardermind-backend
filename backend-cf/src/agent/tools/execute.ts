import {
  deletePantryItem,
  findPantryByNameLoose,
  getPantryItem,
  mergeAddPantryItem,
  toPantryItemDto,
  updatePantryItem,
  type PantryItemRow,
} from '../../db/pantry';
import type { Env } from '../../env';
import { estimateAndStoreRecipeNutrition } from '../../db/recipe-nutrition';
import { autoAttachRecipePhoto } from '../../lib/recipe-photo';
import { parseServings, sanitizeNutrition, type Nutrition } from '../../lib/nutrition';
import {
  createRecipe,
  getRecipe,
  getRecipeDto,
  listRecipeIngredientRows,
  listRecipes,
  toRecipeDto,
  updateRecipe,
  type RecipeIngredientInput,
  type RecipeRow,
  servesFromLines,
} from '../../db/recipe';
import {
  computePantrySoftReserve,
  computeWeekAvailability,
  createMealPlan,
  deleteMealPlan,
  plannedRowsInSlots,
  type SlotRow,
  defaultSoftReserveRange,
  MEAL_NAME_REQUIRED_MESSAGE,
  MealPlanValidationError,
  listMealPlans,
  normalizeRecipeName,
  normalizeUnitKey,
  resolvePlanRecipe,
  toMealPlanDto,
  unitsMatch,
  addDaysYmd,
  type MealConfirmShortage,
  type PantrySoftReserveEntry,
} from '../../db/meal-plan';
import {
  getOrCreatePreferences,
  readAssumeBasicSeasonings,
  toPreferencesDto,
  upsertPreferences,
} from '../../db/preferences';
import {
  listShoppingListItems,
  mergeAddShoppingListItems,
  subtractIngredientsFromShoppingList,
  toShoppingListItemDto,
} from '../../db/shopping-list';
import { keyOfRow, normalizeIngredientLine } from '../../db/ingredient-identity';
import {
  addPlanShortagesToShoppingList,
  shoppingCountFields,
  shoppingHygiene,
  shoppingSnapshot,
  skippedSummary,
  SHOPPING_COUNT_NOTE,
  type ShoppingItem,
  type ShoppingHygiene,
} from '../../db/plan-shopping';

export { skippedSummary };
import {
  canonicalIngredientKey,
  canonicalUnit,
  unitKind,
  convertQty,
  normalizeToolQuantity,
  normalizeToolUnit,
  parseHouseholdSize,
  roundKitchenQuantity,
  roundDisplayQuantity,
  isTapWater,
  cookedToRawItem,
} from '../../db/units';
import {
  convertQuantity,
  findConversion,
  listConversionsForUser,
  type UnitConversionRow,
} from '../../db/unit-conversions';
import {
  mealPlanUpdatedCardData,
  mealSuggestionsCardData,
  recipeCreatedCardData,
  TOOL_CARD_TYPES,
  type DefineUnitAction,
} from './cards';
import { normalizeName } from './names';
import { PLAN_MEALS_MAX_ENTRIES } from './definitions';
import { foldPlanSlots, mainDishOfFoldedName } from './normalize-args';
import { dishKeySet, findSameDishRecipe } from '../../db/dish-keys';
import {
  classifyCookStatus,
  conditionalSeasonings,
  missingMains,
} from './seasonings';

const DEFINE_UNIT_ACTION_CAP = 5;

type StockLot = { unit: string; available: number; displayName: string };

function buildStockByName(
  soft: PantrySoftReserveEntry[],
): Map<string, StockLot[]> {
  const byName = new Map<string, StockLot[]>();
  for (const s of soft) {
    const key = normalizeName(s.name);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    list.push({
      unit: s.unit,
      available: s.available,
      displayName: s.name,
    });
    byName.set(key, list);
  }
  return byName;
}

function actionKey(a: DefineUnitAction): string {
  return `${normalizeName(a.item)}|${normalizeUnitKey(a.from_unit)}|${normalizeUnitKey(a.to_unit)}`;
}

/** Compare one recipe ingredient against pantry lots (unit-aware). */
export function matchIngredientAgainstStock(opts: {
  ingredientName: string;
  needed: number;
  needUnit: string;
  lots: StockLot[];
  conversions: UnitConversionRow[];
}): {
  matched: boolean;
  partial: boolean;
  unitMismatch: DefineUnitAction | null;
} {
  const { ingredientName, needed, needUnit, lots, conversions } = opts;
  if (lots.length === 0) {
    return { matched: false, partial: false, unitMismatch: null };
  }

  let haveInNeedUnit = 0;
  let mismatchFrom: string | null = null;
  let displayName = ingredientName;

  for (const lot of lots) {
    if (lot.available <= 0) continue;
    displayName = lot.displayName || displayName;
    if (unitsMatch(lot.unit, needUnit)) {
      haveInNeedUnit += lot.available;
      continue;
    }
    const conv = findConversion(
      conversions,
      ingredientName,
      lot.unit,
      needUnit,
    );
    if (conv) {
      const converted = convertQuantity(
        lot.available,
        lot.unit,
        needUnit,
        conv,
      );
      if (converted != null) haveInNeedUnit += converted;
    } else if (!mismatchFrom) {
      mismatchFrom = lot.unit;
    }
  }

  if (haveInNeedUnit >= needed && needed >= 0) {
    return { matched: true, partial: false, unitMismatch: null };
  }
  if (mismatchFrom) {
    return {
      matched: false,
      partial: haveInNeedUnit > 0,
      unitMismatch: {
        action_required: 'define_unit',
        item: displayName,
        from_unit: mismatchFrom,
        to_unit: needUnit.trim() || 'pcs',
      },
    };
  }
  if (haveInNeedUnit > 0 && haveInNeedUnit < needed) {
    return { matched: true, partial: true, unitMismatch: null };
  }
  return { matched: false, partial: false, unitMismatch: null };
}

const PLAN_MEALS_MAX = PLAN_MEALS_MAX_ENTRIES;
/** Serving size stated on planned recipes when preferences do not say. */
const DEFAULT_SERVINGS = 2;

function shortagesToShoppingDetailed(
  shortages: MealConfirmShortage[],
  hints?: Map<string, string>,
): ShoppingHygiene {
  const wanted: ShoppingItem[] = [];
  for (const s of shortages) {
    const name = s.name?.trim();
    if (!name) continue;
    const qty = Number.isFinite(s.needed) ? Math.max(0, s.needed) : 0;
    if (qty <= 0) continue;
    const norm = normalizeToolQuantity(name, qty, s.unit);
    const canonical = hints?.get(name.toLowerCase());
    wanted.push({
      name,
      quantity: norm.quantity,
      unit: norm.unit,
      ...(canonical ? { canonical_en: canonical } : {}),
    });
  }
  const h = shoppingHygiene(wanted);
  h.items = h.items.map((i) => (i.amount_note ? i : { ...i, quantity: roundKitchenQuantity(i.quantity, i.unit, 'up') }));
  return h;
}

/** Map availability shortages to shopping-list item inputs (no tap water; cooked rice as raw rice). */
export function shortagesToShoppingItems(
  shortages: MealConfirmShortage[],
): Array<{ name: string; quantity: number; unit: string }> {
  return shortagesToShoppingDetailed(shortages).items;
}

async function executeAddMealPlanShortages(
  db: D1Database,
  userId: string,
  args: Record<string, unknown>,
  hints?: Map<string, string>,
): Promise<ToolExecResult> {
  const from = asString(args.from).trim();
  const to = asString(args.to).trim();
  if (!from || !to || from > to) {
    return {
      content: JSON.stringify({
        error: 'from and to are required and from must be <= to',
      }),
    };
  }
  const { created, skipped, mergedCount, hygiene, vagueReplaced, counts } = await addPlanShortagesToShoppingList(
    db,
    userId,
    from,
    to,
    hints,
  );
  const cardType = TOOL_CARD_TYPES.addMealPlanShortagesToShoppingList!;
  const totalCount = counts.totalCount;
  return {
    content: JSON.stringify({
      items: created,
      ...counts,
      countNote: SHOPPING_COUNT_NOTE,
      skipped,
      summary: skippedSummary(created.length, skipped),
      ...(hygiene.converted.length ? { converted: hygiene.converted } : {}),
      ...(vagueReplaced.length
        ? {
            vagueReplaced,
            vagueReplacedNote: `${vagueReplaced.length} vague list line(s) were replaced by real quantities (${vagueReplaced.map((v) => `${v.name} ${v.note} → ${v.quantity} ${v.unit}`.trim()).join('; ')}). Say so in one short line using exactly these values.`,
          }
        : {}),
      note: 'Only missing quantities (needed minus on hand) were added.',
    }),
    cardType,
    cardData: { items: created, itemsAdded: created.length, newRows: counts.newRows, mergedCount, previousCount: counts.previousCount, totalCount },
  };
}

/** Per-turn context of the chat (reply language), passed by the agent loop. */
/** `env` lets recipe tools run the best-effort nutrition estimate; without it that step is skipped. */
export type ToolExecContext = {
  language?: string;
  env?: Env;
  /** Optional Workers `ctx.waitUntil` for best-effort background work (recipe photos). */
  waitUntil?: (promise: Promise<unknown>) => void;
};

/** planMeals: at most this many just-saved recipes get a post-save estimate per call (latency/cost cap). */
const PLAN_NUTRITION_MAX_ESTIMATES = 6;
const PLAN_NUTRITION_CONCURRENCY = 3;

/** Optional `servings` / `nutrition_per_serving` tool args (invalid values are dropped, not errors). */
function nutritionArgs(args: Record<string, unknown>): {
  servings?: number;
  nutrition?: Nutrition;
} {
  const out: { servings?: number; nutrition?: Nutrition } = {};
  const servings = parseServings(args.servings);
  if (servings !== null) out.servings = servings;
  const nutrition = sanitizeNutrition(args.nutrition_per_serving);
  if (nutrition) out.nutrition = nutrition;
  return out;
}

/** Best-effort LLM estimate for a saved recipe; returns the refreshed recipe or the original. */
async function withEstimatedNutrition(
  ctx: ToolExecContext | undefined,
  userId: string,
  recipe: ReturnType<typeof toRecipeDto>,
): Promise<ReturnType<typeof toRecipeDto>> {
  if (!ctx?.env || recipe.nutrition || recipe.ingredients.length === 0) return recipe;
  try {
    const out = await estimateAndStoreRecipeNutrition(ctx.env, userId, recipe.id);
    return out.status === 'ok' ? out.recipe : recipe;
  } catch {
    return recipe;
  }
}

export type ToolExecResult = {
  content: string;
  cardType?: string;
  cardData?: Record<string, unknown>;
};

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

type ListItem = { name: string; quantity: number; unit: string; canonical_en?: string; amount_note?: string };

/**
 * `forShopping`: vague items stay number-less (quantity 0, unit '', amount_note, clean name).
 * Pantry lines keep the 1 pcs convention (the pantry has no place for a note).
 */
function itemListFromArgs(args: Record<string, unknown>, forShopping = false): ListItem[] {
  const raw = Array.isArray(args.items) ? args.items : [];
  const out: ListItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    let name = asString(obj.name).trim();
    if (!name) continue;
    const canonical = asString(obj.canonical_en).trim();
    const hint = canonical ? { canonical_en: canonical } : {};
    // "pepper, a pinch" on a shopping/pantry line: one unit to buy, never an invented amount.
    const line = normalizeIngredientLine(
      { name, quantity: obj.quantity as number, unit: asString(obj.unit), amount_note: asString(obj.amount_note) },
      { zeroIsVague: forShopping },
    );
    if (line.amount_note) {
      // Shopping keeps the vague line number-less; the pantry has no note column, so it gets a
      // clean name with the 1 pcs convention.
      out.push(
        forShopping
          ? { name: line.name, quantity: 0, unit: '', amount_note: line.amount_note, ...hint }
          : { name: line.name, quantity: 1, unit: 'pcs', ...hint },
      );
      continue;
    }
    const quantity = asNumber(obj.quantity, 1);
    out.push({
      name,
      ...normalizeToolQuantity(name, quantity, asString(obj.unit)),
      ...hint,
    });
  }
  return out;
}

function quantityFromRow(raw: string | null): number {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

async function resolvePantryRow(
  db: D1Database,
  userId: string,
  obj: Record<string, unknown>,
): Promise<PantryItemRow | null> {
  const id = asString(obj.pantry_item_id).trim();
  if (id) {
    return getPantryItem(db, userId, id);
  }
  const name = asString(obj.name).trim();
  if (!name) return null;
  return findPantryByNameLoose(db, userId, name);
}

async function executeUpdatePantryItems(
  db: D1Database,
  userId: string,
  args: Record<string, unknown>,
): Promise<ToolExecResult> {
  const raw = Array.isArray(args.items) ? args.items : [];
  const results: Array<Record<string, unknown>> = [];
  const errors: Array<{ name?: string; pantry_item_id?: string; error: string }> =
    [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      errors.push({ error: 'Invalid item' });
      continue;
    }
    const obj = item as Record<string, unknown>;
    const labelName = asString(obj.name).trim() || undefined;
    const labelId = asString(obj.pantry_item_id).trim() || undefined;
    const row = await resolvePantryRow(db, userId, obj);
    if (!row) {
      errors.push({
        ...(labelName ? { name: labelName } : {}),
        ...(labelId ? { pantry_item_id: labelId } : {}),
        error: 'Pantry item not found',
      });
      continue;
    }

    const hasDelta = obj.delta !== undefined && obj.delta !== null;
    const hasQuantity = obj.quantity !== undefined && obj.quantity !== null;
    const modeExplicit = asString(obj.mode).trim();
    const mode: 'set' | 'delta' =
      modeExplicit === 'delta' || modeExplicit === 'set'
        ? modeExplicit
        : hasDelta
          ? 'delta'
          : 'set';

    if (mode === 'delta' && !hasDelta) {
      errors.push({
        name: row.name,
        pantry_item_id: row.id,
        error: 'delta is required when mode is delta',
      });
      continue;
    }
    if (mode === 'set' && !hasQuantity) {
      errors.push({
        name: row.name,
        pantry_item_id: row.id,
        error: 'quantity is required when mode is set',
      });
      continue;
    }

    const current = quantityFromRow(row.quantity);
    let newQty =
      mode === 'delta' ? current + asNumber(obj.delta, 0) : asNumber(obj.quantity, 0);

    if (newQty <= 0) {
      const deleted = await deletePantryItem(db, userId, row.id);
      results.push({
        id: row.id,
        name: row.name,
        deleted: deleted,
        previous_quantity: current,
        quantity: 0,
      });
      continue;
    }

    const rawUnit = asString(obj.unit).trim();
    // Server-side guard: dry goods are never stored in ml / tsp / tbsp.
    let unit: string;
    if (rawUnit) {
      const norm = normalizeToolQuantity(row.name, newQty, rawUnit);
      unit = norm.unit;
      newQty = norm.quantity;
    } else {
      unit = row.unit?.trim() || normalizeToolUnit(row.name, '', newQty);
    }
    const unitChanged =
      unit.toLowerCase() !== (row.unit?.trim() || '').toLowerCase();
    const updated = await updatePantryItem(db, userId, row.id, {
      quantity: newQty,
      unit,
    });
    if (!updated) {
      errors.push({
        name: row.name,
        pantry_item_id: row.id,
        error: 'Failed to update pantry item',
      });
      continue;
    }
    results.push({
      ...toPantryItemDto(updated),
      previous_quantity: current,
      ...(row.unit ? { previous_unit: row.unit } : {}),
      unit_changed: unitChanged,
      updated: true,
    });
  }

  const cardType = TOOL_CARD_TYPES.updatePantryItems!;
  return {
    content: JSON.stringify({ items: results, errors }),
    cardType,
    cardData: {
      items: results,
      itemsUpdated: results.length,
      errors,
    },
  };
}

async function executeRemovePantryItems(
  db: D1Database,
  userId: string,
  args: Record<string, unknown>,
): Promise<ToolExecResult> {
  const raw = Array.isArray(args.items) ? args.items : [];
  const results: Array<Record<string, unknown>> = [];
  const errors: Array<{ name?: string; pantry_item_id?: string; error: string }> =
    [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      errors.push({ error: 'Invalid item' });
      continue;
    }
    const obj = item as Record<string, unknown>;
    const labelName = asString(obj.name).trim() || undefined;
    const labelId = asString(obj.pantry_item_id).trim() || undefined;
    const row = await resolvePantryRow(db, userId, obj);
    if (!row) {
      errors.push({
        ...(labelName ? { name: labelName } : {}),
        ...(labelId ? { pantry_item_id: labelId } : {}),
        error: 'Pantry item not found',
      });
      continue;
    }
    const deleted = await deletePantryItem(db, userId, row.id);
    results.push({
      id: row.id,
      name: row.name,
      deleted,
      previous_quantity: quantityFromRow(row.quantity),
      unit: row.unit ?? 'pcs',
    });
  }

  const cardType = TOOL_CARD_TYPES.removePantryItems!;
  return {
    content: JSON.stringify({ items: results, errors }),
    cardType,
    cardData: {
      items: results,
      itemsRemoved: results.length,
      errors,
    },
  };
}

/** Recipe ingredient units are mapped onto the app unit list; a missing unit gets a sensible default. */
export function ingredientInputsFromArgs(
  args: Record<string, unknown>,
): RecipeIngredientInput[] {
  const raw = Array.isArray(args.ingredients) ? args.ingredients : [];
  const out: RecipeIngredientInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = asString(obj.name).trim();
    if (!name) continue;
    // Vague amounts ("少許", "to taste") are saved as such: no number, no unit conversion.
    const line = normalizeIngredientLine({
      name,
      quantity: obj.quantity as number,
      unit: asString(obj.unit),
      amount_note: asString(obj.amount_note),
    });
    if (line.amount_note) {
      out.push({
        name: line.name,
        quantity: 0,
        unit: '',
        amount_note: line.amount_note,
        ...(typeof obj.ingredient_id === 'string' ? { ingredient_id: obj.ingredient_id } : {}),
      });
      continue;
    }
    const quantity = asNumber(obj.quantity, 0);
    const unitRaw = typeof obj.unit === 'string' ? obj.unit.trim() : '';
    const norm = normalizeToolQuantity(name, quantity, unitRaw, 'recipe');
    out.push({
      name,
      quantity: roundKitchenQuantity(norm.quantity, norm.unit, 'nearest'),
      unit: norm.unit,
      ...(typeof obj.ingredient_id === 'string'
        ? { ingredient_id: obj.ingredient_id }
        : {}),
    });
  }
  return out;
}

const MEAT_EN_RE =
  /\b(beef|pork|chicken|lamb|mutton|bacon|ham|fish|shrimp|prawns?|steak|sausages?|turkey|duck)\b/i;
const MEAT_ZH_RE = /牛|豬|猪|雞|鸡|羊|魚|鱼|蝦|虾|肉|排骨/;
/** Non-meat words containing 肉 (cinnamon, nutmeg). */
const NON_MEAT_ZH_RE = /肉桂|肉豆蔻|肉豆寇/g;

function isMeatName(n: string): boolean {
  return MEAT_EN_RE.test(n) || MEAT_ZH_RE.test(n.replace(NON_MEAT_ZH_RE, ''));
}

/** True when no ingredient hits an allergy/dislike term (or meat, if meat-free diet). */
function fitsPreferences(
  names: string[],
  avoidTerms: string[],
  meatFree: boolean,
): boolean {
  return names.every((name) => {
    const n = normalizeName(name);
    if (avoidTerms.some((t) => n.includes(t))) return false;
    return !(meatFree && isMeatName(n));
  });
}

async function suggestMealsFromPantry(
  db: D1Database,
  userId: string,
): Promise<ToolExecResult> {
  const prefs = await getOrCreatePreferences(db, userId);
  const assumeBasicSeasonings = readAssumeBasicSeasonings(prefs);

  const today = new Date().toISOString().slice(0, 10);
  const range = defaultSoftReserveRange(today);
  const [soft, conversions] = await Promise.all([
    computePantrySoftReserve(db, userId, range.from, range.to),
    listConversionsForUser(db, userId),
  ]);
  /** Prefer available stock (after soft reserve), keyed by name with units. */
  const stockByName = buildStockByName(soft);
  const pantryHasStock = soft.some((p) => p.available > 0);
  const defineUnitActions = new Map<string, DefineUnitAction>();

  const recipes = await listRecipes(db, userId);
  const prefsDto = toPreferencesDto(prefs);
  const avoidTerms = [...prefsDto.allergies, ...prefsDto.dislikes]
    .map((t) => normalizeName(String(t)))
    .filter(Boolean);
  const dietText = prefsDto.dietaryRestrictions
    .join(' ')
    .toLowerCase();
  const meatFree = /vegetarian|vegan|素/.test(dietText);
  /** Saved recipes with no pantry overlap, offered only if nothing else matches. */
  const general: Array<{
    recipe: ReturnType<typeof toRecipeDto>;
    missing: string[];
  }> = [];
  const scored: Array<{
    recipe: ReturnType<typeof toRecipeDto>;
    score: number;
    matchScore: number | null;
    matched: string[];
    missing: string[];
    missingMains: string[];
    conditionalSeasonings: string[];
    cookStatus: ReturnType<typeof classifyCookStatus>;
    cookable: boolean;
  }> = [];

  for (const row of recipes) {
    const ingredients = await listRecipeIngredientRows(db, row.id);
    const matched: string[] = [];
    const missing: string[] = [];
    for (const ing of ingredients) {
      const n = normalizeName(ing.name);
      if (!n) continue;
      const need = Number(ing.quantity);
      const needed = Number.isFinite(need) ? need : 0;
      const result = matchIngredientAgainstStock({
        ingredientName: ing.name,
        needed,
        needUnit: ing.unit ?? 'pcs',
        lots: stockByName.get(n) ?? [],
        conversions,
      });
      if (result.unitMismatch && defineUnitActions.size < DEFINE_UNIT_ACTION_CAP) {
        defineUnitActions.set(
          actionKey(result.unitMismatch),
          result.unitMismatch,
        );
      }
      if (result.matched && !result.partial && !result.unitMismatch) {
        matched.push(ing.name);
      } else if (result.matched && result.partial) {
        matched.push(ing.name);
        missing.push(ing.name);
      } else {
        // Pantry name overlap (incl. unit mismatch) still counts as matched for ranking
        if ((stockByName.get(n) ?? []).some((l) => l.available > 0)) {
          matched.push(ing.name);
        }
        missing.push(ing.name);
      }
    }
    if (matched.length === 0 && missing.length === ingredients.length) {
      // no pantry overlap at all — skip unless recipe has no ingredients
      if (ingredients.length > 0) {
        if (fitsPreferences(ingredients.map((i) => i.name), avoidTerms, meatFree)) {
          general.push({ recipe: toRecipeDto(row, ingredients), missing });
        }
        continue;
      }
    }
    const cookStatus =
      ingredients.length === 0
        ? 'uncookable'
        : classifyCookStatus(missing, assumeBasicSeasonings);
    const cookable = cookStatus === 'cookable';
    const conditional =
      cookStatus === 'conditionally_cookable'
        ? conditionalSeasonings(missing)
        : [];
    const mains = missingMains(missing);
    // Prefer cookable; then conditional; score = matched count + boosts
    const score =
      matched.length +
      (cookable ? 100 : 0) +
      (cookStatus === 'conditionally_cookable' ? 50 : 0);
    // null (UI hides it) when nothing can be scored: empty pantry or a recipe without ingredients.
    const matchScore =
      ingredients.length === 0 || !pantryHasStock
        ? null
        : Math.round((matched.length / ingredients.length) * 100);
    if (matched.length === 0 && !cookable) {
      if (
        ingredients.length > 0 &&
        fitsPreferences(ingredients.map((i) => i.name), avoidTerms, meatFree)
      ) {
        general.push({ recipe: toRecipeDto(row, ingredients), missing });
      }
      continue;
    }
    scored.push({
      recipe: toRecipeDto(row, ingredients),
      score,
      matchScore,
      matched,
      missing,
      missingMains: mains,
      conditionalSeasonings: conditional,
      cookStatus,
      cookable,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const pantrySuggestions = scored.slice(0, 8).map((s) => ({
    id: s.recipe.id,
    meal_name: s.recipe.meal_name,
    score: s.score,
    matchScore: s.matchScore,
    // Saved recipe data verbatim from the DB: show these ingredients/steps exactly.
    ingredients: s.recipe.ingredients,
    instructions: s.recipe.instructions,
    matchedIngredients: s.matched,
    missingIngredients: s.missing,
    missingMains: s.missingMains,
    ...(s.conditionalSeasonings.length > 0
      ? { conditionalSeasonings: s.conditionalSeasonings }
      : {}),
    cookStatus: s.cookStatus,
    cookable: s.cookable,
    image: s.recipe.image,
  }));
  // Fallback only when pantry-first ranking found nothing (empty / no overlap).
  const useGeneral = pantrySuggestions.length === 0 && general.length > 0;
  const suggestions = useGeneral
    ? general.slice(0, 8).map((g) => ({
        id: g.recipe.id,
        meal_name: g.recipe.meal_name,
        score: 0,
        matchScore: null as number | null,
        ingredients: g.recipe.ingredients,
        instructions: g.recipe.instructions,
        matchedIngredients: [] as string[],
        missingIngredients: g.missing,
        missingMains: missingMains(g.missing),
        cookStatus: 'uncookable' as const,
        cookable: false,
        generalSuggestion: true,
        image: g.recipe.image,
      }))
    : pantrySuggestions;
  const hint =
    pantrySuggestions.length === 0 && general.length === 0
      ? 'No saved recipes fit. Propose dishes yourself (honoring preferences) and add their ingredients with addItemsToShoppingList.'
      : useGeneral
        ? 'No pantry match: these are general suggestions from saved recipes; every ingredient is missing, so build the shopping list from missingIngredients.'
        : undefined;

  const actions = [...defineUnitActions.values()].slice(
    0,
    DEFINE_UNIT_ACTION_CAP,
  );
  const cardType = TOOL_CARD_TYPES.suggestMealsFromPantry!;
  return {
    content: JSON.stringify({
      suggestions,
      pantryItemCount: soft.length,
      softReserveWindow: range,
      cookableCount: suggestions.filter((s) => s.cookable).length,
      conditionallyCookableCount: suggestions.filter(
        (s) => s.cookStatus === 'conditionally_cookable',
      ).length,
      assumeBasicSeasonings,
      ...(useGeneral ? { generalSuggestions: true } : {}),
      ...(hint ? { hint } : {}),
      ...(actions.length > 0 ? { actions } : {}),
    }),
    cardType,
    cardData: mealSuggestionsCardData(suggestions, actions),
  };
}

/** { [YYYY-MM-DD]: { [meal_type]: dish names } } */
export type SlotLedger = Record<string, Record<string, string[]>>;

function addToLedger(
  ledger: SlotLedger,
  date: string,
  mealType: string,
  name: string,
): void {
  const day = (ledger[date] ??= {});
  (day[mealType] ??= []).push(name);
}

/**
 * Names already on the calendar (active plans) in the date + meal_type slots
 * this planMeals call touches, read BEFORE writing, so duplicates can be
 * reported honestly.
 */
async function existingNamesInSlots(
  db: D1Database,
  userId: string,
  entries: unknown[],
): Promise<SlotLedger> {
  const slots = new Set<string>();
  const dates: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const date = asString(obj.serving_date).trim();
    const type = asString(obj.meal_type).trim();
    if (!date || !type) continue;
    slots.add(`${date}|${type}`);
    dates.push(date);
  }
  const ledger: SlotLedger = {};
  if (dates.length === 0) return ledger;
  dates.sort();
  const rows = await listMealPlans(db, userId, undefined, {
    from: dates[0],
    to: dates[dates.length - 1],
  });
  for (const row of rows) {
    if (row.status === 'SKIPPED') continue;
    if (!slots.has(`${row.serving_date}|${row.meal_type}`)) continue;
    addToLedger(ledger, row.serving_date, row.meal_type, row.meal_name);
  }
  return ledger;
}

/**
 * A recipe edit keeps the unit the recipe was saved with: the model re-sending "1 tbsp oil" as
 * "15 ml" (volume <-> volume only) is converted back, so tbsp stays tbsp everywhere.
 */
export function keepSavedVolumeUnits(
  next: RecipeIngredientInput[],
  saved: Array<{ name: string; unit: string | null }>,
): RecipeIngredientInput[] {
  return next.map((ing) => {
    if (!ing.unit || ing.amount_note || unitKind(ing.unit) !== 'volume') return ing;
    const key = canonicalIngredientKey(ing.name);
    const old = saved.find((r) => canonicalIngredientKey(r.name) === key);
    const oldUnit = canonicalUnit(old?.unit);
    if (!oldUnit || unitKind(oldUnit) !== 'volume' || oldUnit === canonicalUnit(ing.unit)) return ing;
    const back = convertQty(ing.quantity, ing.unit, oldUnit, ing.name);
    if (back == null) return ing;
    return { ...ing, quantity: roundKitchenQuantity(back, oldUnit, 'nearest'), unit: oldUnit };
  });
}

const CJK_NAME_RE = /[㐀-䶿一-鿿豈-﫿]/;

async function executePlanMeals(
  db: D1Database,
  userId: string,
  args: Record<string, unknown>,
  ctx?: ToolExecContext,
): Promise<ToolExecResult> {
  const rawIn = Array.isArray(args.meals) ? args.meals : [];
  // Normally folded before the approval card; fold again for direct callers (idempotent).
  const folded = foldPlanSlots(rawIn);
  const raw = folded.entries;
  const mergedNotes = [
    ...(Array.isArray(args.merged_into_main) ? (args.merged_into_main as unknown[]) : []),
    ...folded.merged,
  ];
  const truncated = raw.length > PLAN_MEALS_MAX;
  const slice = raw.slice(0, PLAN_MEALS_MAX);
  const created: ReturnType<typeof toMealPlanDto>[] = [];
  const errors: Array<{ index: number; error: string }> = [];
  const recipesCache: { rows?: RecipeRow[] } = {};
  const linkedIds = new Set<string>();
  const createdRecipeIds = new Set<string>();
  // Default REPLACE: existing PLANNED rows in the same date + meal_type are removed when the
  // slot is first written (soft reserves are derived from active rows, so deleting releases
  // them). CONFIRMED / SKIPPED / other statuses are never touched. 'add' keeps everything.
  const mode: 'replace' | 'add' = args.mode === 'add' ? 'add' : 'replace';
  const existingInSlot = await existingNamesInSlots(db, userId, slice);
  const replaceRows = mode === 'replace' ? await plannedRowsInSlots(db, userId, slice) : new Map<string, SlotRow[]>();
  const clearedSlots = new Set<string>();
  // Same dish twice in one plan range: skipped unless the user asked for repeats.
  const allowRepeat = args.allow_repeat === true;
  const skippedDuplicates: Array<{ serving_date: string; meal_type: string; meal_name: string; duplicate_of: string }> = [];
  const seenDishes: Array<{ keys: Set<string>; name: string }> = [];
  if (!allowRepeat && slice.length > 0) {
    const dates = slice
      .map((e) => (e && typeof e === 'object' ? asString((e as Record<string, unknown>).serving_date).trim() : ''))
      .filter(Boolean)
      .sort();
    if (dates.length > 0) {
      // Dedupe span = min(new dates, replaced dates) .. max(...). A REPLAN (some slot overlaps
      // existing planned meals) whose dates shift by a day (EN plan, then a ZH plan "starting
      // today") must also see the rest of the old plan that stays on the calendar just outside
      // the new slots, so it is widened by 6 days. A plain add never widens.
      const replacedDates = [...replaceRows.values()].flat().map((r) => r.serving_date);
      const all = [...dates, ...replacedDates].sort();
      const pad = replacedDates.length > 0 ? 6 : 0;
      const span = await listMealPlans(db, userId, undefined, {
        from: addDaysYmd(all[0]!, -pad),
        to: addDaysYmd(all[all.length - 1]!, pad),
      });
      for (const row of span) {
        if (row.status !== 'PLANNED' && row.status !== 'PENDING_CONFIRM') continue;
        if (replaceRows.has(`${row.serving_date}|${row.meal_type}`)) continue; // being replaced
        const keys = dishKeySet(row.meal_name);
        if (keys.size > 0) seenDishes.push({ keys, name: row.meal_name });
      }
    }
  }
  // canonical_en the model gave per ingredient name, reused for the merged shopping step.
  const canonicalHints = new Map<string, string>();
  for (const e of slice) {
    const ings = e && typeof e === 'object' ? (e as Record<string, unknown>).ingredients : null;
    if (!Array.isArray(ings)) continue;
    for (const ing of ings) {
      const o = ing && typeof ing === 'object' ? (ing as Record<string, unknown>) : {};
      const nm = asString(o.name).trim();
      const ce = asString(o.canonical_en).trim();
      if (nm && ce) canonicalHints.set(nm.toLowerCase(), ce);
    }
  }
  const replaced: Array<{ serving_date: string; meal_type: string; meal_name: string }> = [];
  const replacedIngredients: Array<{ name: string; quantity: number; unit: string | null; canonical_key?: string | null }> = [];
  const alreadyPlanned: Array<{ serving_date: string; meal_type: string; meal_name: string }> = [];
  const normName = normalizeRecipeName;
  let servings: number | null = null;
  const needsNutrition: string[] = [];
  // Serving size is stored on the recipe (and reported in the result).
  const resolveServings = async (): Promise<number> => {
    if (servings == null) {
      try {
        const prefs = await getOrCreatePreferences(db, userId);
        servings = parseHouseholdSize(prefs.household_notes) ?? DEFAULT_SERVINGS;
      } catch {
        servings = DEFAULT_SERVINGS;
      }
    }
    return servings;
  };

  for (let i = 0; i < slice.length; i++) {
    const item = slice[i];
    if (!item || typeof item !== 'object') {
      errors.push({ index: i, error: 'Invalid meal entry' });
      continue;
    }
    const obj = item as Record<string, unknown>;
    const mealType = asString(obj.meal_type).trim();
    const servingDate = asString(obj.serving_date).trim();
    if (!mealType || !servingDate) {
      errors.push({
        index: i,
        error: 'meal_type and serving_date are required',
      });
      continue;
    }
    let mealName = asString(obj.meal_name).trim();
    let recipeId = asString(obj.recipe_id).trim() || undefined;
    if (recipeId) {
      const byId = await getRecipe(db, userId, recipeId);
      if (byId) {
        if (!mealName) mealName = byId.meal_name;
      } else {
        // Hallucinated / stale id: fall back to a name match below.
        recipeId = undefined;
      }
    }
    if (!mealName) {
      errors.push({ index: i, error: 'meal_name is required' });
      continue;
    }
    // Identical (date, meal_type, name) already on the calendar: skip, never duplicate.
    const existingNames = existingInSlot[servingDate]?.[mealType] ?? [];
    if (mode === 'add' && existingNames.some((n) => normName(n) === normName(mealName))) {
      alreadyPlanned.push({ serving_date: servingDate, meal_type: mealType, meal_name: mealName });
      continue;
    }
    if (!allowRepeat) {
      const keys = dishKeySet(mealName);
      if (keys.size > 0) {
        const dup = seenDishes.find((d) => d.keys.size === keys.size && [...keys].every((k) => d.keys.has(k)));
        if (dup) {
          skippedDuplicates.push({ serving_date: servingDate, meal_type: mealType, meal_name: mealName, duplicate_of: dup.name });
          continue;
        }
      }
    }
    if (!recipeId) {
      // Link by name so the calendar can check the pantry for this meal.
      const linked = await resolvePlanRecipe(
        db,
        userId,
        { recipe_id: null, meal_name: mealName },
        recipesCache,
      );
      if (linked) recipeId = linked.id;
      // Folded name ('番茄炒蛋配白飯') with no recipe of its own: link the user's existing
      // recipe for the main dish ('番茄炒蛋'). That recipe is not modified; the calendar keeps
      // the folded name.
      if (!recipeId) {
        const mainName = asString(obj.main_meal_name).trim() || mainDishOfFoldedName(mealName);
        if (mainName && normName(mainName) !== normName(mealName)) {
          const mainLinked = await resolvePlanRecipe(
            db,
            userId,
            { recipe_id: null, meal_name: mainName },
            recipesCache,
          );
          if (mainLinked) recipeId = mainLinked.id;
        }
      }
      // Same dish in another language / wording ('番茄炒蛋配白飯' == 'Tomato Egg Stir-Fry with
      // Rice'): link the saved recipe instead of creating a duplicate. Never modified.
      if (!recipeId) {
        const sameDish = findSameDishRecipe(recipesCache.rows ?? [], mealName);
        if (sameDish) recipeId = sameDish.id;
      }
    }
    if (!recipeId && ctx?.language === 'en' && CJK_NAME_RE.test(mealName)) {
      errors.push({
        index: i,
        error: `NEW dish names must be in English in an English conversation ("${mealName}" has Chinese characters). Call planMeals again with an English meal_name (saved recipes may keep their own names).`,
      });
      continue;
    }
    if (recipeId) {
      if (!createdRecipeIds.has(recipeId)) linkedIds.add(recipeId);
    } else {
      // Planning auto-saves the dish as a recipe (Uncategorized) so it is linked on the calendar.
      try {
        const steps = obj.steps ?? obj.instructions;
        const stepList = Array.isArray(steps)
          ? steps.map((x) => String(x))
          : asString(steps).trim()
            ? [asString(steps)]
            : [];
        // Never store "Serves N." as a step (createRecipe also strips it); the plan's
        // quantities are for `servings` people, reported in the result.
        const planServings = await resolveServings();
        const recipe = await createRecipe(db, userId, {
          meal_name: mealName,
          instructions: stepList,
          ingredients: ingredientInputsFromArgs(obj),
          servings: nutritionArgs(obj).servings ?? planServings,
        });
        recipeId = recipe.id;
        createdRecipeIds.add(recipe.id);
        if (recipe.ingredients.length > 0) needsNutrition.push(recipe.id);
        recipesCache.rows?.push({
          id: recipe.id,
          user_id: userId,
          folder_id: recipe.folder_id,
          meal_name: recipe.meal_name,
          instructions: '',
          image_url: null,
          image_public_id: null,
          created_at: null,
          updated_at: null,
        });
      } catch {
        // Recipe is best-effort; the meal itself is still scheduled below.
      }
    }
    try {
      const slotKey = `${servingDate}|${mealType}`;
      if (mode === 'replace' && !clearedSlots.has(slotKey)) {
        clearedSlots.add(slotKey);
        for (const old of replaceRows.get(slotKey) ?? []) {
          // Remember what the replaced meal needed (before it is deleted) to reconcile the list.
          try {
            const oldRecipe = await resolvePlanRecipe(
              db,
              userId,
              { recipe_id: old.recipe_id ?? null, meal_name: old.meal_name },
              recipesCache,
            );
            if (oldRecipe) {
              for (const r of await listRecipeIngredientRows(db, oldRecipe.id)) {
                replacedIngredients.push({ name: r.name, quantity: Number(r.quantity ?? 0) || 0, unit: r.unit, canonical_key: keyOfRow(r) });
              }
            }
          } catch {
            // best effort
          }
          if (await deleteMealPlan(db, userId, old.id)) {
            replaced.push({ serving_date: old.serving_date, meal_type: old.meal_type, meal_name: old.meal_name });
          }
        }
      }
      const row = await createMealPlan(db, userId, {
        meal_type: mealType,
        serving_date: servingDate,
        recipe_id: recipeId,
        meal_name: mealName,
      });
      created.push(toMealPlanDto(row));
      const createdKeys = dishKeySet(mealName);
      if (createdKeys.size > 0) seenDishes.push({ keys: createdKeys, name: mealName });
    } catch (e) {
      errors.push({
        index: i,
        error: e instanceof Error ? e.message : 'Failed to create meal plan',
      });
    }
  }

  // Post-save nutrition estimates for the recipes this call created (separate small calls instead
  // of inlining figures in the big planMeals arguments). Best-effort, capped, never blocks the plan.
  if (ctx?.env && needsNutrition.length > 0) {
    const batch = needsNutrition.slice(0, PLAN_NUTRITION_MAX_ESTIMATES);
    for (let i = 0; i < batch.length; i += PLAN_NUTRITION_CONCURRENCY) {
      await Promise.all(
        batch.slice(i, i + PLAN_NUTRITION_CONCURRENCY).map((rid) =>
          estimateAndStoreRecipeNutrition(ctx.env!, userId, rid).catch(() => undefined),
        ),
      );
    }
  }

  // Per-slot counts let the model check the saved schedule against what it proposed
  // (e.g. main + side = 2 dishes on a day) and report any gap instead of glossing over it.
  const perSlot: Record<string, string[]> = {};
  for (const m of created) {
    (perSlot[`${m.serving_date} ${m.meal_type}`] ??= []).push(m.meal_name);
  }
  const mealsCard = created.map(mealPlanUpdatedCardData);
  const byDate: SlotLedger = {};
  for (const plan of created) addToLedger(byDate, plan.serving_date, plan.meal_type, plan.meal_name);

  // Stale list lines: what the REPLACED meals needed comes off the unchecked shopping rows
  // BEFORE the new plan's shortages are added (recipe quantities are already for the household,
  // so no extra scaling). Checked rows are untouched. mode 'add' never reconciles.
  let shoppingReconciled: { removedRows: number; reducedRows: number } | null = null;
  if (mode === 'replace' && replaced.length > 0) {
    try {
      shoppingReconciled = await subtractIngredientsFromShoppingList(db, userId, replacedIngredients);
    } catch {
      shoppingReconciled = { removedRows: 0, reducedRows: 0 };
    }
  }

  // Same approval: after scheduling, put the shortages of the planned range on the shopping list.
  let shopping: ToolExecResult | null = null;
  if (args.addShortagesToShoppingList !== false && created.length > 0) {
    const dates = created.map((m) => m.serving_date).sort();
    try {
      shopping = await executeAddMealPlanShortages(
        db,
        userId,
        { from: dates[0], to: dates[dates.length - 1] },
        canonicalHints,
      );
    } catch {
      shopping = null;
    }
  }
  const shoppingData = shopping ? (JSON.parse(shopping.content) as Record<string, unknown>) : null;
  const shoppingAdded =
    shoppingData && !shoppingData.error && typeof shoppingData.addedCount === 'number'
      ? shoppingData.addedCount
      : 0;
  const planCardData: Record<string, unknown> = {
    mealsScheduled: created.length,
    mealsRequested: raw.length,
    alreadyPlanned: alreadyPlanned.length,
    replacedCount: replaced.length,
    recipesCreated: createdRecipeIds.size,
    recipesLinked: linkedIds.size,
    ...(shoppingReconciled ? { shoppingReconciled } : {}),
    byDate,
    meals: mealsCard,
    ...(created[0] ? mealPlanUpdatedCardData(created[0]) : {}),
  };
  const combined = shopping && shoppingAdded > 0 && shopping.cardData;
  return {
    content: JSON.stringify({
      created,
      errors,
      truncated,
      // Ledger: report only what is listed here as scheduled.
      requested: raw.length,
      createdCount: created.length,
      recipesCreated: createdRecipeIds.size,
      recipesLinked: linkedIds.size,
      // Real counts: saved recipes the meals were linked to vs. recipes created by this call.
      linkedExistingCount: linkedIds.size,
      recipesCreatedCount: createdRecipeIds.size,
      ...(shoppingReconciled
        ? {
            shoppingReconciled,
            ...(shoppingReconciled.removedRows + shoppingReconciled.reducedRows > 0
              ? {
                  shoppingReconciledNote: `Stale shopping items from the replaced meals were cleaned up (${shoppingReconciled.removedRows} removed, ${shoppingReconciled.reducedRows} reduced). Say so in one short sentence.`,
                }
              : {}),
          }
        : {}),
      ...(servings != null ? { servings } : {}),
      byDate,
      mode,
      replacedCount: replaced.length,
      replaced,
      ...(replaced.length > 0
        ? {
            replaceNote: `${replaced.length} existing planned meal(s) in the same date/meal slots were replaced. Say so in one short sentence (e.g. "replaced N existing dinners").`,
          }
        : {}),
      existingInSlot,
      alreadyPlanned,
      alreadyPlannedCount: alreadyPlanned.length,
      ...(skippedDuplicates.length > 0
        ? {
            skippedDuplicates,
            skippedDuplicatesNote: `${skippedDuplicates.length} dish(es) were NOT scheduled because the same dish is already planned in this range (${skippedDuplicates.map((d) => `${d.meal_name} on ${d.serving_date} = ${d.duplicate_of}`).join('; ')}). Tell the user, and offer to plan a different dish for those slots (call planMeals again with another dish) — or repeat the dish only if the user asks for it (allow_repeat true).`,
          }
        : {}),
      savedBySlot: perSlot,
      ...(mergedNotes.length > 0
        ? {
            mergedIntoMain: mergedNotes,
            mergeNote:
              'Sides (rice, small dishes) were merged into the main dish of their slot so each meal slot has one calendar entry. Tell the user in one short sentence; use the merged names.',
          }
        : {}),
      ...(errors.length > 0 || created.length + alreadyPlanned.length + skippedDuplicates.length < raw.length
        ? {
            notSaved: raw.length - created.length - alreadyPlanned.length - skippedDuplicates.length,
            warning:
              'Not every requested meal was saved. Tell the user exactly which entries failed (see errors / truncated) — do not say everything was scheduled.',
          }
        : {}),
      ...(shoppingData
        ? {
            shoppingList: shoppingData.error
              ? { error: shoppingData.error }
              : {
                  addedCount: shoppingAdded,
                  newRows: shoppingData.newRows,
                  mergedCount: shoppingData.mergedCount,
                  previousCount: shoppingData.previousCount,
                  totalCount: shoppingData.totalCount,
                  uncheckedCount: shoppingData.uncheckedCount,
                  checkedCount: shoppingData.checkedCount,
                  countNote: SHOPPING_COUNT_NOTE,
                  items: shoppingData.items,
                  skipped: shoppingData.skipped,
                  summary: shoppingData.summary,
                  ...(shoppingData.vagueReplaced
                    ? { vagueReplaced: shoppingData.vagueReplaced, vagueReplacedNote: shoppingData.vagueReplacedNote }
                    : {}),
                  note: 'Missing ingredients for the planned range were added to the shopping list in this same step; do not call addMealPlanShortagesToShoppingList again.',
                },
          }
        : {}),
      note: 'Soft-reserve only; on-hand pantry unchanged until meal confirm.',
    }),
    cardType: combined ? 'multi_action' : TOOL_CARD_TYPES.planMeals!,
    cardData: combined
      ? {
          actions: [
            { type: TOOL_CARD_TYPES.planMeals!, data: planCardData },
            { type: TOOL_CARD_TYPES.addMealPlanShortagesToShoppingList!, data: shopping!.cardData! },
          ],
        }
      : planCardData,
  };
}

async function executeToolRaw(
  db: D1Database,
  userId: string,
  name: string,
  args: Record<string, unknown>,
  ctx?: ToolExecContext,
): Promise<ToolExecResult> {
  switch (name) {
    case 'listPantry': {
      const fromArg = asString(args.from).trim();
      const toArg = asString(args.to).trim();
      const today = new Date().toISOString().slice(0, 10);
      const range =
        fromArg && toArg
          ? { from: fromArg, to: toArg }
          : fromArg
            ? defaultSoftReserveRange(fromArg)
            : defaultSoftReserveRange(today);
      const soft = await computePantrySoftReserve(
        db,
        userId,
        range.from,
        range.to,
      );
      const items = soft.map((s) => {
        const base = {
          id: s.pantry_item_id,
          name: s.name,
          quantity: s.on_hand,
          unit: s.unit,
          on_hand: s.on_hand,
          reserved: s.reserved,
          available: s.available,
        };
        return s.ingredient_id
          ? { ...base, ingredient_id: s.ingredient_id }
          : base;
      });
      return {
        content: JSON.stringify({
          items,
          softReserveWindow: range,
          summary: items.map((i) =>
            i.reserved > 0
              ? `${i.name} (on_hand ${i.on_hand} ${i.unit}, reserved ${i.reserved}, available ${i.available})`
              : `${i.name} (${i.quantity} ${i.unit})`,
          ),
        }),
      };
    }
    case 'listMyRecipes': {
      const rows = await listRecipes(db, userId);
      const recipes = [];
      for (const row of rows) {
        const ingredients = await listRecipeIngredientRows(db, row.id);
        recipes.push(toRecipeDto(row, ingredients));
      }
      return {
        content: JSON.stringify({
          recipes: recipes.map((r) => ({
            id: r.id,
            meal_name: r.meal_name,
            ingredientCount: r.ingredients.length,
          })),
        }),
      };
    }
    case 'getRecipeDetails': {
      const recipeId = asString(args.recipeId).trim();
      if (!recipeId) {
        return { content: JSON.stringify({ error: 'recipeId is required' }) };
      }
      const recipe = await getRecipeDto(db, userId, recipeId);
      if (!recipe) {
        return { content: JSON.stringify({ error: 'Recipe not found' }) };
      }
      return { content: JSON.stringify({ recipe }) };
    }
    case 'listMealPlans': {
      const rows = await listMealPlans(db, userId);
      const plans = rows.map(toMealPlanDto);
      return { content: JSON.stringify({ plans }) };
    }
    case 'getPreferences': {
      const row = await getOrCreatePreferences(db, userId);
      return {
        content: JSON.stringify({ preferences: toPreferencesDto(row) }),
      };
    }
    case 'suggestMealsFromPantry':
      return suggestMealsFromPantry(db, userId);
    case 'getMealPlanAvailability': {
      const from = asString(args.from).trim();
      const to = asString(args.to).trim();
      if (!from || !to) {
        return {
          content: JSON.stringify({ error: 'from and to are required' }),
        };
      }
      if (from > to) {
        return {
          content: JSON.stringify({ error: 'from must be <= to' }),
        };
      }
      const result = await computeWeekAvailability(db, userId, from, to);
      const shoppingHints = shortagesToShoppingItems(result.weekShortages);
      return {
        content: JSON.stringify({
          ...result,
          shoppingHints,
          note: 'Read-only soft-reserve preview. Use addMealPlanShortagesToShoppingList (after user approval) to add these deficits to the shopping list.',
        }),
      };
    }
    case 'planMeals':
      return executePlanMeals(db, userId, args, ctx);
    case 'addMealPlanShortagesToShoppingList':
      return executeAddMealPlanShortages(db, userId, args);
    case 'addPantryItems': {
      const items = itemListFromArgs(args);
      const added = [];
      for (const item of items) {
        const { item: row, merged } = await mergeAddPantryItem(db, userId, item);
        added.push({ ...toPantryItemDto(row), merged });
      }
      const cardType = TOOL_CARD_TYPES.addPantryItems!;
      return {
        content: JSON.stringify({ items: added }),
        cardType,
        cardData: { items: added, itemsAdded: added.length },
      };
    }
    case 'updatePantryItems':
      return executeUpdatePantryItems(db, userId, args);
    case 'removePantryItems':
      return executeRemovePantryItems(db, userId, args);
    case 'addItemsToShoppingList': {
      // Shopping quantities round UP so the user never under-buys.
      const hygiene = shoppingHygiene(itemListFromArgs(args, true));
      const items = hygiene.items.map((i) =>
        i.amount_note ? i : { ...i, quantity: roundKitchenQuantity(i.quantity, i.unit, 'up') },
      );
      const before = await shoppingSnapshot(db, userId);
      const created = [];
      const alreadyOnList: string[] = [];
      const vagueReplaced: Array<{ name: string; note: string; quantity: number; unit: string }> = [];
      let mergedCount = 0;
      // One read, in-memory merge by canonical key, ONE db.batch (parallel-safe, atomic).
      const results = await mergeAddShoppingListItems(db, userId, items);
      for (const { item: row, merged, alreadyOnList: already, replacedVague } of results) {
        for (const v of replacedVague ?? []) {
          vagueReplaced.push({ name: v.name, note: v.note, quantity: Number(row.quantity ?? 0) || 0, unit: row.unit ?? '' });
        }
        // A vague item whose ingredient is already listed leaves that row unchanged.
        if (already) {
          alreadyOnList.push(toShoppingListItemDto(row).name);
          continue;
        }
        if (merged) mergedCount += 1;
        created.push(toShoppingListItemDto(row));
      }
      const cardType = TOOL_CARD_TYPES.addItemsToShoppingList!;
      const counts = await shoppingCountFields(db, userId, before, created.length, mergedCount);
      const totalCount = counts.totalCount;
      return {
        content: JSON.stringify({
          items: created,
          ...counts,
          alreadyOnListCount: alreadyOnList.length,
          ...(alreadyOnList.length ? { alreadyOnList } : {}),
          ...(hygiene.skipped.length ? { skipped: hygiene.skipped } : {}),
          ...(hygiene.converted.length ? { converted: hygiene.converted } : {}),
          ...(vagueReplaced.length ? { vagueReplaced } : {}),
          note: SHOPPING_COUNT_NOTE,
        }),
        cardType,
        cardData: {
          items: created,
          itemsAdded: created.length,
          newRows: counts.newRows,
          mergedCount,
          alreadyOnListCount: alreadyOnList.length,
          previousCount: counts.previousCount,
          totalCount,
        },
      };
    }
    case 'getShoppingList': {
      // Reads never write: duplicates are folded after write batches only.
      const rows = await listShoppingListItems(db, userId);
      const items = rows.map((r) => {
        const d = toShoppingListItemDto(r);
        return {
          name: d.name,
          quantity: d.quantity,
          unit: d.unit,
          checked: d.checked,
          ...(d.amount_note ? { amount_note: d.amount_note } : {}),
        };
      });
      return { content: JSON.stringify({ items, totalCount: items.length }) };
    }
    case 'createRecipe': {
      const mealName = asString(args.meal_name).trim();
      if (!mealName) {
        return { content: JSON.stringify({ error: 'meal_name is required' }) };
      }
      const existing = await listRecipes(db, userId, mealName);
      const exact = existing.find(
        (r) => normalizeRecipeName(r.meal_name) === normalizeRecipeName(mealName),
      );
      if (exact) {
        return {
          content: JSON.stringify({
            error:
              'A recipe with this meal_name already exists. Call updateRecipe with recipe_id to edit it, or ask the user to confirm creating another copy.',
            existingRecipeId: exact.id,
            existingMealName: exact.meal_name,
          }),
        };
      }
      const rawSteps = Array.isArray(args.instructions)
        ? (args.instructions as unknown[]).map((s) => String(s))
        : asString(args.instructions);
      const nut = nutritionArgs(args);
      const servings =
        nut.servings ??
        servesFromLines(
          Array.isArray(rawSteps) ? rawSteps : rawSteps.split('\n').map((s) => s.trim()).filter(Boolean),
        );
      const created = await createRecipe(db, userId, {
        meal_name: mealName,
        folder_id: asString(args.folder_id).trim() || undefined,
        instructions: rawSteps,
        ingredients: ingredientInputsFromArgs(args),
        ...(servings != null ? { servings } : {}),
        ...(nut.nutrition ? { nutrition: nut.nutrition, nutrition_source: 'llm' as const } : {}),
      });
      // No inline figures from the model: estimate server-side (free tier too; best-effort).
      const estimated = await withEstimatedNutrition(ctx, userId, created);
      // Best-effort photo: attach the cached dish photo, else generate in the background.
      const recipe = ctx?.env
        ? await autoAttachRecipePhoto({
            env: ctx.env,
            db,
            userId,
            recipe: estimated,
            waitUntil: ctx.waitUntil,
          })
        : estimated;
      const cardType = TOOL_CARD_TYPES.createRecipe!;
      return {
        content: JSON.stringify({ recipe, ...(servings != null ? { servings } : {}) }),
        cardType,
        cardData: recipeCreatedCardData(recipe),
      };
    }
    case 'updateRecipe': {
      const recipeId = asString(args.recipe_id).trim();
      if (!recipeId) {
        return { content: JSON.stringify({ error: 'recipe_id is required' }) };
      }
      const patch: Parameters<typeof updateRecipe>[3] = {};
      if (typeof args.meal_name === 'string' && args.meal_name.trim()) {
        patch.meal_name = args.meal_name.trim();
      }
      if (args.folder_id !== undefined) {
        const folder = asString(args.folder_id).trim();
        patch.folder_id = folder || undefined;
      }
      if (args.instructions !== undefined) {
        patch.instructions = Array.isArray(args.instructions)
          ? (args.instructions as unknown[]).map((s) => String(s))
          : asString(args.instructions);
      }
      if (args.ingredients !== undefined) {
        patch.ingredients = keepSavedVolumeUnits(
          ingredientInputsFromArgs(args),
          await listRecipeIngredientRows(db, recipeId),
        );
      }
      const nut = nutritionArgs(args);
      if (nut.servings !== undefined) patch.servings = nut.servings;
      if (nut.nutrition) {
        patch.nutrition = nut.nutrition;
        patch.nutrition_source = 'llm';
      }
      const updated = await updateRecipe(db, userId, recipeId, patch);
      if (!updated) {
        return { content: JSON.stringify({ error: 'Recipe not found' }) };
      }
      // Editing ingredients/servings clears a stale estimate; recompute it here (best-effort).
      const recipe =
        patch.ingredients !== undefined || patch.servings !== undefined
          ? await withEstimatedNutrition(ctx, userId, updated)
          : updated;
      const cardType = TOOL_CARD_TYPES.updateRecipe!;
      return {
        content: JSON.stringify({ recipe }),
        cardType,
        cardData: recipeCreatedCardData(recipe),
      };
    }
    case 'addRecipeToMenu': {
      const mealType = asString(args.meal_type).trim();
      const servingDate = asString(args.serving_date).trim();
      if (!mealType || !servingDate) {
        return {
          content: JSON.stringify({
            error: 'meal_type and serving_date are required',
          }),
        };
      }
      let mealName = asString(args.meal_name).trim();
      let recipeId = asString(args.recipe_id).trim() || undefined;
      if (recipeId) {
        const recipe = await getRecipe(db, userId, recipeId);
        if (recipe) {
          if (!mealName) mealName = recipe.meal_name;
        } else {
          recipeId = undefined;
        }
      }
      if (!recipeId && mealName) {
        const linked = await resolvePlanRecipe(db, userId, {
          recipe_id: null,
          meal_name: mealName,
        });
        if (linked) recipeId = linked.id;
      }
      if (!mealName.trim()) {
        // Missing / invented recipe_id and no name: never write a nameless row.
        return {
          content: JSON.stringify({
            error: MEAL_NAME_REQUIRED_MESSAGE,
            created: [],
          }),
        };
      }
      let row;
      try {
        row = await createMealPlan(db, userId, {
          meal_type: mealType,
          serving_date: servingDate,
          recipe_id: recipeId,
          meal_name: mealName,
        });
      } catch (error) {
        if (error instanceof MealPlanValidationError) {
          return {
            content: JSON.stringify({ error: error.message, created: [] }),
          };
        }
        throw error;
      }
      const plan = toMealPlanDto(row);
      const cardType = TOOL_CARD_TYPES.addRecipeToMenu!;
      return {
        content: JSON.stringify({ plan }),
        cardType,
        cardData: mealPlanUpdatedCardData(plan),
      };
    }
    case 'updatePreferences': {
      const row = await upsertPreferences(db, userId, {
        ...(Array.isArray(args.allergies)
          ? { allergies: args.allergies.map(String) }
          : {}),
        ...(Array.isArray(args.dislikes)
          ? { dislikes: args.dislikes.map(String) }
          : {}),
        ...(Array.isArray(args.likes)
          ? { likes: args.likes.map(String) }
          : {}),
        ...(Array.isArray(args.dietaryRestrictions)
          ? { dietaryRestrictions: args.dietaryRestrictions.map(String) }
          : {}),
        ...(typeof args.householdNotes === 'string'
          ? { householdNotes: args.householdNotes }
          : {}),
        ...(typeof args.measurementUnit === 'string'
          ? { measurementUnit: args.measurementUnit }
          : {}),
        ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
        ...(typeof args.assumeBasicSeasonings === 'boolean'
          ? { assumeBasicSeasonings: args.assumeBasicSeasonings }
          : {}),
      });
      const preferences = toPreferencesDto(row);
      const cardType = TOOL_CARD_TYPES.updatePreferences!;
      return {
        content: JSON.stringify({ preferences }),
        cardType,
        cardData: { preferences },
      };
    }
    default:
      return {
        content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
  }
}

const DISPLAY_QTY_KEYS = new Set([
  'quantity', 'on_hand', 'reserved', 'available', 'needed', 'have', 'missing_quantity',
  'shortage', 'short', 'previous_quantity', 'deducted', 'remaining', 'delta',
]);

/** Round quantities next to a `unit` to display precision, recursively (display only). */
export function roundQuantitiesForDisplay<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => roundQuantitiesForDisplay(v)) as T;
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const unit = typeof obj.unit === 'string' ? obj.unit : typeof obj.needUnit === 'string' ? obj.needUnit : null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] =
      unit !== null && DISPLAY_QTY_KEYS.has(k) && typeof v === 'number'
        ? roundDisplayQuantity(v, unit)
        : roundQuantitiesForDisplay(v);
  }
  return out as T;
}

/** Runs a tool; quantities in the model-visible content and card data are display-rounded. */
export async function executeTool(
  db: D1Database,
  userId: string,
  name: string,
  args: Record<string, unknown>,
  ctx?: ToolExecContext,
): Promise<ToolExecResult> {
  const result = await executeToolRaw(db, userId, name, args, ctx);
  let content = result.content;
  try {
    content = JSON.stringify(roundQuantitiesForDisplay(JSON.parse(result.content)));
  } catch {
    // not JSON: leave as is
  }
  return {
    ...result,
    content,
    ...(result.cardData ? { cardData: roundQuantitiesForDisplay(result.cardData) } : {}),
  };
}
