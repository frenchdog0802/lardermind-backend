import { afterEach, describe, expect, it, vi } from 'vitest';
import { toAnthropicMessages, toAnthropicTools, ANTHROPIC_TIMEOUT_MS } from './anthropic-chat';
import { completeChat, type LlmMessage, type LlmToolDefinition } from './llm-chat';
import type { Env } from '../env';

const env = {
  CF_ACCOUNT_ID: 'acc',
  CF_AIG_TOKEN: 'tok',
  DEEPSEEK_API_KEY: 'ds-key',
  ANTHROPIC_API_KEY: 'ant-key',
  LLM_MODEL: 'deepseek-chat',
  LLM_PLANNER_MODEL: 'deepseek-v4-pro',
} as Env;

const aOk = (content: unknown[], stop = 'end_turn') =>
  new Response(
    JSON.stringify({ content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } }),
    { status: 200 },
  );
const dsOk = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const bodyOf = (fn: ReturnType<typeof vi.fn>, i: number) => JSON.parse(fn.mock.calls[i][1].body as string);
function stub(...responses: Array<Response | Error>) {
  const fn = vi.fn();
  for (const r of responses) r instanceof Error ? fn.mockRejectedValueOnce(r) : fn.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tc = (id: string, name: string, args: string) => ({
  id,
  type: 'function' as const,
  function: { name, arguments: args },
});

describe('toAnthropicMessages', () => {
  it('extracts system, converts tool calls/results, merges results, drops reasoning', () => {
    const msgs: LlmMessage[] = [
      { role: 'system', content: 'sys A' },
      { role: 'system', content: 'sys B' },
      { role: 'user', content: 'plan' },
      {
        role: 'assistant',
        content: 'ok',
        reasoning_content: 'secret',
        tool_calls: [tc('t1', 'listPantry', '{"a":1}'), tc('t2', 'getPreferences', '')],
      },
      { role: 'tool', tool_call_id: 't1', content: '[1]' },
      { role: 'tool', tool_call_id: 't2', content: '{}' },
    ];
    const r = toAnthropicMessages(msgs);
    expect(r.system).toBe('sys A\n\nsys B');
    expect(r.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'plan' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 't1', name: 'listPantry', input: { a: 1 } },
          { type: 'tool_use', id: 't2', name: 'getPreferences', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: '[1]' },
          { type: 'tool_result', tool_use_id: 't2', content: '{}' },
        ],
      },
    ]);
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  it('keeps alternation, puts tool_results before text, fills missing results, drops orphans', () => {
    const r = toAnthropicMessages([
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'assistant', content: null, tool_calls: [tc('t1', 'x', '{}'), tc('t2', 'y', '{}')] },
      { role: 'tool', tool_call_id: 't1', content: 'r1' },
      { role: 'tool', tool_call_id: 'ghost', content: 'orphan' },
      { role: 'user', content: 'follow up' },
    ]);
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(r.messages[0]!.content).toHaveLength(2);
    const last = r.messages[2]!.content;
    expect(last.map((b) => b.type)).toEqual(['tool_result', 'tool_result', 'text']);
    expect(JSON.stringify(last)).not.toContain('orphan');
    expect(last.find((b) => b.type === 'tool_result' && b.tool_use_id === 't2')).toMatchObject({
      is_error: true,
    });
  });

  it('appends a synthetic result message when the history ends on an unanswered tool_use', () => {
    const r = toAnthropicMessages([
      { role: 'user', content: 'a' },
      { role: 'assistant', tool_calls: [tc('t1', 'x', '{}')] },
    ]);
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });
});

describe('toAnthropicTools', () => {
  it('maps function tools to input_schema', () => {
    const tools: LlmToolDefinition[] = [
      { type: 'function', function: { name: 'n', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' } } } } },
      { type: 'function', function: { name: 'e', description: 'd2', parameters: {} } },
    ];
    expect(toAnthropicTools(tools)).toEqual([
      { name: 'n', description: 'd', input_schema: { type: 'object', properties: { a: { type: 'string' } } } },
      { name: 'e', description: 'd2', input_schema: { type: 'object', properties: {} } },
    ]);
  });
});

describe('completeChat with anthropic (default)', () => {
  it('defaults to anthropic, sends correct request, never sends LLM_MODEL', async () => {
    const fn = stub(aOk([{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }]));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await completeChat({
      env,
      messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }],
    });
    expect(r.content).toBe('hello world');
    expect(r.provider).toBe('anthropic');
    expect(r.model).toBe('claude-sonnet-5-5');
    expect(r.rawAssistantMessage).toEqual({ role: 'assistant', content: 'hello world' });
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toEqual({
      'x-api-key': 'ant-key',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    });
    const body = bodyOf(fn, 0);
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.model).not.toBe('deepseek-chat');
    expect(body.system).toBe('S');
    expect(body.max_tokens).toBe(8192);
    expect(body.temperature).toBeUndefined();
    expect(body.thinking).toEqual({ type: 'between_tools' });
  });

  it('honours ANTHROPIC_MODEL / planner model / maxTokens / toolChoice', async () => {
    const fn = stub(aOk([{ type: 'text', text: 'a' }]), aOk([{ type: 'text', text: 'b' }]));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const tools: LlmToolDefinition[] = [
      { type: 'function', function: { name: 't', description: 'd', parameters: { type: 'object', properties: {} } } },
    ];
    const e = { ...env, ANTHROPIC_MODEL: 'claude-haiku-5-5' } as Env;
    await completeChat({ env: e, messages: [{ role: 'user', content: 'x' }], maxTokens: 50, tools, toolChoice: 'required' });
    expect(bodyOf(fn, 0).model).toBe('claude-haiku-5-5');
    expect(bodyOf(fn, 0).max_tokens).toBe(50);
    expect(bodyOf(fn, 0).tool_choice).toEqual({ type: 'any' });
    await completeChat({
      env: { ...e, ANTHROPIC_PLANNER_MODEL: 'claude-opus-5-5' } as Env,
      profile: 'planner',
      messages: [{ role: 'user', content: 'x' }],
      tools,
    });
    expect(bodyOf(fn, 1).model).toBe('claude-opus-5-5');
    expect(bodyOf(fn, 1).tool_choice).toEqual({ type: 'auto' });
  });

  it('tool-use round trip sends the tool_result with the right tool_use_id', async () => {
    const fn = stub(
      aOk([{ type: 'text', text: 'checking' }, { type: 'tool_use', id: 'toolu_1', name: 'listPantry', input: { from: '2026-01-01' } }], 'tool_use'),
      aOk([{ type: 'text', text: 'You have eggs.' }]),
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const messages: LlmMessage[] = [{ role: 'user', content: 'what do I have?' }];
    const tools: LlmToolDefinition[] = [
      { type: 'function', function: { name: 'listPantry', description: 'd', parameters: { type: 'object', properties: {} } } },
    ];
    const first = await completeChat({ env, messages, tools });
    expect(first.toolCalls).toEqual([{ id: 'toolu_1', name: 'listPantry', arguments: { from: '2026-01-01' } }]);
    expect(first.rawAssistantMessage.tool_calls![0]).toEqual({
      id: 'toolu_1',
      type: 'function',
      function: { name: 'listPantry', arguments: '{"from":"2026-01-01"}' },
    });
    const history = [
      ...messages,
      first.rawAssistantMessage,
      { role: 'tool' as const, tool_call_id: 'toolu_1', content: '[{"name":"eggs"}]' },
    ];
    const second = await completeChat({ env, messages: history, tools });
    expect(second.content).toBe('You have eggs.');
    const sent = bodyOf(fn, 1).messages;
    expect(sent[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[{"name":"eggs"}]' }],
    });
    expect(sent[1].content[1]).toMatchObject({ type: 'tool_use', id: 'toolu_1' });
  });
});

describe('fallback to gateway', () => {
  it('falls back when ANTHROPIC_API_KEY is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(dsOk('from deepseek'));
    const r = await completeChat({ env: { ...env, ANTHROPIC_API_KEY: '' } as Env, messages: [{ role: 'user', content: 'x' }] });
    expect(r.content).toBe('from deepseek');
    expect(r.provider).toBe('deepseek');
    expect(fn.mock.calls[0][0]).toContain('/deepseek/chat/completions');
    expect(bodyOf(fn, 0).model).toBe('deepseek-chat');
    expect(warn).toHaveBeenCalled();
  });

  it('retries a 500 once, then falls back to deepseek without leaking secrets', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(new Response('x', { status: 500 }), new Response('x', { status: 529 }), dsOk('fallback'));
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'secret question' }] });
    expect(r.content).toBe('fallback');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(fn.mock.calls[0][0]).toContain('anthropic.com');
    expect(fn.mock.calls[1][0]).toContain('anthropic.com');
    expect(fn.mock.calls[2][0]).toContain('/deepseek/');
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('http_529');
    expect(logged).not.toContain('ant-key');
    expect(logged).not.toContain('secret question');
  });

  it('recovers on retry without falling back', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(new Response('x', { status: 429 }), aOk([{ type: 'text', text: 'ok' }]));
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }] });
    expect(r.provider).toBe('anthropic');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('falls back immediately on 400 and on a network error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(new Response('bad', { status: 400 }), dsOk('a'), new Error('boom'), dsOk('b'));
    expect((await completeChat({ env, messages: [{ role: 'user', content: 'x' }] })).content).toBe('a');
    expect((await completeChat({ env, messages: [{ role: 'user', content: 'x' }] })).content).toBe('b');
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('falls back on a truncated body and on max_tokens with a tool_use', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const cut = aOk([{ type: 'tool_use', id: 'x', name: 'planMeals', input: {} }], 'max_tokens');
    const fn = stub(new Response('{"content":[{"ty', { status: 200 }), new Response('{"c', { status: 200 }), dsOk('a'),
      cut, aOk([{ type: 'tool_use', id: 'x', name: 'planMeals', input: {} }], 'max_tokens'), dsOk('b'));
    expect((await completeChat({ env, messages: [{ role: 'user', content: 'x' }] })).content).toBe('a');
    expect((await completeChat({ env, messages: [{ role: 'user', content: 'x' }] })).content).toBe('b');
    expect(fn).toHaveBeenCalledTimes(6);
  });

  it('falls back after the 45s timeout', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = vi.fn((url: string, init: RequestInit) =>
      url.includes('anthropic.com')
        ? new Promise<Response>((_, reject) =>
            init.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
          )
        : Promise.resolve(dsOk('late fallback')),
    );
    vi.stubGlobal('fetch', fn);
    const p = completeChat({ env, messages: [{ role: 'user', content: 'x' }] });
    await vi.advanceTimersByTimeAsync(ANTHROPIC_TIMEOUT_MS + 1);
    expect((await p).content).toBe('late fallback');
  });

  it('throws as before when the fallback is not configured either', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      completeChat({ env: { ...env, ANTHROPIC_API_KEY: '', DEEPSEEK_API_KEY: '' } as Env, messages: [] }),
    ).rejects.toThrow(/not configured/);
  });

  it('explicit deepseek never calls anthropic', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fn = stub(dsOk('ds'));
    await completeChat({ env: { ...env, LLM_PROVIDER: 'deepseek' } as Env, messages: [{ role: 'user', content: 'x' }] });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0]).not.toContain('anthropic.com');
  });
});
