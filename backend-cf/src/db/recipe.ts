import { nowUnixSeconds } from '../lib/time';
import { ensureUncategorizedFolder } from './folder';
import { normalizeIngredientLine, readRowAmount } from './ingredient-identity';
import { selectInChunks, type PageParams } from './sql-utils';

export type RecipeRow = {
  id: string;
  user_id: string;
  folder_id: string | null;
  meal_name: string;
  instructions: string;
  image_url: string | null;
  image_public_id: string | null;
  created_at: number | null;
  updated_at: number | null;
};

export type RecipeIngredientRow = {
  id: string;
  recipe_id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  ingredient_id: string | null;
  sort_order: number;
  /** Vague amount ("少許"); such rows have quantity 0, unit '' and a CLEAN name. */
  amount_note?: string | null;
  canonical_key?: string | null;
};

export type RecipeIngredientDto = {
  name: string;
  quantity: number;
  unit: string;
  ingredient_id?: string;
  /** Present for vague amounts ("少許", "to taste"): quantity is 0 and must not be shown as a number. */
  amount_note?: string;
};

export type RecipeDto = {
  id: string;
  folder_id: string;
  meal_name: string;
  instructions: string[];
  ingredients: RecipeIngredientDto[];
  image: { url: string; public_id: string } | null;
};

export type RecipeIngredientInput = {
  name: string;
  quantity: number;
  unit: string;
  ingredient_id?: string;
  /** Vague amount ("少許", "to taste"). Clean `name` + note; stored in recipe_ingredients.amount_note. */
  amount_note?: string;
  /** Optional english singular key from the model; stored as canonical_key. */
  canonical_en?: string;
};

export type RecipeInput = {
  meal_name: string;
  folder_id?: string;
  instructions: string | string[];
  ingredients: RecipeIngredientInput[];
  image_url?: string;
  image_public_id?: string;
};

export type RecipePatch = Partial<Omit<RecipeInput, 'ingredients'>> & {
  ingredients?: RecipeIngredientInput[];
};

function quantityFromRow(raw: string | null): number {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** A serving-size line that older saves put in front of the steps ("Serves 2."). */
const SERVES_LINE_RE = /^Serves\s+(\d+)\.?$/i;

/** Servings from a leading "Serves N." line, else null. */
export function servesFromLines(lines: readonly string[]): number | null {
  const m = SERVES_LINE_RE.exec((lines[0] ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** Drop a leading "Serves N." line: it is not a cooking step. */
export function stripServesLine(lines: string[]): string[] {
  return SERVES_LINE_RE.test((lines[0] ?? '').trim()) ? lines.slice(1) : lines;
}

/** Splits "1. a 2. b 3. c" (one line) at each numbered marker; null when it is not that shape. */
function splitInlineNumbered(line: string): string[] | null {
  const markers = [...line.matchAll(/(?:^|\s)(\d{1,2})[.)、]\s*(?=\S)/g)];
  if (markers.length < 2 || markers[0]!.index !== 0) return null;
  // Must be numbered 1, 2, 3, ... in order (so "add 2. 5 cups" style prose is left alone).
  if (!markers.every((m, i) => Number(m[1]) === i + 1)) return null;
  const parts: string[] = [];
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i]!.index! + markers[i]![0].length;
    const end = i + 1 < markers.length ? markers[i + 1]!.index! : line.length;
    const part = line.slice(start, end).trim();
    if (part) parts.push(part);
  }
  return parts.length >= 2 ? parts : null;
}

/**
 * THE step normaliser. Accepts a string (\n, \r\n, or "1. a 2. b 3. c" on one line) or a
 * string[] and returns clean step lines; the API response is always string[].
 */
export function instructionsFromText(raw: string | readonly string[]): string[] {
  const lines = (Array.isArray(raw) ? [...raw] : String(raw ?? '').split(/\r\n|\r|\n/))
    .flatMap((l) => String(l).split(/\r\n|\r|\n/))
    .map((s) => s.trim())
    .filter(Boolean);
  const out = lines.length === 1 ? (splitInlineNumbered(lines[0]!) ?? lines) : lines;
  return stripServesLine(out);
}

export function instructionsToText(instructions: string | string[]): string {
  return instructionsFromText(instructions ?? '').join('\n');
}

function toIngredientDto(row: RecipeIngredientRow): RecipeIngredientDto {
  const quantity = quantityFromRow(row.quantity);
  // amount_note wins; a legacy "name（少許）" suffix is only a fallback for old rows.
  const amount = readRowAmount(row);
  // Vague lines expose a CLEAN name + amount_note, quantity 0 and unit '' (never "name（少許）0").
  const dto: RecipeIngredientDto = amount.note
    ? { name: amount.name, quantity: 0, unit: '', amount_note: amount.note }
    : { name: row.name, quantity, unit: row.unit ?? 'pcs' };
  if (row.ingredient_id) dto.ingredient_id = row.ingredient_id;
  return dto;
}

export function toRecipeDto(
  row: RecipeRow,
  ingredientRows: RecipeIngredientRow[],
): RecipeDto {
  const image =
    row.image_url && row.image_public_id
      ? { url: row.image_url, public_id: row.image_public_id }
      : row.image_url
        ? { url: row.image_url, public_id: '' }
        : null;

  return {
    id: row.id,
    folder_id: row.folder_id ?? '',
    meal_name: row.meal_name,
    instructions: instructionsFromText(row.instructions),
    ingredients: ingredientRows
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(toIngredientDto),
    image,
  };
}

export async function listRecipeIngredientRows(
  db: D1Database,
  recipeId: string,
): Promise<RecipeIngredientRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM recipe_ingredients WHERE recipe_id = ? ORDER BY sort_order ASC, rowid ASC`,
    )
    .bind(recipeId)
    .all<RecipeIngredientRow>();
  return result.results ?? [];
}

export async function listRecipes(
  db: D1Database,
  userId: string,
  query?: string,
  page?: PageParams | null,
): Promise<RecipeRow[]> {
  const q = query?.trim();
  // Optional paging keeps a stable order via an id tie-breaker; unpaged SQL is unchanged.
  const tail = page ? ' ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?' : ' ORDER BY created_at ASC, id ASC';
  const sql = q
    ? `SELECT * FROM recipes
       WHERE user_id = ? AND INSTR(LOWER(meal_name), LOWER(?)) > 0${tail}`
    : `SELECT * FROM recipes WHERE user_id = ?${tail}`;
  const binds: unknown[] = q ? [userId, q] : [userId];
  if (page) binds.push(page.limit, page.offset);
  const result = await db.prepare(sql).bind(...binds).all<RecipeRow>();
  return result.results ?? [];
}

export async function countRecipes(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM recipes WHERE user_id = ?`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function getRecipe(
  db: D1Database,
  userId: string,
  id: string,
): Promise<RecipeRow | null> {
  return db
    .prepare(`SELECT * FROM recipes WHERE id = ? AND user_id = ? LIMIT 1`)
    .bind(id, userId)
    .first<RecipeRow>();
}

function buildIngredientRows(
  recipeId: string,
  ingredients: RecipeIngredientInput[],
): RecipeIngredientRow[] {
  return ingredients.map((ing, i) => {
    // Clean name + amount_note + canonical_key (accepts an old-style "（少許）" suffix on input).
    const line = normalizeIngredientLine(ing, { defaultUnit: '' });
    return {
      id: crypto.randomUUID(),
      recipe_id: recipeId,
      name: line.name,
      quantity: String(line.quantity),
      unit: line.unit,
      ingredient_id: ing.ingredient_id ?? null,
      sort_order: i,
      amount_note: line.amount_note,
      canonical_key: line.canonical_key,
    };
  });
}

function insertIngredientStatements(
  db: D1Database,
  rows: RecipeIngredientRow[],
): D1PreparedStatement[] {
  return rows.map((r) =>
    db
      .prepare(
        `INSERT INTO recipe_ingredients
          (id, recipe_id, name, quantity, unit, ingredient_id, sort_order, amount_note, canonical_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        r.id,
        r.recipe_id,
        r.name,
        r.quantity,
        r.unit,
        r.ingredient_id,
        r.sort_order,
        r.amount_note ?? null,
        r.canonical_key ?? null,
      ),
  );
}

/** One grouped query (chunked IN) instead of one query per recipe. Ordered by sort_order. */
export async function listIngredientRowsForRecipes(
  db: D1Database,
  recipeIds: string[],
): Promise<Map<string, RecipeIngredientRow[]>> {
  const rows = await selectInChunks<RecipeIngredientRow>(
    db,
    recipeIds,
    (ph) =>
      `SELECT * FROM recipe_ingredients WHERE recipe_id IN (${ph}) ORDER BY sort_order ASC, rowid ASC`,
  );
  const grouped = new Map<string, RecipeIngredientRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.recipe_id);
    if (list) list.push(row);
    else grouped.set(row.recipe_id, [row]);
  }
  return grouped;
}

export async function createRecipe(
  db: D1Database,
  userId: string,
  input: RecipeInput,
): Promise<RecipeDto> {
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  const folderId = input.folder_id?.trim() || (await ensureUncategorizedFolder(db, userId));
  const row: RecipeRow = {
    id,
    user_id: userId,
    folder_id: folderId,
    meal_name: input.meal_name,
    instructions: instructionsToText(input.instructions),
    image_url: input.image_url ?? null,
    image_public_id: input.image_public_id ?? null,
    created_at: now,
    updated_at: now,
  };
  const ingredientRows = buildIngredientRows(id, input.ingredients ?? []);

  // One atomic batch: recipe row + every ingredient.
  await db.batch([
    db
      .prepare(
        `INSERT INTO recipes
          (id, user_id, folder_id, meal_name, instructions, image_url, image_public_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        row.id,
        row.user_id,
        row.folder_id,
        row.meal_name,
        row.instructions,
        row.image_url,
        row.image_public_id,
        now,
        now,
      ),
    ...insertIngredientStatements(db, ingredientRows),
  ]);

  return toRecipeDto(row, ingredientRows);
}

export async function updateRecipe(
  db: D1Database,
  userId: string,
  id: string,
  patch: RecipePatch,
): Promise<RecipeDto | null> {
  const existing = await getRecipe(db, userId, id);
  if (!existing) return null;

  const row: RecipeRow = {
    ...existing,
    meal_name: patch.meal_name ?? existing.meal_name,
    folder_id:
      patch.folder_id !== undefined ? (patch.folder_id ?? null) : existing.folder_id,
    instructions:
      patch.instructions !== undefined
        ? instructionsToText(patch.instructions)
        : existing.instructions,
    image_url: patch.image_url !== undefined ? patch.image_url : existing.image_url,
    image_public_id:
      patch.image_public_id !== undefined ? patch.image_public_id : existing.image_public_id,
    updated_at: nowUnixSeconds(),
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE recipes
         SET folder_id = ?, meal_name = ?, instructions = ?,
             image_url = ?, image_public_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        row.folder_id,
        row.meal_name,
        row.instructions,
        row.image_url,
        row.image_public_id,
        row.updated_at,
        id,
        userId,
      ),
  ];

  let ingredientRows: RecipeIngredientRow[];
  if (patch.ingredients !== undefined) {
    ingredientRows = buildIngredientRows(id, patch.ingredients);
    // DELETE + inserts in the same batch (atomic: never leaves a recipe without ingredients).
    statements.push(
      db.prepare(`DELETE FROM recipe_ingredients WHERE recipe_id = ?`).bind(id),
      ...insertIngredientStatements(db, ingredientRows),
    );
    await db.batch(statements);
  } else {
    await db.batch(statements);
    ingredientRows = await listRecipeIngredientRows(db, id);
  }

  return toRecipeDto(row, ingredientRows);
}

export async function deleteRecipe(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const existing = await getRecipe(db, userId, id);
  if (!existing) return false;

  await db
    .prepare(`DELETE FROM recipe_ingredients WHERE recipe_id = ?`)
    .bind(id)
    .run();
  const result = await db
    .prepare(`DELETE FROM recipes WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Rows with NULL/'' folder_id (older recipes) are shown in the Uncategorized folder. */
export async function withDefaultFolder(
  db: D1Database,
  userId: string,
  rows: RecipeRow[],
): Promise<RecipeRow[]> {
  if (!rows.some((r) => !r.folder_id)) return rows;
  const folderId = await ensureUncategorizedFolder(db, userId);
  return rows.map((r) => (r.folder_id ? r : { ...r, folder_id: folderId }));
}

export async function getRecipeDto(
  db: D1Database,
  userId: string,
  id: string,
): Promise<RecipeDto | null> {
  const row = await getRecipe(db, userId, id);
  if (!row) return null;
  const [withFolder] = await withDefaultFolder(db, userId, [row]);
  const ingredients = await listRecipeIngredientRows(db, id);
  return toRecipeDto(withFolder!, ingredients);
}
