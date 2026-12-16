/**
 * Recipe nutrition (migration 0019): DTO round trip, servings fallback, AI-created estimates
 * (LLM mocked), Pro-only refresh endpoint, no AI-quota use, invalidation on edit, backfill.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Hono } from 'hono';

const llm = vi.hoisted(() => ({
  calls: 0,
  reply: { kcal: 520, protein_g: 31.26, carbs_g: 48, fat_g: 22, fiber_g: 6, sodium_mg: 740 } as Record<string, unknown> | null,
  fail: false,
}));

vi.mock('../lib/llm-chat', async (orig) => {
  const actual = await orig<typeof import('../lib/llm-chat')>();
  return {
    ...actual,
    completeChat: vi.fn(async () => {
      llm.calls += 1;
      if (llm.fail) throw new Error('boom');
      return {
        content: '',
        toolCalls: llm.reply
          ? [{ id: 't1', name: 'recordNutrition', arguments: llm.reply }]
          : [],
        rawAssistantMessage: { role: 'assistant', content: '' },
      };
    }),
  };
});

import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { recipeRoutes } from './recipe';
import { executeTool } from '../agent/tools/execute';
import { COOKING_TOOLS } from '../agent/tools/definitions';
import { createRecipe, getRecipeDto, toRecipeDto, type RecipeRow } from '../db/recipe';
import {
  BACKFILL_MAX_LIMIT,
  nutritionBackfillSql,
  parseBackfillLimit,
  planNutritionBackfill,
} from '../db/backfill-nutrition';
import { parseUserNutrition, sanitizeNutrition } from '../lib/nutrition';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const FREE = 'u-free';
const PRO = 'u-pro';
const GUEST = 'u-guest';

const EGGS = [
  { name: 'Egg', quantity: 4, unit: 'pcs' },
  { name: 'Rice', quantity: 300, unit: 'g' },
  { name: 'Salt', quantity: 0, unit: '', amount_note: 'to taste' },
];

function setup() {
  const h = createSqliteD1();
  for (const [id, n] of [[FREE, 'f'], [PRO, 'p'], [GUEST, 'g']] as const) {
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${id}', 'A', 'B', 'A B', '${n}@x.com', 'g-${n}')`,
    );
  }
  h.sqlite.exec(`UPDATE users SET is_guest = 1 WHERE id = '${GUEST}'`);
  h.sqlite.exec(
    `INSERT INTO subscriptions (user_id, stripe_customer_id, status, created_at, updated_at) VALUES ('${PRO}', 'cus_x', 'active', 1, 1)`,
  );
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', recipeRoutes);
  const env = { DB: h.db, JWT_SECRET } as unknown as Env;
  async function api(userId: string, method: string, path: string, body?: unknown) {
    const token = await signJwt(userId, JWT_SECRET, 3600);
    const res = await app.request(
      path,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
    return { status: res.status, headers: res.headers, json: (await res.json()) as any };
  }
  return { ...h, env, api };
}

const aiMessages = (h: { sqlite: { prepare(sql: string): { all(): unknown[] } } }) =>
  JSON.stringify(h.sqlite.prepare('SELECT * FROM usage_quotas').all());

beforeEach(() => {
  llm.calls = 0;
  llm.fail = false;
  llm.reply = { kcal: 520, protein_g: 31.26, carbs_g: 48, fat_g: 22, fiber_g: 6, sodium_mg: 740 };
});

describe('sanitize / validate', () => {
  it('clamps and rounds model output; rejects unusable', () => {
    expect(sanitizeNutrition({ kcal: 99999, protein_g: -5, carbs_g: '12.345', fat_g: 3, sugar_g: 'x' })).toEqual({
      kcal: 3000,
      protein_g: 0,
      carbs_g: 12.3,
      fat_g: 3,
    });
    expect(sanitizeNutrition({ kcal: 100 })).toBeNull();
    expect(sanitizeNutrition(null)).toBeNull();
  });
  it('strict user validation rejects out-of-range values', () => {
    expect(parseUserNutrition({ kcal: 3001, protein_g: 1, carbs_g: 1, fat_g: 1 }).ok).toBe(false);
    expect(parseUserNutrition({ kcal: 300, protein_g: 1, carbs_g: 1, fat_g: 1, extra: 1 })).toEqual({
      ok: true,
      value: { kcal: 300, protein_g: 1, carbs_g: 1, fat_g: 1 },
    });
  });
});

describe('DTO round trip + servings fallback', () => {
  it('POST/GET/list round-trip servings + user nutrition; absent fields are null', async () => {
    const t = setup();
    const created = await t.api(FREE, 'POST', '/api/recipe', {
      meal_name: 'Egg fried rice',
      instructions: ['Cook'],
      ingredients: EGGS,
      servings: 4,
      nutrition: { kcal: 410, protein_g: 20, carbs_g: 50, fat_g: 12, sodium_mg: 600 },
    });
    expect(created.status).toBe(201);
    expect(created.json.data.servings).toBe(4);
    expect(created.json.data.nutrition).toMatchObject({ kcal: 410, source: 'user', sodium_mg: 600 });
    expect(typeof created.json.data.nutrition.updated_at).toBe('number');

    const got = await t.api(FREE, 'GET', `/api/recipe/${created.json.data.id}`);
    expect(got.json.data.nutrition.protein_g).toBe(20);
    const list = await t.api(FREE, 'GET', '/api/recipe');
    expect(list.json.data[0].servings).toBe(4);

    const bare = await t.api(FREE, 'POST', '/api/recipe', { meal_name: 'Plain', ingredients: EGGS });
    expect(bare.json.data.servings).toBeNull();
    expect(bare.json.data.nutrition).toBeNull();
  });

  it('rejects invalid servings / nutrition with 400', async () => {
    const t = setup();
    const bad = await t.api(FREE, 'POST', '/api/recipe', { meal_name: 'X', ingredients: EGGS, servings: 0 });
    expect(bad.status).toBe(400);
    const bad2 = await t.api(FREE, 'POST', '/api/recipe', {
      meal_name: 'X',
      ingredients: EGGS,
      nutrition: { kcal: 99999, protein_g: 1, carbs_g: 1, fat_g: 1 },
    });
    expect(bad2.status).toBe(400);
  });

  it('falls back to the legacy "Serves N." line and strips it from the steps', async () => {
    const t = setup();
    t.sqlite.exec(
      `INSERT INTO recipes (id, user_id, meal_name, instructions) VALUES ('legacy', '${FREE}', 'Old', 'Serves 3.\nMix\nBake')`,
    );
    const dto = await getRecipeDto(t.db, FREE, 'legacy');
    expect(dto?.servings).toBe(3);
    expect(dto?.instructions).toEqual(['Mix', 'Bake']);
    // a stored value wins over the legacy line
    t.sqlite.exec(`UPDATE recipes SET servings = 5 WHERE id = 'legacy'`);
    expect((await getRecipeDto(t.db, FREE, 'legacy'))?.servings).toBe(5);
  });

  it('a "Serves N." line in new instructions is kept as servings', async () => {
    const t = setup();
    const r = await createRecipe(t.db, FREE, {
      meal_name: 'S',
      instructions: ['Serves 6.', 'Stir'],
      ingredients: EGGS,
    });
    expect(r.servings).toBe(6);
    expect(r.instructions).toEqual(['Stir']);
  });
});

describe('AI tools persist nutrition (LLM mocked)', () => {
  it('createRecipe without figures gets a server-side estimate (free tier too)', async () => {
    const t = setup();
    const res = await executeTool(
      t.db,
      FREE,
      'createRecipe',
      { meal_name: 'Egg fried rice', servings: 2, instructions: ['Cook'], ingredients: EGGS },
      { env: t.env },
    );
    const out = JSON.parse(res.content);
    expect(llm.calls).toBe(1);
    expect(out.recipe.servings).toBe(2);
    expect(out.recipe.nutrition).toMatchObject({ kcal: 520, protein_g: 31.3, source: 'llm' });
    expect((await getRecipeDto(t.db, FREE, out.recipe.id))?.nutrition?.kcal).toBe(520);
  });

  it('createRecipe with inline nutrition_per_serving stores it with no extra model call', async () => {
    const t = setup();
    const res = await executeTool(
      t.db,
      FREE,
      'createRecipe',
      {
        meal_name: 'Soup',
        servings: 3,
        ingredients: EGGS,
        nutrition_per_serving: { kcal: 180, protein_g: 8, carbs_g: 20, fat_g: 7 },
      },
      { env: t.env },
    );
    expect(llm.calls).toBe(0);
    expect(JSON.parse(res.content).recipe.nutrition).toMatchObject({ kcal: 180, source: 'llm' });
  });

  it('estimate failure never fails the tool; nutrition stays null', async () => {
    const t = setup();
    llm.fail = true;
    const res = await executeTool(t.db, FREE, 'createRecipe', { meal_name: 'Soup', ingredients: EGGS }, { env: t.env });
    const out = JSON.parse(res.content);
    expect(out.recipe.nutrition).toBeNull();
    expect(out.error).toBeUndefined();
  });

  it('without ctx.env no estimate is attempted (older callers unchanged)', async () => {
    const t = setup();
    await executeTool(t.db, FREE, 'createRecipe', { meal_name: 'Soup', ingredients: EGGS });
    expect(llm.calls).toBe(0);
  });

  it('planMeals saves servings and post-save estimates for the NEW recipes only', async () => {
    const t = setup();
    const res = await executeTool(
      t.db,
      FREE,
      'planMeals',
      {
        meals: [
          { meal_name: 'Egg fried rice', meal_type: 'dinner', serving_date: '2030-01-01', servings: 3, ingredients: EGGS, steps: ['Cook'] },
          { meal_name: 'Rice bowl', meal_type: 'dinner', serving_date: '2030-01-02', ingredients: EGGS, steps: ['Cook'] },
        ],
        addShortagesToShoppingList: false,
      },
      { env: t.env },
    );
    expect(JSON.parse(res.content).recipesCreated).toBe(2);
    expect(llm.calls).toBe(2);
    const rows = t.sqlite.prepare('SELECT meal_name, servings, nutrition_source FROM recipes ORDER BY meal_name').all() as any[];
    expect(rows).toEqual([
      { meal_name: 'Egg fried rice', servings: 3, nutrition_source: 'llm' },
      { meal_name: 'Rice bowl', servings: 2, nutrition_source: 'llm' },
    ]);
  });

  it('updateRecipe: changed ingredients clear then recompute the estimate; name-only edit keeps it', async () => {
    const t = setup();
    const made = await createRecipe(t.db, FREE, {
      meal_name: 'R',
      ingredients: EGGS,
      servings: 2,
      nutrition: { kcal: 100, protein_g: 1, carbs_g: 1, fat_g: 1 },
      nutrition_source: 'llm',
    });
    const renamed = JSON.parse(
      (await executeTool(t.db, FREE, 'updateRecipe', { recipe_id: made.id, meal_name: 'R2' }, { env: t.env })).content,
    );
    expect(renamed.recipe.nutrition.kcal).toBe(100);
    expect(llm.calls).toBe(0);

    const scaled = JSON.parse(
      (
        await executeTool(
          t.db,
          FREE,
          'updateRecipe',
          { recipe_id: made.id, ingredients: EGGS.map((i) => ({ ...i, quantity: i.quantity * 2 })) },
          { env: t.env },
        )
      ).content,
    );
    expect(llm.calls).toBe(1);
    expect(scaled.recipe.nutrition.kcal).toBe(520);
  });

  it('tool schemas expose the optional fields without making them required', () => {
    for (const name of ['createRecipe', 'updateRecipe']) {
      const fn = COOKING_TOOLS.find((x) => x.function.name === name)!.function.parameters as any;
      expect(fn.properties.servings).toBeTruthy();
      expect(fn.properties.nutrition_per_serving).toBeTruthy();
      expect(fn.required).not.toContain('servings');
      expect(fn.required).not.toContain('nutrition_per_serving');
    }
  });
});

describe('POST /api/recipe/:id/nutrition (Pro only)', () => {
  it('free user -> 403 pro_required and no model call', async () => {
    const t = setup();
    const r = await createRecipe(t.db, FREE, { meal_name: 'R', ingredients: EGGS });
    const res = await t.api(FREE, 'POST', `/api/recipe/${r.id}/nutrition`);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ success: false, code: 'pro_required' });
    expect(llm.calls).toBe(0);
  });

  it('guest -> 403 signup_required', async () => {
    const t = setup();
    const r = await createRecipe(t.db, GUEST, { meal_name: 'R', ingredients: EGGS });
    const res = await t.api(GUEST, 'POST', `/api/recipe/${r.id}/nutrition`);
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('signup_required');
  });

  it('pro user -> 200 with the recipe DTO + estimate; AI message quota untouched; writes fixture', async () => {
    const t = setup();
    const r = await createRecipe(t.db, PRO, {
      meal_name: 'Egg fried rice',
      instructions: ['Cook the rice', 'Fry with egg'],
      ingredients: EGGS,
    });
    const quotaBefore = aiMessages(t);
    const res = await t.api(PRO, 'POST', `/api/recipe/${r.id}/nutrition`, { servings: 2 });
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data.servings).toBe(2);
    expect(res.json.data.nutrition).toMatchObject({ kcal: 520, protein_g: 31.3, carbs_g: 48, fat_g: 22, source: 'llm' });
    expect(llm.calls).toBe(1);
    expect(aiMessages(t)).toBe(quotaBefore);
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_quotas').get()).toEqual({ n: 0 });

    // refresh again overwrites with the new estimate
    llm.reply = { kcal: 600, protein_g: 30, carbs_g: 50, fat_g: 25 };
    const again = await t.api(PRO, 'POST', `/api/recipe/${r.id}/nutrition`);
    expect(again.json.data.nutrition.kcal).toBe(600);
    expect(again.json.data.servings).toBe(2);

    const fixture = {
      _note:
        'Real response of POST /api/recipe/:id/nutrition (Pro user) from vitest, plus the free/guest/error envelopes. Timestamps are unix seconds.',
      refresh: { status: res.status, body: res.json },
    };
    const free = await t.api(FREE, 'POST', `/api/recipe/${r.id}/nutrition`);
    (fixture as any).free_403 = { status: free.status, body: free.json };
    const guest = await t.api(GUEST, 'POST', `/api/recipe/${r.id}/nutrition`);
    (fixture as any).guest_403 = { status: guest.status, body: guest.json };
    const out = '/workspace/opus-handoff/nutrition-fixture.json';
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(fixture, null, 2) + '\n');
    } catch {
      // handoff dir absent (e.g. CI): the fixture is a convenience only
    }
  });

  it('404 for another user\'s recipe, 400 for bad servings / no ingredients, 502 when the model fails', async () => {
    const t = setup();
    const other = await createRecipe(t.db, FREE, { meal_name: 'R', ingredients: EGGS });
    expect((await t.api(PRO, 'POST', `/api/recipe/${other.id}/nutrition`)).status).toBe(404);

    const mine = await createRecipe(t.db, PRO, { meal_name: 'M', ingredients: EGGS });
    expect((await t.api(PRO, 'POST', `/api/recipe/${mine.id}/nutrition`, { servings: 0 })).status).toBe(400);

    const empty = await createRecipe(t.db, PRO, { meal_name: 'E', ingredients: [] });
    const noIng = await t.api(PRO, 'POST', `/api/recipe/${empty.id}/nutrition`);
    expect(noIng.status).toBe(400);
    expect(noIng.json.code).toBe('validation_error');

    llm.fail = true;
    const failed = await t.api(PRO, 'POST', `/api/recipe/${mine.id}/nutrition`);
    expect(failed.status).toBe(502);
    expect(failed.json.code).toBe('nutrition_estimate_failed');
  });

  it('rate limits per user (429 + Retry-After)', async () => {
    const t = setup();
    const r = await createRecipe(t.db, PRO, { meal_name: 'R', ingredients: EGGS });
    let last = 200;
    let headers: Headers | undefined;
    for (let i = 0; i < 31; i++) {
      const res = await t.api(PRO, 'POST', `/api/recipe/${r.id}/nutrition`);
      last = res.status;
      headers = res.headers;
    }
    expect(last).toBe(429);
    expect(headers?.get('Retry-After')).toBeTruthy();
  });
});

describe('invalidation on manual edit (PUT)', () => {
  async function seeded() {
    const t = setup();
    const created = await t.api(FREE, 'POST', '/api/recipe', {
      meal_name: 'R',
      ingredients: EGGS,
      servings: 2,
      nutrition: { kcal: 400, protein_g: 20, carbs_g: 40, fat_g: 10 },
    });
    return { t, id: created.json.data.id as string };
  }

  it('same ingredients / rename keeps nutrition', async () => {
    const { t, id } = await seeded();
    const res = await t.api(FREE, 'PUT', `/api/recipe/${id}`, { meal_name: 'R2', ingredients: EGGS });
    expect(res.json.data.nutrition.kcal).toBe(400);
    expect((await getRecipeDto(t.db, FREE, id))?.nutrition?.kcal).toBe(400);
  });

  it('changed ingredient amounts clear it', async () => {
    const { t, id } = await seeded();
    const res = await t.api(FREE, 'PUT', `/api/recipe/${id}`, {
      ingredients: EGGS.map((i) => ({ ...i, quantity: i.quantity ? i.quantity * 2 : 0 })),
    });
    expect(res.json.data.nutrition).toBeNull();
    expect((await getRecipeDto(t.db, FREE, id))?.nutrition).toBeNull();
  });

  it('changed servings clear it; same servings keep it', async () => {
    const { t, id } = await seeded();
    expect((await t.api(FREE, 'PUT', `/api/recipe/${id}`, { servings: 2 })).json.data.nutrition.kcal).toBe(400);
    const res = await t.api(FREE, 'PUT', `/api/recipe/${id}`, { servings: 4 });
    expect(res.json.data.servings).toBe(4);
    expect(res.json.data.nutrition).toBeNull();
  });

  it('an explicit nutrition in the same PUT wins; null clears', async () => {
    const { t, id } = await seeded();
    const res = await t.api(FREE, 'PUT', `/api/recipe/${id}`, {
      servings: 6,
      nutrition: { kcal: 250, protein_g: 10, carbs_g: 30, fat_g: 5 },
    });
    expect(res.json.data.nutrition).toMatchObject({ kcal: 250, source: 'user' });
    const cleared = await t.api(FREE, 'PUT', `/api/recipe/${id}`, { nutrition: null, servings: null });
    expect(cleared.json.data.nutrition).toBeNull();
    expect(cleared.json.data.servings).toBeNull();
  });

  it('rewriting instructions keeps a legacy "Serves N." value as servings', async () => {
    const t = setup();
    t.sqlite.exec(
      `INSERT INTO recipes (id, user_id, meal_name, instructions) VALUES ('legacy', '${FREE}', 'Old', 'Serves 3.\nMix')`,
    );
    const res = await t.api(FREE, 'PUT', `/api/recipe/legacy`, { instructions: ['Mix well', 'Bake'] });
    expect(res.json.data.servings).toBe(3);
    expect(res.json.data.instructions).toEqual(['Mix well', 'Bake']);
  });
});

describe('backfill planner / SQL', () => {
  it('plans only recipes without nutrition and is idempotent; never overwrites', async () => {
    const t = setup();
    const a = await createRecipe(t.db, FREE, { meal_name: 'A', ingredients: EGGS, servings: 4 });
    const b = await createRecipe(t.db, FREE, { meal_name: 'B', ingredients: EGGS });
    t.sqlite.exec(
      `INSERT INTO recipes (id, user_id, meal_name, instructions) VALUES ('legacy', '${FREE}', 'Old', 'Serves 3.\nMix')`,
    );
    t.sqlite.exec(
      `INSERT INTO recipe_ingredients (id, recipe_id, name, quantity, unit, sort_order) VALUES ('i1', 'legacy', 'Flour', '200', 'g', 0)`,
    );
    const user = await createRecipe(t.db, FREE, {
      meal_name: 'U',
      ingredients: EGGS,
      nutrition: { kcal: 111, protein_g: 1, carbs_g: 1, fat_g: 1 },
    });
    await createRecipe(t.db, FREE, { meal_name: 'NoIng', ingredients: [] });

    const load = () => {
      const recipes = t.sqlite.prepare('SELECT * FROM recipes ORDER BY id').all() as unknown as RecipeRow[];
      const ings = t.sqlite.prepare('SELECT * FROM recipe_ingredients').all() as any[];
      return planNutritionBackfill(recipes, ings);
    };
    const plan = load();
    expect(plan.candidates.map((c) => c.recipe.meal_name).sort()).toEqual(['A', 'B', 'Old']);
    const byName = Object.fromEntries(plan.candidates.map((c) => [c.recipe.meal_name, c]));
    expect(byName.A!.recipe.servings).toBe(4);
    expect(byName.Old!.recipe.servings).toBe(3);
    expect(byName.B!.recipe.servings).toBe(2);
    expect(byName.B!.servingsDefaulted).toBe(true);
    expect(plan.skipped.map((s) => s.reason).sort()).toEqual(['has_nutrition', 'no_ingredients']);

    const apply = () => {
      for (const c of load().candidates) {
        const sql = nutritionBackfillSql(c.id, { kcal: 300, protein_g: 10, carbs_g: 30, fat_g: 9 }, c.recipe.servings, 1_700_000_000);
        t.sqlite.exec(sql!);
      }
    };
    apply();
    expect(load().candidates).toHaveLength(0); // second run plans zero rows
    apply(); // re-running changes nothing
    expect((await getRecipeDto(t.db, FREE, a.id))?.nutrition).toMatchObject({ kcal: 300, source: 'llm', updated_at: 1_700_000_000 });
    expect((await getRecipeDto(t.db, FREE, b.id))?.servings).toBe(2);
    expect((await getRecipeDto(t.db, FREE, 'legacy'))?.servings).toBe(3);
    expect((await getRecipeDto(t.db, FREE, user.id))?.nutrition).toMatchObject({ kcal: 111, source: 'user' });
  });

  it('guards: unusable estimate yields no SQL; --limit is bounded', () => {
    expect(nutritionBackfillSql('x', { kcal: 1 } as any, 2, 1)).toBeNull();
    expect(parseBackfillLimit(undefined)).toBe(10);
    expect(parseBackfillLimit('0')).toBeNull();
    expect(parseBackfillLimit(String(BACKFILL_MAX_LIMIT + 1))).toBeNull();
    expect(parseBackfillLimit('25')).toBe(25);
  });

  it('SQL escapes quotes in ids', () => {
    const sql = nutritionBackfillSql("a'b", { kcal: 1, protein_g: 1, carbs_g: 1, fat_g: 1 }, 2, 1)!;
    expect(sql).toContain("'a''b'");
  });
});

describe('toRecipeDto compatibility', () => {
  it('rows from before the migration (no new columns) still produce a DTO', () => {
    const dto = toRecipeDto(
      { id: 'x', user_id: 'u', folder_id: null, meal_name: 'M', instructions: 'a', image_url: null, image_public_id: null, created_at: 1, updated_at: 1 },
      [],
    );
    expect(dto.servings).toBeNull();
    expect(dto.nutrition).toBeNull();
  });
});
