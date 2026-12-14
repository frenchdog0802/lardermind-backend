import { describe, expect, it } from 'vitest';
import { cleanModelSegments, cleanModelText } from './tool-runs';
import { normalizeToolCallArgs } from './tools/normalize-args';
import { validateToolArgs } from './tools/validate-args';
import { COOKING_ASSISTANT_SYSTEM_PROMPT } from './system-prompt';

const db = {} as D1Database;
const forms = [
  { name: 'black pepper', amount_note: '少許' },
  { name: 'black pepper', quantity: 1, unit: 'tsp', amount_note: '少許' },
  { name: 'salt', unit: 'g', amount_note: 'a pinch' },
];

async function run(name: string, args: Record<string, unknown>) {
  const [call] = await normalizeToolCallArgs(db, 'u', [{ name, arguments: args }]);
  return call!.arguments as Record<string, any>;
}

describe('vague amounts pass validation and stay vague', () => {
  it('createRecipe / updateRecipe', async () => {
    for (const tool of ['createRecipe', 'updateRecipe']) {
      const base = tool === 'createRecipe' ? { meal_name: 'Steak' } : { recipe_id: 'r1' };
      for (const f of forms) {
        const raw = { ...base, ingredients: [f, { name: 'beef', quantity: 300, unit: 'g' }] };
        expect(validateToolArgs(tool, raw), `${tool} raw`).toEqual([]);
        const args = await run(tool, raw);
        expect(validateToolArgs(tool, args), `${tool} normalized`).toEqual([]);
        expect(args.ingredients[0]).toMatchObject({ quantity: 0, unit: '', amount_note: f.amount_note });
        expect(args.ingredients[1]).toMatchObject({ quantity: 300, unit: 'g' });
      }
    }
  });
  it('planMeals ingredients', async () => {
    for (const f of forms) {
      const raw = {
        meals: [{ meal_name: 'Steak', meal_type: 'dinner', serving_date: '2026-11-20', ingredients: [f] }],
      };
      expect(validateToolArgs('planMeals', raw)).toEqual([]);
      const args = await run('planMeals', raw);
      expect(validateToolArgs('planMeals', args)).toEqual([]);
      expect(args.meals[0].ingredients[0]).toMatchObject({ quantity: 0, unit: '', amount_note: f.amount_note });
    }
  });
  it('shopping list', async () => {
    for (const f of forms) {
      const args = await run('addItemsToShoppingList', { items: [f] });
      expect(validateToolArgs('addItemsToShoppingList', args)).toEqual([]);
    }
  });
  it('prompt stays in budget and has the no-narration rule', () => {
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).toContain('No narration of lookups, retries');
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT.split(/\s+/).length).toBeLessThan(1300);
  });
});

describe('narration anywhere in the reply', () => {
  it('strips the exact leaked strings', () => {
    const en =
      "\"That recipe\" doesn't point to a specific one yet, so I'll pull up your saved recipes first.\n\nYou have just one saved recipe, so I'll get its details.\n\nHere's your saved recipe: Creamy Mushroom Pasta.";
    expect(cleanModelSegments(en)).toBe("Here's your saved recipe: Creamy Mushroom Pasta.");
    const zh = '使用者沒有指明是哪一道食譜,我先讀取食譜清單。\n\n只有一道食譜,直接讀取詳情。\n\n**奶油蘑菇義大利麵**\n- 蘑菇';
    expect(cleanModelSegments(zh, 'zh-TW')).toBe('**奶油蘑菇義大利麵**\n- 蘑菇');
    const card =
      "I'll save this as a new recipe.\n\nThe schema requires a unit on every item, so I'll retry with units.\n\nThe error still flags the amounts.\n\nI need your approval to save it.";
    expect(cleanModelSegments(card)).toBe('I need your approval to save it.');
    expect(cleanModelSegments('我修正參數後重新送出。\n\n偏好無特殊限制，庫存是空的。我預設 2 人份。我先讀取食譜內容，確保食材與步驟一致。\n\n需要你的確認。', 'zh-TW')).toBe('需要你的確認。');
  });
  it('strips unsolicited storage-conversion notes', () => {
    const a = 'Saved! The app stored the curry powder as 15 g and the salt as 6 g, which are its own conversions of the 2 tbsp and 1 tsp I entered.';
    expect(cleanModelText(a)).toBe('Saved!');
    expect(cleanModelText('已存檔。存檔後的洋蔥、黑胡椒和巴西里是以明確的量記錄…')).toBe('已存檔。');
  });
});
