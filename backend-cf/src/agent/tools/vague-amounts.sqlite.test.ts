import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { listRecipes, getRecipeDto } from '../../db/recipe';
import { listShoppingListItems } from '../../db/shopping-list';
import { computeWeekAvailability } from '../../db/meal-plan';
import { scrubFieldNames } from '../field-names';
import { vagueAmountNote, vagueIngredient } from '../../db/units';
import { normalizeToolCallArgs } from './normalize-args';
import { executeTool } from './execute';

const U = 'u-vague';
function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'v@x.com', 'gv')`,
  );
  return h;
}

describe('vague amounts', () => {
  it('recognizes vague phrases and nothing else', () => {
    for (const t of ['少許', '適量', '一點', 'a pinch', 'to taste', 'Some', 'a bit', '(少許)']) {
      expect(vagueAmountNote(t), t).toBeTruthy();
    }
    for (const t of ['1 tsp', '3 g', '', 'pepper']) expect(vagueAmountNote(t), t).toBeNull();
    expect(vagueIngredient({ name: '黑胡椒', quantity: 1, unit: 'tsp', amount_note: '少許' })).toEqual({ name: '黑胡椒（少許）', note: '少許' });
    expect(vagueIngredient({ name: 'black pepper (to taste)', quantity: 1, unit: 'tsp' })?.name).toBe('black pepper (to taste)');
    expect(vagueIngredient({ name: 'salt', quantity: 5, unit: 'g' })).toBeNull();
  });

  it('createRecipe saves 少許 as such: quantity 0, no unit, no invented 3 g / 1 tsp', async () => {
    const { db } = setup();
    const args = {
      meal_name: 'Pepper Steak',
      instructions: ['cook'],
      ingredients: [
        { name: '黑胡椒', amount_note: '少許' },
        { name: '黑胡椒粉', quantity: 1, unit: 'tsp', amount_note: '少許' },
        { name: 'salt', unit: 'g', amount_note: 'to taste' },
        { name: 'beef', quantity: 300, unit: 'g' },
      ],
    };
    const [call] = await normalizeToolCallArgs(db, U, [{ name: 'createRecipe', arguments: args }]);
    await executeTool(db, U, 'createRecipe', call!.arguments);
    const [r] = await listRecipes(db, U);
    const dto = await getRecipeDto(db, U, r!.id);
    const byName = Object.fromEntries(dto!.ingredients.map((i) => [i.name, i]));
    expect(byName['黑胡椒（少許）']).toMatchObject({ quantity: 0, unit: '', amount_note: '少許' });
    expect(byName['黑胡椒粉（少許）']).toMatchObject({ quantity: 0, unit: '', amount_note: '少許' });
    expect(byName['salt (to taste)']).toMatchObject({ quantity: 0, unit: '', amount_note: 'to taste' });
    expect(byName['beef']).toMatchObject({ quantity: 300, unit: 'g' });
    expect(JSON.stringify(dto)).not.toMatch(/converted|3 g/);
  });

  it('planMeals recipes keep vague amounts and never create shortages / shopping lines for them', async () => {
    const { db } = setup();
    const r = await executeTool(db, U, 'planMeals', {
      meals: [
        {
          meal_name: 'Steak',
          meal_type: 'dinner',
          serving_date: '2026-12-25',
          ingredients: [{ name: '黑胡椒', amount_note: '少許' }, { name: 'beef', quantity: 300, unit: 'g' }],
        },
      ],
    });
    expect(JSON.parse(r.content).errors).toEqual([]);
    const names = (await listShoppingListItems(db, U)).map((x) => x.name);
    expect(names).toEqual(['beef']);
    const week = await computeWeekAvailability(db, U, '2026-12-25', '2026-12-25');
    expect(week.weekShortages.map((s) => s.name)).toEqual(['beef']);
  });

  it('shopping add of a vague item adds a number-less row, not a converted amount', async () => {
    const { db } = setup();
    const args = { items: [{ name: 'black pepper', quantity: 1, unit: 'tsp', amount_note: 'a pinch' }] };
    const [call] = await normalizeToolCallArgs(db, U, [{ name: 'addItemsToShoppingList', arguments: args }]);
    await executeTool(db, U, 'addItemsToShoppingList', call!.arguments);
    const rows = await listShoppingListItems(db, U);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'black pepper', quantity: '0', unit: '', amount_note: 'a pinch' });
  });

  it('strips fabricated conversion notes from replies', () => {
    expect(scrubFieldNames('黑胡椒 3 g (converted from 1 tsp)', 'zh')).toBe('黑胡椒 3 g');
    expect(scrubFieldNames('Black pepper 3 g (auto-converted from 1 tsp), salt.', 'en')).toBe('Black pepper 3 g, salt.');
    expect(scrubFieldNames('黑胡椒（由 1 茶匙換算）', 'zh')).toBe('黑胡椒');
    expect(scrubFieldNames('Pepper (freshly ground)', 'en')).toBe('Pepper (freshly ground)');
  });
});
