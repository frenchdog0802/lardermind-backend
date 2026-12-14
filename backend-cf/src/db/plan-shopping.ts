/**
 * "Add the week's missing items to the shopping list": the ONE implementation behind both the
 * AI tool (addMealPlanShortagesToShoppingList) and POST /api/meal-plan/shortages-to-shopping.
 * Adds exactly the availability banner's `need` lines in one atomic batch.
 */
import { computeWeekAvailability } from './meal-plan';
import {
  listShoppingListItems,
  mergeAddShoppingListItems,
  toShoppingListItemDto,
  type ShoppingListItemDto,
} from './shopping-list';
import { cookedToRawItem, isTapWater, roundKitchenQuantity } from './units';

export type ShoppingItem = { name: string; quantity: number; unit: string; canonical_en?: string; amount_note?: string };
export type ShoppingHygiene = {
  items: ShoppingItem[];
  skipped: Array<{ name: string; reason: 'tap_water' }>;
  converted: Array<{ from: string; to: string }>;
};

/** Drop tap water and turn cooked rice / staples into the raw item to buy. */
export function shoppingHygiene(input: ShoppingItem[]): ShoppingHygiene {
  const out: ShoppingHygiene = { items: [], skipped: [], converted: [] };
  for (const item of input) {
    if (isTapWater(item.name)) {
      out.skipped.push({ name: item.name, reason: 'tap_water' });
      continue;
    }
    // Vague items carry no number: nothing to convert or round.
    if (item.amount_note) {
      out.items.push(item);
      continue;
    }
    const raw = cookedToRawItem(item.name, item.quantity, item.unit);
    if (raw) {
      out.converted.push({
        from: `${item.name} ${item.quantity} ${item.unit}`,
        to: `${raw.name} ${raw.quantity} ${raw.unit}`,
      });
      out.items.push(item.canonical_en ? { ...raw, canonical_en: item.canonical_en } : raw);
    } else {
      out.items.push(item);
    }
  }
  return out;
}


const SKIP_REASON_TEXT: Record<string, string> = {
  already_on_list: 'already on the shopping list',
  covered_by_pantry: 'covered by the pantry',
  tap_water: 'tap water is not shopped for',
  no_linked_recipe: 'meal has no saved recipe, so its ingredients could not be checked',
  recipe_has_no_ingredients: 'recipe has no ingredients, so nothing could be checked',
};

/** Plain-English account of what was added and what was skipped (and why) for the model. */
export function skippedSummary(
  added: number,
  skipped: Array<{ name: string; reason: string }>,
): string {
  const byReason = new Map<string, string[]>();
  for (const s of skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.name]);
  const parts = [...byReason].map(
    ([reason, names]) => `${names.join(', ')}: ${SKIP_REASON_TEXT[reason] ?? reason}`,
  );
  const onlyOnList = skipped.length > 0 && skipped.every((s) => s.reason === 'already_on_list');
  return [
    `${added} item(s) added.`,
    parts.length ? `Skipped — ${parts.join('; ')}.` : 'Nothing skipped.',
    added === 0 && !onlyOnList
      ? 'Do NOT say everything is already on the list; state the real reasons above.'
      : added === 0
        ? 'Everything needed is already on the list.'
        : '',
  ]
    .filter(Boolean)
    .join(' ');
}



export type ShoppingSnapshot = { total: number; unchecked: number; checked: number };

/** Real row counts of the user's shopping list (checked + unchecked). */
export async function shoppingSnapshot(db: D1Database, userId: string): Promise<ShoppingSnapshot> {
  const rows = await listShoppingListItems(db, userId);
  const checked = rows.filter((r) => r.checked !== 0).length;
  return { total: rows.length, unchecked: rows.length - checked, checked };
}

export const SHOPPING_COUNT_NOTE =
  'State counts only from addedCount / newRows / mergedCount / totalCount in this result. addedCount = lines touched = newRows (new lines) + mergedCount (quantities merged into lines already on the list). totalCount = real number of lines on the list after this call (= previousCount + newRows); uncheckedCount + checkedCount = totalCount. Never compute your own totals.';

/** Count fields derived from the DB before/after a shopping write (never from the model). */
export async function shoppingCountFields(
  db: D1Database,
  userId: string,
  before: ShoppingSnapshot,
  touched: number,
  mergedIntoExisting: number,
) {
  const after = await shoppingSnapshot(db, userId);
  return {
    addedCount: touched,
    newRows: touched - mergedIntoExisting,
    mergedCount: mergedIntoExisting,
    previousCount: before.total,
    totalCount: after.total,
    uncheckedCount: after.unchecked,
    checkedCount: after.checked,
  };
}


export type PlanShoppingResult = {
  created: ShoppingListItemDto[];
  skipped: Array<{ name: string; reason: string; meal_name?: string }>;
  mergedCount: number;
  hygiene: ShoppingHygiene;
  vagueReplaced: Array<{ name: string; note: string; quantity: number; unit: string }>;
  counts: Awaited<ReturnType<typeof shoppingCountFields>>;
};

export async function addPlanShortagesToShoppingList(
  db: D1Database,
  userId: string,
  from: string,
  to: string,
  hints?: Map<string, string>,
): Promise<PlanShoppingResult> {
  const week = await computeWeekAvailability(db, userId, from, to);
  // Add EXACTLY the banner's "need" lines (same netting the calendar shows), so after this the
  // banner shows them under "on your list" and a repeat adds nothing. Quantities are already
  // in the unit of the list row they merge into (rounded up).
  const wantedRaw: ShoppingItem[] = week.banner.need
    .filter((n) => (n.quantity ?? 0) > 0)
    .map((n) => {
      const name = n.listed && n.listed.unit === n.unit ? n.listed.name : n.name;
      const canonical = hints?.get(n.name.toLowerCase()) ?? hints?.get(name.toLowerCase());
      // The banner key is the identity: it also keeps a "need" line matching its list row.
      return { name, quantity: n.quantity!, unit: n.unit, canonical_en: canonical ?? n.key };
    });
  const hygiene = shoppingHygiene(wantedRaw);
  hygiene.items = hygiene.items.map((i) => ({ ...i, quantity: roundKitchenQuantity(i.quantity, i.unit, 'up') }));

  const before = await shoppingSnapshot(db, userId);
  const created: ShoppingListItemDto[] = [];
  const skipped: PlanShoppingResult['skipped'] = [];
  let mergedCount = 0;
  const vagueReplaced: PlanShoppingResult['vagueReplaced'] = [];
  for (const n of week.banner.onList) skipped.push({ name: n.name, reason: 'already_on_list' });
  // One read, in-memory merge, ONE db.batch.
  const results = await mergeAddShoppingListItems(db, userId, hygiene.items);
  hygiene.items.forEach((item, i) => {
    const { item: row, merged, alreadyOnList: onList, replacedVague } = results[i]!;
    for (const v of replacedVague ?? []) {
      vagueReplaced.push({ name: v.name, note: v.note, quantity: Number(row.quantity ?? 0) || 0, unit: row.unit ?? '' });
    }
    if (onList) {
      skipped.push({ name: item.name, reason: 'already_on_list' });
      return;
    }
    if (merged) mergedCount += 1;
    created.push(toShoppingListItemDto(row));
  });

  // Everything not added is reported with a reason, so a reply can never claim
  // "all already on your list" for items the pantry covers or that could not be computed.
  for (const name of week.coveredByPantry) skipped.push({ name, reason: 'covered_by_pantry' });
  for (const name of new Set([...week.tapWater, ...hygiene.skipped.map((s) => s.name)])) {
    skipped.push({ name, reason: 'tap_water' });
  }
  for (const m of week.unresolvedMeals) {
    skipped.push({ name: m.meal_name, reason: m.reason, meal_name: m.meal_name });
  }
  const counts = await shoppingCountFields(db, userId, before, created.length, mergedCount);
  return { created, skipped, mergedCount, hygiene, vagueReplaced, counts };
}
