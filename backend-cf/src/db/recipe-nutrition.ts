import type { Env } from '../env';
import {
  estimateNutrition,
  type CompleteFn,
  type Nutrition,
} from '../lib/nutrition';
import { getRecipeDto, setRecipeNutrition, type RecipeDto } from './recipe';

/** Serving size assumed when a recipe has none (matches the planner's default). */
export const DEFAULT_NUTRITION_SERVINGS = 2;

export type EstimateOutcome =
  | { status: 'ok'; recipe: RecipeDto }
  | { status: 'not_found' }
  | { status: 'no_ingredients' }
  | { status: 'failed' };

/**
 * Estimate one saved recipe with the LLM and store the result (source 'llm').
 * Never counts against the user's AI message quota (it calls the model directly).
 * `servings` overrides the stored/legacy value and is persisted with the estimate.
 */
export async function estimateAndStoreRecipeNutrition(
  env: Env,
  userId: string,
  recipeId: string,
  opts: { servings?: number; complete?: CompleteFn } = {},
): Promise<EstimateOutcome> {
  const dto = await getRecipeDto(env.DB, userId, recipeId);
  if (!dto) return { status: 'not_found' };
  if (dto.ingredients.length === 0) return { status: 'no_ingredients' };

  const servings = opts.servings ?? dto.servings ?? DEFAULT_NUTRITION_SERVINGS;
  const nutrition = await estimateNutrition(
    env,
    { meal_name: dto.meal_name, servings, ingredients: dto.ingredients },
    opts.complete,
  );
  if (!nutrition) return { status: 'failed' };
  return storeEstimate(env, userId, recipeId, nutrition, servings);
}

async function storeEstimate(
  env: Env,
  userId: string,
  recipeId: string,
  nutrition: Nutrition,
  servings: number,
): Promise<EstimateOutcome> {
  const saved = await setRecipeNutrition(env.DB, userId, recipeId, nutrition, 'llm', servings);
  if (!saved) return { status: 'not_found' };
  const recipe = await getRecipeDto(env.DB, userId, recipeId);
  return recipe ? { status: 'ok', recipe } : { status: 'not_found' };
}
