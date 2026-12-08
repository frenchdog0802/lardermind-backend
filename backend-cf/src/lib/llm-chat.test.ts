import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeChat, resolveChatProvider, resolveGatewayProvider, type LlmMessage } from './llm-chat';
import type { Env } from '../env';

const env = {
  CF_ACCOUNT_ID: 'acc',
  CF_AIG_TOKEN: 'tok',
  DEEPSEEK_API_KEY: 'sk',
  LLM_MODEL: 'deepseek-flash',
  LLM_PLANNER_MODEL: 'deepseek-v4-pro',
} as Env;

function ok(message: Record<string, unknown>) {
  return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
}

afterEach(() => vi.unstubAllGlobals());

function stubFetch(...responses: Response[]) {
  const fn = vi.fn();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fn);
  return fn;
}
const bodyOf = (fn: ReturnType<typeof vi.fn>, i: number) =>
  JSON.parse(fn.mock.calls[i][1].body as string);

describe('completeChat profiles', () => {
  it('chat: deepseek-flash with thinking disabled and no reasoning_effort', async () => {
    const fn = stubFetch(ok({ content: 'hi' }));
    const r = await completeChat({ env, messages: [{ role: 'user', content: 'x' }] });
    const body = bodyOf(fn, 0);
    expect(body.model).toBe('deepseek-flash');
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.reasoning_effort).toBeUndefined();
    expect(r.content).toBe('hi');
  });

  it('planner: deepseek-v4-pro with thinking enabled; reasoning_content kept off content', async () => {
    const fn = stubFetch(
      ok({
        content: '',
        reasoning_content: 'secret thoughts',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'planMeals', arguments: '{"meals":[]}' } },
        ],
      }),
    );
    const r = await completeChat({
      env,
      profile: 'planner',
      messages: [{ role: 'user', content: 'plan my week' }],
    });
    const body = bodyOf(fn, 0);
    expect(body.model).toBe('deepseek-v4-pro');
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('high');
    expect(r.content).toBe('');
    expect(r.toolCalls[0]!.name).toBe('planMeals');
    // Kept for the next API request (tool calls), but not part of user-visible content.
    expect(r.rawAssistantMessage.reasoning_content).toBe('secret thoughts');
    expect(r.rawAssistantMessage.content).toBeNull();
  });

  it('planner passes reasoning_content back in follow-up requests', async () => {
    const fn = stubFetch(ok({ content: 'done' }));
    const messages: LlmMessage[] = [
      { role: 'user', content: 'plan' },
      { role: 'assistant', content: null, reasoning_content: 'why', tool_calls: [] },
    ];
    await completeChat({ env, profile: 'planner', messages });
    expect(bodyOf(fn, 0).messages[1].reasoning_content).toBe('why');
  });

  it('planner failure falls back to chat model without reasoning_content', async () => {
    const fn = stubFetch(new Response('bad', { status: 400 }), ok({ content: 'fallback' }));
    const r = await completeChat({
      env,
      profile: 'planner',
      messages: [{ role: 'assistant', content: 'a', reasoning_content: 'why' }],
    });
    expect(r.content).toBe('fallback');
    expect(bodyOf(fn, 1).model).toBe('deepseek-flash');
    expect(bodyOf(fn, 1).thinking).toEqual({ type: 'disabled' });
    expect(bodyOf(fn, 1).messages[0].reasoning_content).toBeUndefined();
  });

  it('planner network error falls back; chat failure throws', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error('net'))
      .mockResolvedValueOnce(ok({ content: 'ok' }));
    vi.stubGlobal('fetch', fn);
    expect((await completeChat({ env, profile: 'planner', messages: [] })).content).toBe('ok');
    stubFetch(new Response('x', { status: 500 }));
    await expect(completeChat({ env, messages: [] })).rejects.toThrow(/500/);
  });
});

describe('openai provider', () => {
  const oenv = {
    ...env,
    LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: 'ok-key',
    LLM_MODEL: 'gpt-4.1-mini',
    LLM_PLANNER_MODEL: 'gpt-4.1-mini',
  } as Env;

  it('selects provider with default deepseek and missing-key fallback', () => {
    expect(resolveChatProvider(env).provider).toBe('anthropic');
    expect(resolveChatProvider({ ...env, LLM_PROVIDER: 'deepseek' } as Env).provider).toBe('deepseek');
    expect(resolveChatProvider(oenv)).toEqual({ provider: 'openai', apiKey: 'ok-key' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveChatProvider({ ...oenv, OPENAI_API_KEY: '' } as Env).provider).toBe('deepseek');
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('sk');
    warn.mockRestore();
    expect(resolveChatProvider({ ...oenv, OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '' } as Env).apiKey).toBe('');
  });

  it('sends standard params to the openai gateway route without thinking fields', async () => {
    const fn = stubFetch(ok({ content: 'hi' }));
    const tools = [{ type: 'function' as const, function: { name: 't', description: 'd', parameters: {} } }];
    await completeChat({
      env: oenv,
      profile: 'planner',
      tools,
      messages: [{ role: 'assistant', content: 'a', reasoning_content: 'why' }],
    });
    expect(fn.mock.calls[0][0]).toContain('/openai/chat/completions');
    expect(fn.mock.calls[0][1].headers.Authorization).toBe('Bearer ok-key');
    const body = bodyOf(fn, 0);
    expect(body.model).toBe('gpt-4.1-mini');
    expect(body.thinking).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.messages[0].reasoning_content).toBeUndefined();
    expect(body.tool_choice).toBe('auto');
  });

  it('throws not configured without any key', async () => {
    await expect(
      completeChat({ env: { ...oenv, OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '' } as Env, messages: [] }),
    ).rejects.toThrow(/not configured/);
  });

  it('retries a truncated body once on openai and requests max_tokens', async () => {
    const fn = stubFetch(new Response('{"choices":[{"mess', { status: 200 }), ok({ content: 'recovered' }));
    const r = await completeChat({ env: oenv, messages: [{ role: 'user', content: 'x' }] });
    expect(r.content).toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn.mock.calls[1][0]).toContain('/openai/chat/completions');
    expect(bodyOf(fn, 1).max_tokens).toBe(8192);
  });
});

describe('completeChat malformed provider output', () => {
  const msgs: LlmMessage[] = [{ role: 'user', content: 'x' }];

  it('retries once when the provider body is truncated JSON', async () => {
    const fn = stubFetch(
      new Response('{"choices":\n[{"message":{"content":"unterminat', { status: 200 }),
      ok({ content: 'recovered' }),
    );
    const r = await completeChat({ env, messages: msgs });
    expect(r.content).toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries when a tool call was cut off by the token limit', async () => {
    const truncated = new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'length',
            message: {
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'planMeals', arguments: '{"meals":[{"meal_na' } },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
    const fn = stubFetch(truncated, ok({ content: 'ok' }));
    const r = await completeChat({ env, messages: msgs });
    expect(r.content).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('throws a friendly (non-parser) error when the retry is also malformed', async () => {
    stubFetch(new Response('{"a', { status: 200 }), new Response('{"a', { status: 200 }));
    await expect(completeChat({ env, messages: msgs })).rejects.toThrow(
      /trouble generating that reply/,
    );
  });

  it('requests an explicit max_tokens budget for chat', async () => {
    const fn = stubFetch(ok({ content: 'hi' }));
    await completeChat({ env, messages: msgs });
    expect(bodyOf(fn, 0).max_tokens).toBe(8192);
  });
});

describe('anthropic-primary gateway fallback selection', () => {
  const base = { ...env, OPENAI_API_KEY: 'o-key', DEEPSEEK_API_KEY: 'd-key' } as Env;

  it('defaults to openai when OPENAI_API_KEY exists, else deepseek', () => {
    expect(resolveGatewayProvider(base)).toEqual({ provider: 'openai', apiKey: 'o-key' });
    expect(resolveGatewayProvider({ ...base, OPENAI_API_KEY: '' } as Env)).toEqual({
      provider: 'deepseek',
      apiKey: 'd-key',
    });
  });

  it('honours LLM_FALLBACK_PROVIDER (case/space-insensitive) and ignores unknown values', () => {
    expect(resolveGatewayProvider({ ...base, LLM_FALLBACK_PROVIDER: ' DeepSeek ' } as Env).provider).toBe('deepseek');
    expect(resolveGatewayProvider({ ...base, LLM_FALLBACK_PROVIDER: 'openai' } as Env).provider).toBe('openai');
    expect(resolveGatewayProvider({ ...base, LLM_FALLBACK_PROVIDER: 'bogus' } as Env).provider).toBe('openai');
  });

  it('explicit LLM_PROVIDER ignores LLM_FALLBACK_PROVIDER', () => {
    const e = { ...base, LLM_FALLBACK_PROVIDER: 'openai' } as Env;
    expect(resolveGatewayProvider({ ...e, LLM_PROVIDER: 'deepseek' } as Env).provider).toBe('deepseek');
    expect(resolveGatewayProvider({ ...e, LLM_PROVIDER: 'openai', LLM_FALLBACK_PROVIDER: 'deepseek' } as Env).provider).toBe('openai');
  });

  it('openai fallback without OPENAI_API_KEY degrades to deepseek', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      resolveGatewayProvider({ ...base, OPENAI_API_KEY: '', LLM_FALLBACK_PROVIDER: 'openai' } as Env).provider,
    ).toBe('deepseek');
    warn.mockRestore();
  });
});
