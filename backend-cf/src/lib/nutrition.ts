/**
 * Per-serving nutrition estimate: types, sanitising and the one structured-output LLM call.
 * The figures are ESTIMATES (never medical advice); callers label them as such.
 */
import { z } from 'zod';
import type { Env } from '../env';
import { completeChat, type LlmToolDefinition } from './llm-chat';

export type NutritionSource = 'llm' | 'user';

export type Nutrition = {
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g?: number;
  sugar_g?: number;
  sodium_mg?: number;
};

/** Sanity bounds per serving. LLM output is clamped to them; user input outside them is rejected. */
export const NUTRITION_LIMITS = {
  kcal: { min: 0, max: 3000, decimals: 0 },
  protein_g: { min: 0, max: 300, decimals: 1 },
  carbs_g: { min: 0, max: 500, decimals: 1 },
  fat_g: { min: 0, max: 300, decimals: 1 },
  fiber_g: { min: 0, max: 100, decimals: 1 },
  sugar_g: { min: 0, max: 300, decimals: 1 },
  sodium_mg: { min: 0, max: 10000, decimals: 0 },
} as const;

const REQUIRED_KEYS = ['kcal', 'protein_g', 'carbs_g', 'fat_g'] as const;
const OPTIONAL_KEYS = ['fiber_g', 'sugar_g', 'sodium_mg'] as const;

export const SERVINGS_MAX = 100;

function bounded(key: keyof typeof NUTRITION_LIMITS) {
  const { min, max } = NUTRITION_LIMITS[key];
  return z.number().finite().min(min).max(max);
}

/** Strict schema (user input): out-of-range values are errors, not clamped. */
export const nutritionInputSchema = z
  .object({
    kcal: bounded('kcal'),
    protein_g: bounded('protein_g'),
    carbs_g: bounded('carbs_g'),
    fat_g: bounded('fat_g'),
    fiber_g: bounded('fiber_g').optional(),
    sugar_g: bounded('sugar_g').optional(),
    sodium_mg: bounded('sodium_mg').optional(),
  })
  .strip();

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * Lenient parse for model output / stored JSON: the four required numbers must be present,
 * every value is clamped to its sanity range and rounded; optional keys that are missing or
 * not numeric are dropped. Returns null when the object is unusable.
 */
export function sanitizeNutrition(raw: unknown): Nutrition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const key of REQUIRED_KEYS) {
    const n = num(o[key]);
    if (n === null) return null;
    const { min, max, decimals } = NUTRITION_LIMITS[key];
    out[key] = round(Math.min(max, Math.max(min, n)), decimals);
  }
  for (const key of OPTIONAL_KEYS) {
    const n = num(o[key]);
    if (n === null) continue;
    const { min, max, decimals } = NUTRITION_LIMITS[key];
    out[key] = round(Math.min(max, Math.max(min, n)), decimals);
  }
  return out as Nutrition;
}

/** Strict validation for user-supplied nutrition (routes). */
export function parseUserNutrition(
  raw: unknown,
): { ok: true; value: Nutrition } | { ok: false; message: string } {
  const r = nutritionInputSchema.safeParse(raw);
  if (!r.success) {
    const issue = r.error.issues[0];
    return {
      ok: false,
      message: `Invalid nutrition${issue ? `: ${issue.path.join('.') || 'value'} ${issue.message}` : ''}`,
    };
  }
  return { ok: true, value: sanitizeNutrition(r.data)! };
}

/** Servings: integer 1..SERVINGS_MAX (numeric strings accepted). */
export function parseServings(raw: unknown): number | null {
  const n = num(raw);
  if (n === null || !Number.isInteger(n) || n < 1 || n > SERVINGS_MAX) return null;
  return n;
}

/** Stored nutrition_json -> Nutrition (null when absent or corrupt). */
export function readStoredNutrition(json: string | null | undefined): Nutrition | null {
  if (!json) return null;
  try {
    return sanitizeNutrition(JSON.parse(json));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// LLM estimate
// ---------------------------------------------------------------------------

export type NutritionRecipeInput = {
  meal_name: string;
  servings: number;
  ingredients: Array<{ name: string; quantity: number; unit: string; amount_note?: string }>;
};

const NUTRITION_TOOL_NAME = 'recordNutrition';

const NUTRITION_TOOL: LlmToolDefinition = {
  type: 'function',
  function: {
    name: NUTRITION_TOOL_NAME,
    description: 'Record the estimated nutrition of ONE serving of the recipe.',
    parameters: {
      type: 'object',
      properties: {
        kcal: { type: 'number', description: 'Calories per serving.' },
        protein_g: { type: 'number' },
        carbs_g: { type: 'number' },
        fat_g: { type: 'number' },
        fiber_g: { type: 'number' },
        sugar_g: { type: 'number' },
        sodium_mg: { type: 'number' },
      },
      required: ['kcal', 'protein_g', 'carbs_g', 'fat_g'],
    },
  },
};

export const NUTRITION_SYSTEM_PROMPT =
  'You are a nutrition estimator. Given a recipe (ingredient quantities are for the stated number of servings), estimate the nutrition of ONE serving, including typical cooking fat and any listed ingredients. Raw weights unless stated. Vague amounts (to taste, a pinch) are negligible. Call recordNutrition exactly once with rounded numbers. These are estimates, not exact values.';

export function buildNutritionPrompt(recipe: NutritionRecipeInput): string {
  const lines = recipe.ingredients.map((i) =>
    i.amount_note
      ? `- ${i.name} (${i.amount_note})`
      : `- ${i.name}: ${i.quantity}${i.unit ? ` ${i.unit}` : ''}`,
  );
  return `Recipe: ${recipe.meal_name}\nServings: ${recipe.servings}\nIngredients:\n${lines.join('\n') || '- (none listed)'}`;
}

export type CompleteFn = typeof completeChat;

/**
 * One structured-output call (forced tool call) -> sanitised per-serving estimate.
 * Returns null when the model gives nothing usable or the call fails (callers treat the
 * estimate as best-effort). Does NOT touch the user's AI message quota.
 */
export async function estimateNutrition(
  env: Env,
  recipe: NutritionRecipeInput,
  complete: CompleteFn = completeChat,
): Promise<Nutrition | null> {
  if (recipe.ingredients.length === 0) return null;
  try {
    const result = await complete({
      env,
      messages: [
        { role: 'system', content: NUTRITION_SYSTEM_PROMPT },
        { role: 'user', content: buildNutritionPrompt(recipe) },
      ],
      tools: [NUTRITION_TOOL],
      toolChoice: 'required',
      maxTokens: 400,
      profile: 'chat',
    });
    const call = result.toolCalls.find((t) => t.name === NUTRITION_TOOL_NAME);
    return call ? sanitizeNutrition(call.arguments) : null;
  } catch (e) {
    console.warn(`nutrition: estimate failed (${e instanceof Error ? e.name : 'error'})`);
    return null;
  }
}
