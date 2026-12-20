/**
 * Recipe photos (migration 0020): dish key + prompt, R2 cache hit (no AI/quota), generation,
 * global / per-user quota caps, failure release, media route, meal-plan recipe_image_url.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { recipeRoutes } from './recipe';
import { mediaRoutes } from './media';
import { mealPlanRoutes } from './meal-plan';
import { createRecipe } from '../db/recipe';
import { executeTool } from '../agent/tools/execute';
import { buildFoodPhotoPrompt, normalizeDishKey } from '../lib/recipe-photo';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const FREE = 'u-free';
const PRO = 'u-pro';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(7)]);
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

function fakeR2() {
  const store = new Map<string, { body: Uint8Array; contentType?: string }>();
  return {
    store,
    head: async (k: string) => (store.has(k) ? { key: k } : null),
    put: async (k: string, v: Uint8Array, o?: { httpMetadata?: { contentType?: string } }) => {
      store.set(k, { body: v, contentType: o?.httpMetadata?.contentType });
    },
    get: async (k: string) => {
      const e = store.get(k);
      if (!e) return null;
      return {
        body: new Response(e.body).body,
        httpEtag: '"e"',
        writeHttpMetadata: (h: Headers) => e.contentType && h.set('Content-Type', e.contentType),
      };
    },
  };
}

function setup(vars: Partial<Env> = {}) {
  const h = createSqliteD1();
  for (const [id, n] of [[FREE, 'f'], [PRO, 'p']] as const) {
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${id}', 'A', 'B', 'A B', '${n}@x.com', 'g-${n}')`,
    );
  }
  h.sqlite.exec(
    `INSERT INTO subscriptions (user_id, stripe_customer_id, status, created_at, updated_at) VALUES ('${PRO}', 'cus_x', 'active', 1, 1)`,
  );
  const r2 = fakeR2();
  const ai = {
    calls: 0,
    fail: false,
    prompts: [] as string[],
    inputs: [] as Record<string, unknown>[],
    llmCalls: 0,
    llmInputs: [] as any[],
    llmFail: false,
    llmResponse: { response: 'Stir-fried red tomato wedges with fluffy yellow scrambled eggs' } as unknown,
  };
  const env = {
    DB: h.db,
    JWT_SECRET,
    R2: r2,
    AI: {
      run: async (m: string, input: { prompt: string }) => {
        if (m === '@cf/meta/llama-3.1-8b-instruct-fast') {
          ai.llmCalls += 1;
          ai.llmInputs.push(input);
          if (ai.llmFail) throw new Error('llm boom');
          return ai.llmResponse;
        }
        ai.calls += 1;
        ai.inputs.push(input as unknown as Record<string, unknown>);
        ai.prompts.push(input.prompt);
        if (ai.fail) throw new Error('boom');
        return { image: b64(JPEG) };
      },
    },
    ...vars,
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', recipeRoutes);
  app.route('/', mediaRoutes);
  app.route('/', mealPlanRoutes);
  async function api(userId: string, method: string, path: string, body?: unknown) {
    const token = await signJwt(userId, JWT_SECRET, 3600);
    const res = await app.request(
      `http://api.test${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
    return { status: res.status, res, json: (await res.json().catch(() => null)) as any };
  }
  const usage = () =>
    h.sqlite.prepare('SELECT scope, count FROM recipe_photo_usage ORDER BY scope').all() as {
      scope: string;
      count: number;
    }[];
  const mk = (userId: string, name: string) =>
    createRecipe(h.db, userId, {
      meal_name: name,
      instructions: ['cook'],
      ingredients: [
        { name: 'Egg', quantity: 2, unit: 'pcs' },
        { name: 'Tomato', quantity: 2, unit: 'pcs' },
      ],
    });
  return { ...h, env, r2, ai, api, usage, mk };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe('dish key + prompt', () => {
  it('normalizes case, whitespace and punctuation; hash is 24 hex chars', async () => {
    const a = await normalizeDishKey('  Tomato   Scrambled Eggs! ');
    const b = await normalizeDishKey('tomato scrambled eggs');
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{24}$/);
    expect(a.objectName).toBe(`${a.hash}.jpg`);
    expect(a.key).toBe(`recipe-photos/${a.hash}.jpg`);
    const zh = await normalizeDishKey('番茄炒蛋！');
    expect(zh.hash).toBe((await normalizeDishKey(' 番茄炒蛋 ')).hash);
    expect(zh.hash).not.toBe(a.hash);
  });
  it('builds prompts for English and Traditional Chinese with top 4 ingredients', () => {
    const p = buildFoodPhotoPrompt('Beef Stew', ['beef', 'carrot', 'potato', 'onion', 'salt']);
    expect(p).toContain('Beef Stew');
    expect(p).toContain('beef, carrot, potato, onion');
    expect(p).not.toContain('salt');
    expect(p).toMatch(/no text, no watermark, no logos, no hands/i);
    expect(buildFoodPhotoPrompt('滷肉飯')).toContain('滷肉飯');
  });
});

describe('POST /api/recipe/:id/photo', () => {
  it('cache miss: AI -> R2 -> recipe row -> quota', async () => {
    const r = await t.mk(FREE, 'Tomato Egg');
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(200);
    expect(out.json.data).toMatchObject({ cached: false, generated: true });
    const key = (await normalizeDishKey('Tomato Egg')).key;
    expect(out.json.data.image).toEqual({ url: `http://api.test/api/media/${key}`, public_id: key });
    expect(out.json.data.recipe.image.url).toBe(out.json.data.image.url);
    expect(t.r2.store.get(key)?.contentType).toBe('image/jpeg');
    expect(t.ai.calls).toBe(1);
    expect(t.ai.prompts[0]).toContain('Egg, Tomato');
    // flux-1-schnell schema: `steps` (num_steps is rejected with AiError 5006)
    expect(t.ai.inputs[0]).toMatchObject({ steps: 4 });
    expect(t.ai.inputs[0]).not.toHaveProperty('num_steps');
    expect(t.usage()).toEqual([{ scope: 'global', count: 1 }, { scope: `user:${FREE}`, count: 1 }]);
    // repeat: recipe already has an image -> no AI, no quota
    const again = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(again.json.data).toMatchObject({ cached: true, generated: false });
    expect(t.ai.calls).toBe(1);
    expect(t.usage()[0]!.count).toBe(1);
  });

  it('R2 cache hit (other user, same dish): no AI call, no quota', async () => {
    const a = await t.mk(FREE, 'Tomato Egg');
    await t.api(FREE, 'POST', `/api/recipe/${a.id}/photo`);
    const b = await t.mk(PRO, ' tomato  egg ');
    const out = await t.api(PRO, 'POST', `/api/recipe/${b.id}/photo`);
    expect(out.json.data).toMatchObject({ cached: true, generated: false });
    expect(out.json.data.recipe.image.url).toBeTruthy();
    expect(t.ai.calls).toBe(1);
    expect(t.usage()).toEqual([{ scope: 'global', count: 1 }, { scope: `user:${FREE}`, count: 1 }]);
  });

  it('force regenerates under a recipe-specific key', async () => {
    const r = await t.mk(FREE, 'Tomato Egg');
    await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`, { force: true });
    expect(out.json.data).toMatchObject({ cached: false, generated: true });
    expect(t.ai.calls).toBe(2);
    expect(t.r2.store.size).toBe(2);
    expect(out.json.data.image.public_id).toMatch(/^recipe-photos\/[0-9a-f]{24}-[0-9a-f]{8}\.jpg$/);
  });

  it('404 for missing / foreign recipe', async () => {
    const r = await t.mk(PRO, 'Soup');
    expect((await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`)).status).toBe(404);
    expect((await t.api(FREE, 'POST', `/api/recipe/nope/photo`)).status).toBe(404);
    expect(t.ai.calls).toBe(0);
  });

  it('per-user cap (free 10, pro 30) returns 429 without calling AI', async () => {
    for (let i = 0; i < 10; i++) {
      const r = await t.mk(FREE, `Dish ${i}`);
      expect((await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`)).status).toBe(200);
    }
    const over = await t.mk(FREE, 'Dish over');
    const out = await t.api(FREE, 'POST', `/api/recipe/${over.id}/photo`);
    expect(out.status).toBe(429);
    expect(out.json.code).toBe('RECIPE_PHOTO_QUOTA_EXCEEDED');
    expect(t.ai.calls).toBe(10);
    // global counter not leaked by the rejected attempt
    expect(t.usage().find((u) => u.scope === 'global')!.count).toBe(10);
    // pro has a higher cap
    for (let i = 0; i < 11; i++) {
      const r = await t.mk(PRO, `Pro dish ${i}`);
      expect((await t.api(PRO, 'POST', `/api/recipe/${r.id}/photo`)).status).toBe(200);
    }
  });

  it('global cap (RECIPE_PHOTO_DAILY_LIMIT) returns 429 without calling AI', async () => {
    t = setup({ RECIPE_PHOTO_DAILY_LIMIT: '2' });
    for (const n of ['A dish', 'B dish']) {
      const r = await t.mk(FREE, n);
      expect((await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`)).status).toBe(200);
    }
    const r = await t.mk(PRO, 'C dish');
    const out = await t.api(PRO, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(429);
    expect(out.json.code).toBe('RECIPE_PHOTO_QUOTA_EXCEEDED');
    expect(t.ai.calls).toBe(2);
  });

  it('AI failure -> 502 and quota released', async () => {
    t.ai.fail = true;
    const r = await t.mk(FREE, 'Tomato Egg');
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(502);
    expect(t.usage().every((u) => u.count === 0)).toBe(true);
    expect(t.r2.store.size).toBe(0);
  });
});

describe('non-English dish translation for the image prompt', () => {
  const mkZh = (userId: string) =>
    createRecipe(t.db, userId, {
      meal_name: '番茄炒蛋',
      instructions: ['cook'],
      ingredients: [
        { name: '番茄', quantity: 2, unit: 'pcs' },
        { name: '蛋', quantity: 2, unit: 'pcs' },
      ],
    });

  it('non-ASCII name: llama translates and the English description reaches flux', async () => {
    const r = await mkZh(FREE);
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(200);
    expect(t.ai.llmCalls).toBe(1);
    expect(t.ai.llmInputs[0].max_tokens).toBe(60);
    expect(t.ai.llmInputs[0].messages[1].content).toContain('番茄炒蛋');
    expect(t.ai.calls).toBe(1);
    expect(t.ai.prompts[0]).toContain('fluffy yellow scrambled eggs');
    expect(t.ai.prompts[0]).not.toContain('番茄炒蛋');
  });

  it('accepts the choices[0].message.content response shape', async () => {
    t.ai.llmResponse = { choices: [{ message: { content: ' "Glossy tomato and egg stir-fry" ' } }] };
    const r = await mkZh(FREE);
    await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(t.ai.prompts[0]).toContain('Glossy tomato and egg stir-fry');
  });

  it('ASCII dish name skips the translation call', async () => {
    const r = await t.mk(FREE, 'Tomato Egg');
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(200);
    expect(t.ai.llmCalls).toBe(0);
    expect(t.ai.prompts[0]).toContain('Tomato Egg');
  });

  it('translation throws: photo still succeeds with the fallback prompt', async () => {
    t.ai.llmFail = true;
    const r = await mkZh(FREE);
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(200);
    expect(t.ai.llmCalls).toBe(1);
    expect(t.ai.prompts[0]).toContain('番茄炒蛋');
    expect(t.ai.prompts[0]).toContain('番茄, 蛋');
  });

  it('empty translation falls back to the original name', async () => {
    t.ai.llmResponse = { response: '   ' };
    const r = await mkZh(FREE);
    const out = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    expect(out.status).toBe(200);
    expect(t.ai.prompts[0]).toContain('番茄炒蛋');
  });
});

describe('auto-attach on create', () => {
  it('POST /api/recipe attaches a cached photo immediately', async () => {
    const a = await t.mk(FREE, 'Tomato Egg');
    await t.api(FREE, 'POST', `/api/recipe/${a.id}/photo`);
    const out = await t.api(PRO, 'POST', '/api/recipe', {
      meal_name: 'Tomato Egg',
      instructions: ['x'],
      ingredients: [],
    });
    expect(out.status).toBe(201);
    expect(out.json.data.image.url).toContain('/api/media/recipe-photos/');
    expect(t.ai.calls).toBe(1);
  });

  it('cache miss without waitUntil never fails creation and does not generate', async () => {
    const out = await t.api(FREE, 'POST', '/api/recipe', { meal_name: 'New dish', instructions: ['x'], ingredients: [] });
    expect(out.status).toBe(201);
    expect(out.json.data.image).toBeNull();
    expect(t.ai.calls).toBe(0);
  });

  it('agent createRecipe: cached attach, else background generation via waitUntil', async () => {
    t = setup({ API_ORIGIN: 'https://api.example.com' });
    const pending: Promise<unknown>[] = [];
    const ctx = { env: t.env, waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const first = JSON.parse(
      (await executeTool(t.db, FREE, 'createRecipe', { meal_name: 'Congee', instructions: ['boil'], ingredients: [] }, ctx)).content,
    );
    expect(first.recipe.image).toBeNull();
    await Promise.all(pending);
    expect(t.ai.calls).toBe(1);
    const second = JSON.parse(
      (await executeTool(t.db, FREE, 'createRecipe', { meal_name: 'congee', instructions: ['boil'], ingredients: [] }, ctx)).content,
    );
    // exact-name duplicate guard returns an error for the same user; use another user for a cache hit
    expect(second.error).toBeTruthy();
    const other = JSON.parse(
      (await executeTool(t.db, PRO, 'createRecipe', { meal_name: 'Congee', instructions: ['boil'], ingredients: [] }, ctx)).content,
    );
    expect(other.recipe.image.url).toMatch(/^https:\/\/api\.example\.com\/api\/media\/recipe-photos\//);
    expect(t.ai.calls).toBe(1);
  });
});

describe('GET /api/media/recipe-photos/:objectName', () => {
  it('serves the cached image with immutable cache headers; rejects bad names', async () => {
    const r = await t.mk(FREE, 'Tomato Egg');
    const gen = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    const app = new Hono<{ Bindings: Env }>().route('/', mediaRoutes);
    const res = await app.request(gen.json.data.image.url, {}, t.env);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(res.headers.get('Cache-Control')).toContain('immutable');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
    expect((await app.request('http://api.test/api/media/recipe-photos/short.jpg', {}, t.env)).status).toBe(404);
    expect((await app.request('http://api.test/api/media/recipe-photos/aaaaaaaaaaaaaaaa.jpg', {}, t.env)).status).toBe(404);
  });
});

describe('meal plan recipe_image_url', () => {
  it('GET /api/meal-plan includes the linked recipe photo (null when none)', async () => {
    const r = await t.mk(FREE, 'Tomato Egg');
    const gen = await t.api(FREE, 'POST', `/api/recipe/${r.id}/photo`);
    await t.api(FREE, 'POST', '/api/meal-plan', {
      meal_type: 'DINNER', serving_date: '2030-01-02', recipe_id: r.id, meal_name: 'Tomato Egg',
    });
    await t.api(FREE, 'POST', '/api/meal-plan', {
      meal_type: 'LUNCH', serving_date: '2030-01-02', meal_name: 'Mystery', 
    });
    const list = await t.api(FREE, 'GET', '/api/meal-plan?from=2030-01-01&to=2030-01-03');
    expect(list.status).toBe(200);
    const byName = Object.fromEntries(list.json.data.map((m: any) => [m.meal_name, m]));
    expect(byName['Tomato Egg'].recipe_image_url).toBe(gen.json.data.image.url);
    expect(byName['Mystery'].recipe_image_url).toBeNull();
  });
});
