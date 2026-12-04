import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { signJwt } from '../lib/jwt';
import { authRoutes } from './auth';
import type { Env } from '../env';

const JWT_SECRET = 'x'.repeat(32);
const U = 'u-upd-1';
const OTHER = 'u-upd-2';

function setup() {
  const h = createSqliteD1();
  for (const [id, email, g] of [
    [U, 'a@x.com', 'g1'],
    [OTHER, 'b@x.com', 'g2'],
  ]) {
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id, updated_at)
       VALUES ('${id}', 'First', 'Last', 'First Last', '${email}', '${g}', 1)`,
    );
  }
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', authRoutes);
  const env = { DB: h.db, JWT_SECRET } as unknown as Env;
  return { ...h, app, env };
}

async function headers(userId = U) {
  const token = await signJwt(userId, JWT_SECRET, 3600);
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

type Ctx = ReturnType<typeof setup>;
async function patch(ctx: Ctx, body: unknown, hdrs?: Record<string, string>) {
  return ctx.app.request(
    '/api/user',
    {
      method: 'PATCH',
      headers: hdrs ?? (await headers()),
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    ctx.env,
  );
}

function row(ctx: Ctx, id: string) {
  return ctx.sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown>;
}

describe('PATCH /api/user', () => {
  it('requires authentication', async () => {
    const ctx = setup();
    const res = await patch(ctx, { name: 'Bob' }, { 'Content-Type': 'application/json' });
    expect(res.status).toBe(401);
    expect(row(ctx, U).name).toBe('First Last');
  });

  it('updates the name (trimmed) and returns the auth user DTO in the success envelope', async () => {
    const ctx = setup();
    const res = await patch(ctx, { name: '  Alice  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      message: 'OK',
      data: { id: U, email: 'a@x.com', first_name: 'First', last_name: 'Last', name: 'Alice' },
    });
    expect(row(ctx, U).name).toBe('Alice');
    expect(Number(row(ctx, U).updated_at)).toBeGreaterThan(1);
  });

  it('only changes the authenticated user, and only name/updated_at', async () => {
    const ctx = setup();
    const beforeSelf = row(ctx, U);
    const beforeOther = row(ctx, OTHER);
    // Extra/spoofed fields in the body are ignored.
    const res = await patch(ctx, { name: 'Alice', id: OTHER, email: 'evil@x.com', first_name: 'Z' });
    expect(res.status).toBe(200);
    expect(row(ctx, OTHER)).toEqual(beforeOther);
    const after = row(ctx, U);
    expect({ ...after, name: null, updated_at: null }).toEqual({
      ...beforeSelf,
      name: null,
      updated_at: null,
    });
    expect(after.name).toBe('Alice');
  });

  it('accepts exactly 60 CJK characters and rejects 61', async () => {
    const ctx = setup();
    const ok60 = '王'.repeat(60);
    expect((await patch(ctx, { name: ok60 })).status).toBe(200);
    expect(row(ctx, U).name).toBe(ok60);
    const res = await patch(ctx, { name: '王'.repeat(61) });
    expect(res.status).toBe(400);
    expect(row(ctx, U).name).toBe(ok60);
  });

  it.each([
    ['empty', { name: '' }],
    ['whitespace only', { name: '   ' }],
    ['missing', {}],
    ['number', { name: 123 }],
    ['null', { name: null }],
    ['array', { name: ['a'] }],
    ['object', { name: { a: 1 } }],
    ['non-object body', 'null'],
    ['invalid JSON', '{nope'],
  ])('rejects %s with 400 validation_error', async (_label, body) => {
    const ctx = setup();
    const res = await patch(ctx, body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { success: boolean; code: string };
    expect(json.success).toBe(false);
    expect(json.code).toBe('validation_error');
    expect(row(ctx, U).name).toBe('First Last');
  });

  it('rejects a soft-deleted account token with 401', async () => {
    const ctx = setup();
    ctx.sqlite.exec(`UPDATE users SET deleted_at = 5 WHERE id = '${U}'`);
    const res = await patch(ctx, { name: 'Ghost' });
    expect(res.status).toBe(401);
    expect(row(ctx, U).name).toBe('First Last');
  });
});
