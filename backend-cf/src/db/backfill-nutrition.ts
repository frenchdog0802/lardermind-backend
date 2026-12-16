/**
 * Pure planner for the one-off, idempotent nutrition backfill (migration 0019).
 * scripts/backfill-recipe-nutrition.mjs reads rows, calls estimateNutrition for each candidate and
 * executes the SQL built here. Every UPDATE is guarded by `nutrition_json IS NULL`, so a re-run (or
 * a user/AI estimate written in between) is never overwritten and a second run plans zero rows.
 */
import { effectiveServings, toRecipeDto, type RecipeIngredientRow, type RecipeRow } from './recipe';
import { DEFAULT_NUTRITION_SERVINGS } from './recipe-nutrition';
import { sanitizeNutrition, type Nutrition, type NutritionRecipeInput } from '../lib/nutrition';

export const BACKFILL_DEFAULT_LIMIT = 10;
export const BACKFILL_MAX_LIMIT = 50;

export type NutritionBackfillCandidate = {
  id: string;
  recipe: NutritionRecipeInput;
  /** True when neither a stored value nor a "Serves N." line existed (low confidence). */
  servingsDefaulted: boolean;
};

export type NutritionBackfillPlan = {
  candidates: NutritionBackfillCandidate[];
  skipped: Array<{ id: string; reason: 'has_nutrition' | 'no_ingredients' }>;
};

/** Validates `--limit`: integer 1..BACKFILL_MAX_LIMIT, default BACKFILL_DEFAULT_LIMIT. */
export function parseBackfillLimit(raw: string | undefined): number | null {
  if (raw === undefined) return BACKFILL_DEFAULT_LIMIT;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= BACKFILL_MAX_LIMIT ? n : null;
}

export function planNutritionBackfill(
  recipes: RecipeRow[],
  ingredients: RecipeIngredientRow[],
): NutritionBackfillPlan {
  const byRecipe = new Map<string, RecipeIngredientRow[]>();
  for (const ing of ingredients) {
    const list = byRecipe.get(ing.recipe_id);
    if (list) list.push(ing);
    else byRecipe.set(ing.recipe_id, [ing]);
  }
  const plan: NutritionBackfillPlan = { candidates: [], skipped: [] };
  for (const row of recipes) {
    if (row.nutrition_json) {
      plan.skipped.push({ id: row.id, reason: 'has_nutrition' });
      continue;
    }
    const dto = toRecipeDto(row, byRecipe.get(row.id) ?? []);
    if (dto.ingredients.length === 0) {
      plan.skipped.push({ id: row.id, reason: 'no_ingredients' });
      continue;
    }
    const known = effectiveServings(row);
    plan.candidates.push({
      id: row.id,
      servingsDefaulted: known == null,
      recipe: {
        meal_name: dto.meal_name,
        servings: known ?? DEFAULT_NUTRITION_SERVINGS,
        ingredients: dto.ingredients,
      },
    });
  }
  return plan;
}

function lit(v: string | number | null): string {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${v.replace(/'/g, "''")}'`;
}

/** Guarded UPDATE for one estimate; null when the estimate is unusable. */
export function nutritionBackfillSql(
  id: string,
  nutrition: Nutrition,
  servings: number,
  nowUnixSeconds: number,
): string | null {
  const clean = sanitizeNutrition(nutrition);
  if (!clean) return null;
  return `UPDATE recipes SET nutrition_json = ${lit(JSON.stringify(clean))}, nutrition_source = 'llm', nutrition_updated_at = ${Math.floor(nowUnixSeconds)}, servings = COALESCE(servings, ${Math.floor(servings)}) WHERE id = ${lit(id)} AND nutrition_json IS NULL;`;
}
