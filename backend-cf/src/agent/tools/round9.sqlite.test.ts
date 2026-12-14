import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { executeTool } from './execute';
import { argsSummary } from './hitl';
import { createRecipe, getRecipeDto, updateRecipe } from '../../db/recipe';
import { createShoppingListItem, mergeAddShoppingListItem } from '../../db/shopping-list';
import { computeWeekAvailability } from '../../db/meal-plan';
import { cleanVagueName, nameWithAmountNote, splitVagueName, vagueIngredient } from '../../db/units';
import { ensureDefaultFolders, ensureUncategorizedFolder, listFolders } from '../../db/folder';

const U = 'u-r9';
function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r9@x.com', 'g9')`,
  );
  return h;
}

describe('R9 idempotent vague-name normalization', () => {
  it.each([
    ['鹽（一小撮）', '鹽', '一小撮'],
    ['鹽（一小撮）（一小撮）（一小撮）', '鹽', '一小撮'],
    ['蒜 (少許) （少許）', '蒜', '少許'],
    ['black pepper (to taste)', 'black pepper', 'to taste'],
    ['salt (a pinch) (a pinch)', 'salt', 'a pinch'],
    ['醬油（適量）', '醬油', '適量'],
    ['糖（些許）', '糖', '些許'],
    ['辣椒（依個人喜好）', '辣椒', '依個人喜好'],
    ['oil (as needed)', 'oil', 'as needed'],
    ['sugar (a dash)', 'sugar', 'a dash'],
    ['butter (a little)', 'butter', 'a little'],
  ])('%s', (input, base, note) => {
    expect(splitVagueName(input)).toEqual({ base, note });
    const once = nameWithAmountNote(base, note);
    expect(nameWithAmountNote(once, note)).toBe(once);
    expect(splitVagueName(nameWithAmountNote(input, note))).toEqual({ base, note });
  });

  it('keeps non-vague parentheses', () => {
    expect(splitVagueName('Tofu (firm)')).toBeNull();
    expect(cleanVagueName('Tofu (firm)')).toEqual({ name: 'Tofu (firm)' });
    expect(splitVagueName('Tofu (firm) (to taste)')).toEqual({ base: 'Tofu (firm)', note: 'to taste' });
    expect(vagueIngredient({ name: 'Tofu (firm)', quantity: 200, unit: 'g' })).toBeNull();
  });

  it('repeated save/round-trip never stacks suffixes (create, update, DTO)', async () => {
    const { db } = setup();
    const r = await createRecipe(db, U, {
      meal_name: 'Soup',
      instructions: ['x'],
      ingredients: [{ name: '鹽（一小撮）', quantity: 0, unit: '', amount_note: '一小撮' }],
    });
    expect(r.ingredients[0]).toEqual({ name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' });
    let dto = r;
    for (let i = 0; i < 3; i++) {
      dto = (await updateRecipe(db, U, r.id, { ingredients: dto.ingredients }))!;
    }
    expect(dto.ingredients[0]).toEqual({ name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' });
    // r11: the name is stored CLEAN; the note lives in amount_note (never a suffix).
    const raw = db.prepare('SELECT name, amount_note, canonical_key FROM recipe_ingredients WHERE recipe_id = ?');
    const rows = (await raw.bind(r.id).all<{ name: string; amount_note: string; canonical_key: string }>()).results ?? [];
    expect(rows[0]).toMatchObject({ name: '鹽', amount_note: '一小撮', canonical_key: 'salt' });
    // legacy double-suffix rows are repaired in the DTO (no write on read)
    await db.prepare(`UPDATE recipe_ingredients SET name = ? WHERE recipe_id = ?`).bind('鹽（一小撮）（一小撮）', r.id).run();
    expect((await getRecipeDto(db, U, r.id))!.ingredients[0]).toMatchObject({ name: '鹽', amount_note: '一小撮' });
    const after = (await db.prepare('SELECT name FROM recipe_ingredients WHERE recipe_id = ?').bind(r.id).all<{ name: string }>()).results;
    expect(after![0]!.name).toBe('鹽（一小撮）（一小撮）');
  });
});

describe('R9 availability shortages', () => {
  it('vague shortage is clean; onShoppingList uses count<->mass and unchecked rows', async () => {
    const { db } = setup();
    const rec = await createRecipe(db, U, {
      meal_name: 'Stew',
      instructions: ['x'],
      ingredients: [
        { name: '蒜（少許）（少許）', quantity: 0, unit: '' },
        { name: 'tomato', quantity: 300, unit: 'g' },
        { name: 'rice', quantity: 150, unit: 'g' },
      ],
    });
    await db
      .prepare(`INSERT INTO meal_plans (id, user_id, meal_type, serving_date, recipe_id, meal_name, status, created_at, updated_at) VALUES ('m1', ?, 'dinner', '2026-12-20', ?, 'Stew', 'PLANNED', 1, 1)`)
      .bind(U, rec.id)
      .run();
    await createShoppingListItem(db, U, { name: 'Tomato', quantity: 3, unit: 'pcs' });
    const week = await computeWeekAvailability(db, U, '2026-12-20', '2026-12-20');
    const shortages = week.meals[0]!.toTaste;
    const garlic = shortages.find((s) => s.name === '蒜')!;
    expect(garlic).toMatchObject({ needed: 0, unit: '', amount_note: '少許', onShoppingList: false });
    expect(JSON.stringify(week)).not.toContain('（');
    const tomato = week.weekShortages.find((s) => s.name === 'tomato')!;
    expect(tomato.onShoppingList).toBe(true);
    expect(tomato.shoppingListUnit).toBe('g');
    expect(tomato.shoppingListQuantity).toBeGreaterThanOrEqual(300);
    expect(week.weekShortages.find((s) => s.name === 'rice')!.onShoppingList).toBe(false);
  });
});

describe('R9 numeric replaces vague', () => {
  it('reports vagueReplaced and never sums a number into a vague row', async () => {
    const { db } = setup();
    await createShoppingListItem(db, U, { name: 'garlic', quantity: 0, unit: '', amount_note: '少許' });
    const res = await mergeAddShoppingListItem(db, U, { name: 'garlic', quantity: 7, unit: 'clove' });
    expect(res.replacedVague).toEqual([{ name: 'garlic', note: '少許' }]);
    expect(Number(res.item.quantity)).toBe(7);
    const tool = JSON.parse(
      (await executeTool(db, U, 'addItemsToShoppingList', { items: [{ name: 'garlic', quantity: 2, unit: 'clove' }] })).content,
    );
    expect(tool.vagueReplaced).toBeUndefined();
  });
});

describe('R9 approval card for createRecipe', () => {
  const ings = [
    { name: 'beef', quantity: 300, unit: 'g' },
    { name: 'black pepper', quantity: 0, unit: '', amount_note: '少許' },
    { name: 'salt', quantity: 0, unit: '', amount_note: 'a pinch' },
    { name: 'a', quantity: 1, unit: 'pcs' },
    { name: 'b', quantity: 1, unit: 'pcs' },
    { name: 'c', quantity: 1, unit: 'pcs' },
    { name: 'd', quantity: 1, unit: 'pcs' },
    { name: 'e', quantity: 1, unit: 'pcs' },
  ];
  it('lists ingredients, caps them, never prints 0', () => {
    const s = argsSummary('createRecipe', { meal_name: 'Pepper Steak', ingredients: ings }, 'en');
    expect(s).toBe('Pepper Steak — beef 300 g, black pepper 少許, salt a pinch, a 1 pcs, b 1 pcs, c 1 pcs, … (+2 more)');
    expect(s).not.toMatch(/\b0\b/);
    expect(argsSummary('createRecipe', { meal_name: 'X', ingredients: [] }, 'en')).toBe('X');
    expect(argsSummary('createRecipe', { meal_name: 'X', ingredients: ings }, 'zh').length).toBeLessThan(200);
  });
});

describe('R9 default folder race', () => {
  it('parallel first loads leave a single Uncategorized folder', async () => {
    const { db } = setup();
    const [, id] = await Promise.all([ensureDefaultFolders(db, U), ensureUncategorizedFolder(db, U)]);
    const folders = await listFolders(db, U);
    expect(folders.filter((f) => f.name === 'Uncategorized')).toHaveLength(1);
    expect(folders.find((f) => f.name === 'Uncategorized')!.id).toBe(id);
  });
});
