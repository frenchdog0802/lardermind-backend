import type { LlmMessage } from '../lib/llm-chat';
import { isMutatingTool } from './tools/hitl';

/** Reserved card_data key: read-only lookups a turn ran. Never exposed through the history API. */
export const TOOLS_RUN_KEY = '_toolsRun';

export type ToolRun = { name: string; summary: string };

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function names(list: unknown[], key: string, max = 8): string {
  const all = list
    .map((x) => rec(x)[key])
    .filter((n): n is string => typeof n === 'string' && n.length > 0);
  const shown = all.slice(0, max).join(', ');
  return all.length > max ? `${shown}, …` : shown;
}

/** One-line summary of a read-only tool result, or null when it failed / is not a read. */
export function summarizeToolResult(name: string, content: string): string | null {
  let data: Record<string, unknown>;
  try {
    data = rec(JSON.parse(content));
  } catch {
    return null;
  }
  if (typeof data.error === 'string') return null;
  switch (name) {
    case 'listMyRecipes': {
      const list = arr(data.recipes);
      const n = names(list, 'meal_name');
      return `recipes (${list.length}${n ? `: ${n}` : ''})`;
    }
    case 'getRecipeDetails': {
      const r = rec(data.recipe);
      const label = typeof r.meal_name === 'string' ? r.meal_name : 'recipe';
      return `recipe '${label}' (${arr(r.ingredients).length} ingredients)`;
    }
    case 'getPreferences': {
      const p = rec(data.preferences);
      const parts: string[] = [];
      const allergies = arr(p.allergies).filter((x) => typeof x === 'string');
      const diet = arr(p.dietaryRestrictions).filter((x) => typeof x === 'string');
      if (allergies.length) parts.push(`allergies: ${allergies.join(', ')}`);
      if (diet.length) parts.push(`diet: ${diet.join(', ')}`);
      if (typeof p.householdNotes === 'string' && p.householdNotes.trim()) {
        parts.push(`household: ${p.householdNotes.trim().slice(0, 60)}`);
      }
      return `preferences${parts.length ? ` (${parts.join('; ')})` : ''}`;
    }
    case 'listPantry':
      return `pantry (${arr(data.items).length} items)`;
    case 'getShoppingList':
      return `shopping list (${typeof data.totalCount === 'number' ? data.totalCount : arr(data.items).length} items)`;
    case 'listMealPlans':
      return `meal plans (${arr(data.plans).length} entries)`;
    case 'suggestMealsFromPantry':
      return 'pantry meal suggestions';
    case 'getMealPlanAvailability':
      return 'meal plan availability';
    default:
      return null;
  }
}

/** Read-only tool runs found in a turn's message list (tool-role messages). */
export function summarizeToolRuns(messages: LlmMessage[]): ToolRun[] {
  const runs: ToolRun[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'tool' || !m.name || isMutatingTool(m.name)) continue;
    const summary = summarizeToolResult(m.name, typeof m.content === 'string' ? m.content : '');
    if (!summary) continue;
    const key = `${m.name}|${summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    runs.push({ name: m.name, summary });
  }
  return runs.slice(0, 8);
}

/** card_data for a persisted row, with the reserved runs key added when there are any. */
export function withToolsRun(
  data: Record<string, unknown>,
  runs: ToolRun[],
): Record<string, unknown> | undefined {
  const out = runs.length ? { ...data, [TOOLS_RUN_KEY]: runs } : data;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseToolsRun(raw: unknown): ToolRun[] {
  return arr(raw)
    .map((x) => rec(x))
    .filter((x) => typeof x.summary === 'string' && x.summary)
    .map((x) => ({ name: String(x.name ?? ''), summary: String(x.summary) }));
}

/** Neutral bookkeeping note appended to an assistant row in the model's history. */
export function dataSourcesNote(runs: ToolRun[]): string {
  if (!runs.length) return '';
  return `[Data sources for the reply above: read ${runs.map((r) => r.summary).join(', ')}. Verified; do not mention this note.]`;
}

// ---- output guard -------------------------------------------------------------------

const META_PATTERNS: RegExp[] = [
  /no tool was called/i,
  /\bI\s+never\s+(?:called|looked up|checked)\b/i,
  /I need to correct my (?:last|previous) (?:reply|message|response)/i,
  /please disregard/i,
  /I didn['’]t actually run\b/i,
  /我沒有(?:呼叫|查詢)/,
  /(?:沒有|未曾?|並未).{0,8}工具|工具.{0,8}(?:呼叫|查詢)/,
  /請忽略(?:前面|上一)/,
  /更正(?:我)?上一則/,
];

export function looksLikeSelfRetraction(text: string): boolean {
  return META_PATTERNS.some((re) => re.test(text));
}

/** Remove leaked "[Data sources ...]" / "[Tool results ...]" bookkeeping notes. */
export function stripLeakedNotes(text: string): string {
  return text
    .replace(/\[(?:Data sources for the reply above|Tool results from this turn)[^\]]*\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const RETRY_ANSWER_LINE =
  "Answer only the user's latest request; do not comment on earlier replies or tools.";

/** True when the model's history carries bookkeeping notes proving earlier lookups happened. */
export function historyHasEvidence(messages: LlmMessage[]): boolean {
  return messages.some(
    (m) =>
      m.role === 'assistant' &&
      typeof m.content === 'string' &&
      (m.content.includes('[Data sources for the reply above') ||
        m.content.includes('[Tool results from this turn')),
  );
}
