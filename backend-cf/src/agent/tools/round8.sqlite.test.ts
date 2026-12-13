import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { executeTool } from './execute';
import { argsSummary } from './hitl';
import { createRecipe, getRecipeDto, listRecipeIngredientRows } from '../../db/recipe';
import {
  collapseShoppingDuplicates,
  createShoppingListItem,
  listShoppingListItems,
  mergeAddShoppingListItem,
  toShoppingListItemDto,
} from '../../db/shopping-list';

const U = 'u-r8';
function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r8@x.com', 'g8')`,
  );
  return h;
}
const shape = (rows: Awaited<ReturnType<typeof listShoppingListItems>>) =>
  rows.map((r) => [r.name, Number(r.quantity), r.unit, r.amount_note ?? null]);

describe('R8 recipe DTO: clean name + amount_note', () => {
  const ings = [
    { name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' },
    { name: 'salt', quantity: 1, unit: 'pcs', amount_note: 'a pinch' },
    { name: 'soy sauce（適量）', quantity: 0, unit: '' }, // old client: suffix
    { name: 'rice', quantity: 200, unit: 'g' },
  ];
  it('create/detail/list/tool all expose clean vague lines', async () => {
    const { db } = setup();
    const created = await createRecipe(db, U, { meal_name: 'Steak', instructions: ['cook'], ingredients: ings });
    const expected = [
      { name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' },
      { name: 'salt', quantity: 0, unit: '', amount_note: 'a pinch' },
      { name: 'soy sauce', quantity: 0, unit: '', amount_note: '適量' },
      { name: 'rice', quantity: 200, unit: 'g' },
    ];
    expect(created.ingredients).toEqual(expected);
    expect((await getRecipeDto(db, U, created.id))!.ingredients).toEqual(expected);
    const tool = JSON.parse((await executeTool(db, U, 'getRecipeDetails', { recipeId: created.id })).content);
    expect(tool.recipe.ingredients).toEqual(expected);
    const rows = await listRecipeIngredientRows(db, created.id);
    expect(rows.map((r) => r.name)).toHaveLength(4);
    const listed = JSON.parse((await executeTool(db, U, 'listMyRecipes', {})).content);
    expect(JSON.stringify(listed)).not.toContain('（');
  });

  it('createRecipe tool card carries amount_note', async () => {
    const { db } = setup();
    const res = await executeTool(db, U, 'createRecipe', { meal_name: 'Steak', instructions: ['cook'], ingredients: ings });
    const card = (res.cardData as { ingredients: Array<Record<string, unknown>> }).ingredients;
    expect(card[0]).toMatchObject({ name: 'black pepper', amount_note: '少許' });
    expect(card[2]).toMatchObject({ name: 'soy sauce', amount_note: '適量' });
    expect(JSON.stringify(card)).not.toContain('（');
  });
});

describe('R8 approval summaries never print 0 for vague items', () => {
  const items = [
    { name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' },
    { name: 'salt', quantity: 1, unit: 'g', amount_note: 'a pinch' },
    { name: 'soy sauce（適量）', quantity: 0, unit: '' },
    { name: 'rice', quantity: 200, unit: 'g' },
  ];
  it.each(['addItemsToShoppingList', 'addPantryItems'])('%s', (tool) => {
    const s = argsSummary(tool, { items });
    expect(s).toBe('black pepper 少許, salt a pinch, soy sauce 適量, rice 200 g');
  });
  it('updateRecipe shows the note, not 0', () => {
    const s = argsSummary(
      'updateRecipe',
      { recipe_id: 'r', ingredients: [{ name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' }, { name: 'rice', quantity: 300, unit: 'g' }] },
      'en',
      {
        meal_name: 'X',
        instructions: [],
        ingredients: [
          { name: 'rice', quantity: 200, unit: 'g' },
          { name: 'black pepper', quantity: 0, unit: '', amount_note: 'to taste' },
        ],
      },
    );
    expect(s).toContain('black pepper to taste → 少許');
    expect(s).toContain('rice 200 g → 300 g');
    expect(s).not.toMatch(/ 0( |$|;)/);
  });
  it('new vague ingredient in updateRecipe', () => {
    const s = argsSummary('updateRecipe', { recipe_id: 'r', ingredients: [{ name: 'salt', quantity: 0, unit: '', amount_note: 'a pinch' }] }, 'en', {
      meal_name: 'X', instructions: [], ingredients: [],
    });
    expect(s).toContain('+ salt a pinch');
  });
});

describe('R8 shopping: numeric replaces a vague-only row', () => {
  it('add: black pepper vague then 黑胡椒 2 g / black pepper 1 tsp', async () => {
    for (const add of [
      { name: '黑胡椒', quantity: 2, unit: 'g' },
      { name: 'Black Pepper', quantity: 1, unit: 'tsp' },
      { name: 'black pepper', quantity: 3, unit: 'pcs' },
      { name: 'ground black pepper', quantity: 5, unit: 'g' },
    ]) {
      const { db } = setup();
      await mergeAddShoppingListItem(db, U, { name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' });
      await mergeAddShoppingListItem(db, U, add);
      const rows = await listShoppingListItems(db, U);
      expect(rows.length, JSON.stringify(add)).toBe(1);
      expect(rows[0]!.amount_note ?? null, JSON.stringify(add)).toBeNull();
      expect(Number(rows[0]!.quantity)).toBeGreaterThan(0);
      expect(rows[0]!.unit).not.toBe('');
      const dto = toShoppingListItemDto(rows[0]!);
      expect(dto.amount_note).toBeUndefined();
    }
  });

  it('legacy row "black pepper (to taste)" 1 pcs is replaced; stale note on numeric row is cleaned on read', async () => {
    const { db, sqlite } = setup();
    await createShoppingListItem(db, U, { name: 'Black Pepper (to taste)', quantity: 1, unit: 'pcs' });
    await mergeAddShoppingListItem(db, U, { name: '黑胡椒', quantity: 2, unit: 'g' });
    expect(shape(await listShoppingListItems(db, U))).toEqual([['黑胡椒', 2, 'g', null]]);

    // numeric row that still carries an amount_note (stale) is treated as numeric on read
    const h2 = setup();
    await createShoppingListItem(h2.db, U, { name: 'Black Pepper', quantity: 0, unit: '', amount_note: 'a pinch' });
    h2.sqlite.exec(`UPDATE shopping_list_items SET quantity='4', unit='g'`);
    const dto = toShoppingListItemDto((await listShoppingListItems(h2.db, U))[0]!);
    expect(dto).toMatchObject({ quantity: 4, unit: 'g' });
    expect(dto.amount_note).toBeUndefined();
    void sqlite;
  });

  it('merge-on-read: vague + numeric duplicates collapse to the numeric row, any order', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'Black Pepper', quantity: 0, unit: '', amount_note: '少許' });
    await createShoppingListItem(db, U, { name: '黑胡椒', quantity: 2, unit: 'g' });
    await collapseShoppingDuplicates(db, U);
    expect(shape(await listShoppingListItems(db, U))).toEqual([['黑胡椒', 2, 'g', null]]);
  });

  it('getShoppingList/addItems tool: vague row then numeric via tool replaces it', async () => {
    const { db } = setup();
    await executeTool(db, U, 'addItemsToShoppingList', { items: [{ name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' }] });
    await executeTool(db, U, 'addItemsToShoppingList', { items: [{ name: 'black pepper', quantity: 2, unit: 'g' }] });
    const list = JSON.parse((await executeTool(db, U, 'getShoppingList', {})).content);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ quantity: 2, unit: 'g' });
    expect(list.items[0].amount_note).toBeUndefined();
  });

  it('vague rows always have a note, clean name and unit "" (legacy suffix row, quantity 1 pcs)', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'salt (to taste)', quantity: 1, unit: 'pcs' });
    const list = JSON.parse((await executeTool(db, U, 'getShoppingList', {})).content);
    expect(list.items[0]).toMatchObject({ name: 'salt', quantity: 0, unit: '', amount_note: 'to taste' });
  });
});

import { looksLikeNarration } from '../tool-runs';
describe('R8 replies never claim numeric amounts for vague items', () => {
  it.each([
    'I added them without numeric amounts, as written in the recipe.',
    'They were added with a default quantity of 1.',
    'Black pepper was added as 1 pcs.',
    '已加入，但沒有具體數量。',
  ])('strips %s', (s) => {
    expect(looksLikeNarration(s)).toBe(true);
  });
  it('keeps the accurate sentence', () => {
    expect(looksLikeNarration('Black pepper and salt are listed as to taste.')).toBe(false);
  });
});
