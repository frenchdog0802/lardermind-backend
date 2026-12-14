// Round 6B: lookup narration stripping, no "Serves N." step, localized server strings,
// shopping counts from real DB results, folded plan names linking to the main dish's recipe.
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { getRecipeDto, listRecipes } from '../db/recipe';
import { createSession, getSessionForUser, localizeSessionTitle } from '../db/chat';
import { executeTool } from './tools/execute';
import { mainDishOfFoldedName } from './tools/normalize-args';
import { updateRecipeSummary } from './tools/hitl';
import { CHAT_LANGUAGES, t, type ServerStringKey } from './language';
import { COOKING_ASSISTANT_SYSTEM_PROMPT } from './system-prompt';
import {
  NarrationStreamFilter,
  cleanModelText,
  looksLikeNarration,
  stripLeadingMeta,
} from './tool-runs';

const U = 'u-6b';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', '6b@x.com', 'g6b')`,
  );
  return h;
}

describe('lookup narration (en + zh)', () => {
  it('strips leading announcements', () => {
    expect(stripLeadingMeta("I'll find the recipe first. Here it is: 2 eggs.")).toBe('Here it is: 2 eggs.');
    expect(stripLeadingMeta('Let me look that up. You have 3 eggs.')).toBe('You have 3 eggs.');
    expect(stripLeadingMeta("I'll check your pantry. It is empty.")).toBe('It is empty.');
    expect(stripLeadingMeta("First I'll pull up your shopping list. You need milk.")).toBe('You need milk.');
    expect(stripLeadingMeta('Sure, let me grab your recipes. You have two.')).toBe('You have two.');
    expect(stripLeadingMeta('我先找一下食譜。番茄炒蛋需要 4 顆蛋。')).toBe('番茄炒蛋需要 4 顆蛋。');
    expect(stripLeadingMeta('好的，我去查一下庫存。你有 3 顆蛋。')).toBe('你有 3 顆蛋。');
    expect(stripLeadingMeta('讓我翻一下你的食譜。這是結果。')).toBe('這是結果。');
    expect(stripLeadingMeta('先打開你的清單。已完成。')).toBe('已完成。');
  });

  it('strips narration in the middle of a reply (before a tool call)', () => {
    expect(cleanModelText("Here is the plan.\n\nLet me check your pantry.\n\nYou are low on rice.")).toBe(
      'Here is the plan.\n\nYou are low on rice.',
    );
    expect(cleanModelText('這是計畫。我再查一下庫存。米不夠。')).toBe('這是計畫。米不夠。');
  });

  it('keeps ordinary sentences', () => {
    for (const s of [
      'I found the recipe: 2 eggs.',
      'Bake for 10 minutes. I will check the oven temperature after that.',
      "Let me know if you want more.",
      '我找到了食譜。',
      '查看購物清單時請注意日期。',
      'You can look up the recipe anytime.',
    ]) {
      expect(looksLikeNarration(s)).toBe(false);
      expect(cleanModelText(s)).toBe(s);
    }
  });

  it('stream filter drops announcements anywhere and keeps token granularity', () => {
    const f = new NarrationStreamFilter();
    const out = ['Hello ', 'there. ', "I'll find ", 'the recipe first. ', 'Here ', 'it is.'].map((c) => f.push(c));
    expect(out.join('') + f.flush()).toBe('Hello there. Here it is.');
    expect(out[0]).toBe('Hello '); // not held back
    const g = new NarrationStreamFilter();
    const zh = ['這是計畫。', '我先找', '一下食譜。', '好了。'].map((c) => g.push(c));
    expect(zh.join('') + g.flush()).toBe('這是計畫。好了。');
  });

  it('prompt forbids announcing lookups, scaling extras, and own count math', () => {
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).toMatch(/Never announce or narrate lookups/);
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).toMatch(/call the tool silently and answer with the result/);
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).toMatch(/scaling a recipe, change only quantities/);
    expect(COOKING_ASSISTANT_SYSTEM_PROMPT).toMatch(/only from addedCount\/mergedCount\/totalCount/);
  });
});

describe('no "Serves N." recipe step', () => {
  it('createRecipe strips the serving line from steps and reports servings', async () => {
    const { db } = setup();
    const res = JSON.parse(
      (await executeTool(db, U, 'createRecipe', {
        meal_name: 'Soup',
        instructions: ['Serves 4.', 'Boil'],
        ingredients: [{ name: 'water', quantity: 1, unit: 'l' }],
      })).content,
    );
    expect(res.recipe.instructions).toEqual(['Boil']);
    expect(res.servings).toBe(4);
  });

  it('DTO strips a legacy stored first line', async () => {
    const { db, sqlite } = setup();
    await executeTool(db, U, 'createRecipe', { meal_name: 'Old', instructions: ['x'], ingredients: [] });
    sqlite.exec(`UPDATE recipes SET instructions = 'Serves 2.\nBeat eggs\nFry'`);
    const [r] = await listRecipes(db, U);
    expect((await getRecipeDto(db, U, r!.id))!.instructions).toEqual(['Beat eggs', 'Fry']);
  });

  it('scaling summary does not report a steps change for the serving line alone', () => {
    const existing = { meal_name: 'Pasta', instructions: ['Boil'], ingredients: [{ name: 'salt', quantity: 6, unit: 'g' }] };
    const s = updateRecipeSummary(existing, { instructions: ['Serves 4.', 'Boil'] });
    expect(s).not.toMatch(/steps updated/);
  });
});

describe('localized server strings', () => {
  const keys: ServerStringKey[] = ['thinking', 'newChat', 'approvedUpdates', 'rejectedUpdates', 'approvalExpired', 'approvalInterrupted', 'changesRejected'];
  it('exist in all 6 languages and differ from English where translated', () => {
    for (const k of keys) for (const l of CHAT_LANGUAGES) expect(t(k, l).length).toBeGreaterThanOrEqual(3);
    expect(t('thinking', 'zh')).not.toBe(t('thinking', 'en'));
    expect(t('thinking', 'ja')).toBe('食事について考えています…');
  });

  it('localizes the default title in API output while storing the stable sentinel', async () => {
    const { db } = setup();
    const s = await createSession(db, U);
    expect(s.title).toBe('New chat');
    expect(localizeSessionTitle(s, 'zh').title).toBe('新對話');
    expect(localizeSessionTitle(s, undefined).title).toBe('New chat');
    expect(localizeSessionTitle({ title: 'Custom' }, 'zh').title).toBe('Custom');
    expect((await getSessionForUser(db, U, s.id))!.title).toBe('New chat');
  });
});

describe('shopping counts come from the DB', () => {
  it('addItemsToShoppingList: new vs merged, previousCount, totalCount = previous + newRows', async () => {
    const { db } = setup();
    await executeTool(db, U, 'addItemsToShoppingList', {
      items: [{ name: 'milk', quantity: 1, unit: 'l' }, { name: 'flour', quantity: 100, unit: 'g' }],
    });
    const r = JSON.parse(
      (await executeTool(db, U, 'addItemsToShoppingList', {
        items: [
          { name: 'milk', quantity: 1, unit: 'l' },
          { name: 'flour', quantity: 50, unit: 'g' },
          { name: 'salt', quantity: 5, unit: 'g' },
        ],
      })).content,
    );
    expect(r).toMatchObject({ addedCount: 3, newRows: 1, mergedCount: 2, previousCount: 2, totalCount: 3, uncheckedCount: 3, checkedCount: 0 });
    expect(r.totalCount).toBe(r.previousCount + r.newRows);
    expect(r.note).toMatch(/only from addedCount/);
  });

  it('counts checked rows separately and planMeals nests the same fields', async () => {
    const { db, sqlite } = setup();
    await executeTool(db, U, 'addItemsToShoppingList', { items: [{ name: 'rice', quantity: 1, unit: 'kg' }] });
    sqlite.exec(`UPDATE shopping_list_items SET checked = 1`);
    const r = JSON.parse(
      (await executeTool(db, U, 'addItemsToShoppingList', { items: [{ name: 'eggs', quantity: 6, unit: 'pcs' }] })).content,
    );
    expect(r).toMatchObject({ previousCount: 1, totalCount: 2, checkedCount: 1, uncheckedCount: 1 });
    const plan = JSON.parse(
      (await executeTool(db, U, 'planMeals', {
        meals: [{ meal_type: 'dinner', serving_date: '2026-12-14', meal_name: 'Omelette', ingredients: [{ name: 'eggs', quantity: 12, unit: 'pcs' }, { name: 'butter', quantity: 20, unit: 'g' }] }],
      })).content,
    );
    const sl = plan.shoppingList;
    expect(sl.totalCount).toBe(sl.previousCount + sl.newRows);
    expect(sl.addedCount).toBe(sl.newRows + sl.mergedCount);
  });
});

describe('folded plan names link to the main dish recipe', () => {
  it('mainDishOfFoldedName', () => {
    expect(mainDishOfFoldedName('番茄炒蛋配白飯')).toBe('番茄炒蛋');
    expect(mainDishOfFoldedName('Tomato Eggs with rice')).toBe('Tomato Eggs');
    expect(mainDishOfFoldedName('Pasta')).toBe('Pasta');
  });

  it('links the existing recipe (unchanged), keeps the folded calendar name', async () => {
    const { db } = setup();
    const created = JSON.parse(
      (await executeTool(db, U, 'createRecipe', {
        meal_name: '番茄炒蛋',
        instructions: ['炒'],
        ingredients: [{ name: '雞蛋', quantity: 3, unit: 'pcs' }],
      })).content,
    );
    const rid = created.recipe.id as string;
    // Folded by the server from two entries ...
    const plan = JSON.parse(
      (await executeTool(db, U, 'planMeals', {
        meals: [
          { meal_type: 'dinner', serving_date: '2026-12-14', meal_name: '番茄炒蛋', ingredients: [{ name: '番茄', quantity: 2, unit: 'pcs' }] },
          { meal_type: 'dinner', serving_date: '2026-12-14', meal_name: '白飯', ingredients: [{ name: '米', quantity: 100, unit: 'g' }] },
        ],
        addShortagesToShoppingList: false,
      })).content,
    );
    expect(plan.created[0].meal_name).toBe('番茄炒蛋配白飯');
    expect(plan.created[0].recipe_id).toBe(rid);
    expect(plan.recipesCreated).toBe(0);
    expect(plan.recipesLinked).toBe(1);
    // ... and when the model already sends the folded name.
    const plan2 = JSON.parse(
      (await executeTool(db, U, 'planMeals', {
        meals: [{ meal_type: 'dinner', serving_date: '2026-12-15', meal_name: '番茄炒蛋配白飯', ingredients: [{ name: '米', quantity: 100, unit: 'g' }] }],
        addShortagesToShoppingList: false,
      })).content,
    );
    expect(plan2.created[0].recipe_id).toBe(rid);
    expect(plan2.recipesCreated).toBe(0);
    const recipes = await listRecipes(db, U);
    expect(recipes).toHaveLength(1);
    const dto = (await getRecipeDto(db, U, rid))!;
    expect(dto.ingredients.map((i) => i.name)).toEqual(['雞蛋']);
    expect(dto.instructions).toEqual(['炒']);
  });
});
