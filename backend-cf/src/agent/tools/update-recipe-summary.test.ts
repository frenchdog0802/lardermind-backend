import { describe, expect, it } from 'vitest';
import { argsSummary, updateRecipeSummary } from './hitl';
import { roundDisplayQuantity } from '../../db/units';
import { roundQuantitiesForDisplay } from './execute';

const existing = {
  meal_name: 'Lemon Spinach Pasta',
  instructions: ['Serves 2.', 'Boil pasta.'],
  ingredients: [
    { name: 'salt', quantity: 6, unit: 'g' },
    { name: 'pasta', quantity: 200, unit: 'g' },
    { name: 'lemon', quantity: 1, unit: 'pcs' },
  ],
};

describe('updateRecipe approval summary', () => {
  const args = {
    recipe_id: 'a197f82f-1111',
    instructions: ['Serves 4.', 'Boil pasta.'],
    ingredients: [
      { name: 'salt', quantity: 12, unit: 'g' },
      { name: 'pasta', quantity: 400, unit: 'g' },
      { name: 'lemon', quantity: 1, unit: 'pcs' },
    ],
  };

  it('shows name and old → new quantities (en)', () => {
    expect(updateRecipeSummary(existing, args, 'en')).toBe(
      'Lemon Spinach Pasta: salt 6 g → 12 g; pasta 200 g → 400 g; Serves 2 → 4',
    );
  });

  it('is localized (zh)', () => {
    expect(updateRecipeSummary(existing, args, 'zh')).toBe(
      '更新「Lemon Spinach Pasta」：salt 6 g → 12 g; pasta 200 g → 400 g; 份量 2 → 4',
    );
  });

  it('truncates long lists with +N more and shows added/removed', () => {
    const many = {
      ...existing,
      ingredients: Array.from({ length: 10 }, (_, i) => ({ name: `i${i}`, quantity: 1, unit: 'g' })),
    };
    const out = updateRecipeSummary(
      many,
      { ingredients: many.ingredients.map((i) => ({ ...i, quantity: 2 })) },
      'en',
    );
    expect(out).toContain('i0 1 g → 2 g');
    expect(out).toContain('+4 more');
    const added = updateRecipeSummary(existing, { ingredients: [{ name: 'salt', quantity: 6, unit: 'g' }, { name: 'basil', quantity: 1, unit: 'bunch' }] }, 'en');
    expect(added).toContain('+ basil 1 bunch');
    expect(added).toContain('− pasta');
  });

  it('falls back to the plain label when the recipe is unknown', () => {
    expect(argsSummary('updateRecipe', { recipe_id: 'abc' }, 'en')).toBe('update abc');
    expect(argsSummary('updateRecipe', args, 'en', existing)).toMatch(/^Lemon Spinach Pasta: /);
  });
});

describe('display rounding', () => {
  it('rounds per unit', () => {
    expect(roundDisplayQuantity(5.3333, 'tbsp')).toBe(5.25);
    expect(roundDisplayQuantity(0.3, 'tsp')).toBe(0.25);
    expect(roundDisplayQuantity(1.1, 'cup')).toBe(1);
    expect(roundDisplayQuantity(12.4, 'g')).toBe(12);
    expect(roundDisplayQuantity(250.6, 'ml')).toBe(251);
    expect(roundDisplayQuantity(1.23456, 'kg')).toBe(1.23);
    expect(roundDisplayQuantity(0.756, 'l')).toBe(0.76);
    expect(roundDisplayQuantity(2.4, 'pcs')).toBe(2);
    expect(roundDisplayQuantity(0.3, 'g')).toBe(0.3);
  });

  it('rounds tool-result quantities next to a unit, recursively', () => {
    const out = roundQuantitiesForDisplay({
      items: [{ name: 'Vegetable oil', quantity: 5.3333, unit: 'tbsp', on_hand: 5.3333, available: 2.1, reserved: 0.1234 }],
      count: 3.5,
    });
    expect(out.items[0]).toMatchObject({ quantity: 5.25, on_hand: 5.25, available: 2, reserved: 0.12 });
    expect(out.count).toBe(3.5);
  });
});
