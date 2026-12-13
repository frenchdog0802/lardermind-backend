import { nowUnixSeconds } from '../lib/time';
import {
  insertPantryStatement,
  unitsCompatible,
  listPantryMatching,
  quantityInPantryUnit,
  updatePantryRowStatement,
  type PantryItemRow,
} from './pantry';
import { selectInChunks } from './sql-utils';
import {
  canonicalIngredientKey,
  canonicalRiceName,
  canonicalUnit,
  combineQuantities,
  gramsPerCountUnit,
  standardConvert,
  unitKind,
  cookState,
  splitVagueName,
  vagueAmountNote,
  roundKitchenQuantity,
  convertQtyAcrossKinds,
} from './units';

export type ShoppingListItemRow = {
  id: string;
  user_id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  checked: number;
  ingredient_id: string | null;
  has_been_added_to_pantry: number;
  created_at: number | null;
  updated_at: number | null;
  version?: number | null;
  /** Vague amount ('to taste', '少許'): such rows have quantity 0 and unit ''. */
  amount_note?: string | null;
};

export type ShoppingListItemDto = {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  checked: boolean;
  synced_to_pantry: boolean;
  version: number;
  ingredient_id?: string;
  /** Additive: present for vague items (quantity 0, unit ''). */
  amount_note?: string;
  details: {
    quantity: number;
    unit: string;
    checked: boolean;
    synced_to_pantry: boolean;
    version: number;
    ingredient_id?: string;
    amount_note?: string;
  };
};

export type ShoppingListItemInput = {
  name: string;
  quantity: number;
  unit: string;
  checked?: boolean;
  ingredient_id?: string;
  /** Optional english singular key from the model; merges across languages when present. */
  canonical_en?: string;
  /** Vague amount note; the row is stored with quantity 0 and unit ''. */
  amount_note?: string;
};

export type ShoppingListItemPatch = Partial<Omit<ShoppingListItemInput, 'amount_note'>> & {
  amount_note?: string | null;
};

export type SyncToPantryItemInput = {
  id: string;
  quantity?: number;
  unit?: string;
};

export type SyncSkipReason =
  | 'not_found'
  | 'already_synced'
  | 'not_synced'
  | 'not_checked'
  | 'invalid_quantity';

export type SyncSkip = { id: string; reason: SyncSkipReason };

export type SyncToPantryResult = {
  synced: ShoppingListItemDto[];
  skipped: SyncSkip[];
};

export type UnsyncFromPantryResult = {
  unsynced: ShoppingListItemDto[];
  skipped: SyncSkip[];
};

const MAX_BATCH = 100;

function quantityFromRow(raw: string | null): number {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function flagFromRow(row: ShoppingListItemRow): boolean {
  return row.has_been_added_to_pantry === 1;
}

/**
 * The vague-amount note of a row: the stored amount_note, else the suffix of a legacy
 * round-6d placeholder name ("salt (to taste)", 1 pcs). null for numeric rows.
 */
export function rowVagueNote(row: Pick<ShoppingListItemRow, 'name' | 'amount_note'> & { quantity?: string | null }): string | null {
  const stored = row.amount_note?.trim();
  // A row with a real quantity is numeric even if a stale note survived an update.
  const q = 'quantity' in row ? Number((row as { quantity?: string | null }).quantity ?? 0) : 0;
  if (stored) return Number.isFinite(q) && q > 0 ? null : stored;
  return splitVagueName(row.name)?.note ?? null;
}

export function isVagueRow(row: Pick<ShoppingListItemRow, 'name' | 'amount_note'>): boolean {
  return rowVagueNote(row) != null;
}

export function toShoppingListItemDto(
  row: ShoppingListItemRow,
): ShoppingListItemDto {
  const note = rowVagueNote(row);
  // Vague rows are presented without a number and with a clean name (not persisted here).
  const quantity = note ? 0 : quantityFromRow(row.quantity);
  const unit = note ? '' : (row.unit ?? 'pcs');
  const name = note ? (splitVagueName(row.name)?.base || row.name) : row.name;
  const checked = row.checked === 1;
  const synced_to_pantry = flagFromRow(row);
  const version = row.version ?? 1;
  const details: ShoppingListItemDto['details'] = {
    quantity,
    unit,
    checked,
    synced_to_pantry,
    version,
  };
  if (row.ingredient_id) details.ingredient_id = row.ingredient_id;
  if (note) details.amount_note = note;

  const dto: ShoppingListItemDto = {
    id: row.id,
    name,
    quantity,
    unit,
    checked,
    synced_to_pantry,
    version,
    details,
  };
  if (row.ingredient_id) dto.ingredient_id = row.ingredient_id;
  if (note) dto.amount_note = note;
  return dto;
}

export async function listShoppingListItems(
  db: D1Database,
  userId: string,
  query?: string,
): Promise<ShoppingListItemRow[]> {
  const sql = query?.trim()
    ? `SELECT * FROM shopping_list_items
       WHERE user_id = ? AND INSTR(LOWER(name), LOWER(?)) > 0
       ORDER BY created_at ASC, rowid ASC`
    : `SELECT * FROM shopping_list_items
       WHERE user_id = ? ORDER BY created_at ASC, rowid ASC`;
  const stmt = db.prepare(sql);
  const result = query?.trim()
    ? await stmt.bind(userId, query.trim()).all<ShoppingListItemRow>()
    : await stmt.bind(userId).all<ShoppingListItemRow>();
  return result.results ?? [];
}

export async function getShoppingListItem(
  db: D1Database,
  userId: string,
  id: string,
): Promise<ShoppingListItemRow | null> {
  return db
    .prepare(
      `SELECT * FROM shopping_list_items WHERE id = ? AND user_id = ? LIMIT 1`,
    )
    .bind(id, userId)
    .first<ShoppingListItemRow>();
}

export async function createShoppingListItem(
  db: D1Database,
  userId: string,
  input: ShoppingListItemInput,
): Promise<ShoppingListItemRow> {
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  const checked = input.checked ? 1 : 0;
  // Check no longer auto-writes pantry; flag stays 0 until batch sync.
  const hasBeenAdded = 0;
  const note = input.amount_note?.trim() || null;
  const unit = note ? '' : input.unit?.trim() || 'pcs';
  const quantity = note ? 0 : input.quantity;

  await db
    .prepare(
      `INSERT INTO shopping_list_items
        (id, user_id, name, quantity, unit, checked, ingredient_id, has_been_added_to_pantry, created_at, updated_at, amount_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.name,
      String(quantity),
      unit,
      checked,
      input.ingredient_id ?? null,
      hasBeenAdded,
      now,
      now,
      note,
    )
    .run();

  const row = await getShoppingListItem(db, userId, id);
  if (!row) throw new Error('Failed to load created shopping list item');
  return row;
}

function normalizeShoppingUnit(unit: string | null | undefined): string {
  const t = unit?.trim();
  return t ? t : 'pcs';
}

/** Unchecked row with same CI name + unit (merge target for add). Targeted LIMIT 1 query. */
export async function findUncheckedByNameUnitCi(
  db: D1Database,
  userId: string,
  name: string,
  unit: string,
): Promise<ShoppingListItemRow | null> {
  return db
    .prepare(
      `SELECT * FROM shopping_list_items
       WHERE user_id = ? AND checked = 0
         AND name = ? COLLATE NOCASE
         AND COALESCE(NULLIF(TRIM(unit), ''), 'pcs') = ? COLLATE NOCASE
       ORDER BY created_at ASC, rowid ASC LIMIT 1`,
    )
    .bind(userId, name.trim(), normalizeShoppingUnit(unit))
    .first<ShoppingListItemRow>();
}

/**
 * Upsert by canonical ingredient key (cross-language: "Eggs" == "雞蛋") onto an unchecked
 * row: same unit first, else any convertible unit (weight/volume, density, cooked rice ->
 * raw). Incompatible units stay separate. The existing row keeps its display name.
 * Checked-only matches create a new unchecked row (do not revive checked lines).
 */
export async function mergeAddShoppingListItem(
  db: D1Database,
  userId: string,
  input: ShoppingListItemInput,
): Promise<{
  item: ShoppingListItemRow;
  merged: boolean;
  alreadyOnList?: boolean;
  /** Vague placeholder row(s) ('garlic 少許') that this numeric add replaced. */
  replacedVague?: Array<{ name: string; note: string }>;
}> {
  // A vague amount ("醬油（少許）", "salt (to taste)", amount_note, quantity 0 with no unit) never
  // gets a number. If the ingredient is already on the list (any numeric or vague row) that
  // row is left UNCHANGED and reported as already on the list; otherwise a number-less row
  // (quantity 0, unit '', amount_note) is added. The name stays clean.
  const vagueSplit = splitVagueName(input.name.trim());
  const explicitNote = input.amount_note?.trim() || null;
  const noUnitZero = input.quantity === 0 && !(input.unit ?? '').trim();
  const vagueNote =
    vagueSplit?.note ??
    explicitNote ??
    vagueAmountNote(input.unit) ??
    vagueAmountNote(input.quantity) ??
    (noUnitZero ? 'to taste' : null);
  const isVagueInput = !!vagueNote;
  if (vagueNote) {
    input = {
      ...input,
      name: vagueSplit?.base || input.name.trim(),
      quantity: 0,
      unit: '',
      amount_note: vagueNote,
    };
  }
  const unit = isVagueInput ? '' : normalizeShoppingUnit(input.unit);
  const canonicalName = canonicalRiceName(input.name);
  if (canonicalName !== input.name) input = { ...input, name: canonicalName };
  const key = canonicalIngredientKey(input.name, input.canonical_en);
  const { results } = await db
    .prepare(
      `SELECT * FROM shopping_list_items
       WHERE user_id = ? AND checked = 0 ORDER BY created_at ASC, rowid ASC`,
    )
    .bind(userId)
    .all<ShoppingListItemRow>();
  const sameKey = (results ?? []).filter((r) => canonicalIngredientKey(r.name) === key);
  const vagueRows = sameKey.filter(isVagueRow);
  if (isVagueInput) {
    const hit = sameKey.find((r) => !isVagueRow(r)) ?? sameKey[0];
    if (hit) return { item: hit, merged: true, alreadyOnList: true };
    const item = await createShoppingListItem(db, userId, input);
    return { item, merged: false };
  }
  const candidates = sameKey
    .filter((r) => !isVagueRow(r))
    .sort((a, b) => Number(cookState(canonicalRiceName(a.name)) === 'cooked') - Number(cookState(canonicalRiceName(b.name)) === 'cooked'));
  // Same unit first, else any convertible unit; quantities always go through the cooked/raw
  // factor so "白飯（冷飯）600 g" adds 200 g of raw rice.
  const sameUnit = candidates.filter(
    (r) => normalizeShoppingUnit(r.unit).toLowerCase() === unit.toLowerCase(),
  );
  let existing: ShoppingListItemRow | null = null;
  let combined: { qty: number; unit: string } | null = null;
  for (const row of [...sameUnit, ...candidates.filter((r) => !sameUnit.includes(r))]) {
    // Convertible units sum in the row's unit; a count + a mass (3 pcs tomato + 300 g) sum into
    // ONE row in the mass unit via the default per-piece weights.
    const c = combineQuantities(
      { qty: quantityFromRow(row.quantity), unit: normalizeShoppingUnit(row.unit), name: canonicalRiceName(row.name) },
      { qty: input.quantity, unit, name: input.name },
    );
    if (c) {
      existing = row;
      combined = c;
      break;
    }
  }
  if (!existing || !combined) {
    // A real quantity replaces a vague placeholder row (clean name wins).
    const [placeholder, ...extraVague] = vagueRows;
    if (placeholder) {
      for (const v of extraVague) await deleteShoppingListItem(db, userId, v.id);
      const upgraded = await updateShoppingListItem(db, userId, placeholder.id, {
        name: input.name,
        quantity: roundShoppingQuantity(input.quantity, unit),
        unit,
        amount_note: null,
      });
      if (upgraded) {
        return { item: upgraded, merged: true, replacedVague: replacedVagueInfo(vagueRows) };
      }
    }
    const item = await createShoppingListItem(db, userId, { ...input, unit });
    return { item, merged: false };
  }

  for (const v of vagueRows) await deleteShoppingListItem(db, userId, v.id);
  const updated = await updateShoppingListItem(db, userId, existing.id, {
    quantity: roundShoppingQuantity(combined.qty, combined.unit),
    unit: combined.unit,
  });
  if (!updated) {
    throw new Error('Failed to merge shopping list item');
  }
  return {
    item: updated,
    merged: true,
    ...(vagueRows.length ? { replacedVague: replacedVagueInfo(vagueRows) } : {}),
  };
}

function replacedVagueInfo(rows: ShoppingListItemRow[]): Array<{ name: string; note: string }> {
  return rows.map((r) => ({
    name: splitVagueName(r.name)?.base || r.name,
    note: rowVagueNote(r) ?? '',
  }));
}

/**
 * Merge-on-read: collapse existing duplicate rows that share a canonical ingredient key and
 * have convertible units (quantities summed into the oldest row, the rest deleted). Only
 * unchecked, not-yet-pantry-synced rows are touched, so a checked-off line is never revived.
 * Idempotent: a second run finds nothing to merge. Returns how many rows were removed.
 */
export async function collapseShoppingDuplicates(
  db: D1Database,
  userId: string,
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT * FROM shopping_list_items
       WHERE user_id = ? AND checked = 0 AND COALESCE(has_been_added_to_pantry, 0) = 0
       ORDER BY created_at ASC, rowid ASC`,
    )
    .bind(userId)
    .all<ShoppingListItemRow>();
  const byKey = new Map<string, ShoppingListItemRow[]>();
  for (const r of results ?? []) {
    const key = canonicalIngredientKey(r.name);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  // Survivors are raw / plain rows, never a cooked-state line (so quantities stay in raw units).
  const isCooked = (r: ShoppingListItemRow) => cookState(canonicalRiceName(r.name)) === 'cooked';
  for (const [k, rows] of byKey) byKey.set(k, [...rows.filter((r) => !isCooked(r)), ...rows.filter(isCooked)]);
  let removed = 0;
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    // A vague placeholder ("salt (to taste)") is dropped when a real-quantity row exists.
    const isVague = isVagueRow;
    if (group.some((r) => !isVague(r)) && group.some(isVague)) {
      for (const v of group.filter(isVague)) {
        if (await deleteShoppingListItem(db, userId, v.id).then((r) => r.status === 'deleted')) removed += 1;
      }
      group.splice(0, group.length, ...group.filter((r) => !isVague(r)));
      if (group.length < 2) continue;
    }
    // Several vague rows of one ingredient collapse to the first.
    if (group.every(isVague)) {
      for (const v of group.slice(1)) {
        if (await deleteShoppingListItem(db, userId, v.id).then((r) => r.status === 'deleted')) removed += 1;
      }
      continue;
    }
    // Survivors: one per distinct (non-convertible) unit family, in creation order.
    const survivors: Array<{ row: ShoppingListItemRow; qty: number; unit: string; touched: boolean }> = [];
    for (const row of group) {
      const qty = quantityFromRow(row.quantity);
      let target: (typeof survivors)[number] | null = null;
      for (const sv of survivors) {
        const c = combineQuantities(
          { qty: sv.qty, unit: sv.unit, name: canonicalRiceName(sv.row.name) },
          { qty, unit: normalizeShoppingUnit(row.unit), name: canonicalRiceName(row.name) },
        );
        if (c) {
          sv.qty = c.qty;
          sv.unit = c.unit;
          target = sv;
          break;
        }
      }
      if (!target) {
        survivors.push({ row, qty, unit: normalizeShoppingUnit(row.unit), touched: false });
        continue;
      }
      target.touched = true;
      if (await deleteShoppingListItem(db, userId, row.id).then((r) => r.status === 'deleted')) removed += 1;
    }
    for (const s of survivors) {
      if (!s.touched) continue;
      await updateShoppingListItem(db, userId, s.row.id, {
        quantity: roundShoppingQuantity(s.qty, s.unit),
        unit: s.unit,
      });
    }
  }
  return removed;
}

export class VersionConflictError extends Error {
  current: ShoppingListItemRow;

  constructor(current: ShoppingListItemRow) {
    super('Version conflict');
    this.name = 'VersionConflictError';
    this.current = current;
  }
}

export type DeleteShoppingResult =
  | { status: 'deleted' }
  | { status: 'not_found' }
  | { status: 'conflict'; item: ShoppingListItemRow };

export async function updateShoppingListItem(
  db: D1Database,
  userId: string,
  id: string,
  patch: ShoppingListItemPatch,
  expectedVersion?: number,
): Promise<ShoppingListItemRow | null> {
  const existing = await getShoppingListItem(db, userId, id);
  if (!existing) return null;
  const currentVersion = existing.version ?? 1;
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    throw new VersionConflictError(existing);
  }

  const name = patch.name ?? existing.name;
  const quantity =
    patch.quantity !== undefined
      ? patch.quantity
      : quantityFromRow(existing.quantity);
  const unit = patch.unit ?? existing.unit ?? 'pcs';
  const checked =
    patch.checked !== undefined ? (patch.checked ? 1 : 0) : existing.checked;
  const ingredientId =
    patch.ingredient_id !== undefined
      ? (patch.ingredient_id ?? null)
      : existing.ingredient_id;

  // Preserve sync flag; check/uncheck no longer mutates pantry.
  const hasBeenAdded = flagFromRow(existing) ? 1 : 0;

  const now = nowUnixSeconds();

  const result = await db
    .prepare(
      `UPDATE shopping_list_items
       SET name = ?, quantity = ?, unit = ?, checked = ?, ingredient_id = ?, has_been_added_to_pantry = ?, updated_at = ?, version = COALESCE(version, 1) + 1
       WHERE id = ? AND user_id = ? AND COALESCE(version, 1) = ?`,
    )
    .bind(
      name,
      String(quantity),
      unit,
      checked,
      ingredientId,
      hasBeenAdded,
      now,
      id,
      userId,
      currentVersion,
    )
    .run();

  if ((result.meta?.changes ?? 0) === 0) {
    const current = await getShoppingListItem(db, userId, id);
    if (!current) return null;
    throw new VersionConflictError(current);
  }
  // A numeric quantity update clears a leftover note unless the caller sets one explicitly.
  const noteToWrite =
    patch.amount_note !== undefined
      ? patch.amount_note
      : quantity > 0 && existing.amount_note
        ? null
        : undefined;
  if (noteToWrite !== undefined) {
    await db
      .prepare(`UPDATE shopping_list_items SET amount_note = ? WHERE id = ? AND user_id = ?`)
      .bind(noteToWrite, id, userId)
      .run();
  }
  return getShoppingListItem(db, userId, id);
}

export async function deleteShoppingListItem(
  db: D1Database,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<DeleteShoppingResult> {
  const existing = await getShoppingListItem(db, userId, id);
  if (!existing) return { status: 'not_found' };
  const currentVersion = existing.version ?? 1;
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    return { status: 'conflict', item: existing };
  }
  const result =
    expectedVersion === undefined
      ? await db
          .prepare(
            `DELETE FROM shopping_list_items WHERE id = ? AND user_id = ?`,
          )
          .bind(id, userId)
          .run()
      : await db
          .prepare(
            `DELETE FROM shopping_list_items
             WHERE id = ? AND user_id = ? AND COALESCE(version, 1) = ?`,
          )
          .bind(id, userId, expectedVersion)
          .run();
  if ((result.meta?.changes ?? 0) > 0) return { status: 'deleted' };
  const current = await getShoppingListItem(db, userId, id);
  if (!current) return { status: 'not_found' };
  return { status: 'conflict', item: current };
}

export function assertBatchSize(count: number): string | null {
  if (count <= 0) return 'items is required';
  if (count > MAX_BATCH) return `At most ${MAX_BATCH} items allowed`;
  return null;
}

/** Prefetch the user's shopping rows for `ids` with chunked IN queries (superset-safe). */
async function loadShoppingRows(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Map<string, ShoppingListItemRow>> {
  const wanted = new Set(ids);
  const rows = await selectInChunks<ShoppingListItemRow>(
    db,
    ids,
    (ph) => `SELECT * FROM shopping_list_items WHERE user_id = ? AND id IN (${ph})`,
    [userId],
  );
  const map = new Map<string, ShoppingListItemRow>();
  for (const row of rows) {
    if (wanted.has(row.id) && row.user_id === userId) map.set(row.id, { ...row });
  }
  return map;
}

/** Count <-> mass via default piece weights (pantry check-off); null when not applicable. */
function countMassQty(qty: number, from: string | null | undefined, to: string | null | undefined, name: string): number | null {
  const kf = unitKind(from);
  const kt = unitKind(to);
  if (kf === 'count' && kt === 'weight') {
    const per = gramsPerCountUnit(name, from);
    return per == null ? null : standardConvert(qty * per, 'g', canonicalUnit(to));
  }
  if (kf === 'weight' && kt === 'count') {
    const per = gramsPerCountUnit(name, to);
    const g = standardConvert(qty, canonicalUnit(from), 'g');
    return per == null || g == null ? null : g / per;
  }
  return null;
}

/** Quantity in the pantry row's unit, including count <-> mass for known ingredients. */
function pantryQty(qty: number, from: string | null | undefined, to: string | null | undefined, name: string): number {
  return countMassQty(qty, from, to, name) ?? quantityInPantryUnit(qty, from, to);
}

/** In-memory pantry used while a batch is planned; mirrors the rows the batch will write. */
class PantryWorkingSet {
  private rows: PantryItemRow[];

  constructor(rows: PantryItemRow[]) {
    this.rows = rows.map((r) => ({ ...r }));
  }

  findByNameCi(name: string, unit?: string | null): PantryItemRow | null {
    const lower = name.toLowerCase();
    const exact = this.rows.find((r) => r.name.toLowerCase() === lower);
    if (exact) return exact;
    // Same ingredient in another language/spelling, only with compatible units.
    const key = canonicalIngredientKey(name);
    return (
      this.rows.find(
        (r) =>
          canonicalIngredientKey(r.name) === key &&
          (unitsCompatible(r.unit, unit) || countMassQty(1, unit, r.unit, name) != null),
      ) ?? null
    );
  }

  findByIngredientId(ingredientId: string): PantryItemRow | null {
    return this.rows.find((r) => r.ingredient_id === ingredientId) ?? null;
  }

  add(row: PantryItemRow): void {
    this.rows.push(row);
  }

  remove(row: PantryItemRow): void {
    const i = this.rows.indexOf(row);
    if (i >= 0) this.rows.splice(i, 1);
  }
}

/** Same merge-add semantics as mergeAddPantryItem, planned in memory. */
function planPantryMergeAdd(
  db: D1Database,
  userId: string,
  pantry: PantryWorkingSet,
  input: { name: string; quantity: number; unit: string; ingredient_id?: string },
  now: number,
  writes: D1PreparedStatement[],
): void {
  const existing = pantry.findByNameCi(input.name, input.unit);
  if (!existing) {
    const row: PantryItemRow = {
      id: crypto.randomUUID(),
      user_id: userId,
      name: input.name,
      quantity: String(input.quantity),
      unit: input.unit,
      notes: null,
      ingredient_id: input.ingredient_id ?? null,
      created_at: now,
      updated_at: now,
    };
    writes.push(insertPantryStatement(db, row));
    pantry.add(row);
    return;
  }
  const existingQty = quantityFromRow(existing.quantity);
  const hasUnit = Boolean(existing.unit?.trim());
  const unit = hasUnit ? existing.unit : input.unit || 'pcs';
  const addQty = hasUnit
    ? pantryQty(input.quantity, input.unit, existing.unit, input.name)
    : input.quantity;
  existing.quantity = String(existingQty + addQty);
  existing.unit = unit;
  existing.updated_at = now;
  writes.push(updatePantryRowStatement(db, existing));
}

/**
 * Undo of the check-off sync. If the check-off created the pantry row (or merged the full
 * remaining quantity), the quantity reaches zero and the row is deleted — never leave a
 * "0 pcs" ghost. If it merged into an existing row, the previous quantity is restored.
 */
function planPantryUndo(
  db: D1Database,
  userId: string,
  pantry: PantryWorkingSet,
  name: string,
  quantity: number,
  unit: string,
  ingredientId: string | null,
  now: number,
  writes: D1PreparedStatement[],
): void {
  const row =
    (ingredientId ? pantry.findByIngredientId(ingredientId) : null) ??
    pantry.findByNameCi(name);
  if (!row) return;
  const available = quantityFromRow(row.quantity);
  const remove = pantryQty(quantity, unit, row.unit, name);
  const newQty = available - remove;
  if (newQty <= 1e-9) {
    writes.push(
      db.prepare(`DELETE FROM pantry_items WHERE id = ? AND user_id = ?`).bind(row.id, userId),
    );
    pantry.remove(row);
    return;
  }
  row.quantity = String(newQty);
  row.updated_at = now;
  writes.push(updatePantryRowStatement(db, row));
}

function setSyncedFlagStatement(
  db: D1Database,
  userId: string,
  id: string,
  flag: 0 | 1,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE shopping_list_items
       SET has_been_added_to_pantry = ?, updated_at = ?, version = COALESCE(version, 1) + 1
       WHERE id = ? AND user_id = ?`,
    )
    .bind(flag, now, id, userId);
}

/**
 * Batch check-off sync: prefetch shopping + pantry rows with IN queries, decide everything in
 * memory (items are processed in order, so later items see earlier items' pantry changes),
 * then commit all writes in a single db.batch.
 */
export async function syncItemsToPantry(
  db: D1Database,
  userId: string,
  items: SyncToPantryItemInput[],
): Promise<SyncToPantryResult> {
  const synced: ShoppingListItemDto[] = [];
  const skipped: SyncSkip[] = [];
  const rows = await loadShoppingRows(
    db,
    userId,
    items.map((i) => i.id),
  );
  const pantry = new PantryWorkingSet(
    await listPantryMatching(db, userId, {
      names: [...rows.values()].map((r) => r.name),
      ingredientIds: [],
    }),
  );
  const writes: D1PreparedStatement[] = [];
  const now = nowUnixSeconds();

  for (const item of items) {
    const row = rows.get(item.id);
    if (!row) {
      skipped.push({ id: item.id, reason: 'not_found' });
      continue;
    }
    if (flagFromRow(row)) {
      skipped.push({ id: item.id, reason: 'already_synced' });
      continue;
    }
    if (row.checked !== 1) {
      skipped.push({ id: item.id, reason: 'not_checked' });
      continue;
    }

    const quantity =
      item.quantity !== undefined
        ? item.quantity
        : quantityFromRow(row.quantity);
    if (!Number.isFinite(quantity)) {
      skipped.push({ id: item.id, reason: 'invalid_quantity' });
      continue;
    }
    const unit =
      item.unit !== undefined && item.unit.trim()
        ? item.unit.trim()
        : (row.unit ?? 'pcs');

    // A vague row ("to taste") has nothing to put into the pantry: only the flag flips.
    const vague = isVagueRow(row);
    if (!vague) {
      planPantryMergeAdd(
        db,
        userId,
        pantry,
        {
          name: row.name,
          quantity,
          unit,
          ...(row.ingredient_id ? { ingredient_id: row.ingredient_id } : {}),
        },
        now,
        writes,
      );
    }

    // Persist optional qty/unit overrides on the shopping row so unsync matches.
    if (!vague && (item.quantity !== undefined || item.unit !== undefined)) {
      writes.push(
        db
          .prepare(
            `UPDATE shopping_list_items
             SET quantity = ?, unit = ?, has_been_added_to_pantry = 1, updated_at = ?, version = COALESCE(version, 1) + 1
             WHERE id = ? AND user_id = ?`,
          )
          .bind(String(quantity), unit, now, item.id, userId),
      );
      row.quantity = String(quantity);
      row.unit = unit;
    } else {
      writes.push(setSyncedFlagStatement(db, userId, item.id, 1, now));
    }
    row.has_been_added_to_pantry = 1;
    row.updated_at = now;
    row.version = (row.version ?? 1) + 1;
    synced.push(toShoppingListItemDto(row));
  }

  if (writes.length > 0) await db.batch(writes);
  return { synced, skipped };
}

export async function unsyncItemsFromPantry(
  db: D1Database,
  userId: string,
  itemIds: string[],
): Promise<UnsyncFromPantryResult> {
  const unsynced: ShoppingListItemDto[] = [];
  const skipped: SyncSkip[] = [];
  const rows = await loadShoppingRows(db, userId, itemIds);
  const syncedRows = [...rows.values()].filter(flagFromRow);
  const pantry = new PantryWorkingSet(
    await listPantryMatching(db, userId, {
      names: syncedRows.map((r) => r.name),
      ingredientIds: syncedRows.flatMap((r) => (r.ingredient_id ? [r.ingredient_id] : [])),
    }),
  );
  const writes: D1PreparedStatement[] = [];
  const now = nowUnixSeconds();

  for (const id of itemIds) {
    const row = rows.get(id);
    if (!row) {
      skipped.push({ id, reason: 'not_found' });
      continue;
    }
    if (!flagFromRow(row)) {
      skipped.push({ id, reason: 'not_synced' });
      continue;
    }

    if (!isVagueRow(row)) {
      planPantryUndo(
        db,
        userId,
        pantry,
        row.name,
        quantityFromRow(row.quantity),
        row.unit ?? 'pcs',
        row.ingredient_id,
        now,
        writes,
      );
    }
    writes.push(setSyncedFlagStatement(db, userId, id, 0, now));
    row.has_been_added_to_pantry = 0;
    row.updated_at = now;
    row.version = (row.version ?? 1) + 1;
    unsynced.push(toShoppingListItemDto(row));
  }

  if (writes.length > 0) await db.batch(writes);
  return { unsynced, skipped };
}

export type ShoppingReconcileResult = { removedRows: number; reducedRows: number };

/** Stored precision for shopping sums: kitchen rounding (up, never under-buy); big units keep 2 decimals. */
function roundShoppingQuantity(qty: number, unit: string | null | undefined): number {
  const u = (unit ?? '').trim().toLowerCase();
  if (u === 'kg' || u === 'l' || u === 'oz' || u === 'lb') return Math.round(qty * 100) / 100;
  return roundKitchenQuantity(qty, unit, 'up');
}

/**
 * Subtract ingredient quantities (e.g. of meals that were just replaced) from UNCHECKED
 * shopping rows with the same canonical key, converting units (weight/volume/density and
 * count <-> mass via per-piece weights). Rows that reach <= 0 are deleted; checked rows and
 * rows already synced to the pantry are never touched. Vague placeholders are left alone.
 */
export async function subtractIngredientsFromShoppingList(
  db: D1Database,
  userId: string,
  ingredients: ReadonlyArray<{ name: string; quantity: number; unit: string | null | undefined }>,
): Promise<ShoppingReconcileResult> {
  const out: ShoppingReconcileResult = { removedRows: 0, reducedRows: 0 };
  const wanted = ingredients.filter((i) => i.quantity > 0 && i.name.trim());
  if (wanted.length === 0) return out;
  const { results } = await db
    .prepare(
      `SELECT * FROM shopping_list_items
       WHERE user_id = ? AND checked = 0 AND COALESCE(has_been_added_to_pantry, 0) = 0
       ORDER BY created_at ASC, rowid ASC`,
    )
    .bind(userId)
    .all<ShoppingListItemRow>();
  const rows = (results ?? []).filter((r) => !isVagueRow(r));
  const left = new Map<string, number>(rows.map((r) => [r.id, quantityFromRow(r.quantity)]));
  const touched = new Set<string>();
  for (const ing of wanted) {
    const key = canonicalIngredientKey(ing.name);
    let remaining = ing.quantity;
    const remUnit = normalizeShoppingUnit(ing.unit);
    for (const row of rows) {
      if (remaining <= 1e-9) break;
      if (canonicalIngredientKey(row.name) !== key) continue;
      const have = left.get(row.id) ?? 0;
      if (have <= 0) continue;
      const rowUnit = normalizeShoppingUnit(row.unit);
      const rowName = canonicalRiceName(row.name);
      const inRow = convertQtyAcrossKinds(remaining, remUnit, rowUnit, canonicalRiceName(ing.name), rowName);
      if (inRow == null) continue;
      const take = Math.min(have, inRow);
      left.set(row.id, have - take);
      touched.add(row.id);
      // What is still to subtract, expressed back in the ingredient's unit.
      const back = inRow > 0 ? remaining * (1 - take / inRow) : 0;
      remaining = back;
    }
  }
  for (const row of rows) {
    if (!touched.has(row.id)) continue;
    const q = left.get(row.id) ?? 0;
    const unit = normalizeShoppingUnit(row.unit);
    const rounded = q > 1e-9 ? roundShoppingQuantity(q, unit) : 0;
    if (rounded <= 0) {
      if ((await deleteShoppingListItem(db, userId, row.id)).status === 'deleted') out.removedRows += 1;
    } else if (await updateShoppingListItem(db, userId, row.id, { quantity: rounded })) {
      out.reducedRows += 1;
    }
  }
  return out;
}
