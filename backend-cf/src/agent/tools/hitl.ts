import type { ParsedToolCall } from '../../lib/llm-chat';
import { DEFAULT_CHAT_LANGUAGE, t, type ChatLanguage } from '../language';
import { roundDisplayQuantity } from '../../db/units';
import { normalizeIngredientLine } from '../../db/ingredient-identity';
import { getRecipeDto, stripServesLine, type RecipeDto } from '../../db/recipe';
import { plannedRowsInSlots } from '../../db/meal-plan';

export const MUTATING_TOOLS = new Set([
  'addPantryItems',
  'updatePantryItems',
  'removePantryItems',
  'addItemsToShoppingList',
  'addMealPlanShortagesToShoppingList',
  'createRecipe',
  'updateRecipe',
  'addRecipeToMenu',
  'planMeals',
  'updatePreferences',
]);

export function isMutatingTool(name: string): boolean {
  return MUTATING_TOOLS.has(name);
}

function itemNameLabel(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const obj = item as Record<string, unknown>;
  if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
  if (typeof obj.pantry_item_id === 'string' && obj.pantry_item_id.trim()) {
    return obj.pantry_item_id.trim();
  }
  return '';
}

function lineOf(obj: Record<string, unknown>) {
  return normalizeIngredientLine({
    name: typeof obj.name === 'string' ? obj.name : '',
    quantity: obj.quantity as number | string | undefined,
    unit: typeof obj.unit === 'string' ? obj.unit : undefined,
    amount_note: typeof obj.amount_note === 'string' ? obj.amount_note : undefined,
  });
}

/** "black pepper 少許": clean name + the note for vague lines (never a number); null otherwise. */
function vagueLabel(obj: Record<string, unknown>): string | null {
  const v = lineOf(obj);
  if (v.amount_note) return `${v.name} ${v.amount_note}`;
  const noUnitZero = obj.quantity === 0 && !(typeof obj.unit === 'string' && obj.unit.trim());
  if (noUnitZero && typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
  return null;
}

/** "Salt 18 g" when a quantity is known, otherwise just the name. */
function itemQtyLabel(item: unknown): string {
  const name = itemNameLabel(item);
  if (!name || !item || typeof item !== 'object') return name;
  const obj = item as Record<string, unknown>;
  const vague = vagueLabel(obj);
  if (vague) return vague;
  if (typeof obj.quantity !== 'number' || !Number.isFinite(obj.quantity)) return name;
  const qty = Math.round(obj.quantity * 10) / 10;
  const unit = typeof obj.unit === 'string' ? obj.unit.trim() : '';
  return `${name} ${qty}${unit ? ` ${unit}` : ''}`;
}

function updateItemSummary(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const obj = item as Record<string, unknown>;
  const label = itemNameLabel(item) || '?';
  const mode =
    obj.mode === 'delta' ||
    (obj.mode !== 'set' && typeof obj.delta === 'number')
      ? 'delta'
      : 'set';
  if (mode === 'delta' && typeof obj.delta === 'number') {
    const sign = obj.delta > 0 ? '+' : '';
    const unit = typeof obj.unit === 'string' ? obj.unit.trim() : '';
    return `${label} ${sign}${obj.delta}${unit ? ` ${unit}` : ''}`;
  }
  if (typeof obj.quantity === 'number') {
    const unit = typeof obj.unit === 'string' ? obj.unit.trim() : '';
    return `${label} → ${obj.quantity}${unit ? ` ${unit}` : ''}`;
  }
  return label;
}

/** Dish names shown on a planMeals approval card before "+N more". */
export const PLAN_SUMMARY_MAX_DISHES = 12;
const PLAN_SUMMARY_NAME_MAX = 40;

type PlanEntry = { date: string; type: string; name: string };

function planEntries(args: Record<string, unknown>): PlanEntry[] {
  const meals = Array.isArray(args.meals) ? args.meals : [];
  return meals.map((m) => {
    const obj = m && typeof m === 'object' ? (m as Record<string, unknown>) : {};
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    let name = str(obj.meal_name) || str(obj.recipe_id) || '?';
    if (name.length > PLAN_SUMMARY_NAME_MAX) {
      name = `${name.slice(0, PLAN_SUMMARY_NAME_MAX - 1)}…`;
    }
    return { date: str(obj.serving_date), type: str(obj.meal_type), name };
  });
}

/**
 * "10 meals (2026-11-20…2026-11-24): 2026-11-20 Braised pork, Garlic spinach; …"
 * Lists the proposed date → dish names so the user approves what will
 * actually be written (capped at PLAN_SUMMARY_MAX_DISHES names, then "+N more").
 */
/** Existing PLANNED meals a replace-mode planMeals would remove (loaded before approval). */
export type ReplacedSlots = { count: number; from: string; to: string; mealTypes: string[] };

const MEAL_NOUN_EN: Record<string, string> = { dinner: 'dinners', lunch: 'lunches', breakfast: 'breakfasts', snack: 'snacks' };
const MEAL_NOUN_ZH: Record<string, string> = { dinner: '晚餐', lunch: '午餐', breakfast: '早餐', snack: '點心' };

function mdRange(from: string, to: string): string {
  const md = (d: string) => d.slice(5).replace('-', '/');
  return from === to ? md(from) : `${md(from)}–${md(to)}`;
}

/** "Replaces 7 existing dinners on 12/12–12/18" (localized); '' when nothing is replaced. */
export function replacesNote(r: ReplacedSlots | null, language: ChatLanguage): string {
  if (!r || r.count <= 0) return '';
  const one = r.mealTypes.length === 1 ? r.mealTypes[0]! : '';
  const noun =
    language === 'zh'
      ? (MEAL_NOUN_ZH[one] ?? '餐')
      : (MEAL_NOUN_EN[one] ?? 'meals');
  const noun1 = language === 'en' && r.count === 1 ? noun.replace(/es$/, '').replace(/s$/, '') : noun;
  return t('replacesMeals', language)
    .replace('{n}', String(r.count))
    .replace('{noun}', noun1)
    .replace('{range}', mdRange(r.from, r.to));
}

/** Count of PLANNED meals a replace-mode planMeals call would replace; null in add mode / none. */
export async function replacedSlotsFor(
  db: D1Database,
  userId: string,
  args: Record<string, unknown>,
): Promise<ReplacedSlots | null> {
  if (args.mode === 'add' || !Array.isArray(args.meals)) return null;
  const slots = await plannedRowsInSlots(db, userId, args.meals);
  const rows = [...slots.values()].flat();
  if (rows.length === 0) return null;
  const dates = rows.map((r) => r.serving_date).sort();
  return {
    count: rows.length,
    from: dates[0]!,
    to: dates[dates.length - 1]!,
    mealTypes: [...new Set(rows.map((r) => r.meal_type))],
  };
}

function planMealsSummary(
  args: Record<string, unknown>,
  language: ChatLanguage,
  replaces: ReplacedSlots | null = null,
): string {
  const entries = planEntries(args);
  const dates = entries.map((e) => e.date).filter(Boolean).sort();
  const span =
    dates.length > 0
      ? `${dates[0]}${dates.length > 1 && dates[dates.length - 1] !== dates[0] ? `…${dates[dates.length - 1]}` : ''}`
      : '?';
  const note = replacesNote(replaces, language);
  const header = `${note ? `${note}. ` : ''}${entries.length} ${t('meals', language)} (${span})`;
  if (entries.length === 0) return header;

  const mixedTypes = new Set(entries.map((e) => e.type)).size > 1;
  const ordered = entries
    .map((e, index) => ({ ...e, index }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index);
  const shown = ordered.slice(0, PLAN_SUMMARY_MAX_DISHES);
  const byDate = new Map<string, Map<string, string[]>>();
  for (const e of shown) {
    const day = byDate.get(e.date) ?? new Map<string, string[]>();
    byDate.set(e.date, day);
    const key = mixedTypes ? e.type : '';
    day.set(key, [...(day.get(key) ?? []), e.name]);
  }
  const parts = [...byDate.entries()].map(([date, types]) => {
    const slots = [...types.entries()].map(([type, names]) =>
      type ? `${type}: ${names.join(', ')}` : names.join(', '),
    );
    return `${date || '?'} ${slots.join(' / ')}`;
  });
  const rest = entries.length - shown.length;
  return `${header}: ${parts.join('; ')}${rest > 0 ? ` +${rest} ${t('more', language)}` : ''}`;
}

/** Changes listed on an updateRecipe card before "+N more". */
export const UPDATE_RECIPE_MAX_CHANGES = 6;

type RecipeForSummary = Pick<RecipeDto, 'meal_name' | 'instructions' | 'ingredients'>;

function qtyLabel(q: unknown, unit: unknown): string {
  const n = Number(q);
  const u = typeof unit === 'string' ? unit.trim() : '';
  const shown = Number.isFinite(n) ? roundDisplayQuantity(n, u) : q;
  return `${shown}${u ? ` ${u}` : ''}`.trim();
}

function servesOf(lines: readonly string[]): number | null {
  const m = /^\s*Serves\s+(\d+)/i.exec(lines[0] ?? '') ?? /^\s*(?:份量|可供|供)\D{0,3}(\d+)/.exec(lines[0] ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * "Lemon Spinach Pasta: salt 6 g → 12 g; pasta 200 g → 400 g; Serves 2 → 4" (zh: 更新「…」：…).
 * Falls back to the plain "update <name>" label when the current recipe cannot be loaded.
 */
export function updateRecipeSummary(
  existing: RecipeForSummary | null,
  args: Record<string, unknown>,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  const newName = typeof args.meal_name === 'string' ? args.meal_name.trim() : '';
  if (!existing) {
    return `${t('update', language)} ${newName || String(args.recipe_id ?? t('recipe', language))}`;
  }
  const changes: string[] = [];
  if (newName && newName !== existing.meal_name) changes.push(`${existing.meal_name} → ${newName}`);
  if (Array.isArray(args.ingredients)) {
    const key = (n: string) => n.trim().toLowerCase();
    const old = new Map(existing.ingredients.map((i) => [key(i.name), i]));
    const seen = new Set<string>();
    for (const raw of args.ingredients) {
      if (!raw || typeof raw !== 'object') continue;
      const ing = raw as Record<string, unknown>;
      const nm = typeof ing.name === 'string' ? ing.name.trim() : '';
      if (!nm) continue;
      seen.add(key(nm));
      const line = lineOf(ing);
      const vague = line.amount_note ? line : null;
      const base = vague ? line.name || nm : nm;
      const prev = old.get(key(base)) ?? old.get(key(nm));
      seen.add(key(base));
      const next = vague ? vague.amount_note! : qtyLabel(ing.quantity, ing.unit);
      if (!prev) changes.push(`+ ${base} ${next}`.trim());
      else {
        const before = prev.amount_note ?? qtyLabel(prev.quantity, prev.unit);
        if (before !== next) changes.push(`${base} ${before} → ${next}`);
      }
    }
    for (const [k, i] of old) if (!seen.has(k)) changes.push(`− ${i.name}`);
  }
  if (args.instructions !== undefined) {
    const lines = Array.isArray(args.instructions)
      ? args.instructions.map((x) => String(x))
      : String(args.instructions).split('\n');
    const before = servesOf(existing.instructions);
    const after = servesOf(lines);
    if (before !== null && after !== null && before !== after) {
      changes.push(`${t('serves', language)} ${before} → ${after}`);
    } else if (
      stripServesLine(lines.map((l) => l.trim()).filter(Boolean)).join('\n') !==
      existing.instructions.join('\n').trim()
    ) {
      changes.push(t('steps', language));
    }
  }
  const shown = changes.slice(0, UPDATE_RECIPE_MAX_CHANGES);
  const rest = changes.length - shown.length;
  const body = shown.join('; ') + (rest > 0 ? ` +${rest} ${t('more', language)}` : '');
  const name = existing.meal_name;
  const head =
    language === 'zh' || language === 'ja'
      ? `${t('update', language)}「${name}」：`
      : language === 'en'
        ? `${name}: `
        : `${t('update', language)} ${name}: `;
  return body ? `${head}${body}` : `${t('update', language)} ${name}`;
}

export const CREATE_RECIPE_MAX_INGREDIENTS = 6;
export const CREATE_RECIPE_MAX_CHARS = 160;

/** "Pepper Steak — beef 300 g, black pepper 少許, salt a pinch, … (+3 more)" (never prints 0). */
export function createRecipeSummary(args: Record<string, unknown>, language: ChatLanguage): string {
  const title = String(args.meal_name ?? t('recipe', language));
  const raw = Array.isArray(args.ingredients) ? args.ingredients : [];
  const labels = raw
    .map((ing) => {
      if (!ing || typeof ing !== 'object') return '';
      const obj = ing as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!name) return '';
      const line = lineOf(obj);
      if (line.amount_note) return `${line.name || name} ${line.amount_note}`;
      const hasQty = typeof obj.quantity === 'number' && obj.quantity > 0;
      return hasQty ? `${name} ${qtyLabel(obj.quantity, obj.unit)}` : name;
    })
    .filter(Boolean);
  if (labels.length === 0) return title;
  const shown: string[] = [];
  let len = title.length + 3;
  for (const l of labels.slice(0, CREATE_RECIPE_MAX_INGREDIENTS)) {
    if (shown.length > 0 && len + l.length + 2 > CREATE_RECIPE_MAX_CHARS) break;
    shown.push(l);
    len += l.length + 2;
  }
  const rest = labels.length - shown.length;
  return `${title} — ${shown.join(', ')}${rest > 0 ? `, … (+${rest} ${t('more', language)})` : ''}`;
}

export function argsSummary(
  name: string,
  args: Record<string, unknown>,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
  recipe: RecipeForSummary | null = null,
  replaces: ReplacedSlots | null = null,
): string {
  switch (name) {
    case 'addPantryItems':
    case 'addItemsToShoppingList': {
      const items = Array.isArray(args.items) ? args.items : [];
      const names = items.map(itemQtyLabel).filter(Boolean);
      return names.length ? names.join(', ') : `${items.length} ${t('items', language)}`;
    }
    case 'addMealPlanShortagesToShoppingList':
      return `${t('missingIngredients', language)}, ${String(args.from ?? '?')} – ${String(args.to ?? '?')}`;
    case 'updatePantryItems': {
      const items = Array.isArray(args.items) ? args.items : [];
      const parts = items.map(updateItemSummary).filter(Boolean);
      return parts.length ? parts.join(', ') : `${items.length} ${t('updates', language)}`;
    }
    case 'removePantryItems': {
      const items = Array.isArray(args.items) ? args.items : [];
      const names = items.map(itemNameLabel).filter(Boolean);
      return names.length
        ? `${t('remove', language)} ${names.join(', ')}`
        : `${t('remove', language)} ${items.length} ${t('items', language)}`;
    }
    case 'createRecipe':
      return createRecipeSummary(args, language);
    case 'updateRecipe':
      return updateRecipeSummary(recipe, args, language);
    case 'addRecipeToMenu':
      return `${String(args.meal_name ?? args.recipe_id ?? t('meal', language))} ${t('on', language)} ${String(args.serving_date ?? '?')}`;
    case 'planMeals': {
      const summary = planMealsSummary(args, language, replaces);
      return args.addShortagesToShoppingList === false
        ? summary
        : `${summary}; ${t('thenAddMissing', language)}`;
    }
    case 'updatePreferences':
      return t('updatePreferences', language);
    default:
      return name;
  }
}

export function toPendingTools(
  toolCalls: ParsedToolCall[],
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
) {
  return toolCalls.map((tc) => ({
    name: tc.name,
    argsSummary: argsSummary(tc.name, tc.arguments, language),
    id: tc.id,
  }));
}

/** Like toPendingTools, but loads the current recipe for updateRecipe cards (old → new diff). */
export async function toPendingToolsWithContext(
  db: D1Database,
  userId: string,
  toolCalls: ParsedToolCall[],
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
) {
  return Promise.all(
    toolCalls.map(async (tc) => {
      let recipe: RecipeDto | null = null;
      let replaces: ReplacedSlots | null = null;
      if (tc.name === 'planMeals') {
        try {
          replaces = await replacedSlotsFor(db, userId, tc.arguments);
        } catch {
          replaces = null;
        }
      }
      const id = typeof tc.arguments.recipe_id === 'string' ? tc.arguments.recipe_id.trim() : '';
      if (tc.name === 'updateRecipe' && id) {
        try {
          recipe = await getRecipeDto(db, userId, id);
        } catch {
          recipe = null;
        }
      }
      return {
        name: tc.name,
        argsSummary: argsSummary(tc.name, tc.arguments, language, recipe, replaces),
        id: tc.id,
      };
    }),
  );
}
