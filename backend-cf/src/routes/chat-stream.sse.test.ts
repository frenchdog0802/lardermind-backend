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
  });

  it('tool round: pre-tool text is reset, status is sent, final text streams, done holds only the final reply', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post } = setup();
    const { bodies } = mockAnthropic([
      streamed(text(0, ['Let me check ', 'your pantry.']), tool(1, 'tu_1', 'listPantry', '{}'), end('tool_use')),
      streamed(text(0, ['Your pantry ', 'is empty.']), end('end_turn')),
    ]);

    const res = await post('/api/chat/stream', { message: 'what is in my pantry?' }, 'text/event-stream');
    const events = await readEvents(res);
    const names = events.map((e) => e.event);

    // Order: tokens(pre-tool) -> status(tool, sent early at tool_use start) -> reset -> tokens(final) -> done.
    const firstReset = names.indexOf('reset');
    expect(firstReset).toBeGreaterThan(names.indexOf('token'));
    const toolStatus = events.find((e) => e.event === 'status' && JSON.parse(e.data).tool === 'listPantry');
    expect(toolStatus).toBeDefined();
    expect(JSON.parse(toolStatus!.data)).toEqual({ tool: 'listPantry', message: 'Checking your pantry…' });
    expect(events.indexOf(toolStatus!)).toBeLessThan(firstReset);
    expect(events.filter((e) => e.event === 'status' && JSON.parse(e.data).tool === 'listPantry')).toHaveLength(1);

    const afterReset = events.slice(firstReset).filter((e) => e.event === 'token').map((e) => JSON.parse(e.data));
    expect(afterReset).toEqual(['Your pantry ', 'is empty.']);

    // A legacy client that ignores reset/status and just appends tokens still ends on the
    // right text because it replaces the buffer with done.message.
    const done = JSON.parse(events.find((e) => e.event === 'done')!.data) as { message: string; type: string };
    expect(done.message).toBe('Your pantry is empty.');
    expect(names.indexOf('done')).toBeGreaterThan(names.lastIndexOf('token'));

    // The tool_result round trip reached the second model call.
    const second = bodies.filter((b) => b.stream)[1]!;
    const msgs = second.messages as Array<{ role: string; content: Array<{ type: string; tool_use_id?: string }> }>;
    expect(msgs.at(-1)!.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1' });
  });

  it('mutating tool: reset + status, then interrupt (no done), tokens before it are discarded', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { post } = setup();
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
    expect(names.indexOf('reset')).toBeGreaterThan(names.indexOf('token'));
    expect(names.indexOf('reset')).toBeLessThan(names.indexOf('interrupt'));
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
