import { MUTATION_NO_TOOL_FALLBACK } from './tools/mutating-intent';
import { describe, expect, it } from 'vitest';
import {
  buildCookingAssistantSystemPrompt,
  COOKING_ASSISTANT_SYSTEM_PROMPT,
  resolveTodayLocalDate,
} from './system-prompt';
import { COOKING_TOOLS } from './tools/definitions';

function toolDescription(name: string): string {
  const tool = COOKING_TOOLS.find((t) => t.function.name === name);
  return String(tool?.function.description ?? '');
}

const prompt = () => buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11' });

describe('resolveTodayLocalDate', () => {
  it('accepts a valid clientLocalDate', () => {
    expect(resolveTodayLocalDate('2026-10-11')).toBe('2026-10-11');
  });

  it('falls back to UTC calendar date when missing or invalid', () => {
    const now = new Date('2026-10-11T15:30:00.000Z');
    expect(resolveTodayLocalDate(undefined, now)).toBe('2026-10-11');
    expect(resolveTodayLocalDate('not-a-date', now)).toBe('2026-10-11');
    expect(resolveTodayLocalDate('2026/10/11', now)).toBe('2026-10-11');
  });
});

describe('buildCookingAssistantSystemPrompt', () => {
  it('injects today and forbids inventing another today date', () => {
    const p = prompt();
    expect(p).toContain("Today's local calendar date is 2026-10-11");
    expect(p).toMatch(/Do not invent a different calendar date/i);
  });

  it('is ordered: language, truth, acting, planning, pantry, calendar tail', () => {
    const p = prompt();
    const order = [
      '1. Language',
      '2. Truth and data',
      '3. Acting',
      '4. Planning',
      '5. Pantry, recipes, units',
      '6. Calendar context',
      'Reply language:',
    ].map((heading) => p.indexOf(heading));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('truthfulness: tools only, claim only what results show, success is proof, never invent', () => {
    const p = prompt();
    expect(p).toMatch(/read and changed only through tools/);
    expect(p).toMatch(/call the tool — don't just describe the change/);
    expect(p).toMatch(/only if this turn's results show it/);
    expect(p).toMatch(/Report errors, truncation, or partial counts exactly/);
    expect(p).toMatch(/Tool results from this turn are ground truth/);
    expect(p).toMatch(/do not re-add items/);
    expect(p).toMatch(/never trigger repeating mutations/);
    expect(p).toMatch(/answer the user.s latest message first/i);
    expect(p).toMatch(/getShoppingList/);
    expect(p).toMatch(/never invent pantry items, quantities, or saved recipes/);
    expect(p).toMatch(/never report that call as saved/);
    expect(p).toMatch(/soft-reserves/);
  });

  it('forbids meta-commentary and self-audit about tools / earlier replies', () => {
    const p = prompt();
    expect(p).toMatch(/<internal_notes>.*system bookkeeping/);
    expect(p).toMatch(/never doubt or disown them/);
    expect(p).toMatch(/never state what earlier replies did or did not check/);
    expect(p).toMatch(/NEVER write meta-commentary about your tools or earlier replies/);
    expect(p).toMatch(/Correct a fact only if a fresh read contradicts it/);
    // removed self-audit invitations
    expect(p).not.toMatch(/never claim you made something up or never called tools/i);
    expect(p).not.toMatch(/Say "saved" only after a success tool result/);
    // user-visible fallbacks never mention tools
    expect(MUTATION_NO_TOOL_FALLBACK).not.toMatch(/tool/i);
  });

  it('declines off-topic requests politely', () => {
    const p = prompt();
    expect(p).toMatch(/You only help with food, cooking/);
    expect(p).toMatch(/politely decline in one sentence/);
    expect(p).toMatch(/Never write the off-topic content/);
  });

  it('the approval card IS the confirmation; no second confirmation in text', () => {
    const p = prompt();
    expect(p).toMatch(/the card IS the user's confirmation/);
    expect(p).toMatch(/Never ask for confirmation again in text/);
    expect(p).not.toMatch(/then ask whether to add it to the Calendar/);
  });

  it('plan my meals & shopping list: 7-day plan + shopping list in one flow, empty pantry never blocks', () => {
    const p = prompt();
    expect(p).toMatch(/Plan my meals & shopping list/);
    expect(p).toMatch(/full day-by-day dish list/);
    expect(p).toMatch(/addItemsToShoppingList/);
    expect(p).toMatch(/always 7 days of dinners starting today/);
    expect(p).toMatch(/also saves each dish as a recipe/);
    expect(p).toMatch(/empty or sparse pantry never blocks anything/i);
    expect(p).toMatch(/Ask at most one question/);
  });

  it('preferences: getPreferences, allergies, dislikes, diet', () => {
    const p = prompt();
    expect(p).toMatch(/Call getPreferences before suggesting or planning meals/);
    expect(p).toMatch(/strictly honor allergies, dislikes and diet/);
  });

  it('planning rules kept in the prompt: save every dish, one definite dish, shortages, guests', () => {
    const p = prompt();
    expect(p).toMatch(/none dropped, merged or substituted/);
    expect(p).toMatch(/never "X or Y"/);
    expect(p).toMatch(/getMealPlanAvailability/);
    expect(p).toMatch(/addMealPlanShortagesToShoppingList/);
    expect(p).toMatch(/signup_required/);
    expect(p).toMatch(/signing up saves them/);
  });

  it('documents conditionally_cookable, assumeBasicSeasonings, define_unit pointer', () => {
    const p = prompt();
    expect(p).toMatch(/conditionally_cookable/);
    expect(p).toMatch(/never "fully cookable"/);
    expect(p).toMatch(/assumeBasicSeasonings/);
    expect(p).toMatch(/define_unit/);
  });

  it('requires updateRecipe for edits and keeps recipe units', () => {
    const p = prompt();
    expect(p).toMatch(/updateRecipe on its existing recipe_id/);
    expect(p).toMatch(/keep the source\/user's units exactly/);
    expect(p).toMatch(/Don't invent conversions/);
  });

  it('is much shorter than the previous prompt', () => {
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT.split(/\s+/).length).toBeLessThan(1250);
  });
});

describe('tool descriptions carry the tool facts moved out of the prompt', () => {
  it('planMeals: 28-entry cap, existingInSlot, one entry per dish', () => {
    const d = toolDescription('planMeals');
    expect(d).toMatch(/max 28 entries per call/);
    expect(d).toMatch(/tell the user you are capping/);
    expect(d).toMatch(/existingInSlot/);
    expect(d).toMatch(/duplicates were kept and nothing was overwritten/);
    expect(d).toMatch(/one entry per dish \(main, side, soup\) with the same serving_date and meal_type/);
    expect(toolDescription('addRecipeToMenu')).toMatch(/at least one/);
  });

  it('suggestMealsFromPantry: define_unit card, re-run, conditionally_cookable', () => {
    const d = toolDescription('suggestMealsFromPantry');
    expect(d).toMatch(/define_unit/);
    expect(d).toMatch(/call this tool again/);
    expect(d).toMatch(/conditionally_cookable/);
    expect(d).toMatch(/assumeBasicSeasonings/);
  });

  it('pantry tools describe add / delta / delete semantics', () => {
    expect(toolDescription('addPantryItems')).toMatch(/positive quantities/);
    expect(toolDescription('updatePantryItems')).toMatch(/delta/);
    expect(toolDescription('removePantryItems')).toMatch(/Delete pantry items/);
  });

  it('unit fields are a schema enum of the app units with the no-conversion rule', () => {
    const json = JSON.stringify(COOKING_TOOLS);
    expect(json).toContain('"enum":["g","kg","oz","lb","ml","l","tsp","tbsp","cup","pcs","clove","can","slice","stalk","bunch"]');
    expect(json).toMatch(/never bottle|no bottle, carton, loaf, pack/);
    expect(json).toMatch(/Do not invent unit conversions/);
  });

  it('getMealPlanAvailability keeps per-meal shortage rules', () => {
    const d = toolDescription('getMealPlanAvailability');
    expect(d).toMatch(/Never put meal A's shortages under meal B/i);
    expect(d).toMatch(/unit_mismatch/);
  });
});

describe('reply language', () => {
  it('ends with a Reply language line, English by default', () => {
    const p = prompt();
    expect(p.trimEnd().split('\n').pop()).toBe(
      'Reply language: English. Keep tool argument names/units in the same language.',
    );
  });

  it('names Traditional Chinese for zh', () => {
    const p = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11', language: 'zh' });
    expect(p.trimEnd().split('\n').pop()).toBe(
      'Reply language: Traditional Chinese. Keep tool argument names/units in the same language.',
    );
  });

  it('keeps the static prefix identical across languages and dates (prompt caching)', () => {
    const en = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11', language: 'en' });
    const zh = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-12-01', language: 'zh' });
    expect(en.startsWith(COOKING_ASSISTANT_SYSTEM_PROMPT)).toBe(true);
    expect(zh.startsWith(COOKING_ASSISTANT_SYSTEM_PROMPT)).toBe(true);
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).not.toMatch(/Reply language: (English|Traditional Chinese)/);
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('tells the model short replies never switch the language and tool names/units follow it', () => {
    const p = prompt();
    expect(p).toMatch(/Reply in the language on the final "Reply language" line/);
    expect(p).toMatch(/Short replies \("ok", 「好」\) never change it/);
    expect(p).toMatch(/Tool argument names and units use that same language/);
    expect(p).toMatch(/don't mix languages/);
  });
});

describe('UI glossary', () => {
  it('zh prompt pins the app UI terms for calendar/pantry/shopping list/recipes', () => {
    const p = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11', language: 'zh' });
    expect(p).toContain('Calendar = 「行事曆」');
    expect(p).toContain('Pantry = 「庫存」');
    expect(p).toContain('Shopping list = 「購物清單」');
    expect(p).toContain('Recipes = 「食譜」');
  });
  it('names the reply language and pins UI terms for es / fr / de / ja', () => {
    const cases = [
      ['es', 'Spanish', 'Pantry = 「Despensa」'],
      ['fr', 'French', 'Shopping list = 「Liste de courses」'],
      ['de', 'German', 'Calendar = 「Kalender」'],
      ['ja', 'Japanese', 'Recipes = 「レシピ」'],
    ] as const;
    for (const [language, name, term] of cases) {
      const p = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11', language });
      expect(p).toContain(`Reply language: ${name}.`);
      expect(p).toContain(term);
    }
  });
  it('en prompt uses English UI terms', () => {
    const p = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-10-11', language: 'en' });
    expect(p).toContain('Calendar = 「Calendar」');
  });
});

describe('tools referenced by the prompt exist', () => {
  it('has the shopping/plan/preferences tools', () => {
    const names = COOKING_TOOLS.map((t) => t.function.name);
    for (const tool of ['addItemsToShoppingList', 'addMealPlanShortagesToShoppingList', 'planMeals', 'createRecipe', 'getPreferences']) {
      expect(names).toContain(tool);
    }
  });
});
