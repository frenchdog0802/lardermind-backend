import { describe, expect, it } from 'vitest';
import { cleanModelSegments, cleanModelText, LeadingMetaStreamFilter, stripLeadingMeta } from './tool-runs';
import { FieldNameStreamFilter, scrubFieldNames } from './field-names';
import { foldPlanSlots, isSideDishName } from './tools/normalize-args';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { executeTool } from './tools/execute';
import { listShoppingListItems, mergeAddShoppingListItem } from '../db/shopping-list';
import { canonicalRiceName } from '../db/units';

describe('approval-card narration (all languages)', () => {
  const approvalZh = '這些變更需要你先確認，我才會執行。';
  it('zh: strips 「我先取得…」 / 「我先查看…」 and keeps the approval sentence', () => {
    expect(cleanModelSegments(`我先取得你的偏好設定。\n\n${approvalZh}`, 'zh')).toBe(approvalZh);
    expect(cleanModelSegments(`我先查看您的偏好、庫存與已存食譜。\n\n${approvalZh}`, 'zh')).toBe(approvalZh);
    expect(stripLeadingMeta('我現在讀取你的庫存。接著查看購物清單。這是結果。')).toBe('這是結果。');
    expect(stripLeadingMeta('讓我先撈一下你的食譜。好了。')).toBe('好了。');
  });
  it('en: Let me / I\'ll / Now I\'ll / First, I\'ll / Before', () => {
    const ok = 'I need your approval before making these changes.';
    for (const lead of [
      "Let me pull up your preferences.",
      "I'll read your pantry and saved recipes.",
      "Now I'll read your preferences.",
      "First, I'll check your recipes.",
      'Before I propose anything, I need your preferences.',
    ]) {
      expect(cleanModelSegments(`${lead}\n\n${ok}`, 'en'), lead).toBe(ok);
    }
  });
  it('es/fr/de/ja narration is stripped, approval sentences are kept', () => {
    expect(stripLeadingMeta('Voy a revisar tus preferencias. Necesito tu aprobación antes de hacer estos cambios.')).toBe(
      'Necesito tu aprobación antes de hacer estos cambios.',
    );
    expect(stripLeadingMeta("Je vais d'abord consulter tes préférences. J'ai besoin de ton accord avant d'effectuer ces modifications.")).toBe(
      "J'ai besoin de ton accord avant d'effectuer ces modifications.",
    );
    expect(stripLeadingMeta('Zuerst prüfe ich deine Einstellungen. Ich brauche deine Zustimmung, bevor ich diese Änderungen vornehme.')).toBe(
      'Ich brauche deine Zustimmung, bevor ich diese Änderungen vornehme.',
    );
    expect(stripLeadingMeta('まず設定を確認します。これらの変更を行う前に、あなたの承認が必要です。')).toBe(
      'これらの変更を行う前に、あなたの承認が必要です。',
    );
  });
  it('does not touch normal text', () => {
    expect(stripLeadingMeta('查看購物清單時請注意日期。')).toBe('查看購物清單時請注意日期。');
    expect(stripLeadingMeta('Before you cook, preheat the oven.')).toBe('Before you cook, preheat the oven.');
  });
  it('streaming filter drops the zh narration sentence', () => {
    const f = new LeadingMetaStreamFilter();
    let out = '';
    for (const c of ['我先取', '得你的偏好設定。', '\n\n這些變更需要', '你先確認。']) out += f.push(c);
    out += f.flush();
    expect(out.trim()).toBe('這些變更需要你先確認。');
  });
});

describe('internal field names in replies', () => {
  it('replaces known keys with localized words', () => {
    expect(scrubFieldNames('已完成 (recipesCreated 7) (recipesLinked 0)', 'zh')).toBe('已完成 (已建立食譜 7) (已連結食譜 0)');
    expect(scrubFieldNames('Done (mealsScheduled 7, alreadyPlanned 0).', 'en')).toBe('Done (meals scheduled 7, already planned 0).');
    expect(scrubFieldNames('Es ist already_on_list.', 'de')).toBe('Es ist bereits auf der Liste.');
    expect(scrubFieldNames('I used planMeals and getShoppingList.', 'en')).toBe('I used meal planning and shopping list.');
  });
  it('drops parentheticals with unknown keys, humanizes stray identifiers', () => {
    expect(scrubFieldNames('Saved (fooBarCount 3) ok', 'en')).toBe('Saved ok');
    expect(scrubFieldNames('status: some_internal_flag set', 'en')).toBe('status: some internal flag set');
    expect(scrubFieldNames('(skipped 2)', 'zh')).toBe('(略過 2)');
  });
  it('leaves normal text, code, links and URLs alone', () => {
    const t = 'eBay iPhone JavaScript skipped breakfast. `planMeals` and ```\nrecipesCreated\n``` see https://x.io/already_on_list and [a](http://x/addedCount) file my_file.txt';
    expect(scrubFieldNames(t, 'en')).toBe(t);
  });
  it('cleanModelText applies it', () => {
    expect(cleanModelText('好的 (recipesCreated 7)', 'zh')).toBe('好的 (已建立食譜 7)');
  });
  it('stream filter handles keys split across deltas', () => {
    const f = new FieldNameStreamFilter('zh');
    let out = '';
    for (const c of ['已完成 (recipes', 'Created 7', ') 好', '了 planMe', 'als。']) out += f.push(c);
    out += f.flush();
    expect(out).toBe('已完成 (已建立食譜 7) 好了 排餐。');
  });
});

describe('plan slot folding', () => {
  const d = (n: number) => `2026-12-${String(10 + n).padStart(2, '0')}`;
  it('classifies sides', () => {
    for (const n of ['白飯', '米飯', 'Steamed Rice', '涼拌小黃瓜小菜', '配菜']) expect(isSideDishName(n), n).toBe(true);
    for (const n of ['番茄炒蛋', 'Fried Rice with Egg', '蛋炒飯']) expect(isSideDishName(n), n).toBe(false);
  });
  it('7 dinners with 白飯 + sides -> exactly 7 entries, folded names, merged ingredients', () => {
    const meals: unknown[] = [];
    for (let i = 0; i < 7; i++) {
      meals.push({ meal_type: 'dinner', serving_date: d(i), meal_name: `主菜${i}`, ingredients: [{ name: '蛋', quantity: 2, unit: 'pcs' }] });
      meals.push({ meal_type: 'dinner', serving_date: d(i), meal_name: '白飯', ingredients: [{ name: '米', quantity: 100, unit: 'g' }] });
      meals.push({ meal_type: 'dinner', serving_date: d(i), meal_name: `燙青菜${i}` });
    }
    const r = foldPlanSlots(meals);
    expect(r.entries).toHaveLength(7);
    expect((r.entries[0] as { meal_name: string }).meal_name).toBe('主菜0配白飯、燙青菜0'.replace('配白飯、燙青菜0', '配白飯、燙青菜0'));
    expect((r.entries[0] as { ingredients: unknown[] }).ingredients).toHaveLength(2);
    expect(r.merged).toHaveLength(7);
  });
  it('English names use "with rice"; multi-meal plans keep non-side extras', () => {
    const r = foldPlanSlots([
      { meal_type: 'dinner', serving_date: d(0), meal_name: 'Tomato Eggs' },
      { meal_type: 'dinner', serving_date: d(0), meal_name: 'Steamed rice' },
      { meal_type: 'lunch', serving_date: d(0), meal_name: 'Soup' },
      { meal_type: 'lunch', serving_date: d(0), meal_name: 'Salad' },
    ]);
    expect(r.entries.map((e) => (e as { meal_name: string }).meal_name)).toEqual(['Tomato Eggs with rice', 'Soup', 'Salad']);
  });
});

describe('rice in shopping and planMeals (sqlite)', () => {
  const U = 'u-r5';
  const setup = () => {
    const h = createSqliteD1();
    h.sqlite.exec(`INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r5@x.com', 'g5')`);
    return h;
  };
  it('canonicalRiceName', () => {
    expect(['白米', '米', '白飯', 'Rice', 'cooked rice'].map(canonicalRiceName)).toEqual(['米', '米', '米', 'rice', 'rice']);
    expect(canonicalRiceName('brown rice')).toBe('brown rice');
    expect(canonicalRiceName('糙米')).toBe('糙米');
  });
  it('rice spellings merge into one shopping item', async () => {
    const h = setup();
    await mergeAddShoppingListItem(h.db, U, { name: '白米', quantity: 100, unit: 'g' });
    await mergeAddShoppingListItem(h.db, U, { name: '米', quantity: 200, unit: 'g' });
    await mergeAddShoppingListItem(h.db, U, { name: '白飯', quantity: 50, unit: 'g' });
    const rows = await listShoppingListItems(h.db, U);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: '米' });
    expect(Number(rows[0].quantity)).toBe(350);
  });
  it('planMeals executor folds 白飯 + sides to one entry per day and reports the merge', async () => {
    const h = setup();
    const meals = [0, 1, 2].flatMap((i) => [
      { meal_type: 'dinner', serving_date: `2026-12-1${i}`, meal_name: `番茄炒蛋${i}` },
      { meal_type: 'dinner', serving_date: `2026-12-1${i}`, meal_name: '白飯' },
      { meal_type: 'dinner', serving_date: `2026-12-1${i}`, meal_name: '醬菜小菜' },
    ]);
    const res = JSON.parse((await executeTool(h.db, U, 'planMeals', { addShortagesToShoppingList: false, meals })).content);
    expect(res.created).toHaveLength(3);
    expect(res.created[0].meal_name).toBe('番茄炒蛋0配白飯、醬菜小菜');
    expect(res.mergedIntoMain).toHaveLength(3);
    expect(res.mergeNote).toMatch(/merged/i);
    expect(res.notSaved).toBeUndefined();
  });
});
