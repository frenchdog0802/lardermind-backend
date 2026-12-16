/**
 * Round 11 regression suite (backend half of ADVICE.md section 4): vague round trips, the
 * identity table, read-only GET, atomic/concurrent adds, banner invariants, replan, steps,
 * default-folder system_key, plus the shared banner fixture for web / iOS.
 */
import { describe, expect, it } from 'vitest';
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { recipeRoutes } from './recipe';
import { shoppingListRoutes } from './shopping-list';
import { mealPlanRoutes } from './meal-plan';
import { folderRoutes } from './folder';
import { executeTool } from '../agent/tools/execute';
import { createRecipe, getRecipeDto, listRecipes, toRecipeDto, listRecipeIngredientRows } from '../db/recipe';
import { createMealPlan, computeWeekAvailability, listMealPlans } from '../db/meal-plan';
import {
  createShoppingListItem,
  listShoppingListItems,
  mergeAddShoppingListItem,
  mergeAddShoppingListItems,
} from '../db/shopping-list';
import { createPantryItem } from '../db/pantry';
import { dishKeySet } from '../db/dish-keys';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const U = 'u-r11';

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'r11@x.com', 'gr11')`,
  );
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', recipeRoutes);
  app.route('/', shoppingListRoutes);
  app.route('/', mealPlanRoutes);
  app.route('/', folderRoutes);
  const env = { DB: h.db, JWT_SECRET } as unknown as Env;
  async function api(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const token = await signJwt(U, JWT_SECRET, 3600);
    const res = await app.request(
      path,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
    return { status: res.status, json: (await res.json()) as { data: any } };
  }
  return { ...h, api };
}

const VAGUE_INGS = [
  { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
  { name: '黑胡椒（少許）', quantity: 0, unit: '', amount_note: '少許' },
  { name: 'Parsley', quantity: 0, unit: '', amount_note: 'a few sprigs' },
  { name: 'Rice', quantity: 200, unit: 'g' },
];
const EXPECTED_VAGUE = [
  { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
  { name: '黑胡椒', quantity: 0, unit: '', amount_note: '少許' },
  { name: 'Parsley', quantity: 0, unit: '', amount_note: 'a few sprigs' },
  { name: 'Rice', quantity: 200, unit: 'g' },
];

describe('vague amounts round trip: clean name + amount_note, never a suffix', () => {
  it('REST create + repeated saves (PUT) never grow a suffix', async () => {
    const { api, sqlite } = setup();
    const created = await api('POST', '/api/recipe', { meal_name: 'Soup', instructions: ['x'], ingredients: VAGUE_INGS });
    expect(created.status).toBe(201);
    expect(created.json.data.ingredients).toEqual(EXPECTED_VAGUE);
    let dto = created.json.data;
    for (let i = 0; i < 3; i++) {
      const put = await api('PUT', `/api/recipe/${dto.id}`, { ingredients: dto.ingredients });
      expect(put.status).toBe(200);
      dto = put.json.data;
      expect(dto.ingredients).toEqual(EXPECTED_VAGUE);
    }
    const rows = sqlite.prepare('SELECT name, amount_note, canonical_key FROM recipe_ingredients ORDER BY sort_order').all() as Array<{ name: string; amount_note: string | null; canonical_key: string }>;
    expect(rows.map((r) => r.name)).toEqual(['鹽', '黑胡椒', 'Parsley', 'Rice']);
    expect(rows.map((r) => r.amount_note)).toEqual(['一小撮', '少許', 'a few sprigs', null]);
    expect(rows.every((r) => r.canonical_key)).toBe(true);
  });

  it('createRecipe tool, updateRecipe tool and planMeals', async () => {
    const { db } = setup();
    const c = JSON.parse((await executeTool(db, U, 'createRecipe', { meal_name: 'Tool Soup', instructions: ['a'], ingredients: VAGUE_INGS })).content);
    const id = c.recipe?.id ?? c.recipeId ?? c.id;
    const recipes = await listRecipes(db, U);
    const rec = recipes.find((r) => r.meal_name === 'Tool Soup')!;
    expect(id ?? rec.id).toBeTruthy();
    expect((await getRecipeDto(db, U, rec.id))!.ingredients).toEqual(EXPECTED_VAGUE);
    for (let i = 0; i < 2; i++) {
      await executeTool(db, U, 'updateRecipe', {
        recipe_id: rec.id,
        ingredients: (await getRecipeDto(db, U, rec.id))!.ingredients,
      });
    }
    expect((await getRecipeDto(db, U, rec.id))!.ingredients).toEqual(EXPECTED_VAGUE);

    await executeTool(db, U, 'planMeals', {
      meals: [{ meal_name: 'Planned Soup', meal_type: 'dinner', serving_date: '2026-12-14', ingredients: VAGUE_INGS, steps: ['a', 'b'] }],
    });
    const planned = (await listRecipes(db, U)).find((r) => r.meal_name === 'Planned Soup')!;
    expect(toRecipeDto(planned, await listRecipeIngredientRows(db, planned.id)).ingredients).toEqual(EXPECTED_VAGUE);
  });
});

const PAIRS: Array<[string, number, string, string, number, string, string?]> = [
  ['Egg', 2, 'pcs', '雞蛋', 3, 'pcs'],
  ['Rice', 200, 'g', '米', 100, 'g'],
  ['Rice', 200, 'g', '白飯', 100, 'g'],
  ['Cooking oil', 1, 'tbsp', '油', 1, 'tbsp'],
  ['Tomato', 2, 'pcs', '番茄', 3, 'pcs'],
];

describe('identity table: one row per ingredient across languages', () => {
  for (const withHint of [false, true]) {
    for (const [a, qa, ua, b, qb, ub] of PAIRS) {
      it(`${a} + ${b} ${withHint ? 'with' : 'without'} canonical_en -> one row; GET is stable and writes nothing`, async () => {
        const h = setup();
        const hint = withHint ? { canonical_en: a.toLowerCase().replace('cooking ', '') } : {};
        await mergeAddShoppingListItem(h.db, U, { name: a, quantity: qa, unit: ua });
        await mergeAddShoppingListItem(h.db, U, { name: b, quantity: qb, unit: ub, ...hint });
        const rows = await listShoppingListItems(h.db, U);
        expect(rows).toHaveLength(1);
        const start = h.log.length;
        const g1 = await h.api('GET', '/api/shopping-list');
        const g2 = await h.api('GET', '/api/shopping-list');
        expect(g1.json.data).toEqual(g2.json.data);
        expect(g1.json.data).toHaveLength(1);
        expect(h.log.slice(start).filter((q) => /^\s*(UPDATE|DELETE|INSERT)/i.test(q))).toEqual([]);
      });
    }
  }
});

describe('atomic and concurrent adds', () => {
  it('Promise.all of 5 adds (Egg + 雞蛋) -> one row with the summed quantity', async () => {
    const { db } = setup();
    const adds = [
      { name: 'Egg', quantity: 2 },
      { name: '雞蛋', quantity: 3 },
      { name: 'Egg', quantity: 1 },
      { name: '雞蛋', quantity: 1 },
      { name: 'Egg', quantity: 2 },
    ];
    await Promise.all(adds.map((a) => mergeAddShoppingListItem(db, U, { ...a, unit: 'pcs' })));
    const rows = await listShoppingListItems(db, U);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.quantity)).toBe(9);
  });

  it('mergeAddShoppingListItems merges in memory and writes in ONE batch', async () => {
    const { db, batches } = setup();
    const before = batches.length;
    const res = await mergeAddShoppingListItems(db, U, [
      { name: 'Egg', quantity: 2, unit: 'pcs' },
      { name: '雞蛋', quantity: 3, unit: 'pcs' },
      { name: 'Rice', quantity: 100, unit: 'g' },
      { name: '米', quantity: 100, unit: 'g' },
    ]);
    expect(res).toHaveLength(4);
    expect(batches.length - before).toBe(1);
    const rows = await listShoppingListItems(db, U);
    expect(rows.map((r) => Number(r.quantity)).sort((x, y) => x - y)).toEqual([5, 200]);
  });

  it('POST /api/shopping-list/batch', async () => {
    const { api } = setup();
    const r = await api('POST', '/api/shopping-list/batch', {
      items: [
        { name: 'Egg', quantity: 2, unit: 'pcs' },
        { name: '雞蛋', quantity: 3, unit: 'pcs' },
        { name: 'Salt', amount_note: 'a pinch' },
      ],
    });
    expect(r.status).toBe(201);
    const list = (await api('GET', '/api/shopping-list')).json.data as Array<{ name: string; quantity: number; amount_note?: string }>;
    expect(list).toHaveLength(2);
    expect(list.find((i) => i.amount_note)).toMatchObject({ name: 'Salt', quantity: 0, amount_note: 'a pinch' });
  });
});

describe('steps normaliser (REST)', () => {
  const cases: Array<[string, string | string[], string[]]> = [
    ['3 lines', 'Chop\nFry\nServe', ['Chop', 'Fry', 'Serve']],
    ['CRLF', 'Chop\r\nFry\r\nServe', ['Chop', 'Fry', 'Serve']],
    ['single-line numbered', '1. Chop 2. Fry 3. Serve', ['Chop', 'Fry', 'Serve']],
    ['array', ['Chop', 'Fry', 'Serve'], ['Chop', 'Fry', 'Serve']],
    ['array with a numbered blob', ['1. Chop 2. Fry 3. Serve'], ['Chop', 'Fry', 'Serve']],
    ['prose with a number is not split', 'Add 2. 5 cups of water and stir', ['Add 2. 5 cups of water and stir']],
  ];
  for (const [label, input, expected] of cases) {
    it(label, async () => {
      const { api } = setup();
      const created = await api('POST', '/api/recipe', { meal_name: `S ${label}`, instructions: input, ingredients: [] });
      expect(created.json.data.instructions).toEqual(expected);
      const fetched = await api('GET', `/api/recipe/${created.json.data.id}`);
      expect(fetched.json.data.instructions).toEqual(expected);
      const put = await api('PUT', `/api/recipe/${created.json.data.id}`, { instructions: input });
      expect(put.json.data.instructions).toEqual(expected);
    });
  }
});

describe('default folders expose system_key', () => {
  it('seeded folders carry keys, user folders do not', async () => {
    const { api } = setup();
    const created = await api('POST', '/api/folder', { name: 'My Stuff' });
    expect(created.status).toBe(201);
    const list = (await api('GET', '/api/folder')).json.data as Array<{ name: string; system_key: string | null }>;
    expect(list.filter((f) => f.system_key).map((f) => f.system_key).sort()).toEqual(['breakfast', 'dinner', 'favorites', 'lunch', 'uncategorized']);
    expect(list.find((f) => f.name === 'My Stuff')!.system_key).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Banner
// ---------------------------------------------------------------------------------------------

type Banner = Awaited<ReturnType<typeof computeWeekAvailability>>['banner'];

function bannerInvariants(week: Awaited<ReturnType<typeof computeWeekAvailability>>) {
  const { need, onList, toTaste } = week.banner as Banner;
  const keys = [...need, ...onList, ...toTaste].map((i) => i.key);
  expect(new Set(keys).size).toBe(keys.length);
  expect(week.banner.needCount).toBe(need.length);
  expect(week.banner.onListCount).toBe(onList.length);
  expect(week.banner.toTasteCount).toBe(toTaste.length);
  for (const n of need) {
    expect(n.amount_note).toBeUndefined();
    expect(n.quantity).toBeGreaterThan(0);
    expect(n.displayName).toBeTruthy();
    expect(n.quantityLabel).toBeTruthy();
  }
  for (const t of toTaste) expect(t.quantity).toBeNull();
  for (const s of week.weekShortages) expect(s.amount_note).toBeUndefined();
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const POOL: Array<[string, number, string]> = [
  ['Egg', 3, 'pcs'], ['雞蛋', 2, 'pcs'], ['Rice', 200, 'g'], ['米', 150, 'g'], ['Tomato', 3, 'pcs'], ['番茄', 300, 'g'],
  ['Cooking oil', 1, 'tbsp'], ['油', 15, 'ml'], ['Chicken thigh', 300, 'g'], ['雞腿肉', 250, 'g'], ['Garlic', 3, 'clove'],
  ['Beef', 250, 'g'], ['Onion', 1, 'pcs'], ['Soy sauce', 2, 'tbsp'], ['Potato', 2, 'pcs'],
];
const VAGUE_POOL = [['Salt', 'a pinch'], ['鹽', '一小撮'], ['黑胡椒', '少許'], ['Parsley', 'a few sprigs']] as const;
const DATES = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];

describe('banner invariants over random plans / lists / pantries', () => {
  for (let seed = 1; seed <= 12; seed++) {
    it(`seed ${seed}: one section per key, deterministic, add-missing empties need, second call adds 0`, async () => {
      const { db, api } = setup();
      const r = rng(seed);
      const pick = <T,>(arr: readonly T[]) => arr[Math.floor(r() * arr.length)]!;
      for (let d = 0; d < 5; d++) {
        const ingredients: any[] = [];
        for (let i = 0; i < 2 + Math.floor(r() * 4); i++) {
          const [name, quantity, unit] = pick(POOL);
          ingredients.push({ name, quantity, unit });
        }
        if (r() < 0.7) {
          const [name, note] = pick(VAGUE_POOL);
          ingredients.push({ name, quantity: 0, unit: '', amount_note: note });
        }
        const rec = await createRecipe(db, U, { meal_name: `Dish ${seed}-${d}`, instructions: ['x'], ingredients });
        await createMealPlan(db, U, { meal_type: 'dinner', serving_date: DATES[d]!, recipe_id: rec.id, meal_name: rec.meal_name });
      }
      for (let i = 0; i < Math.floor(r() * 4); i++) {
        const [name, quantity, unit] = pick(POOL);
        await mergeAddShoppingListItem(db, U, { name, quantity: Math.ceil(quantity * r()) || 1, unit });
      }
      for (let i = 0; i < Math.floor(r() * 3); i++) {
        const [name, quantity, unit] = pick(POOL);
        await createPantryItem(db, U, { name, quantity: Math.ceil(quantity * r()) || 1, unit });
      }
      const w1 = await computeWeekAvailability(db, U, DATES[0]!, DATES[6]!);
      const w2 = await computeWeekAvailability(db, U, DATES[0]!, DATES[6]!);
      bannerInvariants(w1);
      expect(JSON.stringify(w2.banner)).toBe(JSON.stringify(w1.banner)); // byte-identical
      expect(w2.version).toBe(w1.version);

      const post = await api('POST', '/api/meal-plan/shortages-to-shopping', { from: DATES[0], to: DATES[6] });
      expect(post.status).toBe(200);
      expect(post.json.data.availability.banner.need).toEqual([]);
      bannerInvariants(post.json.data.availability);
      const again = await api('POST', '/api/meal-plan/shortages-to-shopping', { from: DATES[0], to: DATES[6] });
      expect(again.json.data.addedCount).toBe(0);
      // list rows stay one per identity
      const rows = (await listShoppingListItems(db, U)).filter((x) => x.checked === 0);
      const rowKeys = rows.map((x) => (x.canonical_key ?? x.name));
      expect(new Set(rowKeys).size).toBe(rowKeys.length);
    });
  }

  it('tomato: 6 pcs needed with 510 g on the list is ONE item, no contradiction', async () => {
    const { db } = setup();
    const rec = await createRecipe(db, U, { meal_name: '番茄湯', instructions: ['x'], ingredients: [{ name: '番茄', quantity: 6, unit: 'pcs' }] });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: DATES[0]!, recipe_id: rec.id, meal_name: rec.meal_name });
    await createShoppingListItem(db, U, { name: 'Tomato', quantity: 510, unit: 'g' });
    const w = await computeWeekAvailability(db, U, DATES[0]!, DATES[6]!);
    bannerInvariants(w);
    const all = [...w.banner.need, ...w.banner.onList].filter((i) => i.key === 'tomato');
    expect(all).toHaveLength(1);
    if (w.banner.need.length) expect(w.banner.need[0]!.unit).toBe('g');
    expect(w.meals[0]!.shortages.every((s) => s.onShoppingList === (w.banner.onList.length === 1))).toBe(true);
  });

  it('zh request language localises displayName / quantityLabel', async () => {
    const { db, api } = setup();
    const rec = await createRecipe(db, U, { meal_name: 'Eggs', instructions: ['x'], ingredients: [{ name: 'Egg', quantity: 3, unit: 'pcs' }, { name: 'Salt', quantity: 0, unit: '', amount_note: 'a pinch' }] });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: DATES[0]!, recipe_id: rec.id, meal_name: rec.meal_name });
    const en = (await api('GET', `/api/meal-plan/availability?from=${DATES[0]}&to=${DATES[6]}&lang=en`)).json.data.banner;
    const zh = (await api('GET', `/api/meal-plan/availability?from=${DATES[0]}&to=${DATES[6]}&lang=zh`)).json.data.banner;
    expect(en.need[0]).toMatchObject({ displayName: 'Egg', quantityLabel: '3 pcs' });
    expect(zh.need[0]).toMatchObject({ displayName: '蛋', quantityLabel: '3個' });
    expect(en.toTaste[0]).toMatchObject({ displayName: 'Salt', quantityLabel: 'a pinch' });
    void db;
  });
});

describe('replan with a one-day date shift', () => {
  const EN = ['Tomato Egg Stir-fry with Rice', 'Garlic Chicken', 'Beef Broccoli', 'Mapo Tofu', 'Egg Fried Rice', 'Tomato Soup', 'Salmon with Potatoes'];
  const ZH = ['番茄炒蛋配白飯', '三杯雞', '青椒牛肉', '麻婆豆腐', '蛋炒飯', '番茄蛋花湯', '鹽烤鮭魚'];
  const ings = (i: number) => [
    { name: i % 2 ? 'Egg' : '雞蛋', quantity: 2, unit: 'pcs' },
    { name: i % 2 ? '米' : 'Rice', quantity: 150, unit: 'g' },
    { name: i % 2 ? 'Cooking oil' : '油', quantity: 1, unit: 'tbsp' },
  ];
  const plan = (names: string[], shift: number) => ({
    meals: names.map((n, i) => ({
      meal_name: n,
      meal_type: 'dinner',
      serving_date: DATES[Math.min(i + shift, 6)] ?? `2026-12-${21 + (i + shift - 7)}`,
      ingredients: ings(i + shift),
      steps: ['a', 'b'],
    })),
  });

  it('EN week then ZH week shifted +1 day: no dish twice, no stale banner items, no duplicate rows', async () => {
    const { db } = setup();
    await executeTool(db, U, 'planMeals', plan(EN, 0));
    const zhPlan = plan(ZH, 0);
    zhPlan.meals.forEach((m, i) => (m.serving_date = i + 1 < 7 ? DATES[i + 1]! : '2026-12-21'));
    await executeTool(db, U, 'planMeals', zhPlan);
    const plans = (await listMealPlans(db, U)).filter((p) => p.status === 'PLANNED' || p.status === 'PENDING_CONFIRM');
    const keySets = plans.map((p) => [...dishKeySet(p.meal_name)].sort().join('|')).filter(Boolean);
    expect(new Set(keySets).size).toBe(keySets.length); // no dish twice
    const ids = new Set(plans.map((p) => p.id));
    const week = await computeWeekAvailability(db, U, DATES[0]!, '2026-12-21');
    bannerInvariants(week);
    for (const it of [...week.banner.need, ...week.banner.onList, ...week.banner.toTaste]) {
      for (const id of it.mealIds) expect(ids.has(id)).toBe(true); // nothing from replaced meals
    }
    const rows = (await listShoppingListItems(db, U)).filter((r) => r.checked === 0);
    const rowKeys = rows.map((r) => r.canonical_key ?? r.name);
    expect(new Set(rowKeys).size).toBe(rowKeys.length);
  });
});

// ---------------------------------------------------------------------------------------------
// Shared fixture for web / iOS tests: ./__fixtures__/banner-fixture.json (regenerate with UPDATE_BANNER_FIXTURE=1)
// ---------------------------------------------------------------------------------------------

const FIXTURE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'banner-fixture.json');

describe('banner fixture (shared with web / iOS)', () => {
  it('is generated from fixture data and matches the live response', async () => {
    const { db, api } = setup();
    const r1 = await createRecipe(db, U, {
      meal_name: '番茄炒蛋',
      instructions: ['x'],
      ingredients: [
        { name: '番茄', quantity: 6, unit: 'pcs' },
        { name: '雞蛋', quantity: 3, unit: 'pcs' },
        { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
      ],
    });
    const r2 = await createRecipe(db, U, {
      meal_name: 'Garlic Chicken',
      instructions: ['x'],
      ingredients: [
        { name: 'Chicken thigh', quantity: 300, unit: 'g' },
        { name: 'Rice', quantity: 200, unit: 'g' },
        { name: 'Black pepper', quantity: 0, unit: '', amount_note: 'to taste' },
      ],
    });
    await createMealPlan(db, U, { meal_type: 'dinner', serving_date: '2026-12-14', recipe_id: r1.id, meal_name: r1.meal_name });
    await createMealPlan(db, U, { meal_type: 'lunch', serving_date: '2026-12-15', recipe_id: r2.id, meal_name: r2.meal_name });
    await createShoppingListItem(db, U, { name: 'Tomato', quantity: 510, unit: 'g' });
    await createShoppingListItem(db, U, { name: '米', quantity: 200, unit: 'g' });
    const request = { method: 'GET', path: '/api/meal-plan/availability?from=2026-12-14&to=2026-12-20&lang=zh' };
    const res = await api('GET', request.path);
    expect(res.status).toBe(200);
    // ids / timestamps differ per run; the fixture normalises them so it is stable.
    const norm = JSON.parse(
      JSON.stringify(res.json).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m, off, all) => m),
    );
    const idMap = new Map<string, string>();
    const stable = JSON.parse(
      JSON.stringify(norm, (_k, v) => v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => {
        if (!idMap.has(m)) idMap.set(m, `id-${idMap.size + 1}`);
        return idMap.get(m)!;
      }),
    );
    const fixture = { request, response: stable };
    // Version hashes ids, so it is not stable across runs: keep only its shape in the fixture.
    fixture.response.data.version = 'v-fixture';
    const banner = fixture.response.data.banner;
    expect(banner.need.map((i: any) => i.key)).toEqual(['egg', 'tomato', 'chicken thigh']);
    expect(banner.onList.map((i: any) => i.key)).toEqual(['rice']);
    expect(banner.toTaste.map((i: any) => i.key)).toEqual(['salt', 'black pepper']);
    const text = JSON.stringify(fixture, null, 2) + '\n';
    if (process.env.UPDATE_BANNER_FIXTURE === '1') {
      mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
      writeFileSync(FIXTURE_PATH, text);
    }
    if (!existsSync(FIXTURE_PATH)) {
      throw new Error(`Banner fixture missing at ${FIXTURE_PATH}. Run with UPDATE_BANNER_FIXTURE=1 to generate it.`);
    }
    expect(JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'))).toEqual(fixture);
  });
});
