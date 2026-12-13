import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { mealPlanRoutes } from './meal-plan';
import { createRecipe } from '../db/recipe';
import { createMealPlan } from '../db/meal-plan';
import { createShoppingListItem, listShoppingListItems } from '../db/shopping-list';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const U = 'u-short-route';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'sr@x.com', 'gsr')`,
  );
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', mealPlanRoutes);
  const env = { DB: h.db, JWT_SECRET } as unknown as Env;
  return { ...h, app, env };
}

async function headers() {
  const token = await signJwt(U, JWT_SECRET, 3600);
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

describe('POST /api/meal-plan/shortages-to-shopping', () => {
  it('adds exactly the banner need lines (never vague ones), is idempotent, returns fresh availability', async () => {
    const { app, env, db } = setup();
    const r = await createRecipe(db, U, {
      meal_name: '番茄炒蛋',
      instructions: ['x'],
      ingredients: [
        { name: '番茄', quantity: 6, unit: 'pcs' },
        { name: '雞蛋', quantity: 3, unit: 'pcs' },
        { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
        { name: '黑胡椒', quantity: 0, unit: '', amount_note: '少許' },
      ],
    });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: '2026-12-14', recipe_id: r.id, meal_name: r.meal_name });
    await createShoppingListItem(db, U, { name: 'Tomato', quantity: 510, unit: 'g' });
    const avail = await app.request('/api/meal-plan/availability?from=2026-12-14&to=2026-12-20', { headers: await headers() }, env);
    const before = ((await avail.json()) as { data: { banner: { need: Array<{ key: string; quantity: number; unit: string }> } } }).data.banner;
    expect(before.need.map((n) => [n.key, n.quantity, n.unit])).toEqual([['egg', 3, 'pcs'], ['tomato', 210, 'g']]);

    const post = () =>
      app.request('/api/meal-plan/shortages-to-shopping', { method: 'POST', headers: undefined, body: JSON.stringify({ from: '2026-12-14', to: '2026-12-20' }) }, env);
    expect((await post()).status).toBe(401);
    const res = await app.request(
      '/api/meal-plan/shortages-to-shopping',
      { method: 'POST', headers: await headers(), body: JSON.stringify({ from: '2026-12-14', to: '2026-12-20' }) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { addedCount: number; availability: { banner: { need: unknown[]; onList: Array<{ key: string }>; toTaste: Array<{ key: string }> } } };
    };
    expect(body.data.addedCount).toBe(2);
    expect(body.data.availability.banner.need).toEqual([]);
    expect(body.data.availability.banner.onList.map((i) => i.key)).toEqual(['egg', 'tomato']);
    expect(body.data.availability.banner.toTaste.map((i) => i.key)).toEqual(['black pepper', 'salt']);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((x) => `${x.name} ${x.quantity} ${x.unit}`).sort()).toEqual(['Tomato 720 g', '雞蛋 3 pcs']);

    const again = await app.request(
      '/api/meal-plan/shortages-to-shopping',
      { method: 'POST', headers: await headers(), body: JSON.stringify({ from: '2026-12-14', to: '2026-12-20' }) },
      env,
    );
    expect(((await again.json()) as { data: { addedCount: number } }).data.addedCount).toBe(0);
    expect(await listShoppingListItems(db, U)).toHaveLength(2);
  });

  it('rejects bad ranges', async () => {
    const { app, env } = setup();
    const res = await app.request(
      '/api/meal-plan/shortages-to-shopping',
      { method: 'POST', headers: await headers(), body: JSON.stringify({ from: '2026-12-20', to: '2026-12-14' }) },
      env,
    );
    expect(res.status).toBe(400);
  });
});
