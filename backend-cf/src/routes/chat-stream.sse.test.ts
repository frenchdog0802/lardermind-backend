import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { chatRoutes } from './chat';
import { signJwt } from '../lib/jwt';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { sseBody, streamResponse, type Ev } from '../test-utils/anthropic-sse';
import type { Env } from '../env';

const SECRET = 'k'.repeat(40);
const USER = 'user-1';

const start: Ev = ['message_start', { message: { usage: { input_tokens: 5, output_tokens: 1 } } }];
const text = (index: number, parts: string[]): Ev[] => [
  ['content_block_start', { index, content_block: { type: 'text', text: '' } }],
  ...parts.map((t): Ev => ['content_block_delta', { index, delta: { type: 'text_delta', text: t } }]),
  ['content_block_stop', { index }],
];
const tool = (index: number, id: string, name: string, json: string): Ev[] => [
  ['content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } }],
  ['content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 3) } }],
  ['content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(3) } }],
  ['content_block_stop', { index }],
];
const end = (stop: string): Ev[] => [
  ['message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 3 } }],
  ['message_stop', {}],
];
const streamed = (...evs: Ev[][]) => streamResponse(sseBody([start, ...evs.flat()]), 17);

/** Anthropic mock: streaming requests consume `streams` in order; others (auto-title) get a title. */
function mockAnthropic(streams: Response[]) {
  const queue = [...streams];
  const bodies: Array<Record<string, unknown>> = [];
  const fn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.stream) {
      const next = queue.shift();
      if (!next) throw new Error('unexpected extra streaming call');
      return next;
    }
    return new Response(
      JSON.stringify({ content: [{ type: 'text', text: 'Chat title' }], stop_reason: 'end_turn' }),
      { status: 200 },
    );
  });
  vi.stubGlobal('fetch', fn);
  return { fn, bodies };
}

function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email) VALUES ('${USER}', 'A', 'B', 'A B', 'a@x.com')`,
  );
  const app = new Hono<{ Bindings: Env }>();
  app.route('/', chatRoutes);
  const env = { DB: h.db, JWT_SECRET: SECRET, ANTHROPIC_API_KEY: 'ant-key' } as unknown as Env;
  const post = async (path: string, body: unknown, accept?: string) =>
    app.request(
      path,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await signJwt(USER, SECRET, 3600)}`,
          'Content-Type': 'application/json',
          ...(accept ? { Accept: accept } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    );
  return { ...h, post };
}

type SseEvent = { event: string; data: string };
async function readEvents(res: Response): Promise<SseEvent[]> {
  const raw = await res.text();
  return raw
    .split('\n\n')
    .filter((b) => b.trim())
    .map((block) => {
      const lines = block.split('\n');
      return {
        event: lines.find((l) => l.startsWith('event:'))!.slice(6).trim(),
        data: lines
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n'),
      };
    });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('POST /api/chat/stream (real token streaming)', () => {
  it('emits live token events before done; done payload is unchanged and authoritative', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post } = setup();
    mockAnthropic([streamed(text(0, ['Hello ', 'there, ', 'chef!']), end('end_turn'))]);

    const res = await post('/api/chat/stream', { message: 'hi' }, 'text/event-stream');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    const events = await readEvents(res);
    const names = events.map((e) => e.event);

    expect(names[0]).toBe('session');
    const tokens = events.filter((e) => e.event === 'token').map((e) => JSON.parse(e.data) as string);
    expect(tokens).toEqual(['Hello ', 'there, ', 'chef!']);
    const doneIdx = names.indexOf('done');
    expect(doneIdx).toBeGreaterThan(names.lastIndexOf('token'));
    expect(names).not.toContain('reset');
    expect(names).not.toContain('error');
    expect(names.filter((n) => n === 'done')).toHaveLength(1);

    const done = JSON.parse(events[doneIdx]!.data) as Record<string, unknown>;
    expect(Object.keys(done).sort()).toEqual(['data', 'message', 'type']);
    expect(done).toEqual({ type: 'text', message: 'Hello there, chef!', data: {} });
    expect(tokens.join('')).toBe(done.message as string);
  });

  it('tool round: pre-tool text is kept (no reset), separator streamed, done + history start with it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post, sqlite } = setup();
    const { bodies } = mockAnthropic([
      streamed(text(0, ['Sure, one ', 'moment.']), tool(1, 'tu_1', 'listPantry', '{}'), end('tool_use')),
      streamed(text(0, ['Your pantry ', 'is empty.']), end('end_turn')),
    ]);

    const res = await post('/api/chat/stream', { message: 'what is in my pantry?' }, 'text/event-stream');
    const events = await readEvents(res);
    const names = events.map((e) => e.event);

    expect(names).not.toContain('reset');
    const toolStatus = events.find((e) => e.event === 'status' && JSON.parse(e.data).tool === 'listPantry');
    expect(JSON.parse(toolStatus!.data)).toEqual({ tool: 'listPantry', message: 'Checking your pantry…' });
    expect(events.filter((e) => e.event === 'status' && JSON.parse(e.data).tool === 'listPantry')).toHaveLength(1);

    const tokens = events.filter((e) => e.event === 'token').map((e) => JSON.parse(e.data) as string);
    expect(tokens).toEqual(['Sure, one ', 'moment.', '\n\n', 'Your pantry ', 'is empty.']);

    const done = JSON.parse(events.find((e) => e.event === 'done')!.data) as { message: string; type: string };
    expect(done.message).toBe('Sure, one moment.\n\nYour pantry is empty.');
    expect(done.message).toBe(tokens.join(''));
    expect(names.indexOf('done')).toBeGreaterThan(names.lastIndexOf('token'));

    const rows = sqlite
      .prepare(`SELECT content FROM ai_messages WHERE role = 'assistant'`)
      .all() as Array<{ content: string }>;
    expect(rows.map((r) => r.content)).toEqual([done.message]);

    const second = bodies.filter((b) => b.stream)[1]!;
    const msgs = second.messages as Array<{ role: string; content: Array<{ type: string; tool_use_id?: string }> }>;
    expect(msgs.at(-1)!.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1' });
  });

  it('replays the captured plan sequence: pre-tool text + 3 tools + long final, no reset, nothing lost', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post, sqlite } = setup();
    const pre = "Great, a weekly plan coming up: gathering your preferences, pantry, and saved recipes...";
    const final = 'Here is your plan. '.repeat(60).trim();
    mockAnthropic([
      streamed(
        text(0, [pre.slice(0, 20), pre.slice(20, 40), pre.slice(40)]),
        tool(1, 'tu_a', 'getPreferences', '{}'),
        tool(2, 'tu_b', 'listPantry', '{}'),
        tool(3, 'tu_c', 'listMyRecipes', '{}'),
        end('tool_use'),
      ),
      streamed(text(0, final.match(/.{1,30}/g)!), end('end_turn')),
    ]);
    const res = await post('/api/chat/stream', { message: 'make me a meal plan for the week' }, 'text/event-stream');
    const events = await readEvents(res);
    const names = events.map((e) => e.event);
    expect(names).not.toContain('reset');
    const tokens = events.filter((e) => e.event === 'token').map((e) => JSON.parse(e.data) as string);
    expect(tokens.filter((t) => t === '\n\n')).toHaveLength(1);
    const done = JSON.parse(events.find((e) => e.event === 'done')!.data) as { message: string };
    expect(done.message.startsWith(pre)).toBe(true);
    expect(done.message).toBe(`${pre}\n\n${final}`);
    const row = sqlite.prepare(`SELECT content FROM ai_messages WHERE role = 'assistant'`).get() as { content: string };
    expect(row.content).toBe(done.message);
  });

  it('leading meta-reasoning about language is never streamed or persisted', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post, sqlite } = setup();
    mockAnthropic([
      streamed(
        text(0, ['The user is writing in Chinese, ', 'but the reply language is English. ', "I'll reply in English. ", 'Your pantry ', 'is empty.']),
        end('end_turn'),
      ),
    ]);
    const res = await post('/api/chat/stream', { message: '我的食材庫有什麼？', language: 'en' }, 'text/event-stream');
    const events = await readEvents(res);
    const tokens = events.filter((e) => e.event === 'token').map((e) => JSON.parse(e.data) as string);
    expect(tokens.join('')).toBe('Your pantry is empty.');
    const done = JSON.parse(events.find((e) => e.event === 'done')!.data) as { message: string };
    expect(done.message).toBe('Your pantry is empty.');
    const row = sqlite.prepare(`SELECT content FROM ai_messages WHERE role = 'assistant'`).get() as { content: string };
    expect(row.content).toBe('Your pantry is empty.');
  });

  it('mutating tool: status then interrupt (no reset, no done); interrupt message keeps the pre-tool text', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post, sqlite } = setup();
    mockAnthropic([
      streamed(
        text(0, ['Sure, adding eggs.']),
        tool(1, 'tu_9', 'addItemsToShoppingList', '{"items":[{"name":"eggs"}]}'),
        end('tool_use'),
      ),
    ]);
    const res = await post('/api/chat/stream', { message: 'add eggs to my shopping list' }, 'text/event-stream');
    const events = await readEvents(res);
    const names = events.map((e) => e.event);
    expect(names).toContain('interrupt');
    expect(names).not.toContain('done');
    expect(names).not.toContain('reset');
    expect(JSON.parse(events.find((e) => e.event === 'status' && e.data.includes('shopping'))!.data)).toEqual({
      tool: 'addItemsToShoppingList',
      message: 'Adding to shopping list…',
    });
    const interrupt = JSON.parse(events.find((e) => e.event === 'interrupt')!.data) as {
      type: string;
      message: string;
      data: { pendingTools: unknown[]; interruptId: string };
    };
    expect(interrupt.type).toBe('interrupt');
    expect(interrupt.data.pendingTools).toHaveLength(1);
    expect(interrupt.message.startsWith('Sure, adding eggs.')).toBe(true);
    const row = sqlite.prepare(`SELECT content FROM ai_messages WHERE role = 'assistant'`).get() as { content: string };
    expect(row.content).toBe(interrupt.message);
  });

  it('localizes status text to the reply language', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post } = setup();
    mockAnthropic([
      streamed(tool(0, 'tu_1', 'listPantry', '{}'), end('tool_use')),
      streamed(text(0, ['好的']), end('end_turn')),
    ]);
    const res = await post('/api/chat/stream', { message: 'hi', language: 'zh-TW' }, 'text/event-stream');
    const events = await readEvents(res);
    const st = events.filter((e) => e.event === 'status').map((e) => JSON.parse(e.data) as { tool?: string; message: string });
    expect(st.find((s) => s.tool === 'listPantry')!.message).toBe('正在查看你的食材庫…');
  });

  it('provider failure with no gateway configured ends in a clean error event (no done)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { post } = setup();
    // Anthropic fails twice before any delta; gateway is not configured -> clean error.
    mockAnthropic([new Response('', { status: 500 }), new Response('', { status: 500 })]);
    const res = await post('/api/chat/stream', { message: 'hi' }, 'text/event-stream');
    const events = await readEvents(res);
    expect(events.map((e) => e.event)).toContain('error');
    expect(events.map((e) => e.event)).not.toContain('done');
  });
});

describe('POST /api/chat/send (unchanged)', () => {
  it('stays non-streaming JSON and never sets stream:true on the model call', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post } = setup();
    const fn = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.stream).toBeUndefined();
      return new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'Hi from send' }], stop_reason: 'end_turn' }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fn);
    const res = await post('/api/chat/send', { message: 'hello' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const json = (await res.json()) as { success: boolean; data: { message: string; type: string } };
    expect(json.success).toBe(true);
    expect(json.data.message).toBe('Hi from send');
    expect(json.data.type).toBe('text');
  });
});
