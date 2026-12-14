// Round 3 P2: calendar showed "Can't check pantry (no linked recipe)" for planMeals entries.
// The frontend (stockStatus.hasLinkedRecipe) reads `recipe_id` (or recipeId) on each GET /api/meal-plan
// row, finds the recipe in the recipes list by that id, and only calls it "no linked recipe" when
// recipe_id is blank. So every planned dish must get a meal_plans.recipe_id.
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { mealPlanRoutes } from './meal-plan';
import { createRecipe, listRecipes } from '../db/recipe';
import { executeTool } from '../agent/tools/execute';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const U = 'u-link';

describe('planMeals links every dish to a recipe (recipe_id on the plan row)', () => {
  it('new dishes, linked existing, name variants and "dish, 白飯" entries', async () => {
    const h = createSqliteD1();
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'l@x.com', 'gl')`,
    );
    const existing = await createRecipe(h.db, U, {
      meal_name: 'Beef Stew',
      instructions: ['Stew.'],
      ingredients: [{ name: 'Beef', quantity: 500, unit: 'g' }],
    });
    const d = '2026-12-14';
    const res = JSON.parse(
      (await executeTool(h.db, U, 'planMeals', {
        addShortagesToShoppingList: false,
        allow_repeat: true,
        meals: [
          { meal_type: 'dinner', serving_date: d, meal_name: 'Beef Stew' }, // exact
          { meal_type: 'dinner', serving_date: '2026-12-15', meal_name: '  beef   STEW! ' }, // variant
          { meal_type: 'dinner', serving_date: '2026-12-16', meal_name: 'Garlic Spinach', ingredients: [{ name: 'Spinach', quantity: 200, unit: 'g' }] }, // new
          { meal_type: 'dinner', serving_date: '2026-12-17', meal_name: 'Braised pork, 白飯' }, // combined name, no ingredients/steps
          { meal_type: 'dinner', serving_date: '2026-12-18', meal_name: 'Fish' },
          { meal_type: 'dinner', serving_date: '2026-12-18', meal_name: '白飯' }, // multi-entry slot
        ],
      })).content,
    );
    expect(res.errors).toEqual([]);
    expect(res.created).toHaveLength(5); // Fish + 白飯 share a slot: folded into one entry
    expect(res.created[4].meal_name).toBe('Fish with rice');
    for (const m of res.created) expect(m.recipe_id, m.meal_name).toBeTruthy();
    // variants link the EXISTING recipe instead of creating an empty duplicate
    expect(res.created[0].recipe_id).toBe(existing.id);
    expect(res.created[1].recipe_id).toBe(existing.id);
    expect((await listRecipes(h.db, U)).filter((r) => /stew/i.test(r.meal_name))).toHaveLength(1);

    // GET /api/meal-plan returns recipe_id for every row, each resolvable in the recipes list
    const app = new Hono<{ Bindings: Env }>();
    app.route('/', mealPlanRoutes);
    const env = { DB: h.db, JWT_SECRET } as unknown as Env;
    const token = await signJwt(U, JWT_SECRET, 3600);
    const list = await app.request('/api/meal-plan', { headers: { Authorization: `Bearer ${token}` } }, env);
    const rows = ((await list.json()) as { data: Array<{ recipe_id: string; meal_name: string }> }).data;
    expect(rows).toHaveLength(5);
    const recipeIds = new Set((await listRecipes(h.db, U)).map((r) => r.id));
    for (const r of rows) {
      expect(r.recipe_id, r.meal_name).toBeTruthy();
      expect(recipeIds.has(r.recipe_id), r.meal_name).toBe(true);
    }

    // the week availability check evaluates all of them (none "unknown")
    const av = await app.request('/api/meal-plan/availability?from=2026-12-14&to=2026-12-18', { headers: { Authorization: `Bearer ${token}` } }, env);
    const avBody = (await av.json()) as { data: { meals: Array<{ status: string; meal_name: string }> } };
    for (const m of avBody.data.meals) expect(m.status, m.meal_name).not.toBe('unknown');
  });
});

describe('legacy plan rows without recipe_id', () => {
  it('GET /api/meal-plan links them to the same-named recipe (and persists it)', async () => {
    const h = createSqliteD1();
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'l2@x.com', 'gl2')`,
    );
    const r = await createRecipe(h.db, U, { meal_name: 'Fish Soup', instructions: [], ingredients: [] });
    h.sqlite.exec(
      `INSERT INTO meal_plans (id, user_id, meal_type, serving_date, recipe_id, meal_name, status, created_at, updated_at)
       VALUES ('m1', '${U}', 'dinner', '2026-12-14', NULL, 'fish  soup', 'PLANNED', 1, 1),
              ('m2', '${U}', 'dinner', '2026-12-15', NULL, 'Unknown dish', 'PLANNED', 1, 1)`,
    );
    const app = new Hono<{ Bindings: Env }>();
    app.route('/', mealPlanRoutes);
    const env = { DB: h.db, JWT_SECRET } as unknown as Env;
    const token = await signJwt(U, JWT_SECRET, 3600);
    const res = await app.request('/api/meal-plan', { headers: { Authorization: `Bearer ${token}` } }, env);
    const rows = ((await res.json()) as { data: Array<{ id: string; recipe_id: string }> }).data;
    expect(rows.find((x) => x.id === 'm1')!.recipe_id).toBe(r.id);
    expect(rows.find((x) => x.id === 'm2')!.recipe_id).toBe('');
    const stored = h.sqlite.prepare(`SELECT recipe_id FROM meal_plans WHERE id = 'm1'`).get() as { recipe_id: string };
    expect(stored.recipe_id).toBe(r.id);
  });
});
