// Round 3 P1: approved "add missing ingredients" silently skipped lemon / spinach / olive oil / broccoli.
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { createRecipe } from '../../db/recipe';
import { createPantryItem } from '../../db/pantry';
import { createShoppingListItem, listShoppingListItems } from '../../db/shopping-list';
import { executeTool } from './execute';

const U = 'u-skips';
const DAY = '2026-12-14';

async function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'sk@x.com', 'gsk')`,
  );
  return h;
}

const SALAD = [
  { name: 'Lemon', quantity: 1, unit: 'pcs' },
  { name: 'Spinach', quantity: 100, unit: 'g' },
  { name: 'Olive Oil', quantity: 2, unit: 'tbsp' },
  { name: 'Broccoli', quantity: 1, unit: 'pcs' },
];

async function plan(db: D1Database, ingredients = SALAD, mealName = 'Green salad') {
  await createRecipe(db, U, { meal_name: mealName, instructions: ['Mix.'], ingredients });
  return executeTool(db, U, 'planMeals', {
    meals: [{ meal_type: 'dinner', serving_date: DAY, meal_name: mealName }],
    addShortagesToShoppingList: false,
  });
}

async function add(db: D1Database) {
  const r = await executeTool(db, U, 'addMealPlanShortagesToShoppingList', { from: DAY, to: DAY });
  return JSON.parse(r.content) as {
    items: Array<{ name: string }>;
    addedCount: number;
    skipped: Array<{ name: string; reason: string }>;
  };
}

const names = (r: { items: Array<{ name: string }> }) => r.items.map((i) => i.name).sort();

describe('addMealPlanShortagesToShoppingList does not skip missing items', () => {
  it('empty list + empty pantry: all four ingredients are added', async () => {
    const { db } = await setup();
    await plan(db);
    const r = await add(db);
    expect(names(r)).toEqual(['Broccoli', 'Lemon', 'Olive Oil', 'Spinach']);
    expect(r.skipped).toEqual([]);
  });

  it('unrelated list items and pantry items do not hide any ingredient', async () => {
    const { db } = await setup();
    for (const [n, q, u] of [['Milk', 1, 'l'], ['Eggs', 6, 'pcs'], ['Lemon Juice', 1, 'pcs'], ['Spinach Pasta', 500, 'g'], ['Oil Spray', 1, 'pcs'], ['Broccoli Soup', 1, 'can']] as const) {
      await createShoppingListItem(db, U, { name: n, quantity: q, unit: u });
    }
    for (const [n, q, u] of [['Rice', 1, 'kg'], ['Lemongrass', 3, 'stalk'], ['Olive', 200, 'g']] as const) {
      await createPantryItem(db, U, { name: n, quantity: q, unit: u });
    }
    await plan(db);
    const r = await add(db);
    expect(names(r)).toEqual(['Broccoli', 'Lemon', 'Olive Oil', 'Spinach']);
    expect(r.skipped).toEqual([]);
  });

  it('list item in another unit covers the need only when convertible (count<->mass via piece weight)', async () => {
    const { db } = await setup();
    await createShoppingListItem(db, U, { name: 'Lemon', quantity: 200, unit: 'g' });
    await createShoppingListItem(db, U, { name: 'Spinach', quantity: 2, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'Olive oil', quantity: 1, unit: 'pcs' });
    await plan(db);
    const r = await add(db);
    // Lemon 200 g covers the recipe's lemons via the per-piece weight (one rule with the
    // shopping merge); spinach pcs and olive oil pcs have no known weight: still to add.
    expect(names(r)).toEqual(['Broccoli', 'Olive Oil', 'Spinach']);
    expect(r.skipped).toEqual([{ name: 'Lemon', reason: 'already_on_list' }]);
  });

  it('genuinely covered items are skipped with reason already_on_list', async () => {
    const { db } = await setup();
    await createShoppingListItem(db, U, { name: 'lemon', quantity: 2, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'Olive Oil', quantity: 100, unit: 'ml' });
    await plan(db);
    const r = await add(db);
    expect(names(r)).toEqual(['Broccoli', 'Spinach']);
    expect(r.skipped).toEqual([
      { name: 'Lemon', reason: 'already_on_list' },
      { name: 'Olive Oil', reason: 'already_on_list' },
    ]);
    expect((await listShoppingListItems(db, U)).length).toBe(4);
  });

  it('planMeals merged shopping step reports skipped items too', async () => {
    const { db } = await setup();
    await createShoppingListItem(db, U, { name: 'Lemon', quantity: 3, unit: 'pcs' });
    await createRecipe(db, U, { meal_name: 'Green salad', instructions: ['Mix.'], ingredients: SALAD });
    const r = JSON.parse(
      (await executeTool(db, U, 'planMeals', {
        meals: [{ meal_type: 'dinner', serving_date: DAY, meal_name: 'green  SALAD' }],
      })).content,
    );
    expect(r.shoppingList.addedCount).toBe(3);
    expect(r.shoppingList.skipped).toEqual([{ name: 'Lemon', reason: 'already_on_list' }]);
  });
});

describe('skipped reasons are reported (never a bare "all already on your list")', () => {
  it('pantry-covered items are skipped as covered_by_pantry, not as already_on_list', async () => {
    const { db } = await setup();
    await createPantryItem(db, U, { name: 'Lemon', quantity: 3, unit: 'pcs' });
    await plan(db);
    const r = (await add(db)) as Awaited<ReturnType<typeof add>> & { summary: string };
    expect(names(r)).toEqual(['Broccoli', 'Olive Oil', 'Spinach']);
    expect(r.skipped).toEqual([{ name: 'Lemon', reason: 'covered_by_pantry' }]);
    expect(r.summary).toContain('Lemon: covered by the pantry');
  });

  it('a planned meal without ingredients / recipe is reported, not silently dropped', async () => {
    const { db } = await setup();
    await plan(db, [], 'Mystery stew');
    const r = (await add(db)) as Awaited<ReturnType<typeof add>> & { summary: string };
    expect(r.addedCount).toBe(0);
    expect(r.skipped).toEqual([
      { name: 'Mystery stew', reason: 'recipe_has_no_ingredients', meal_name: 'Mystery stew' },
    ]);
    expect(r.summary).toContain('Do NOT say everything is already on the list');
  });

  it('only already_on_list skips allow the "everything is on the list" wording', async () => {
    const { db } = await setup();
    for (const i of SALAD) await createShoppingListItem(db, U, i);
    await plan(db);
    const r = (await add(db)) as Awaited<ReturnType<typeof add>> & { summary: string };
    expect(r.addedCount).toBe(0);
    expect(r.skipped.every((s) => s.reason === 'already_on_list')).toBe(true);
    expect(r.summary).toContain('Everything needed is already on the list.');
  });
});

describe('tap water and cooked rice on shopping lists', () => {
  it('isTapWater only matches plain water', async () => {
    const { isTapWater } = await import('../../db/units');
    for (const n of ['water', 'Water', 'cold water', 'Ice water', 'boiling water', 'Water (for boiling)', '水', '冷水', '熱水']) {
      expect(isTapWater(n), n).toBe(true);
    }
    for (const n of ['coconut water', 'sparkling water', 'rose water', 'water chestnut', '椰子水', 'watermelon']) {
      expect(isTapWater(n), n).toBe(false);
    }
  });

  it('shortage step skips tap water (reported) and converts cooked rice to raw rice', async () => {
    const { db } = await setup();
    await plan(
      db,
      [
        { name: 'Water', quantity: 500, unit: 'ml' },
        { name: 'Coconut water', quantity: 200, unit: 'ml' },
        { name: 'Cooked rice', quantity: 600, unit: 'g' },
        { name: 'Lemon', quantity: 1, unit: 'pcs' },
      ],
      'Rice bowl',
    );
    const r = (await add(db)) as Awaited<ReturnType<typeof add>> & {
      items: Array<{ name: string; quantity: number; unit: string }>;
      converted?: Array<{ from: string; to: string }>;
    };
    expect(names(r)).toEqual(['Coconut water', 'Lemon', 'rice']);
    const rice = r.items.find((i) => i.name === 'rice')!;
    expect([rice.quantity, rice.unit]).toEqual([200, 'g']);
    expect(r.skipped).toEqual([{ name: 'Water', reason: 'tap_water' }]);
    expect(r.converted).toEqual([{ from: 'Cooked rice 600 g', to: 'rice 200 g' }]);
  });

  it('addItemsToShoppingList applies the same rules', async () => {
    const { db } = await setup();
    const res = JSON.parse(
      (await executeTool(db, U, 'addItemsToShoppingList', {
        items: [
          { name: 'cold water', quantity: 1, unit: 'l' },
          { name: 'cooked rice', quantity: 450, unit: 'g' },
          { name: 'Eggs', quantity: 6, unit: 'pcs' },
        ],
      })).content,
    );
    expect(res.items.map((i: { name: string }) => i.name).sort()).toEqual(['Eggs', 'rice']);
    expect(res.skipped).toEqual([{ name: 'cold water', reason: 'tap_water' }]);
    const list = await listShoppingListItems(db, U);
    expect(list.find((i) => i.name === 'rice')?.quantity).toBe('150');
  });
});
