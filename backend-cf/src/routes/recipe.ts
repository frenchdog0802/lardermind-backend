import { Hono } from 'hono';
import { fail, ok } from '../lib/api-response';
import type { Env } from '../env';
import type { AuthVariables } from '../middleware/auth';
import { requireAuth } from '../middleware/auth';
import {
  createRecipe,
  deleteRecipe,
  getRecipeDto,
  listIngredientRowsForRecipes,
  listRecipes,
  toRecipeDto,
  updateRecipe,
  withDefaultFolder,
  type RecipeIngredientInput,
  type RecipeInput,
  type RecipePatch,
} from '../db/recipe';
import { parsePage } from '../db/sql-utils';
import { resolveEntitlement } from '../db/subscriptions';
import { findUserById } from '../db/users';
import { estimateAndStoreRecipeNutrition } from '../db/recipe-nutrition';
import {
  AuthRateLimitError,
  NUTRITION_LIMITS_PER_USER,
  assertAuthAllowed,
} from '../db/auth-rate-limit';
import { ErrorCodes } from '../lib/error-codes';
import {
  autoAttachRecipePhoto,
  generateOrGetRecipePhoto,
} from '../lib/recipe-photo';
import { parseServings, parseUserNutrition } from '../lib/nutrition';

export const recipeRoutes = new Hono<{
  Bindings: Env;
  Variables: AuthVariables;
}>();

recipeRoutes.use('/api/recipe', requireAuth);
recipeRoutes.use('/api/recipe/*', requireAuth);

type LooseRecord = Record<string, unknown>;

function asRecord(value: unknown): LooseRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as LooseRecord)
    : null;
}

function parseQuantity(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseIngredients(raw: unknown): RecipeIngredientInput[] {
  if (!Array.isArray(raw)) return [];
  const result: RecipeIngredientInput[] = [];
  for (const item of raw) {
    const row = asRecord(item);
    if (!row) continue;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!name) continue;
    const note = typeof row.amount_note === 'string' ? row.amount_note.trim() : '';
    const quantity = parseQuantity(row.quantity) ?? (note ? 0 : null);
    if (quantity === null) continue;
    const unit =
      typeof row.unit === 'string' && row.unit.trim() ? row.unit.trim() : note ? '' : 'pcs';
    const ing: RecipeIngredientInput = { name, quantity, unit };
    if (note) ing.amount_note = note;
    if (typeof row.canonical_en === 'string' && row.canonical_en.trim()) ing.canonical_en = row.canonical_en.trim();
    if (typeof row.ingredient_id === 'string' && row.ingredient_id.trim()) {
      ing.ingredient_id = row.ingredient_id.trim();
    }
    result.push(ing);
  }
  return result;
}

function parseImage(
  root: LooseRecord,
): { image_url?: string; image_public_id?: string } {
  const image = asRecord(root.image);
  if (image) {
    const out: { image_url?: string; image_public_id?: string } = {};
    if (typeof image.url === 'string') out.image_url = image.url;
    if (typeof image.public_id === 'string') {
      out.image_public_id = image.public_id;
    }
    return out;
  }
  const out: { image_url?: string; image_public_id?: string } = {};
  if (typeof root.image_url === 'string') out.image_url = root.image_url;
  if (typeof root.image_public_id === 'string') {
    out.image_public_id = root.image_public_id;
  }
  return out;
}

type NutritionFields = Pick<RecipeInput, 'servings' | 'nutrition' | 'nutrition_source'>;

/** servings / nutrition from a body; undefined = absent, null = explicit clear (PUT only). */
function parseNutritionFields(
  root: LooseRecord,
  allowClear: boolean,
): { ok: true; value: NutritionFields } | { ok: false; message: string } {
  const value: NutritionFields = {};
  if (root.servings !== undefined) {
    if (root.servings === null && allowClear) {
      value.servings = null;
    } else {
      const n = parseServings(root.servings);
      if (n === null) return { ok: false, message: 'servings must be a whole number from 1 to 100' };
      value.servings = n;
    }
  }
  if (root.nutrition !== undefined) {
    if (root.nutrition === null) {
      if (allowClear) value.nutrition = null;
    } else {
      const parsed = parseUserNutrition(root.nutrition);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      value.nutrition = parsed.value;
      value.nutrition_source = 'user';
    }
  }
  return { ok: true, value };
}

function parseCreateInput(
  body: unknown,
): { ok: true; value: RecipeInput } | { ok: false; message: string } {
  const root = asRecord(body);
  if (!root) return { ok: false, message: 'Invalid body' };

  const mealName =
    typeof root.meal_name === 'string' ? root.meal_name.trim() : '';
  if (!mealName) return { ok: false, message: 'meal_name is required' };

  const value: RecipeInput = {
    meal_name: mealName,
    instructions:
      typeof root.instructions === 'string' || Array.isArray(root.instructions)
        ? (root.instructions as string | string[])
        : '',
    ingredients: parseIngredients(root.ingredients),
  };

  if (typeof root.folder_id === 'string' && root.folder_id.trim()) {
    value.folder_id = root.folder_id.trim();
  }

  const extra = parseNutritionFields(root, false);
  if (!extra.ok) return { ok: false, message: extra.message };
  Object.assign(value, extra.value);

  const image = parseImage(root);
  if (image.image_url) value.image_url = image.image_url;
  if (image.image_public_id) value.image_public_id = image.image_public_id;

  return { ok: true, value };
}

function parsePatchInput(
  body: unknown,
): { ok: true; value: RecipePatch } | { ok: false; message: string } {
  const root = asRecord(body);
  if (!root) return { ok: false, message: 'Invalid body' };
  const patch: RecipePatch = {};

  if (root.meal_name !== undefined) {
    if (typeof root.meal_name !== 'string' || !root.meal_name.trim()) {
      return { ok: false, message: 'meal_name is required' };
    }
    patch.meal_name = root.meal_name.trim();
  }
  if (root.folder_id !== undefined) {
    patch.folder_id =
      typeof root.folder_id === 'string' ? root.folder_id.trim() : '';
  }
  if (root.instructions !== undefined) {
    patch.instructions =
      typeof root.instructions === 'string' || Array.isArray(root.instructions)
        ? (root.instructions as string | string[])
        : '';
  }
  if (root.ingredients !== undefined) {
    patch.ingredients = parseIngredients(root.ingredients);
  }

  const extra = parseNutritionFields(root, true);
  if (!extra.ok) return { ok: false, message: extra.message };
  Object.assign(patch, extra.value);

  const image = parseImage(root);
  if (image.image_url !== undefined) patch.image_url = image.image_url;
  if (image.image_public_id !== undefined) {
    patch.image_public_id = image.image_public_id;
  }
  if (root.image_url !== undefined && typeof root.image_url === 'string') {
    patch.image_url = root.image_url;
  }

  return { ok: true, value: patch };
}

recipeRoutes.get('/api/recipe', async (c) => {
  const userId = c.get('userId');
  const page = parsePage(c.req.query('limit'), c.req.query('cursor'));
  if (!page.ok) return c.json(fail(page.message), 400);
  const rows = await withDefaultFolder(
    c.env.DB,
    userId,
    await listRecipes(c.env.DB, userId, c.req.query('q'), page.value),
  );
  const byRecipe = await listIngredientRowsForRecipes(
    c.env.DB,
    rows.map((r) => r.id),
  );
  const dtos = rows.map((row) => toRecipeDto(row, byRecipe.get(row.id) ?? []));
  return c.json(ok(dtos));
});

recipeRoutes.post('/api/recipe', async (c) => {
  const userId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(fail('Invalid JSON'), 400);
  }
  const parsed = parseCreateInput(body);
  if (!parsed.ok) return c.json(fail(parsed.message), 400);

  const created = await createRecipe(c.env.DB, userId, parsed.value);
  // Best-effort: attach a cached dish photo now, else generate in the background. Never fails creation.
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = c.executionCtx;
    waitUntil = (p) => ctx.waitUntil(p);
  } catch {
    // No execution context (tests / non-Workers runtime).
  }
  const dto = await autoAttachRecipePhoto({
    env: c.env,
    db: c.env.DB,
    userId,
    recipe: created,
    requestOrigin: new URL(c.req.url).origin,
    waitUntil,
  });
  return c.json(ok(dto), 201);
});

/** Generate (or fetch the cached) photo for a saved recipe. Body (optional): { force?: boolean }. */
recipeRoutes.post('/api/recipe/:id/photo', async (c) => {
  const userId = c.get('userId');
  let force = false;
  const text = await c.req.text();
  if (text.trim()) {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json(fail('Invalid JSON', ErrorCodes.VALIDATION_ERROR), 400);
    }
    const root = asRecord(body);
    if (!root) return c.json(fail('Invalid body', ErrorCodes.VALIDATION_ERROR), 400);
    force = root.force === true;
  }

  const user = await findUserById(c.env.DB, userId);
  if (!user) return c.json(fail('User not found', ErrorCodes.UNAUTHORIZED), 401);
  const recipe = await getRecipeDto(c.env.DB, userId, c.req.param('id'));
  if (!recipe) return c.json(fail('Not found', ErrorCodes.NOT_FOUND), 404);
  const entitlement = await resolveEntitlement(c.env.DB, userId, user.role);

  const result = await generateOrGetRecipePhoto({
    env: c.env,
    db: c.env.DB,
    userId,
    recipe,
    isPro: entitlement.isPro,
    force,
    requestOrigin: new URL(c.req.url).origin,
  });
  if (!result.ok) return c.json(fail(result.message, result.code), result.status);
  return c.json(
    ok(
      {
        recipe: result.recipe,
        image: result.image,
        cached: result.cached,
        generated: result.generated,
      },
      result.generated ? 'Recipe photo generated' : 'Recipe photo ready',
    ),
  );
});

recipeRoutes.get('/api/recipe/:id', async (c) => {
  const userId = c.get('userId');
  const dto = await getRecipeDto(c.env.DB, userId, c.req.param('id'));
  if (!dto) return c.json(fail('Not found'), 404);
  return c.json(ok(dto));
});

recipeRoutes.put('/api/recipe/:id', async (c) => {
  const userId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(fail('Invalid JSON'), 400);
  }
  const parsed = parsePatchInput(body);
  if (!parsed.ok) return c.json(fail(parsed.message), 400);

  const updated = await updateRecipe(
    c.env.DB,
    userId,
    c.req.param('id'),
    parsed.value,
  );
  if (!updated) return c.json(fail('Not found'), 404);
  return c.json(ok(updated));
});

recipeRoutes.delete('/api/recipe/:id', async (c) => {
  const userId = c.get('userId');
  const deleted = await deleteRecipe(c.env.DB, userId, c.req.param('id'));
  if (!deleted) return c.json(fail('Not found'), 404);
  return c.json(ok(null));
});

/**
 * Estimate / refresh the per-serving nutrition of a saved recipe (Pro only).
 * Body (optional): { servings?: 1..100 }. Does not touch the AI message quota; it has its own
 * hourly per-user rate limit.
 */
recipeRoutes.post('/api/recipe/:id/nutrition', async (c) => {
  const userId = c.get('userId');
  if (c.get('isGuest')) {
    return c.json(
      fail('Sign up to save your kitchen and use this feature', ErrorCodes.SIGNUP_REQUIRED),
      403,
    );
  }

  let servings: number | undefined;
  const text = await c.req.text();
  if (text.trim()) {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json(fail('Invalid JSON', ErrorCodes.VALIDATION_ERROR), 400);
    }
    const root = asRecord(body);
    if (!root) return c.json(fail('Invalid body', ErrorCodes.VALIDATION_ERROR), 400);
    if (root.servings !== undefined && root.servings !== null) {
      const n = parseServings(root.servings);
      if (n === null) {
        return c.json(
          fail('servings must be a whole number from 1 to 100', ErrorCodes.VALIDATION_ERROR),
          400,
        );
      }
      servings = n;
    }
  }

  const user = await findUserById(c.env.DB, userId);
  if (!user) return c.json(fail('User not found', ErrorCodes.UNAUTHORIZED), 401);
  const entitlement = await resolveEntitlement(c.env.DB, userId, user.role);
  if (!entitlement.isPro) {
    return c.json(
      fail(
        'Nutrition estimates are a Pro feature. Upgrade to estimate or refresh.',
        ErrorCodes.PRO_REQUIRED,
      ),
      403,
    );
  }

  const existing = await getRecipeDto(c.env.DB, userId, c.req.param('id'));
  if (!existing) return c.json(fail('Not found', ErrorCodes.NOT_FOUND), 404);

  try {
    await assertAuthAllowed(
      c.env.DB,
      `nutrition:user:${userId}`,
      NUTRITION_LIMITS_PER_USER.perWindow,
      NUTRITION_LIMITS_PER_USER.windowSeconds,
    );
  } catch (error) {
    if (error instanceof AuthRateLimitError) {
      c.header('Retry-After', String(error.retryAfterSeconds));
      return c.json(
        fail('Too many nutrition estimates. Try again later.', ErrorCodes.RATE_LIMITED),
        429,
      );
    }
    throw error;
  }

  const outcome = await estimateAndStoreRecipeNutrition(c.env, userId, existing.id, { servings });
  switch (outcome.status) {
    case 'ok':
      return c.json(ok(outcome.recipe, 'Nutrition estimated'));
    case 'no_ingredients':
      return c.json(
        fail(
          'Add ingredients to the recipe before estimating nutrition',
          ErrorCodes.VALIDATION_ERROR,
        ),
        400,
      );
    case 'not_found':
      return c.json(fail('Not found', ErrorCodes.NOT_FOUND), 404);
    default:
      return c.json(
        fail(
          'Could not estimate nutrition right now. Try again.',
          ErrorCodes.NUTRITION_ESTIMATE_FAILED,
        ),
        502,
      );
  }
});
