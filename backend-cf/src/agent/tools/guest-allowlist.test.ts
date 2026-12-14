import { describe, expect, it } from 'vitest';
import { GUEST_TOOL_ALLOWLIST, isGuestAllowedTool } from './guest-allowlist';

describe('guest tool allowlist', () => {
  it('allows read-only tools', () => {
    expect(isGuestAllowedTool('suggestMealsFromPantry')).toBe(true);
    expect(isGuestAllowedTool('listPantry')).toBe(true);
  });

  it('blocks closed-loop tools', () => {
    expect(isGuestAllowedTool('addPantryItems')).toBe(false);
    expect(isGuestAllowedTool('createRecipe')).toBe(false);
    expect(isGuestAllowedTool('planMeals')).toBe(false);
    expect(isGuestAllowedTool('confirmMealPlan')).toBe(false);
    expect(isGuestAllowedTool('addShoppingItems')).toBe(false);
    expect(isGuestAllowedTool('adjustPantryItems')).toBe(false);
  });

  it('allowlist matches design set', () => {
    expect([...GUEST_TOOL_ALLOWLIST].sort()).toEqual(
      [
        'getPreferences',
        'getRecipeDetails',
        'getShoppingList',
        'listMyRecipes',
        'listPantry',
        'suggestMealsFromPantry',
      ].sort(),
    );
  });
});
