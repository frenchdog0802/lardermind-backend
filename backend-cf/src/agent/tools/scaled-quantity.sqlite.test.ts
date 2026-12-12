// Round 3 P1: a scaled 12 g was saved as 10 g (rounding to 5 above 10 g).
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { executeTool } from './execute';

const U = 'u-scale';

describe('recipe quantities are saved as sent (small g/ml stay exact)', () => {
  it('createRecipe, updateRecipe and planMeals keep 12 g; 52.5 ml -> 55; 130 stays', async () => {
    const h = createSqliteD1();
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'sc@x.com', 'gsc')`,
    );
    const ingredients = [
      { name: 'Salt', quantity: 12, unit: 'g' },
      { name: 'Stock', quantity: 52.5, unit: 'ml' },
      { name: 'Flour', quantity: 130, unit: 'g' },
    ];
    const created = JSON.parse(
      (await executeTool(h.db, U, 'createRecipe', { meal_name: 'Scaled', instructions: ['Serves 4.'], ingredients })).content,
    );
    const id = created.recipe?.id ?? created.id ?? created.recipeId;
    const read = async (rid: string) =>
      JSON.parse((await executeTool(h.db, U, 'getRecipeDetails', { recipeId: rid })).content).recipe.ingredients.map(
        (i: { name: string; quantity: number }) => [i.name, i.quantity],
      );
    expect(await read(id)).toEqual([['Salt', 12], ['Stock', 55], ['Flour', 130]]);

    await executeTool(h.db, U, 'updateRecipe', { recipe_id: id, ingredients: [{ name: 'Salt', quantity: 12, unit: 'g' }] });
    expect(await read(id)).toEqual([['Salt', 12]]);

    const plan = JSON.parse(
      (await executeTool(h.db, U, 'planMeals', {
        meals: [{ meal_type: 'dinner', serving_date: '2026-12-14', meal_name: 'Soup', ingredients: [{ name: 'Salt', quantity: 12, unit: 'g' }] }],
        addShortagesToShoppingList: false,
      })).content,
    );
    const soupId = plan.created[0].recipe_id;
    expect(await read(soupId)).toEqual([['Salt', 12]]);
  });
});
