import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeChat, type LlmMessage, type LlmToolDefinition } from './llm-chat';
import type { Env } from '../env';
import { sseBody, streamResponse, type Ev } from '../test-utils/anthropic-sse';

const env = {
  CF_ACCOUNT_ID: 'acc',
  CF_AIG_TOKEN: 'tok',
  OPENAI_API_KEY: 'oa-key',
  ANTHROPIC_API_KEY: 'ant-key',
} as Env;

const bodyOf = (fn: ReturnType<typeof vi.fn>, i: number) => JSON.parse(fn.mock.calls[i][1].body as string);
const jsonOk = (content: unknown[], stop = 'end_turn') =>
  new Response(JSON.stringify({ content, stop_reason: stop }), { status: 200 });
function stub(...responses: Response[]) {
  const fn = vi.fn();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fn);
  return fn;
}
const tools: LlmToolDefinition[] = [
  { type: 'function', function: { name: 'createRecipe', description: 'd', parameters: { type: 'object', properties: {} } } },
];
const msgs: LlmMessage[] = [{ role: 'user', content: 'hi' }];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ANTHROPIC_THINKING / ANTHROPIC_EFFORT request fields', () => {
  it.each([
    [{}, { type: 'between_tools' }],
    [{ ANTHROPIC_THINKING: 'adaptive' }, { type: 'adaptive' }],
    [{ ANTHROPIC_THINKING: 'between_tools' }, { type: 'between_tools' }],
    [{ ANTHROPIC_THINKING: 'bogus' }, { type: 'between_tools' }],
    [{ ANTHROPIC_THINKING: 'none' }, undefined],
    [{ ANTHROPIC_THINKING: 'omit' }, undefined],
  ])('non-stream %j -> thinking %j', async (extra, expected) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(jsonOk([{ type: 'text', text: 'x' }]));
    await completeChat({ env: { ...env, ...extra } as Env, messages: msgs });
    const body = bodyOf(fn, 0);
    expect(body.thinking).toEqual(expected);
    expect(body.output_config).toBeUndefined();
  });

  it('stream sends the same thinking field and effort when set', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ok = () =>
      streamResponse(
        sseBody([
          ['message_start', { message: { usage: {} } }],
          ['content_block_start', { index: 0, content_block: { type: 'text', text: 'a' } }],
          ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: {} }],
          ['message_stop', {}],
        ]),
      );
    const fn = stub(ok(), ok(), ok());
    await completeChat({ env, messages: msgs, onTextDelta: () => {} });
    await completeChat({ env: { ...env, ANTHROPIC_THINKING: 'none' } as Env, messages: msgs, onTextDelta: () => {} });
    await completeChat({
      env: { ...env, ANTHROPIC_THINKING: 'adaptive', ANTHROPIC_EFFORT: 'LOW' } as Env,
      messages: msgs,
      onTextDelta: () => {},
    });
    expect(bodyOf(fn, 0).thinking).toEqual({ type: 'between_tools' });
    expect(bodyOf(fn, 0).output_config).toBeUndefined();
    expect('thinking' in bodyOf(fn, 1)).toBe(false);
    expect(bodyOf(fn, 2).thinking).toEqual({ type: 'adaptive' });
    expect(bodyOf(fn, 2).output_config).toEqual({ effort: 'low' });
  });

  it('ignores an invalid effort', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(jsonOk([{ type: 'text', text: 'x' }]));
    await completeChat({ env: { ...env, ANTHROPIC_EFFORT: 'max' } as Env, messages: msgs });
    expect(bodyOf(fn, 0).output_config).toBeUndefined();
  });
});

describe('thinking blocks', () => {
  const think = { type: 'thinking', thinking: 'plan it', signature: 'sig-1' };
  const redacted = { type: 'redacted_thinking', data: 'opaque' };

  it('non-stream: parsed, kept off content, replayed first in the next request', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(
      jsonOk(
        [think, redacted, { type: 'text', text: 'Working.' }, { type: 'tool_use', id: 'tu_1', name: 'createRecipe', input: { a: 1 } }],
        'tool_use',
      ),
      jsonOk([{ type: 'text', text: 'done' }]),
    );
    const first = await completeChat({ env, messages: msgs, tools });
    expect(first.content).toBe('Working.');
    expect(first.rawAssistantMessage.anthropic_thinking).toEqual([think, redacted]);

    await completeChat({
      env,
      tools,
      messages: [
        ...msgs,
        first.rawAssistantMessage,
        { role: 'tool', tool_call_id: 'tu_1', name: 'createRecipe', content: '{}' },
      ],
    });
    const assistant = bodyOf(fn, 1).messages[1];
    expect(assistant.role).toBe('assistant');
    expect(assistant.content.map((b: { type: string }) => b.type)).toEqual([
      'thinking',
      'redacted_thinking',
      'text',
      'tool_use',
    ]);
    expect(assistant.content[0]).toEqual(think);
    expect(assistant.content[1]).toEqual(redacted);
  });

  it('stream: assembled from thinking_delta + signature_delta, never emitted as tokens, replayed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const events: Ev[] = [
      ['message_start', { message: { usage: {} } }],
      ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'plan ' } }],
      ['content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'it' } }],
      ['content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } }],
      ['content_block_stop', { index: 0 }],
      ['content_block_start', { index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } }],
      ['content_block_stop', { index: 1 }],
      ['content_block_start', { index: 2, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 2, delta: { type: 'text_delta', text: 'Hi' } }],
      ['content_block_stop', { index: 2 }],
      ['content_block_start', { index: 3, content_block: { type: 'tool_use', id: 'tu_1', name: 'createRecipe', input: {} } }],
      ['content_block_delta', { index: 3, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }],
      ['content_block_stop', { index: 3 }],
      ['message_delta', { delta: { stop_reason: 'tool_use' }, usage: {} }],
      ['message_stop', {}],
    ];
    const fn = stub(
      streamResponse(sseBody(events)),
      jsonOk([{ type: 'text', text: 'done' }]),
    );
    const deltas: string[] = [];
    const first = await completeChat({ env, messages: msgs, tools, onTextDelta: (t) => deltas.push(t) });
    expect(deltas).toEqual(['Hi']);
    expect(first.content).toBe('Hi');
    expect(first.rawAssistantMessage.anthropic_thinking).toEqual([think, redacted]);

    await completeChat({
      env,
      tools,
      messages: [
        ...msgs,
        first.rawAssistantMessage,
        { role: 'tool', tool_call_id: 'tu_1', name: 'createRecipe', content: '{}' },
      ],
    });
    const assistant = bodyOf(fn, 1).messages[1];
    expect(assistant.content.slice(0, 2)).toEqual([think, redacted]);
    expect(assistant.content[2]).toEqual({ type: 'text', text: 'Hi' });
  });

  it('gateway fallback strips anthropic_thinking from messages', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fn);
    await completeChat({
      env: { ...env, ANTHROPIC_API_KEY: '' } as Env,
      messages: [...msgs, { role: 'assistant', content: 'a', anthropic_thinking: [think] }],
    });
    expect(JSON.stringify(bodyOf(fn, 0))).not.toContain('anthropic_thinking');
    expect(JSON.stringify(bodyOf(fn, 0))).not.toContain('sig-1');
  });
});

describe('onToolStart', () => {
  it('fires on tool_use content_block_start, before the tool input is complete', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const order: string[] = [];
    // Emit the stream in two chunks so we can observe the callback before the end.
    const enc = new TextEncoder();
    const head = sseBody([
      ['message_start', { message: { usage: {} } }],
      ['content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: 'planMeals', input: {} } }],
    ]);
    const tail = sseBody([
      ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"x":1}' } }],
      ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'tool_use' }, usage: {} }],
      ['message_stop', {}],
    ]);
    // The tail only becomes available once onToolStart has fired.
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const rs = new ReadableStream<Uint8Array>({
      start(c) {
        ctl = c;
        c.enqueue(enc.encode(head));
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(rs, { status: 200 })));
    const r = await completeChat({
      env,
      messages: msgs,
      tools,
      onTextDelta: () => {},
      onToolStart: (name) => {
        order.push(`start:${name}`);
        order.push('tail-sent');
        ctl.enqueue(enc.encode(tail));
        ctl.close();
      },
    });
    expect(order).toEqual(['start:planMeals', 'tail-sent']);
    expect(r.toolCalls).toEqual([{ id: 'tu_1', name: 'planMeals', arguments: { x: 1 } }]);
  });
});
