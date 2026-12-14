import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { executeTool } from './execute';
import { normalizeToolCallArgs } from './normalize-args';
import { createRecipe, listRecipes, getRecipeDto, listRecipeIngredientRows } from '../../db/recipe';
import {
  collapseShoppingDuplicates,
  createShoppingListItem,
  listShoppingListItems,
  mergeAddShoppingListItem,
  syncItemsToPantry,
  unsyncItemsFromPantry,
  toShoppingListItemDto,
  updateShoppingListItem,
} from '../../db/shopping-list';
import { createSession, insertMessage, repairPlaceholderTitles, listSessions } from '../../db/chat';
import { cleanModelText } from '../tool-runs';
import { dishKeySet, sameDish } from '../../db/dish-keys';

const U = 'u-r7';
function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r7@x.com', 'g7')`,
  );
  return h;
}
const dinner = (date: string, meal_name: string, ingredients: Array<Record<string, unknown>>) => ({
  meal_name, meal_type: 'dinner', serving_date: date, ingredients, steps: ['cook'],
});
const plan = async (db: D1Database, args: Record<string, unknown>) =>
  JSON.parse((await executeTool(db, U, 'planMeals', args)).content);

describe('P1-A vague amounts never get a number on the shopping list', () => {
  it('tool add: existing numeric rows stay unchanged; new vague items get a number-less row', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'Black Pepper', quantity: 4, unit: 'g' });
    await createShoppingListItem(db, U, { name: 'Salt', quantity: 23, unit: 'g' });
    const args = {
      items: [
        { name: '黑胡椒（少許）', canonical_en: 'black pepper' },
        { name: 'salt', quantity: 1, unit: 'g', amount_note: 'a pinch' },
        { name: 'soy sauce', quantity: 0, unit: '' },
      ],
    };
    const [call] = await normalizeToolCallArgs(db, U, [{ name: 'addItemsToShoppingList', arguments: args }]);
    const res = JSON.parse((await executeTool(db, U, 'addItemsToShoppingList', call!.arguments)).content);
    expect(res.alreadyOnListCount).toBe(2);
    expect(res.addedCount).toBe(1);
    expect(res.totalCount).toBe(3);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((r) => [r.name, Number(r.quantity), r.unit, r.amount_note ?? null])).toEqual([
      ['Black Pepper', 4, 'g', null],
      ['Salt', 23, 'g', null],
      ['soy sauce', 0, '', 'to taste'],
    ]);
    const dto = toShoppingListItemDto(rows[2]!);
    expect(dto).toMatchObject({ name: 'soy sauce', quantity: 0, unit: '', amount_note: 'to taste' });
    const list = JSON.parse((await executeTool(db, U, 'getShoppingList', {})).content);
    expect(list.items[2]).toMatchObject({ amount_note: 'to taste' });
  });

  it('merge-on-read: numeric wins, duplicate vague rows collapse; sync/unsync tolerate vague rows', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'salt', quantity: 0, unit: '', amount_note: 'to taste' });
    await createShoppingListItem(db, U, { name: '鹽', quantity: 0, unit: '', amount_note: '少許', canonical_en: 'salt' } as never);
    await createShoppingListItem(db, U, { name: 'pepper', quantity: 0, unit: '', amount_note: 'a pinch' });
    await createShoppingListItem(db, U, { name: 'Pepper', quantity: 5, unit: 'g' });
    await collapseShoppingDuplicates(db, U);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((r) => [r.name, Number(r.quantity)]).sort()).toEqual([['Pepper', 5], ['salt', 0]].sort());
    const vague = rows.find((r) => r.name === 'salt')!;
    await updateShoppingListItem(db, U, vague.id, { checked: true });
    const s = await syncItemsToPantry(db, U, [{ id: vague.id }]);
    expect(s.synced).toHaveLength(1);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM pantry_items').first<{ n: number }>())!.n).toBe(0);
    expect((await unsyncItemsFromPantry(db, U, [vague.id])).unsynced).toHaveLength(1);
  });

  it('reply guard strips placeholder explanations', () => {
    const t = 'Added to your list. The Shopping list needs a number for every item, so I added 1 g as a placeholder.';
    expect(cleanModelText(t)).not.toMatch(/needs a number|placeholder/i);
    expect(cleanModelText('已加入清單。購物清單需要數字，所以預留數字 1。', 'zh-TW')).not.toMatch(/預留數字/);
  });
});

async function snapshot(db: D1Database, ids: string[]) {
  const ph = ids.map(() => '?').join(',');
  const q = async (sql: string) => JSON.stringify((await db.prepare(sql).bind(...ids).all()).results);
  return [
    await q(`SELECT * FROM recipes WHERE id IN (${ph}) ORDER BY id`),
    await q(`SELECT * FROM recipe_ingredients WHERE recipe_id IN (${ph}) ORDER BY id`),
  ];
}

describe('P1-B saved recipes are never mutated by planning / shopping / reads', () => {
  it('EN plan -> ZH replace re-plan -> reconcile -> reads/shopping/pantry: recipe rows byte-identical', async () => {
    const { db } = setup();
    await plan(db, {
      meals: [
        dinner('2026-12-14', 'Tomato Egg Stir-Fry', [{ name: 'Eggs', quantity: 6, unit: 'pcs' }, { name: 'tomato', quantity: 3, unit: 'pcs' }, { name: 'salt', amount_note: 'a pinch' }]),
        dinner('2026-12-15', 'Egg Fried Rice', [{ name: 'egg', quantity: 2, unit: 'pcs' }, { name: 'rice', quantity: 300, unit: 'g' }]),
      ],
    });
    const origIds = (await listRecipes(db, U)).map((r) => r.id);
    const snap = await snapshot(db, origIds);
    await plan(db, {
      meals: [
        dinner('2026-12-14', '番茄炒蛋', [{ name: '雞蛋', quantity: 4, unit: 'pcs' }]),
        dinner('2026-12-15', '蛋炒飯', [{ name: '雞蛋', quantity: 1, unit: 'pcs' }]),
      ],
    });
    await plan(db, { mode: 'replace', meals: [dinner('2026-12-14', 'Tomato Egg Stir-Fry', [{ name: 'egg', quantity: 4, unit: 'pcs' }])] });
    const recipes = await listRecipes(db, U);
    expect(recipes.length).toBeGreaterThanOrEqual(2);
    for (const r of recipes) {
      await getRecipeDto(db, U, r.id);
      await listRecipeIngredientRows(db, r.id);
      await executeTool(db, U, 'getRecipeDetails', { recipe_id: r.id });
      const ings = await listRecipeIngredientRows(db, r.id);
      await executeTool(db, U, 'addItemsToShoppingList', {
        items: ings.map((i) => ({ name: i.name, quantity: Number(i.quantity), unit: i.unit })),
      });
    }
    await executeTool(db, U, 'listMyRecipes', {});
    for (let i = 0; i < 3; i++) await executeTool(db, U, 'getShoppingList', {});
    const items = await listShoppingListItems(db, U);
    for (const it of items) await updateShoppingListItem(db, U, it.id, { checked: true });
    await syncItemsToPantry(db, U, items.map((i) => ({ id: i.id })));
    expect(await snapshot(db, origIds)).toEqual(snap);
  });

  it('dish keys never link a different dish', () => {
    expect(sameDish('Tomato Egg Stir-Fry', 'Egg Fried Rice')).toBe(false);
    expect(sameDish('番茄炒蛋', '蛋炒飯')).toBe(false);
    expect(dishKeySet('Egg Fried Rice')).not.toEqual(dishKeySet('Tomato Egg Stir-Fry'));
  });
});

describe('minor 2: session titles', () => {
  it('placeholder titles (any locale) derive from the first user message; real titles stay', async () => {
    const { db } = setup();
    const a = await createSession(db, U, 'Approved kitchen updates');
    const b = await createSession(db, U, '已核准的廚房更新');
    const c = await createSession(db, U, 'My own title');
    const d = await createSession(db, U);
    for (const s of [a, b, c]) {
      await insertMessage(db, { userId: U, sessionId: s.id, role: 'user', content: 'Plan my dinners for the week please, with lots of vegetables' });
    }
    await repairPlaceholderTitles(db, U, await listSessions(db, U));
    const byId = Object.fromEntries((await listSessions(db, U)).map((s) => [s.id, s.title]));
    expect(byId[a.id]).toMatch(/^Plan my dinners for the week please/);
    expect(byId[a.id]!.length).toBeLessThanOrEqual(40);
    expect(byId[b.id]).toBe(byId[a.id]);
    expect(byId[c.id]).toBe('My own title');
    expect(byId[d.id]).toBe('New chat');
  });
});
