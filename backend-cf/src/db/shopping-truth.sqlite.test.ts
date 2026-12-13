/**
 * Locks in the "one source of truth" contract for the calendar banner (Muse round 8 P0/P1):
 * - every ingredient identity is in exactly ONE banner section (need / onList / toTaste);
 * - per-meal flags agree with the banner;
 * - vague amounts are never missing and never reach the shopping list as numbers;
 * - plan -> shopping -> availability round-trips to "everything on the list";
 * - EN then ZH re-plan never duplicates list rows (Rice/米, Egg/雞蛋, Cooking oil/油);
 * - count vs mass (番茄 6 pcs vs 510 g) is compared in ONE unit;
 * - the result is deterministic.
 */
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { executeTool } from '../agent/tools/execute';
import { computeWeekAvailability, createMealPlan, type WeekAvailabilityResult } from './meal-plan';
import { createRecipe } from './recipe';
import { createShoppingListItem, listShoppingListItems, toShoppingListItemDto } from './shopping-list';
import { canonicalIngredientKey } from './units';

const U = 'u-truth';
function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 't@x.com', 'gt')`,
  );
  return h;
}

const DATES = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];
const FROM = DATES[0]!;
const TO = DATES[6]!;

const EN_DISHES = [
  { name: 'Tomato Egg Stir-fry with Rice', ing: [['Tomato', 3, 'pcs'], ['Eggs', 3, 'pcs'], ['Rice', 150, 'g'], ['Cooking oil', 1, 'tbsp'], ['Salt', 0, '', 'a pinch']] },
  { name: 'Garlic Chicken with Rice', ing: [['Chicken thigh', 300, 'g'], ['Garlic', 3, 'clove'], ['Rice', 150, 'g'], ['Black pepper', 0, '', 'to taste']] },
  { name: 'Beef Broccoli', ing: [['Beef', 250, 'g'], ['Broccoli', 1, 'pcs'], ['Soy sauce', 2, 'tbsp'], ['Cooking oil', 1, 'tbsp']] },
  { name: 'Salmon with Potatoes', ing: [['Salmon', 2, 'pcs'], ['Potato', 2, 'pcs'], ['Salt', 0, '', 'a pinch']] },
  { name: 'Mapo Tofu', ing: [['Tofu', 1, 'pcs'], ['Ground pork', 150, 'g'], ['Rice', 150, 'g']] },
  { name: 'Egg Fried Rice', ing: [['Eggs', 2, 'pcs'], ['Rice', 200, 'g'], ['Green onion', 2, 'stalk']] },
  { name: 'Tomato Soup', ing: [['Tomato', 3, 'pcs'], ['Onion', 1, 'pcs'], ['Black pepper', 0, '', 'to taste']] },
] as const;

const ZH_DISHES = [
  { name: '番茄炒蛋配白飯', ing: [['番茄', 300, 'g'], ['雞蛋', 3, 'pcs'], ['米', 150, 'g'], ['油', 15, 'ml'], ['鹽', 0, '', '一小撮']] },
  { name: '三杯雞', ing: [['雞腿肉', 300, 'g'], ['蒜', 3, 'clove'], ['麻油', 2, 'tbsp'], ['米', 150, 'g']] },
  { name: '青椒牛肉', ing: [['牛肉', 250, 'g'], ['青椒', 2, 'pcs'], ['醬油', 2, 'tbsp'], ['油', 1, 'tbsp']] },
  { name: '鹽烤鮭魚', ing: [['鮭魚', 2, 'pcs'], ['鹽', 0, '', '少許'], ['黑胡椒', 0, '', '少許']] },
  { name: '麻婆豆腐', ing: [['豆腐', 1, 'pcs'], ['豬絞肉', 150, 'g'], ['米', 150, 'g']] },
  { name: '蛋炒飯', ing: [['雞蛋', 2, 'pcs'], ['米', 200, 'g'], ['蔥', 2, 'stalk']] },
  { name: '番茄蛋花湯', ing: [['番茄', 2, 'pcs'], ['雞蛋', 1, 'pcs'], ['鹽', 0, '', '一小撮']] },
] as const;

type Dish = { name: string; ing: ReadonlyArray<readonly [string, number, string, string?]> };

function planArgs(dishes: readonly Dish[]) {
  return {
    meals: dishes.map((d, i) => ({
      meal_name: d.name,
      meal_type: 'dinner',
      serving_date: DATES[i],
      ingredients: d.ing.map(([name, quantity, unit, note]) =>
        note ? { name, quantity: 0, unit: '', amount_note: note } : { name, quantity, unit },
      ),
      steps: ['Prep.', 'Cook.'],
    })),
  };
}

/** Invariants every availability response must satisfy. */
function assertConsistent(week: WeekAvailabilityResult) {
  const { need, onList, toTaste } = week.banner;
  const keys = [...need, ...onList, ...toTaste].map((i) => i.key);
  expect(new Set(keys).size).toBe(keys.length); // exactly one section per identity
  expect(week.banner.needCount).toBe(need.length);
  expect(week.banner.onListCount).toBe(onList.length);
  for (const n of need) expect(n.quantity).toBeGreaterThan(0);
  for (const t of toTaste) {
    expect(t.quantity).toBeNull();
    expect(t.name).not.toMatch(/[（(]/);
  }
  const needKeys = new Set(need.map((i) => i.key));
  const onListKeys = new Set(onList.map((i) => i.key));
  for (const m of week.meals) {
    for (const s of m.shortages) {
      expect(s.amount_note).toBeUndefined(); // vague lines never in shortages
      expect(s.needed - s.available).toBeGreaterThan(0);
      expect(s.key).toBe(canonicalIngredientKey(s.name));
      // per-meal state == banner state
      if (s.onShoppingList) expect(onListKeys.has(s.key!)).toBe(true);
      else expect(needKeys.has(s.key!)).toBe(true);
    }
    for (const t of m.toTaste) expect(t.needed).toBe(0);
  }
  const json = JSON.stringify(week);
  expect(json).not.toMatch(/（[^）]*）（/); // never a doubled suffix
}

describe('single source of truth: plan -> shopping -> calendar banner', () => {
  it('after planning, every numeric item is on the list, vague ones are to-taste only', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', planArgs(EN_DISHES));
    const week = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(week);
    expect(week.banner.need).toEqual([]);
    expect(week.banner.onList.map((i) => i.key)).toEqual(
      expect.arrayContaining(['tomato', 'egg', 'rice', 'oil', 'chicken thigh', 'garlic', 'beef']),
    );
    expect(week.banner.toTaste.map((i) => i.key).sort()).toEqual(['black pepper', 'salt']);
    // Vague items never reach the shopping list.
    const rows = await listShoppingListItems(db, U);
    const keys = rows.map((r) => canonicalIngredientKey(r.name));
    expect(keys).not.toContain('salt');
    expect(keys).not.toContain('black pepper');
    expect(new Set(keys).size).toBe(keys.length); // one row per identity
    // Repeating "add missing" adds nothing.
    const again = JSON.parse((await executeTool(db, U, 'addMealPlanShortagesToShoppingList', { from: FROM, to: TO })).content);
    expect(again.addedCount).toBe(0);
    expect(await listShoppingListItems(db, U)).toHaveLength(rows.length);
  });

  it('EN plan then ZH re-plan: no cross-language duplicates, still all on the list', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', planArgs(EN_DISHES));
    await executeTool(db, U, 'planMeals', planArgs(ZH_DISHES));
    const rows = (await listShoppingListItems(db, U)).filter((r) => r.checked === 0);
    const keys = rows.map((r) => canonicalIngredientKey(r.name));
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ['rice', 'egg', 'oil', 'tomato']) expect(keys.filter((x) => x === k)).toHaveLength(1);
    for (const r of rows) {
      const dto = toShoppingListItemDto(r);
      expect(dto.amount_note).toBeUndefined();
      expect(dto.quantity).toBeGreaterThan(0);
    }
    const week = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(week);
    expect(week.banner.need).toEqual([]);
    expect(week.meals.filter((m) => m.status !== 'ok' && m.shortages.some((s) => !s.onShoppingList))).toEqual([]);
    // Replaced EN meals are gone; the banner only lists the ZH plan's items.
    expect(week.meals.map((m) => m.meal_name)).toEqual(ZH_DISHES.map((d) => d.name));
  });

  it('count vs mass is compared in ONE unit: 番茄 6 pcs vs 510 g on the list', async () => {
    const { db } = setup();
    const r = await createRecipe(db, U, {
      meal_name: '番茄燉牛肉',
      instructions: ['x'],
      ingredients: [{ name: '番茄', quantity: 6, unit: 'pcs' }, { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' }],
    });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: FROM, recipe_id: r.id, meal_name: r.meal_name });
    await createShoppingListItem(db, U, { name: '番茄', quantity: 510, unit: 'g' });
    const week = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(week);
    // 6 pcs x 120 g = 720 g; 510 g listed -> 210 g more, in grams.
    expect(week.banner.need).toEqual([
      expect.objectContaining({ key: 'tomato', name: '番茄', quantity: 210, unit: 'g', listed: { name: '番茄', quantity: 510, unit: 'g' } }),
    ]);
    expect(week.banner.toTaste).toEqual([expect.objectContaining({ key: 'salt', name: '鹽', amount_note: '一小撮', quantity: null })]);
    // The day line agrees: tomato missing, salt is "to taste" (not missing).
    expect(week.meals[0]!.shortages.map((s) => [s.name, s.onShoppingList])).toEqual([['番茄', false]]);
    expect(week.meals[0]!.toTaste.map((s) => s.name)).toEqual(['鹽']);

    const add = JSON.parse((await executeTool(db, U, 'addMealPlanShortagesToShoppingList', { from: FROM, to: TO })).content);
    expect(add.addedCount).toBe(1);
    const rows = await listShoppingListItems(db, U);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: '番茄', quantity: '720', unit: 'g' });
    const after = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(after);
    expect(after.banner.need).toEqual([]);
    expect(after.banner.onList).toEqual([expect.objectContaining({ key: 'tomato', quantity: 720, unit: 'g' })]);
    expect(after.meals[0]!.shortages[0]!.onShoppingList).toBe(true);
  });

  it('one list row is netted once: Egg 4 pcs on the list vs 3 + 3 needed -> need 2 (never in both sections)', async () => {
    const { db } = setup();
    for (const [i, d] of ['A', 'B'].entries()) {
      const r = await createRecipe(db, U, { meal_name: `Dish ${d}`, instructions: ['x'], ingredients: [{ name: i ? '雞蛋' : 'Eggs', quantity: 3, unit: 'pcs' }] });
      await createMealPlan(db, U, { meal_type: 'dinner', serving_date: DATES[i]!, recipe_id: r.id, meal_name: r.meal_name });
    }
    await createShoppingListItem(db, U, { name: 'Egg', quantity: 4, unit: 'pcs' });
    const week = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(week);
    expect(week.banner.need).toEqual([expect.objectContaining({ key: 'egg', quantity: 2, unit: 'pcs', listed: { name: 'Egg', quantity: 4, unit: 'pcs' } })]);
    expect(week.banner.onList).toEqual([]);
  });

  it('a vague list line never covers a numeric need, a numeric line covers a vague one', async () => {
    const { db } = setup();
    const r = await createRecipe(db, U, {
      meal_name: 'Garlic Soup',
      instructions: ['x'],
      ingredients: [{ name: 'Garlic', quantity: 4, unit: 'clove' }, { name: 'Salt', quantity: 0, unit: '', amount_note: 'to taste' }],
    });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: FROM, recipe_id: r.id, meal_name: r.meal_name });
    await createShoppingListItem(db, U, { name: '蒜', quantity: 0, unit: '', amount_note: '少許' });
    await createShoppingListItem(db, U, { name: '鹽', quantity: 1, unit: 'pcs' });
    const week = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(week);
    expect(week.banner.need.map((i) => i.key)).toEqual(['garlic']);
    expect(week.banner.toTaste).toEqual([expect.objectContaining({ key: 'salt', listed: expect.objectContaining({ name: '鹽' }) })]);
    expect(week.meals[0]!.toTaste[0]!.onShoppingList).toBe(true);
  });

  it('is deterministic: identical output on repeated calls (incl. version)', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', { ...planArgs(EN_DISHES), addShortagesToShoppingList: false });
    await createShoppingListItem(db, U, { name: '雞蛋', quantity: 2, unit: 'pcs' });
    await createShoppingListItem(db, U, { name: 'Tomato', quantity: 200, unit: 'g' });
    const a = await computeWeekAvailability(db, U, FROM, TO);
    const b = await computeWeekAvailability(db, U, FROM, TO);
    assertConsistent(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.banner.needCount).toBeGreaterThan(0);
    // Sorted by first date, then key.
    const order = a.banner.need.map((i) => `${i.firstDate}|${i.key}`);
    expect([...order].sort()).toEqual(order);
  });
});
