import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createShoppingListItem, listShoppingListItems, mergeAddShoppingListItem, collapseShoppingDuplicates } from './shopping-list';
import { createPantryItem, listPantryItems, mergeAddPantryItem } from './pantry';
import { createRecipe } from './recipe';
import { createMealPlan, computeWeekAvailability } from './meal-plan';
import { executeTool } from '../agent/tools/execute';
import { shoppingListRoutes } from '../routes/shopping-list';
import { signJwt } from '../lib/jwt';
import type { Env } from '../env';

const U = 'u-canon';
const JWT_SECRET = 'test-secret-test-secret-test-secret';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'c@x.com', 'gc')`,
  );
  return h;
}

const add = (db: D1Database, name: string, quantity: number, unit: string, extra: Record<string, unknown> = {}) =>
  mergeAddShoppingListItem(db, U, { name, quantity, unit, ...extra });

describe('shopping list merges across languages', () => {
  it('adds merge by canonical key (Eggs + 雞蛋, Salmon Fillets + 鮭魚, ...)', async () => {
    const { db } = setup();
    const pairs: Array<[string, string]> = [
      ['Eggs', '雞蛋'], ['Tomatoes', '番茄'], ['Salmon Fillets', '鮭魚'], ['Broccoli', '花椰菜'],
      ['Garlic', '大蒜'], ['Soy Sauce', '醬油'],
    ];
    for (const [en, zh] of pairs) {
      const a = await add(db, en, 2, 'pcs');
      const b = await add(db, zh, 3, 'pcs');
      expect(a.merged).toBe(false);
      expect(b.merged, zh).toBe(true);
      expect(b.item.name).toBe(en); // existing row keeps its display name
      expect(Number(b.item.quantity)).toBe(5);
    }
    expect(await listShoppingListItems(db, U)).toHaveLength(pairs.length);
  });

  it('three rice lines become one raw rice line', async () => {
    const { db } = setup();
    await add(db, 'Rice', 200, 'g');
    await add(db, '米', 100, 'g');
    const r = await add(db, '白飯（冷飯）', 300, 'g');
    expect(r.merged).toBe(true);
    const rows = await listShoppingListItems(db, U);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.quantity)).toBe(400); // 200 + 100 + 600 g cooked (= 200 g raw)
  });

  it('keeps incompatible units separate and honours canonical_en', async () => {
    const { db } = setup();
    await add(db, 'Eggs', 6, 'pcs');
    await add(db, '雞蛋', 500, 'g');
    expect(await listShoppingListItems(db, U)).toHaveLength(2);
    await add(db, 'Truffle', 1, 'pcs');
    const m = await add(db, '松露', 1, 'pcs', { canonical_en: 'truffles' });
    expect(m.merged).toBe(true);
  });

  it('merge-on-read collapses existing duplicates, persists, and is idempotent', async () => {
    const h = setup();
    const { db } = h;
    await createShoppingListItem(db, U, { name: 'Eggs', quantity: 6, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: '雞蛋', quantity: 4, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'Rice', quantity: 1, unit: 'kg' });
    await createShoppingListItem(db, U, { name: '米', quantity: 500, unit: 'g' });
    await createShoppingListItem(db, U, { name: '白飯（冷飯）', quantity: 600, unit: 'g' });
    await createShoppingListItem(db, U, { name: 'Soy Sauce', quantity: 1, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'soy sauce', quantity: 1, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'Milk', quantity: 1, unit: 'l', checked: true });
    await createShoppingListItem(db, U, { name: '牛奶', quantity: 1, unit: 'l' });

    const app = new Hono<{ Bindings: Env }>();
    app.route('/', shoppingListRoutes);
    const env = { DB: db, JWT_SECRET } as unknown as Env;
    const token = await signJwt(U, JWT_SECRET, 3600);
    const get = async () =>
      ((await (await app.request('/api/shopping-list', { headers: { Authorization: `Bearer ${token}` } }, env)).json()) as {
        data: Array<{ name: string; quantity: number; unit: string; checked: boolean }>;
      }).data;
    const first = await get();
    const one = (re: RegExp) => first.filter((r) => re.test(r.name) && !r.checked);
    expect(one(/egg|蛋/i)).toHaveLength(1);
    expect(one(/egg|蛋/i)[0]!.quantity).toBe(10);
    expect(one(/rice|米|飯/i)).toHaveLength(1);
    const rice = one(/rice|米|飯/i)[0]!;
    // 1 kg + 500 g + 600 g cooked (= 200 g raw) = 1700 g, in whichever unit the surviving row has
    expect(rice.unit === 'kg' ? rice.quantity * 1000 : rice.quantity).toBeCloseTo(1700, 3);
    expect(one(/soy sauce/i)[0]!.quantity).toBe(2);
    // checked Milk is never revived/merged: both Milk rows stay
    expect(first.filter((r) => /milk|牛奶/i.test(r.name))).toHaveLength(2);
    expect(first).toHaveLength(5); // eggs, rice, soy sauce, checked Milk, 牛奶
    expect(await collapseShoppingDuplicates(db, U)).toBe(0);
    expect(await get()).toEqual(first);
  });
});

describe('pantry matches across languages', () => {
  it('雞蛋 in the pantry satisfies Eggs in a recipe (no shortage)', async () => {
    const { db } = setup();
    await createPantryItem(db, U, { name: '雞蛋', quantity: 6, unit: 'pcs' });
    const recipe = await createRecipe(db, U, {
      meal_name: 'Scramble',
      instructions: [],
      ingredients: [{ name: 'Eggs', quantity: 3, unit: 'pcs' }],
    });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: '2026-12-20', recipe_id: recipe.id, meal_name: 'Scramble' });
    const week = await computeWeekAvailability(db, U, '2026-12-20', '2026-12-20');
    expect(week.weekShortages).toEqual([]);
  });

  it('adding Eggs merges into an existing 雞蛋 pantry row (same units only)', async () => {
    const { db } = setup();
    await createPantryItem(db, U, { name: '雞蛋', quantity: 6, unit: 'pcs' });
    const r = await mergeAddPantryItem(db, U, { name: 'Eggs', quantity: 2, unit: 'pcs' });
    expect(r.merged).toBe(true);
    expect(await listPantryItems(db, U)).toHaveLength(1);
    const r2 = await mergeAddPantryItem(db, U, { name: 'eggs', quantity: 200, unit: 'g' });
    expect(r2.merged).toBe(false);
  });
});

describe('plan flow shopping dedupes across languages', () => {
  it('planMeals shortages merge Eggs + 雞蛋 into one line', async () => {
    const { db } = setup();
    const r = await executeTool(db, U, 'planMeals', {
      meals: [
        { meal_name: 'Omelette', meal_type: 'dinner', serving_date: '2026-12-21', ingredients: [{ name: 'Eggs', quantity: 3, unit: 'pcs' }] },
        { meal_name: '番茄炒蛋', meal_type: 'dinner', serving_date: '2026-12-22', ingredients: [{ name: '雞蛋', quantity: 2, unit: 'pcs' }, { name: 'Tomatoes', quantity: 2, unit: 'pcs' }, { name: '番茄', quantity: 1, unit: 'pcs' }] },
      ],
    });
    expect(JSON.parse(r.content).errors).toEqual([]);
    const rows = await listShoppingListItems(db, U);
    const eggs = rows.filter((x) => /egg|蛋/i.test(x.name));
    expect(eggs).toHaveLength(1);
    expect(Number(eggs[0]!.quantity)).toBe(5);
    expect(rows.filter((x) => /tomato|番茄/i.test(x.name))).toHaveLength(1);
  });
});
