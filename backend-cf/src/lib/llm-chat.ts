import type { Env } from '../env';
import {
  aiGatewayChatCompletionsUrl,
  aiGatewayRequestHeaders,
  isAiGatewayAuthenticated,
  resolveAiGatewayConfig,
  resolveLlmModel,
  resolvePlannerModel,
} from './ai-gateway';
import { CHAT_REPLY_FAILED_MESSAGE } from './safe-error';

export type LlmMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  name?: string;
  /**
   * DeepSeek thinking-mode chain of thought. Never shown to users; only echoed back to
   * the API (required when thinking mode runs tool calls).
   */
  reasoning_content?: string;
};

/** `chat` = deepseek-flash non-thinking; `planner` = deepseek-v4-pro thinking. */
export type LlmProfile = 'chat' | 'planner';

export type LlmToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type LlmToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ParsedToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type ChatCompletionResult = {
  content: string;
  toolCalls: ParsedToolCall[];
  rawAssistantMessage: LlmMessage;
};

const DEFAULT_CHAT_MAX_TOKENS = 8192;

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function parseToolCallsFromMessage(
  message: Record<string, unknown> | undefined,
): ParsedToolCall[] {
  if (!message) return [];
  const toolCalls = message.tool_calls;
  if (!Array.isArray(toolCalls)) return [];
  const out: ParsedToolCall[] = [];
  for (const tc of toolCalls) {
    if (!tc || typeof tc !== 'object') continue;
    const obj = tc as {
      id?: string;
      function?: { name?: string; arguments?: string };
    };
    const name = obj.function?.name?.trim();
    if (!name) continue;
    out.push({
      id: obj.id?.trim() || crypto.randomUUID(),
      name,
      arguments: parseArgs(obj.function?.arguments ?? '{}'),
    });
  }
  return out;
}

function stripReasoning(messages: LlmMessage[]): LlmMessage[] {
  return messages.map((m) => {
    if (m.reasoning_content === undefined) return m;
    const { reasoning_content: _drop, ...rest } = m;
    return rest;
  });
}

export type ChatProvider = 'openai' | 'deepseek';

/**
 * Pick the chat provider from `LLM_PROVIDER` (default deepseek). If openai is
 * requested but OPENAI_API_KEY is missing while DEEPSEEK_API_KEY exists, fall back
 * to deepseek (warning logged, never key values).
 */
export function resolveChatProvider(
  env: Env,
): { provider: ChatProvider; apiKey: string } {
  const requested: ChatProvider =
    (env.LLM_PROVIDER || '').trim().toLowerCase() === 'openai' ? 'openai' : 'deepseek';
  const openaiKey = (env.OPENAI_API_KEY || '').trim();
  const deepseekKey = (env.DEEPSEEK_API_KEY || '').trim();
  if (requested === 'openai') {
    if (openaiKey) return { provider: 'openai', apiKey: openaiKey };
    if (deepseekKey) {
      console.warn('llm: LLM_PROVIDER=openai but OPENAI_API_KEY missing; falling back to deepseek');
      return { provider: 'deepseek', apiKey: deepseekKey };
    }
    return { provider: 'openai', apiKey: '' };
  }
  return { provider: 'deepseek', apiKey: deepseekKey };
}

type CompletionJson = {
  choices?: Array<{ message?: Record<string, unknown>; finish_reason?: string }>;
};

/** True when output hit the token limit mid tool-call (arguments cut off). */
export function hasTruncatedToolCall(json: CompletionJson): boolean {
  const choice = json.choices?.[0];
  if (choice?.finish_reason !== 'length') return false;
  const calls = choice.message?.tool_calls;
  if (!Array.isArray(calls)) return false;
  return calls.some((tc) => {
    const raw = (tc as { function?: { arguments?: string } })?.function?.arguments;
    if (typeof raw !== 'string' || !raw.trim()) return false;
    try {
      JSON.parse(raw);
      return false;
    } catch {
      return true;
    }
  });
}

/**
 * Read the provider body as text and parse it defensively. A truncated or
 * malformed body (provider/gateway hiccup) is retried once instead of leaking
 * a raw `JSON.parse` error ("Unterminated string in JSON ...") to the user.
 */
async function readCompletionJson(
  response: Response,
  retry: () => Promise<Response>,
): Promise<CompletionJson> {
  const tryParse = async (res: Response): Promise<CompletionJson | null> => {
    try {
      const parsed = JSON.parse(await res.text()) as unknown;
      if (!parsed || typeof parsed !== 'object') return null;
      return hasTruncatedToolCall(parsed as CompletionJson) ? null : (parsed as CompletionJson);
    } catch {
      return null;
    }
  };
  const first = await tryParse(response);
  if (first) return first;
  const second = await retry().then(
    (res) => (res.ok ? tryParse(res) : null),
    () => null,
  );
  if (second) return second;
  throw new Error(CHAT_REPLY_FAILED_MESSAGE);
}

export async function completeChat(input: {
  env: Env;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  /** OpenAI-compatible tool_choice; defaults to auto when tools are present. */
  toolChoice?: 'auto' | 'required';
  /** Optional OpenAI-compatible max_tokens (e.g. short auto-title calls). */
  maxTokens?: number;
  /** Model profile; defaults to `chat`. */
  profile?: LlmProfile;
}): Promise<ChatCompletionResult> {
  const gateway = resolveAiGatewayConfig(input.env);
  const { provider, apiKey } = resolveChatProvider(input.env);
  if (!isAiGatewayAuthenticated(input.env) || !apiKey || !gateway) {
    throw new Error('Chat is not configured');
  }

  const url = aiGatewayChatCompletionsUrl(gateway, provider);
  const send = (profile: LlmProfile, messages: LlmMessage[]) => {
    const planner = profile === 'planner';
    const body: Record<string, unknown> = {
      model: planner ? resolvePlannerModel(input.env) : resolveLlmModel(input.env),
      messages,
      stream: false,
    };
    if (provider === 'deepseek') {
      // DeepSeek enables thinking by default, so chat must opt out explicitly.
      body.thinking = { type: planner ? 'enabled' : 'disabled' };
      if (planner) body.reasoning_effort = 'high';
    }
    if (input.maxTokens != null && Number.isFinite(input.maxTokens) && input.maxTokens > 0) {
      body.max_tokens = Math.floor(input.maxTokens);
    } else if (!planner || provider === 'openai') {
      // (OpenAI has no thinking mode, so planner gets the same budget.)
      // Provider default can cut long tool-call arguments (e.g. a 5-day plan
      // plus ingredients) mid-JSON; request the model's full output budget.
      body.max_tokens = DEFAULT_CHAT_MAX_TOKENS;
    }
    if (input.tools?.length) {
      body.tools = input.tools;
      body.tool_choice = input.toolChoice ?? 'auto';
    }
    return fetch(url, {
      method: 'POST',
      headers: aiGatewayRequestHeaders(input.env, apiKey),
      body: JSON.stringify(body),
    });
  };

  const profile = input.profile ?? 'chat';
  let response: Response;
  if (provider === 'openai') {
    // OpenAI rejects unknown message fields (reasoning_content) and has no thinking mode.
    const msgs = stripReasoning(input.messages);
    try {
      response = await send(profile, msgs);
    } catch {
      response = new Response(null, { status: 599 });
    }
    if (!response.ok && profile === 'planner') {
      response = await send('chat', msgs);
    }
  } else if (profile === 'planner') {
    // Planner trouble (e.g. 400 for history lacking reasoning_content, outage)
    // must not break the chat: retry once on the chat model.
    try {
      response = await send('planner', input.messages);
    } catch {
      response = new Response(null, { status: 599 });
    }
    if (!response.ok) {
      response = await send('chat', stripReasoning(input.messages));
    }
  } else {
    response = await send('chat', stripReasoning(input.messages));
  }

  if (!response.ok) {
    throw new Error(`Chat provider request failed (${response.status})`);
  }

  const json = await readCompletionJson(response, () =>
    send(profile === 'planner' ? 'chat' : profile, stripReasoning(input.messages)),
  );
  const message = json.choices?.[0]?.message ?? {};
  const content =
    typeof message.content === 'string' ? message.content : '';
  const toolCalls = parseToolCallsFromMessage(message);

  const rawAssistantMessage: LlmMessage = {
    role: 'assistant',
    content: content || null,
  };
  if (provider === 'deepseek' && profile === 'planner' && typeof message.reasoning_content === 'string' && message.reasoning_content) {
    rawAssistantMessage.reasoning_content = message.reasoning_content;
  }
  if (toolCalls.length) {
    rawAssistantMessage.tool_calls = toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function' as const,
      function: {
        name: tc.name,
        arguments: JSON.stringify(tc.arguments),
      },
    }));
  }

  return { content, toolCalls, rawAssistantMessage };
}
