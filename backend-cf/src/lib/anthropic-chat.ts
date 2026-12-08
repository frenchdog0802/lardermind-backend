import type { Env } from '../env';
import { resolveAnthropicModel, resolveAnthropicPlannerModel } from './ai-gateway';
import type {
  ChatCompletionResult,
  LlmMessage,
  LlmProfile,
  LlmToolCall,
  LlmToolDefinition,
  ParsedToolCall,
} from './llm-chat';

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
export const ANTHROPIC_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_TOKENS = 8192;

type TextBlock = { type: 'text'; text: string };
type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
type ToolResultBlock = {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
};
type Block = TextBlock | ToolUseBlock | ToolResultBlock;
export type AnthropicMessage = { role: 'user' | 'assistant'; content: Block[] };

/** Failure with a short, non-sensitive reason code (safe to log). */
export class AnthropicError extends Error {
  constructor(readonly reason: string) {
    super(`Anthropic request failed (${reason})`);
  }
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function push(out: AnthropicMessage[], role: 'user' | 'assistant', blocks: Block[]) {
  if (!blocks.length) return;
  const last = out[out.length - 1];
  if (last && last.role === role) {
    if (role === 'user') {
      // tool_result blocks must precede any text in a user message.
      const results = blocks.filter((b) => b.type === 'tool_result');
      const rest = blocks.filter((b) => b.type !== 'tool_result');
      const lastResults = last.content.filter((b) => b.type === 'tool_result');
      const lastRest = last.content.filter((b) => b.type !== 'tool_result');
      last.content = [...lastResults, ...results, ...lastRest, ...rest];
    } else {
      last.content.push(...blocks);
    }
  } else {
    out.push({ role, content: [...blocks] });
  }
}

/**
 * Convert OpenAI-style history to Anthropic `system` + `messages`.
 * Guarantees: user/assistant alternation, first message is user, consecutive tool
 * results merged into one user message, every tool_use answered by a tool_result
 * (synthetic error result if missing), orphan tool_results dropped.
 */
export function toAnthropicMessages(messages: LlmMessage[]): {
  system: string;
  messages: AnthropicMessage[];
} {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];
  const pendingToolUses = new Set<string>();
  const knownToolUses = new Set<string>();

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content?.trim()) system.push(m.content);
    } else if (m.role === 'user') {
      if (m.content?.trim()) push(out, 'user', [{ type: 'text', text: m.content }]);
    } else if (m.role === 'assistant') {
      const blocks: Block[] = [];
      if (m.content?.trim()) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls ?? []) {
        if (!tc?.id || !tc.function?.name) continue;
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input: parseJsonObject(tc.function.arguments),
        });
        knownToolUses.add(tc.id);
      }
      push(out, 'assistant', blocks);
    } else if (m.role === 'tool') {
      const id = m.tool_call_id;
      if (!id || !knownToolUses.has(id)) continue; // orphan result
      push(out, 'user', [{ type: 'tool_result', tool_use_id: id, content: m.content ?? '' }]);
    }
  }

  // Ensure each assistant tool_use is answered in the immediately following user message.
  for (let i = 0; i < out.length; i++) {
    const msg = out[i]!;
    if (msg.role !== 'assistant') continue;
    pendingToolUses.clear();
    for (const b of msg.content) if (b.type === 'tool_use') pendingToolUses.add(b.id);
    if (!pendingToolUses.size) continue;
    const next = out[i + 1];
    const answered = new Set<string>();
    if (next?.role === 'user') {
      for (const b of next.content) if (b.type === 'tool_result') answered.add(b.tool_use_id);
    }
    const missing: ToolResultBlock[] = [...pendingToolUses]
      .filter((id) => !answered.has(id))
      .map((id) => ({
        type: 'tool_result',
        tool_use_id: id,
        content: 'No result available.',
        is_error: true,
      }));
    if (next?.role === 'user') {
      next.content = [...missing, ...next.content];
    } else if (missing.length) {
      out.splice(i + 1, 0, { role: 'user', content: missing });
    }
  }
  // tool_results whose tool_use is not in the previous assistant message are invalid.
  for (let i = 0; i < out.length; i++) {
    const msg = out[i]!;
    if (msg.role !== 'user') continue;
    const prev = out[i - 1];
    const valid = new Set(
      prev?.role === 'assistant'
        ? prev.content.filter((b): b is ToolUseBlock => b.type === 'tool_use').map((b) => b.id)
        : [],
    );
    msg.content = msg.content.filter((b) => b.type !== 'tool_result' || valid.has(b.tool_use_id));
  }
  const cleaned = out.filter((m) => m.content.length > 0);
  // Re-merge in case filtering left adjacent same-role messages.
  const merged: AnthropicMessage[] = [];
  for (const m of cleaned) push(merged, m.role, m.content);
  if (merged[0] && merged[0].role !== 'user') {
    merged.unshift({ role: 'user', content: [{ type: 'text', text: '(conversation start)' }] });
  }
  return { system: system.join('\n\n'), messages: merged };
}

export function toAnthropicTools(tools: LlmToolDefinition[]) {
  return tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: {
      ...t.function.parameters,
      type: 'object',
      properties: (t.function.parameters as { properties?: unknown })?.properties ?? {},
    },
  }));
}

type AnthropicResponse = {
  content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
};

export function parseAnthropicResponse(json: unknown): ChatCompletionResult & {
  usage: { inputTokens?: number; outputTokens?: number };
} {
  const res = json as AnthropicResponse | null;
  if (!res || typeof res !== 'object' || !Array.isArray(res.content)) {
    throw new AnthropicError('bad_body');
  }
  let content = '';
  const toolCalls: ParsedToolCall[] = [];
  for (const b of res.content) {
    if (b?.type === 'text' && typeof b.text === 'string') content += b.text;
    else if (b?.type === 'tool_use' && b.name) {
      const input =
        b.input && typeof b.input === 'object' && !Array.isArray(b.input)
          ? (b.input as Record<string, unknown>)
          : {};
      toolCalls.push({ id: b.id?.trim() || crypto.randomUUID(), name: b.name, arguments: input });
    }
  }
  if (res.stop_reason === 'max_tokens' && toolCalls.length) {
    throw new AnthropicError('truncated_tool_call');
  }
  const rawAssistantMessage: LlmMessage = { role: 'assistant', content: content || null };
  if (toolCalls.length) {
    rawAssistantMessage.tool_calls = toolCalls.map(
      (tc): LlmToolCall => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
      }),
    );
  }
  return {
    content,
    toolCalls,
    rawAssistantMessage,
    usage: { inputTokens: res.usage?.input_tokens, outputTokens: res.usage?.output_tokens },
  };
}

function isRetryable(status: number): boolean {
  return status === 429 || status >= 500;
}

async function attempt(
  apiKey: string,
  body: string,
): Promise<{ result?: ReturnType<typeof parseAnthropicResponse>; retryable: boolean; reason: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANTHROPIC_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body,
        signal: controller.signal,
      });
    } catch {
      throw new AnthropicError(controller.signal.aborted ? 'timeout' : 'network');
    }
    if (!response.ok) {
      return { retryable: isRetryable(response.status), reason: `http_${response.status}` };
    }
    try {
      const text = await response.text();
      return { result: parseAnthropicResponse(JSON.parse(text)), retryable: false, reason: '' };
    } catch (e) {
      if (controller.signal.aborted) throw new AnthropicError('timeout');
      const reason = e instanceof AnthropicError ? e.reason : 'bad_body';
      return { retryable: true, reason };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call the Anthropic Messages API directly. Throws AnthropicError (reason code only,
 * no content/keys) on any failure so the caller can fall back.
 */
export async function completeAnthropic(input: {
  env: Env;
  apiKey: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  toolChoice?: 'auto' | 'required';
  maxTokens?: number;
  profile?: LlmProfile;
}): Promise<ChatCompletionResult & { provider: 'anthropic'; model: string }> {
  const model =
    input.profile === 'planner'
      ? resolveAnthropicPlannerModel(input.env)
      : resolveAnthropicModel(input.env);
  const converted = toAnthropicMessages(input.messages);
  const body: Record<string, unknown> = {
    model,
    max_tokens:
      input.maxTokens != null && Number.isFinite(input.maxTokens) && input.maxTokens > 0
        ? Math.floor(input.maxTokens)
        : DEFAULT_MAX_TOKENS,
    messages: converted.messages,
  };
  if (converted.system) body.system = converted.system;
  if (input.tools?.length) {
    body.tools = toAnthropicTools(input.tools);
    body.tool_choice = { type: input.toolChoice === 'required' ? 'any' : 'auto' };
  }
  const payload = JSON.stringify(body);

  const started = Date.now();
  let outcome = await attempt(input.apiKey, payload);
  if (!outcome.result && outcome.retryable) outcome = await attempt(input.apiKey, payload);
  if (!outcome.result) throw new AnthropicError(outcome.reason);

  const { usage, ...rest } = outcome.result;
  console.log(
    `llm: provider=anthropic model=${model} latencyMs=${Date.now() - started} inTokens=${usage.inputTokens ?? '?'} outTokens=${usage.outputTokens ?? '?'}`,
  );
  return { ...rest, provider: 'anthropic', model };
}
