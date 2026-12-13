import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { executeTool } from './execute';
import { createRecipe, listRecipes, getRecipeDto } from '../../db/recipe';
import {
  collapseShoppingDuplicates,
  createShoppingListItem,
  listShoppingListItems,
  mergeAddShoppingListItem,
} from '../../db/shopping-list';
import { dishKeySet, sameDish } from '../../db/dish-keys';

const U = 'u-6e';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'e@x.com', 'ge')`,
  );
  return h;
}

const dinner = (date: string, meal_name: string, ingredients: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  meal_name,
  meal_type: 'dinner',
  serving_date: date,
  ingredients,
  steps: ['cook'],
  ...extra,
});
const run = async (db: D1Database, args: Record<string, unknown>) => JSON.parse((await executeTool(db, U, 'planMeals', args)).content);

describe('0. deterministic "oldest row" ordering', () => {
  it('same-second rows collapse into the first-inserted row, every time', async () => {
    for (let i = 0; i < 20; i++) {
      const { db } = setup();
      await createShoppingListItem(db, U, { name: 'tomato', quantity: 300, unit: 'g' });
      await createShoppingListItem(db, U, { name: '番茄', quantity: 300, unit: 'g' });
      await createShoppingListItem(db, U, { name: 'Tomatoes', quantity: 100, unit: 'g' });
      expect(await collapseShoppingDuplicates(db, U)).toBe(2);
      const rows = await listShoppingListItems(db, U);
      expect(rows.map((r) => r.name)).toEqual(['tomato']);
    }
  });
});

describe('1. replanning reuses recipes', () => {
  it('dish keys: same dish across languages, different dishes stay different', () => {
    expect(sameDish('番茄炒蛋配白飯', 'Tomato Egg Stir-Fry with Rice')).toBe(true);
    expect(sameDish('馬鈴薯燉牛肉', 'Beef and Potato Stew')).toBe(true);
    expect(sameDish('麻婆豆腐', 'Mapo Tofu')).toBe(true);
    expect(sameDish('宮保雞丁', 'Kung Pao Chicken')).toBe(true);
    expect(sameDish('番茄炒蛋', 'Tomato Soup')).toBe(false);
    expect(sameDish('Beef Stew', 'Beef Curry')).toBe(false);
    expect(sameDish('Chicken', 'Kung Pao Chicken')).toBe(false); // unknown words are kept
    expect(dishKeySet('')).toEqual(new Set());
  });

  it('EN 3-dinner plan then ZH plan: matching dishes link the saved recipes (no duplicates)', async () => {
    const { db } = setup();
    const en = await run(db, {
      meals: [
        dinner('2026-12-14', 'Tomato Egg Stir-Fry with Rice', [{ name: 'egg', quantity: 3, unit: 'pcs' }]),
        dinner('2026-12-15', 'Beef and Potato Stew', [{ name: 'beef', quantity: 400, unit: 'g' }]),
        dinner('2026-12-16', 'Mapo Tofu', [{ name: 'tofu', quantity: 300, unit: 'g' }]),
      ],
    });
    expect(en.recipesCreated).toBe(3);
    const before = await listRecipes(db, U);
    const stew = before.find((r) => r.meal_name === 'Beef and Potato Stew')!;
    const stewBefore = await getRecipeDto(db, U, stew.id);

    const zh = await run(db, {
      meals: [
        dinner('2026-12-14', '番茄炒蛋配白飯', [{ name: '雞蛋', quantity: 2, unit: 'pcs' }]),
        dinner('2026-12-15', '馬鈴薯燉牛肉', [{ name: '牛肉', quantity: 300, unit: 'g' }]),
        dinner('2026-12-16', '麻婆豆腐', [{ name: '豆腐', quantity: 200, unit: 'g' }]),
        dinner('2026-12-17', '清蒸鱸魚', [{ name: '鱸魚', quantity: 1, unit: 'pcs' }]),
      ],
    });
    expect(zh.linkedExistingCount).toBe(3);
    expect(zh.recipesCreated).toBe(1);
    expect(zh.createdCount).toBe(4); // calendar entries, unchanged contract
    expect(await listRecipes(db, U)).toHaveLength(4);
    // the existing recipe is never modified
    expect(await getRecipeDto(db, U, stew.id)).toEqual(stewBefore);
    // and the calendar entry is linked to it
    const link = zh.created.find((m: { meal_name: string }) => m.meal_name === '馬鈴薯燉牛肉');
    expect(link.recipe_id).toBe(stew.id);
  });
});

describe('2. replacing a plan reconciles the shopping list', () => {
  it('subtracts replaced meals from unchecked rows; checked rows untouched; reported', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'carrot', quantity: 2, unit: 'pcs', checked: true });
    await run(db, {
      meals: [
        dinner('2026-12-14', 'Beef Stew', [
          { name: 'beef', quantity: 400, unit: 'g' },
          { name: 'potato', quantity: 3, unit: 'pcs' },
          { name: 'carrot', quantity: 2, unit: 'pcs' },
        ]),
      ],
    });
    await mergeAddShoppingListItem(db, U, { name: '牛肉', quantity: 200, unit: 'g' }); // manual extra
    const before = await listShoppingListItems(db, U);
    expect(Number(before.find((r) => r.name === 'beef')!.quantity)).toBe(600);

    const r = await run(db, { meals: [dinner('2026-12-14', 'Green Salad', [{ name: 'lettuce', quantity: 1, unit: 'pcs' }])] });
    expect(r.replacedCount).toBe(1);
    expect(r.shoppingReconciled).toEqual({ removedRows: 2, reducedRows: 1 }); // potato + carrot(new) gone, beef reduced
    expect(r.shoppingReconciledNote).toBeTruthy();
    const rows = await listShoppingListItems(db, U);
    const byName = new Map(rows.map((x) => [x.name, x]));
    expect(Number(byName.get('beef')!.quantity)).toBe(200);
    expect(byName.has('potato')).toBe(false);
    expect(byName.has('lettuce')).toBe(true); // new plan's shortage still added
    const carrots = rows.filter((x) => x.name === 'carrot');
    expect(carrots).toHaveLength(1);
    expect([carrots[0]!.checked, Number(carrots[0]!.quantity)]).toEqual([1, 2]);
  });

  it("mode 'add' and plans that replace nothing do not reconcile", async () => {
    const { db } = setup();
    const first = await run(db, { meals: [dinner('2026-12-14', 'Beef Stew', [{ name: 'beef', quantity: 400, unit: 'g' }])] });
    expect(first.shoppingReconciled).toBeUndefined();
    const added = await run(db, { mode: 'add', meals: [dinner('2026-12-14', 'Salad', [{ name: 'lettuce', quantity: 1, unit: 'pcs' }])] });
    expect(added.shoppingReconciled).toBeUndefined();
    const rows = await listShoppingListItems(db, U);
    expect(Number(rows.find((x) => x.name === 'beef')!.quantity)).toBe(400);
  });

  it('replacing with the same dish keeps the quantity (subtract then re-add)', async () => {
    const { db } = setup();
    const meal = () => dinner('2026-12-14', 'Beef Stew', [{ name: 'beef', quantity: 400, unit: 'g' }]);
    await run(db, { meals: [meal()] });
    const r = await run(db, { meals: [meal()] });
    expect(r.replacedCount).toBe(1);
    const beef = (await listShoppingListItems(db, U)).filter((x) => x.name === 'beef');
    expect(beef).toHaveLength(1);
    expect(Number(beef[0]!.quantity)).toBe(400);
  });
});

describe('3. stored quantities are kitchen-rounded on merge', () => {
  it('25.9 g and 136.25 ml do not stay as-is', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'cornstarch', quantity: 10.4, unit: 'g' });
    const a = await mergeAddShoppingListItem(db, U, { name: 'cornstarch', quantity: 15.5, unit: 'g' });
    expect(Number(a.item.quantity)).toBe(26);
    await createShoppingListItem(db, U, { name: 'soy sauce', quantity: 100.25, unit: 'ml' });
    const b = await mergeAddShoppingListItem(db, U, { name: 'soy sauce', quantity: 36, unit: 'ml' });
    expect(Number(b.item.quantity)).toBe(140);
  });
});

describe('4. vague shopping placeholders carry their note', () => {
  it('vague rows have no number (amount_note, clean name); a numeric row wins in both orders', async () => {
    const { db } = setup();
    const v = await mergeAddShoppingListItem(db, U, { name: '黑胡椒（少許）', quantity: 0, unit: '' });
    expect([v.item.name, v.item.unit, Number(v.item.quantity), v.item.amount_note]).toEqual(['黑胡椒', '', 0, '少許']);
    const v2 = await mergeAddShoppingListItem(db, U, { name: 'black pepper', quantity: 1, unit: 'to taste' });
    expect(v2.alreadyOnList).toBe(true); // same ingredient already listed, row untouched
    expect(await listShoppingListItems(db, U)).toHaveLength(1);
    // real quantity arrives: the placeholder becomes the clean row
    const real = await mergeAddShoppingListItem(db, U, { name: 'Black Pepper', quantity: 20, unit: 'g' });
    expect(real.merged).toBe(true);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((r) => [r.name, Number(r.quantity), r.unit])).toEqual([['Black Pepper', 20, 'g']]);
    // vague after real: nothing added, numeric row unchanged
    const again = await mergeAddShoppingListItem(db, U, { name: 'black pepper (to taste)', quantity: 1, unit: 'pcs' });
    expect(again.alreadyOnList).toBe(true);
    const after = await listShoppingListItems(db, U);
    expect(after.map((r) => [r.name, Number(r.quantity), r.unit])).toEqual([['Black Pepper', 20, 'g']]);
  });

  it('English vague name stays clean; merge-on-read drops a vague row when a real row exists', async () => {
    const { db } = setup();
    const v = await mergeAddShoppingListItem(db, U, { name: 'soy sauce', quantity: 1, unit: 'to taste' });
    expect(v.item.name).toBe('soy sauce');
    expect(v.item.amount_note).toBe('to taste');
    await createShoppingListItem(db, U, { name: '醬油', quantity: 100, unit: 'ml' });
    expect(await collapseShoppingDuplicates(db, U)).toBe(1);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((r) => r.name)).toEqual(['醬油']);
  });
});
