import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeChat, type LlmToolDefinition } from './llm-chat';
import type { Env } from '../env';
import { sseBody, streamResponse, type Ev } from '../test-utils/anthropic-sse';

const env = {
  CF_ACCOUNT_ID: 'acc',
  CF_AIG_TOKEN: 'tok',
  OPENAI_API_KEY: 'oa-key',
  ANTHROPIC_API_KEY: 'ant-key',
  LLM_MODEL: 'gpt-4.1-mini',
} as Env;

const start: Ev = ['message_start', { message: { usage: { input_tokens: 12, output_tokens: 1 } } }];
const textBlock = (index: number, parts: string[]): Ev[] => [
  ['content_block_start', { index, content_block: { type: 'text', text: '' } }],
  ['ping', {}],
  ...parts.map((text): Ev => ['content_block_delta', { index, delta: { type: 'text_delta', text } }]),
  ['content_block_stop', { index }],
];
const end = (stop = 'end_turn'): Ev[] => [
  ['message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 9 } }],
  ['message_stop', {}],
];

const gwOk = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

function stub(...responses: Array<Response | Error>) {
  const fn = vi.fn();
  for (const r of responses) r instanceof Error ? fn.mockRejectedValueOnce(r) : fn.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fn);
  return fn;
}
const bodyOf = (fn: ReturnType<typeof vi.fn>, i: number) => JSON.parse(fn.mock.calls[i][1].body as string);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tools: LlmToolDefinition[] = [
  { type: 'function', function: { name: 'planMeals', description: 'd', parameters: { type: 'object', properties: {} } } },
];

describe('Anthropic streaming', () => {
  it('forwards text deltas in order and returns the same result shape', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(streamResponse(sseBody([start, ...textBlock(0, ['Hel', 'lo ', 'wor', 'ld']), ...end()])));
    const deltas: string[] = [];
    const r = await completeChat({
      env,
      messages: [{ role: 'user', content: 'hi' }],
      onTextDelta: (t) => deltas.push(t),
    });
    expect(deltas).toEqual(['Hel', 'lo ', 'wor', 'ld']);
    expect(r.content).toBe('Hello world');
    expect(r.provider).toBe('anthropic');
    expect(r.toolCalls).toEqual([]);
    expect(r.rawAssistantMessage).toEqual({ role: 'assistant', content: 'Hello world' });
    expect(bodyOf(fn, 0).stream).toBe(true);
  });

  it('does not stream when no onTextDelta is given', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(new Response(JSON.stringify({ content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' })));
    await completeChat({ env, messages: [{ role: 'user', content: 'hi' }] });
    expect(bodyOf(fn, 0).stream).toBeUndefined();
  });

  it('accumulates tool_use input from input_json_delta (text before the tool is still forwarded)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stub(
      streamResponse(
        sseBody([
          start,
          ...textBlock(0, ['Let me plan.']),
          ['content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'planMeals', input: {} } }],
          ['content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '' } }],
          ['content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"days":' } }],
          ['content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '3,"note":"a\\"b"}' } }],
          ['content_block_stop', { index: 1 }],
          ...end('tool_use'),
        ]),
      ),
    );
    const deltas: string[] = [];
    const r = await completeChat({
      env,
      messages: [{ role: 'user', content: 'plan' }],
      tools,
      onTextDelta: (t) => deltas.push(t),
    });
    expect(deltas).toEqual(['Let me plan.']);
    expect(r.toolCalls).toEqual([{ id: 'tu_1', name: 'planMeals', arguments: { days: 3, note: 'a"b' } }]);
    expect(r.rawAssistantMessage.tool_calls?.[0]).toEqual({
      id: 'tu_1',
      type: 'function',
      function: { name: 'planMeals', arguments: '{"days":3,"note":"a\\"b"}' },
    });
  });

  it('a tool with no input yields empty arguments', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stub(
      streamResponse(
        sseBody([
          start,
          ['content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_0', name: 'listPantry', input: {} } }],
          ['content_block_stop', { index: 0 }],
          ...end('tool_use'),
        ]),
      ),
    );
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }], tools, onTextDelta: () => {} });
    expect(r.toolCalls).toEqual([{ id: 'tu_0', name: 'listPantry', arguments: {} }]);
  });

  it('stream error before the first delta is retried once on Anthropic', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fn = stub(
      streamResponse(sseBody([start, ['error', { error: { type: 'overloaded_error' } }]])),
      streamResponse(sseBody([start, ...textBlock(0, ['ok']), ...end()])),
    );
    const deltas: string[] = [];
    const onTextReset = vi.fn();
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }], onTextDelta: (t) => deltas.push(t), onTextReset });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(r.provider).toBe('anthropic');
    expect(deltas).toEqual(['ok']);
    expect(onTextReset).not.toHaveBeenCalled();
  });

  it('falls back to the gateway when streaming fails before any delta (no reset, one final delta)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fn = stub(new Response('', { status: 529 }), new Response('', { status: 529 }), gwOk('from openai'));
    const deltas: string[] = [];
    const onTextReset = vi.fn();
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }], onTextDelta: (t) => deltas.push(t), onTextReset });
    expect(fn).toHaveBeenCalledTimes(3);
    expect(String(fn.mock.calls[2][0])).toContain('openai');
    expect(r.provider).toBe('openai');
    expect(deltas).toEqual(['from openai']);
    expect(onTextReset).not.toHaveBeenCalled();
  });

  it('mid-stream failure after text: resets the partial text, then falls back (no Anthropic retry)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Stream is cut off after some text: no message_stop.
    const fn = stub(streamResponse(sseBody([start, ...textBlock(0, ['partial ', 'text'])]).replace(/event: content_block_stop[\s\S]*$/, '')), gwOk('clean answer'));
    const order: string[] = [];
    const r = await completeChat({
      env,
      messages: [{ role: 'user', content: 'x' }],
      onTextDelta: (t) => order.push(`d:${t}`),
      onTextReset: () => order.push('reset'),
    });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(r.provider).toBe('openai');
    expect(r.content).toBe('clean answer');
    expect(order).toEqual(['d:partial ', 'd:text', 'reset', 'd:clean answer']);
  });

  it('truncated tool call (max_tokens) is not returned as a result', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = () =>
      streamResponse(
        sseBody([
          start,
          ['content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'x', name: 'planMeals', input: {} } }],
          ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"days":' } }],
          ['content_block_stop', { index: 0 }],
          ...end('max_tokens'),
        ]),
      );
    stub(bad(), bad(), gwOk('fallback'));
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }], tools, onTextDelta: () => {} });
    expect(r.provider).toBe('openai');
  });
});
