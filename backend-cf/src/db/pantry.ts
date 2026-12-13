import { nowUnixSeconds } from '../lib/time';
import { canonicalIngredientKey, canonicalUnit, standardConvert } from './units';
import { keyOfRow } from './ingredient-identity';
import { selectInChunks } from './sql-utils';

export type PantryItemRow = {
  id: string;
  user_id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  notes: string | null;
  ingredient_id: string | null;
  created_at: number | null;
  updated_at: number | null;
  /** Cross-language identity stored on write (migration 0018); legacy rows fall back to the name. */
  canonical_key?: string | null;
};

export type PantryItemDto = {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  ingredient_id?: string;
  notes?: string;
  details: {
    quantity: number;
    unit: string;
    ingredient_id?: string;
    notes?: string;
  };
};

export type PantryItemInput = {
  name: string;
  quantity: number;
  unit: string;
  notes?: string;
  ingredient_id?: string;
};

export type PantryItemPatch = Partial<PantryItemInput>;

function quantityFromRow(raw: string | null): number {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function toPantryItemDto(row: PantryItemRow): PantryItemDto {
  const quantity = quantityFromRow(row.quantity);
  const unit = row.unit ?? 'pcs';
  const details: PantryItemDto['details'] = { quantity, unit };
  if (row.ingredient_id) details.ingredient_id = row.ingredient_id;
  if (row.notes) details.notes = row.notes;

  const dto: PantryItemDto = {
    id: row.id,
    name: row.name,
    quantity,
    unit,
    details,
  };
  if (row.ingredient_id) dto.ingredient_id = row.ingredient_id;
  if (row.notes) dto.notes = row.notes;
  return dto;
}

export async function listPantryItems(
  db: D1Database,
  userId: string,
): Promise<PantryItemRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM pantry_items WHERE user_id = ? ORDER BY created_at ASC, id ASC`,
    )
    .bind(userId)
    .all<PantryItemRow>();
  return result.results ?? [];
}

/** INSERT statement for a fully built row (same column order as createPantryItem). */
export function insertPantryStatement(
  db: D1Database,
  row: PantryItemRow,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO pantry_items
        (id, user_id, name, quantity, unit, notes, ingredient_id, created_at, updated_at, canonical_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.user_id,
      row.name,
      row.quantity ?? '0',
      row.unit ?? 'pcs',
      row.notes,
      row.ingredient_id,
      row.created_at,
      row.updated_at,
      row.canonical_key ?? canonicalIngredientKey(row.name),
    );
}

/** Full-row UPDATE statement (same shape as updatePantryItem). */
export function updatePantryRowStatement(
  db: D1Database,
  row: PantryItemRow,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE pantry_items
       SET name = ?, quantity = ?, unit = ?, notes = ?, ingredient_id = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
      row.name,
      row.quantity ?? '0',
      row.unit ?? 'pcs',
      row.notes,
      row.ingredient_id,
      row.updated_at,
      row.id,
      row.user_id,
    );
}

/**
 * Pantry rows matching any of the given names (case-insensitive) or ingredient ids, in
 * created_at order, using chunked IN queries instead of one lookup per item.
 */
export async function listPantryMatching(
  db: D1Database,
  userId: string,
  match: { names: string[]; ingredientIds: string[] },
): Promise<PantryItemRow[]> {
  const [byName, byIngredient] = await Promise.all([
    selectInChunks<PantryItemRow>(
      db,
      match.names.map((n) => n.trim()).filter(Boolean),
      (ph) => `SELECT * FROM pantry_items WHERE user_id = ? AND name COLLATE NOCASE IN (${ph})`,
      [userId],
    ),
    selectInChunks<PantryItemRow>(
      db,
      match.ingredientIds,
      (ph) => `SELECT * FROM pantry_items WHERE user_id = ? AND ingredient_id IN (${ph})`,
      [userId],
    ),
  ]);
  const byId = new Map<string, PantryItemRow>();
  for (const row of [...byName, ...byIngredient]) byId.set(row.id, row);
  return [...byId.values()].sort(
    (a, b) => (a.created_at ?? 0) - (b.created_at ?? 0),
  );
}

export async function getPantryItem(
  db: D1Database,
  userId: string,
  id: string,
): Promise<PantryItemRow | null> {
  return db
    .prepare(`SELECT * FROM pantry_items WHERE id = ? AND user_id = ? LIMIT 1`)
    .bind(id, userId)
    .first<PantryItemRow>();
}

export async function findByIngredientId(
  db: D1Database,
  userId: string,
  ingredientId: string,
): Promise<PantryItemRow | null> {
  return db
    .prepare(
      `SELECT * FROM pantry_items WHERE user_id = ? AND ingredient_id = ? LIMIT 1`,
    )
    .bind(userId, ingredientId)
    .first<PantryItemRow>();
}

export async function findByNameCi(
  db: D1Database,
  userId: string,
  name: string,
): Promise<PantryItemRow | null> {
  return db
    .prepare(
      `SELECT * FROM pantry_items WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1`,
    )
    .bind(userId, name)
    .first<PantryItemRow>();
}

/** Exact CI name match first, then case / plural / filler-adjective variants ("Eggs" ~ "egg"). */
export async function findPantryByNameLoose(
  db: D1Database,
  userId: string,
  name: string,
): Promise<PantryItemRow | null> {
  const exact = await findByNameCi(db, userId, name);
  if (exact) return exact;
  const rows = await listPantryItems(db, userId);
  const key = canonicalIngredientKey(name);
  return rows.find((r) => key !== '' && keyOfRow(r) === key) ?? null;
}

export async function createPantryItem(
  db: D1Database,
  userId: string,
  input: PantryItemInput,
): Promise<PantryItemRow> {
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  await db
    .prepare(
      `INSERT INTO pantry_items
        (id, user_id, name, quantity, unit, notes, ingredient_id, created_at, updated_at, canonical_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.name,
      String(input.quantity),
      input.unit,
      input.notes ?? null,
      input.ingredient_id ?? null,
      now,
      now,
      canonicalIngredientKey(input.name),
    )
    .run();

  const row = await getPantryItem(db, userId, id);
  if (!row) {
    throw new Error('Failed to load created pantry item');
  }
  return row;
}

export async function updatePantryItem(
  db: D1Database,
  userId: string,
  id: string,
  patch: PantryItemPatch,
): Promise<PantryItemRow | null> {
  const existing = await getPantryItem(db, userId, id);
  if (!existing) return null;

  const name = patch.name ?? existing.name;
  const quantity =
    patch.quantity !== undefined
      ? String(patch.quantity)
      : (existing.quantity ?? '0');
  const unit = patch.unit ?? existing.unit ?? 'pcs';
  const notes =
    patch.notes !== undefined ? (patch.notes ?? null) : existing.notes;
  const ingredientId =
    patch.ingredient_id !== undefined
      ? (patch.ingredient_id ?? null)
      : existing.ingredient_id;
  const now = nowUnixSeconds();

  await db
    .prepare(
      `UPDATE pantry_items
       SET name = ?, quantity = ?, unit = ?, notes = ?, ingredient_id = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(name, quantity, unit, notes, ingredientId, now, id, userId)
    .run();
  // Identity follows the name: only a rename changes the canonical key.
  if (patch.name !== undefined) {
    await db
      .prepare(`UPDATE pantry_items SET canonical_key = ? WHERE id = ? AND user_id = ?`)
      .bind(canonicalIngredientKey(name), id, userId)
      .run();
  }

  return getPantryItem(db, userId, id);
}

/**
 * Quantity expressed in the pantry row's unit. Convertible units (kg -> g, l -> ml)
 * are converted; anything else is used as-is (legacy behaviour for count vs weight).
 */
export function quantityInPantryUnit(
  quantity: number,
  fromUnit: string | null | undefined,
  pantryUnit: string | null | undefined,
): number {
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(pantryUnit);
  if (!from || !to || from === to) return quantity;
  return standardConvert(quantity, from, to) ?? quantity;
}

export async function deletePantryItem(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare(`DELETE FROM pantry_items WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Same unit, one side blank, or convertible within a measurement family. */
export function unitsCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  const ca = canonicalUnit(a);
  const cb = canonicalUnit(b);
  if (!a?.trim() || !b?.trim()) return true;
  if (ca && cb) return ca === cb || standardConvert(1, ca, cb) !== null;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Upsert by case-insensitive name: add quantity onto existing row when found. */
export async function mergeAddPantryItem(
  db: D1Database,
  userId: string,
  input: PantryItemInput,
): Promise<{ item: PantryItemRow; merged: boolean }> {
  // Exact CI name first, then the same ingredient in another language/spelling
  // ("雞蛋" ~ "Eggs") when the units are compatible (never merge 2 pcs into 500 g).
  const inputKey = canonicalIngredientKey(input.name);
  const existing =
    (await findByNameCi(db, userId, input.name)) ??
    (await listPantryItems(db, userId)).find(
      (r) => inputKey !== '' && keyOfRow(r) === inputKey && unitsCompatible(r.unit, input.unit),
    ) ??
    null;
  if (!existing) {
    const item = await createPantryItem(db, userId, input);
    return { item, merged: false };
  }

  const existingQty = quantityFromRow(existing.quantity);
  const unit = existing.unit?.trim() ? existing.unit : input.unit || 'pcs';
  const addQty = existing.unit?.trim()
    ? quantityInPantryUnit(input.quantity, input.unit, existing.unit)
    : input.quantity;
  const updated = await updatePantryItem(db, userId, existing.id, {
    quantity: existingQty + addQty,
    unit,
  });
  if (!updated) {
    throw new Error('Failed to merge pantry item');
  }
  return { item: updated, merged: true };
}
