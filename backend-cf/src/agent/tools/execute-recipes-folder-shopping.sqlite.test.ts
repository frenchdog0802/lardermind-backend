import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { createRecipe, getRecipeDto, listRecipes, withDefaultFolder } from '../../db/recipe';
import { listFolders } from '../../db/folder';
import { listMealPlans } from '../../db/meal-plan';
import { executeTool } from './execute';
import { isMutatingTool } from './hitl';
import { isGuestAllowedTool } from './guest-allowlist';
import { COOKING_TOOLS } from './definitions';

const U = 'u-fix';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'f@x.com', 'gf')`,
  );
  return h;
}

describe('recipe folder default', () => {
  it('createRecipe tool puts the recipe in Uncategorized, reusing a case-insensitive existing folder', async () => {
    const { db, sqlite } = setup();
    sqlite.exec(
      `INSERT INTO folders (id, user_id, name, icon) VALUES ('f-un', '${U}', 'uncategorized', '')`,
    );
    const res = await executeTool(db, U, 'createRecipe', { meal_name: 'Soup', ingredients: [] });
    expect(JSON.parse(res.content).recipe.folder_id).toBe('f-un');
    expect((await listFolders(db, U)).length).toBe(1);
  });

  it('creates the folder when missing and honours an explicit folder_id', async () => {
    const { db } = setup();
    const a = await createRecipe(db, U, { meal_name: 'A', instructions: [], ingredients: [] });
    const folders = await listFolders(db, U);
    expect(folders.map((f) => f.name)).toEqual(['Uncategorized']);
    expect(a.folder_id).toBe(folders[0]!.id);
    const b = await createRecipe(db, U, {
      meal_name: 'B',
      folder_id: 'custom',
      instructions: [],
      ingredients: [],
    });
    expect(b.folder_id).toBe('custom');
  });

  it('maps NULL / empty folder_id on old rows to the Uncategorized id', async () => {
    const { db, sqlite } = setup();
    sqlite.exec(
      `INSERT INTO recipes (id, user_id, folder_id, meal_name, instructions) VALUES ('r-null', '${U}', NULL, 'Old', ''), ('r-empty', '${U}', '', 'Old2', '')`,
    );
    const rows = await withDefaultFolder(db, U, await listRecipes(db, U));
    const un = (await listFolders(db, U))[0]!;
    expect(rows.map((r) => r.folder_id)).toEqual([un.id, un.id]);
    expect((await getRecipeDto(db, U, 'r-null'))!.folder_id).toBe(un.id);
  });
});

describe('planMeals auto-saves recipes', () => {
  it('links an existing recipe (case-insensitive) and creates others with details', async () => {
    const { db } = setup();
    const existing = await createRecipe(db, U, {
      meal_name: 'Braised Pork',
      instructions: ['x'],
      ingredients: [],
    });
    const res = await executeTool(db, U, 'planMeals', {
      allow_repeat: true,
      meals: [
        { meal_name: '  braised pork ', meal_type: 'dinner', serving_date: '2026-12-12' },
        {
          meal_name: 'Tomato Egg',
          meal_type: 'dinner',
          serving_date: '2026-12-12',
          ingredients: [
            { name: 'tomato', quantity: 2, unit: 'pcs' },
            { name: 'egg', quantity: 3, unit: 'pcs' },
          ],
          steps: ['Beat eggs', 'Fry'],
        },
        // same dish on another day: reuse, not a second recipe
        { meal_name: 'Tomato Egg', meal_type: 'dinner', serving_date: '2026-12-13' },
      ],
    });
    const body = JSON.parse(res.content);
    expect(body.recipesCreated).toBe(1);
    expect(body.recipesLinked).toBe(1);
    // Missing ingredients were added in the same step: plan card + shopping card in one multi_action.
    expect(res.cardType).toBe('multi_action');
    const planCard = (res.cardData?.actions as Array<{ type: string; data: Record<string, unknown> }>)[0]!;
    expect(planCard.type).toBe('meal_plan_updated');
    expect(planCard.data.recipesCreated).toBe(1);
    expect(planCard.data.recipesLinked).toBe(1);
    expect(body.shoppingList.addedCount).toBeGreaterThan(0);

    const recipes = await listRecipes(db, U);
    expect(recipes).toHaveLength(2);
    const tomato = recipes.find((r) => r.meal_name === 'Tomato Egg')!;
    const dto = (await getRecipeDto(db, U, tomato.id))!;
    expect(dto.ingredients.map((i) => i.name)).toEqual(['tomato', 'egg']);
    expect(dto.instructions).toEqual(['Beat eggs', 'Fry']);
    expect(dto.folder_id).not.toBe('');

    const plans = await listMealPlans(db, U);
    expect(plans).toHaveLength(3);
    for (const p of plans) {
      expect(p.recipe_id).toBe(p.meal_name === 'Tomato Egg' ? tomato.id : existing.id);
    }
  });
});

describe('shopping list tools', () => {
  it('addItemsToShoppingList reports addedCount and totalCount', async () => {
    const { db } = setup();
    await executeTool(db, U, 'addItemsToShoppingList', {
      items: [{ name: 'egg', quantity: 6, unit: 'pcs' }],
    });
    const res = await executeTool(db, U, 'addItemsToShoppingList', {
      items: [
        { name: 'egg', quantity: 6, unit: 'pcs' },
        { name: 'milk', quantity: 1, unit: 'l' },
      ],
    });
    const body = JSON.parse(res.content);
    expect(body.addedCount).toBe(2);
    expect(body.totalCount).toBe(2);
    expect(res.cardData?.totalCount).toBe(2);
  });

  it('getShoppingList is a non-mutating, guest-allowed read tool', async () => {
    const { db } = setup();
    expect(COOKING_TOOLS.some((t) => t.function.name === 'getShoppingList')).toBe(true);
    expect(isMutatingTool('getShoppingList')).toBe(false);
    expect(isGuestAllowedTool('getShoppingList')).toBe(true);
    await executeTool(db, U, 'addItemsToShoppingList', {
      items: [{ name: 'rice', quantity: 2, unit: 'kg' }],
    });
    const res = await executeTool(db, U, 'getShoppingList', {});
    expect(res.cardType).toBeUndefined();
    expect(JSON.parse(res.content)).toEqual({
      items: [{ name: 'rice', quantity: 2, unit: 'kg', checked: false }],
      totalCount: 1,
    });
  });
});
