/**
 * Pure planner for the one-off, idempotent identity backfill (migration 0018):
 *  - legacy name suffixes ("鹽（一小撮）", "Salt (a pinch)", repeated suffixes) -> clean name +
 *    amount_note (quantity '0', unit '')
 *  - canonical_key filled for recipe_ingredients, shopping_list_items, pantry_items
 *  - folders.system_key filled for the seeded default folder names
 *  - cross-language duplicate shopping rows collapsed (same rule as the live collapse pass)
 * It only produces SQL text; scripts/backfill-ingredient-identity.mjs executes it. A second run
 * over its own output produces zero statements.
 */
import { systemKeyForName } from './folder';
import { keyOfRow, readRowAmount } from './ingredient-identity';
import { planShoppingCollapse, type ShoppingListItemRow } from './shopping-list';

type IdRow = {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  amount_note?: string | null;
  canonical_key?: string | null;
};
export type BackfillRecipeIngredient = IdRow;
export type BackfillShoppingRow = IdRow & { user_id: string } & Partial<ShoppingListItemRow>;
export type BackfillPantryRow = { id: string; name: string; canonical_key?: string | null };
export type BackfillFolderRow = { id: string; name: string; system_key?: string | null };

export type BackfillInput = {
  recipeIngredients: BackfillRecipeIngredient[];
  shopping: BackfillShoppingRow[];
  pantry: BackfillPantryRow[];
  folders: BackfillFolderRow[];
};

export type BackfillPlan = {
  statements: string[];
  counts: {
    recipeIngredients: number;
    shopping: number;
    pantry: number;
    folders: number;
    collapsedShopping: number;
  };
};

function lit(v: string | number | null): string {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${v.replace(/'/g, "''")}'`;
}

/** The cleaned form of a recipe / shopping row; null when nothing changes. */
function cleanRow<T extends IdRow>(row: T, legacyAnyQty: boolean): T | null {
  const { name, note } = readRowAmount(row, { legacyAnyQty });
  const key = row.canonical_key?.trim() || keyOfRow({ ...row, name });
  const next: T = { ...row, name, canonical_key: key };
  if (note) {
    next.quantity = '0';
    next.unit = '';
    next.amount_note = note;
  }
  const changed =
    next.name !== row.name ||
    next.canonical_key !== (row.canonical_key ?? null) ||
    next.quantity !== row.quantity ||
    next.unit !== row.unit ||
    (next.amount_note ?? null) !== (row.amount_note ?? null);
  return changed ? next : null;
}

export function planIdentityBackfill(input: BackfillInput): BackfillPlan {
  const statements: string[] = [];
  const counts = { recipeIngredients: 0, shopping: 0, pantry: 0, folders: 0, collapsedShopping: 0 };

  for (const row of input.recipeIngredients) {
    const next = cleanRow(row, false);
    if (!next) continue;
    counts.recipeIngredients += 1;
    statements.push(
      `UPDATE recipe_ingredients SET name = ${lit(next.name)}, quantity = ${lit(next.quantity)}, unit = ${lit(next.unit)}, amount_note = ${lit(next.amount_note ?? null)}, canonical_key = ${lit(next.canonical_key ?? null)} WHERE id = ${lit(row.id)};`,
    );
  }

  // Shopping rows: clean in memory first, then collapse per user over the CLEAN rows.
  const cleaned: BackfillShoppingRow[] = [];
  for (const row of input.shopping) {
    const next = cleanRow(row, true);
    if (next) {
      counts.shopping += 1;
      statements.push(
        `UPDATE shopping_list_items SET name = ${lit(next.name)}, quantity = ${lit(next.quantity)}, unit = ${lit(next.unit)}, amount_note = ${lit(next.amount_note ?? null)}, canonical_key = ${lit(next.canonical_key ?? null)} WHERE id = ${lit(row.id)};`,
      );
    }
    cleaned.push(next ?? row);
  }
  const byUser = new Map<string, BackfillShoppingRow[]>();
  for (const r of cleaned) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  for (const [userId, rows] of byUser) {
    const unchecked = rows.filter((r) => (r.checked ?? 0) === 0 && (r.has_been_added_to_pantry ?? 0) === 0);
    const plan = planShoppingCollapse(unchecked as ShoppingListItemRow[], userId);
    counts.collapsedShopping += plan.removed;
    for (const r of plan.updated) {
      statements.push(
        `UPDATE shopping_list_items SET quantity = ${lit(r.quantity)}, unit = ${lit(r.unit)}, amount_note = ${lit(r.amount_note ?? null)}, canonical_key = ${lit(r.canonical_key ?? null)}, version = COALESCE(version, 1) + 1 WHERE id = ${lit(r.id)};`,
      );
    }
    for (const r of plan.deleted) statements.push(`DELETE FROM shopping_list_items WHERE id = ${lit(r.id)};`);
  }

  for (const row of input.pantry) {
    if (row.canonical_key?.trim()) continue;
    counts.pantry += 1;
    statements.push(
      `UPDATE pantry_items SET canonical_key = ${lit(keyOfRow(row))} WHERE id = ${lit(row.id)} AND canonical_key IS NULL;`,
    );
  }

  for (const f of input.folders) {
    const key = f.system_key ? null : systemKeyForName(f.name);
    if (!key) continue;
    counts.folders += 1;
    statements.push(`UPDATE folders SET system_key = ${lit(key)} WHERE id = ${lit(f.id)} AND system_key IS NULL;`);
  }

  return { statements, counts };
}
