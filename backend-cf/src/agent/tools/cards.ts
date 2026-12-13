import { isMutatingTool } from './hitl';

export const TOOL_CARD_TYPES: Record<string, string> = {
  addPantryItems: 'pantry_updated',
  updatePantryItems: 'pantry_updated',
  removePantryItems: 'pantry_updated',
  addItemsToShoppingList: 'shopping_list_updated',
  addMealPlanShortagesToShoppingList: 'shopping_list_updated',
  createRecipe: 'recipe_created',
  updateRecipe: 'recipe_updated',
  addRecipeToMenu: 'meal_plan_updated',
  planMeals: 'meal_plan_updated',
  updatePreferences: 'preferences_updated',
  suggestMealsFromPantry: 'meal_suggestions',
};

/** Flat card payload expected by web/mobile `recipe_created` UI. */
export function recipeCreatedCardData(recipe: {
  id: string;
  meal_name: string;
  ingredients: unknown[];
  instructions: string[];
}): Record<string, unknown> {
  return {
    recipeId: recipe.id,
    recipeName: recipe.meal_name,
    ingredientCount: recipe.ingredients.length,
    ingredients: recipe.ingredients
      .map((raw) => {
        const ing = (raw ?? {}) as Record<string, unknown>;
        return {
          name: typeof ing.name === 'string' ? ing.name : '',
          ...(ing.quantity !== undefined && ing.quantity !== null
            ? { quantity: ing.quantity as string | number }
            : {}),
          ...(typeof ing.unit === 'string' && ing.unit ? { unit: ing.unit } : {}),
          ...(typeof ing.amount_note === 'string' && ing.amount_note ? { amount_note: ing.amount_note } : {}),
        };
      })
      .filter((i) => i.name),
    steps: recipe.instructions,
  };
}

/** Flat card payload expected by web/mobile `meal_plan_updated` UI. */
export function mealPlanUpdatedCardData(plan: {
  id: string;
  meal_name: string;
  meal_type: string;
  serving_date: string;
}): Record<string, unknown> {
  return {
    mealPlanId: plan.id,
    recipeName: plan.meal_name,
    mealType: plan.meal_type,
    servingDate: plan.serving_date,
  };
}

export type DefineUnitAction = {
  action_required: 'define_unit';
  item: string;
  from_unit: string;
  to_unit: string;
};

/** Flat card payload expected by web/mobile `meal_suggestions` UI. */
export function mealSuggestionsCardData(
  suggestions: Array<{
    id: string;
    meal_name: string;
    matchScore: number | null;
    ingredients?: unknown[];
    instructions?: string[];
    missingIngredients?: string[];
    missingMains?: string[];
    conditionalSeasonings?: string[];
    cookStatus?: string;
    cookable?: boolean;
  }>,
  actions?: DefineUnitAction[],
): Record<string, unknown> {
  return {
    suggestions: suggestions.map((s) => ({
      recipeId: s.id,
      recipeName: s.meal_name,
      matchScore: s.matchScore,
      // Saved recipe data from the DB (never model-written).
      ...(s.ingredients ? { ingredients: s.ingredients } : {}),
      ...(s.instructions ? { steps: s.instructions } : {}),
      ...(s.missingIngredients
        ? { missingIngredients: s.missingIngredients }
        : {}),
      ...(s.missingMains ? { missingMains: s.missingMains } : {}),
      ...(s.conditionalSeasonings?.length
        ? { conditionalSeasonings: s.conditionalSeasonings }
        : {}),
      ...(s.cookStatus ? { cookStatus: s.cookStatus } : {}),
      ...(typeof s.cookable === 'boolean' ? { cookable: s.cookable } : {}),
    })),
    ...(actions && actions.length > 0 ? { actions } : {}),
  };
}

export type ToolCardEvent = {
  toolName: string;
  cardType: string;
  data: Record<string, unknown>;
};

/** Prefer last mutating card; multi_action if ≥2 distinct mutating types; else text. */
export function aggregateCard(
  events: ToolCardEvent[],
): { type: string; data: Record<string, unknown> } {
  const mutating = events.filter((e) => isMutatingTool(e.toolName));
  if (mutating.length === 0) {
    const last = events[events.length - 1];
    if (last?.cardType && last.cardType !== 'text') {
      return { type: last.cardType, data: last.data };
    }
    return { type: 'text', data: {} };
  }

  const distinct = new Set(mutating.map((e) => e.cardType));
  if (distinct.size >= 2) {
    return {
      type: 'multi_action',
      data: {
        actions: mutating.map((e) => ({
          type: e.cardType,
          data: e.data,
        })),
      },
    };
  }

  const last = mutating[mutating.length - 1]!;
  return { type: last.cardType, data: last.data };
}
