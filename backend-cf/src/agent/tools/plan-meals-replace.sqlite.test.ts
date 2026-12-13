import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../test-utils/sqlite-d1';
import { createMealPlan, listMealPlans } from '../../db/meal-plan';
import { executeTool } from './execute';
import { toPendingToolsWithContext } from './hitl';

const U = 'u-replace';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r@x.com', 'gr')`,
  );
  return h;
}

const dates = Array.from({ length: 7 }, (_, i) => `2026-12-${String(12 + i).padStart(2, '0')}`);
const plan = (names: string[]) => ({
  meals: dates.map((d, i) => ({
    meal_name: names[i]!,
    meal_type: 'dinner',
    serving_date: d,
    ingredients: [{ name: 'egg', quantity: 2, unit: 'pcs' }],
    steps: ['cook'],
  })),
});
const en = ['Tomato Egg', 'Pasta', 'Curry', 'Soup', 'Salad', 'Stew', 'Fried Rice'];
const zh = ['番茄炒蛋', '義大利麵', '咖哩', '湯', '沙拉', '燉肉', '炒飯'];

describe('planMeals replace / add mode', () => {
  it('EN plan then ZH plan on the same dates => 7 entries (replace is default)', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', plan(en));
    const r = await executeTool(db, U, 'planMeals', plan(zh));
    const body = JSON.parse(r.content);
    expect(body.mode).toBe('replace');
    expect(body.replacedCount).toBe(7);
    expect(body.createdCount).toBe(7);
    const rows = await listMealPlans(db, U);
    expect(rows).toHaveLength(7);
    expect(rows.map((x) => x.meal_name).sort()).toEqual([...zh].sort());
  });

  it("mode 'add' keeps existing => 14 entries", async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', plan(en));
    const r = await executeTool(db, U, 'planMeals', { ...plan(zh), mode: 'add', allow_repeat: true });
    expect(JSON.parse(r.content).replacedCount).toBe(0);
    expect(await listMealPlans(db, U)).toHaveLength(14);
  });

  it('never deletes cooked/confirmed/skipped rows', async () => {
    const { db } = setup();
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: dates[0]!, meal_name: 'Cooked', status: 'CONFIRMED' });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: dates[1]!, meal_name: 'Skipped', status: 'SKIPPED' });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: dates[2]!, meal_name: 'Old', status: 'PLANNED' });
    const r = await executeTool(db, U, 'planMeals', plan(zh));
    expect(JSON.parse(r.content).replacedCount).toBe(1);
    const names = (await listMealPlans(db, U)).map((x) => x.meal_name);
    expect(names).toContain('Cooked');
    expect(names).toContain('Skipped');
    expect(names).not.toContain('Old');
  });

  it('approval card summary flags existing entries (en + zh) and is silent in add mode', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', plan(en));
    const call = (args: Record<string, unknown>) => ({ id: 'c1', name: 'planMeals', arguments: args });
    const [enCard] = await toPendingToolsWithContext(db, U, [call(plan(zh))], 'en');
    expect(enCard!.argsSummary).toContain('Replaces 7 existing dinners on 12/12–12/18');
    const [zhCard] = await toPendingToolsWithContext(db, U, [call(plan(zh))], 'zh');
    expect(zhCard!.argsSummary).toContain('將取代 12/12–12/18 已排的 7 道晚餐');
    const [addCard] = await toPendingToolsWithContext(db, U, [call({ ...plan(zh), mode: 'add', allow_repeat: true })], 'en');
    expect(addCard!.argsSummary).not.toContain('Replaces');
  });
});
