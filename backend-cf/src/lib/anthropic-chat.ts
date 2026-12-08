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
/** Opaque thinking / redacted_thinking block, stored and replayed verbatim (with signature). */
type ThinkingBlock = { type: 'thinking' | 'redacted_thinking' } & Record<string, unknown>;
type Block = TextBlock | ToolUseBlock | ToolResultBlock | ThinkingBlock;

function isThinkingBlock(b: unknown): b is ThinkingBlock {
  const t = (b as { type?: unknown } | null)?.type;
  return t === 'thinking' || t === 'redacted_thinking';
}
export type AnthropicMessage = { role: 'user' | 'assistant'; content: Block[] };

/** Failure with a short, non-sensitive reason code (safe to log). */
export class AnthropicError extends Error {
  constructor(
    readonly reason: string,
    /** Streaming only: text deltas were already forwarded before the failure. */
    readonly textEmitted = false,
  ) {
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
      // Thinking blocks must lead the assistant message; drop later ones when merging.
      last.content.push(...blocks.filter((b) => !isThinkingBlock(b)));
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
      for (const tb of m.anthropic_thinking ?? []) if (isThinkingBlock(tb)) blocks.push(tb);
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
  const thinking: unknown[] = [];
  for (const b of res.content) {
    if (isThinkingBlock(b)) thinking.push(b);
    else if (b?.type === 'text' && typeof b.text === 'string') content += b.text;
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
  if (thinking.length) rawAssistantMessage.anthropic_thinking = thinking;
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


type AnthropicCallInput = {
  env: Env;
  apiKey: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  toolChoice?: 'auto' | 'required';
  maxTokens?: number;
  profile?: LlmProfile;
};

/**
 * ANTHROPIC_THINKING: between_tools (default) | adaptive | none/omit (no field).
 * claude-sonnet-5-5 thinks adaptively by default (slow first token) and rejects
 * `disabled`; `between_tools` skips thinking before the reply.
 */
export function thinkingConfig(env: Env): { type: string } | undefined {
  const v = (env.ANTHROPIC_THINKING || '').trim().toLowerCase();
  if (v === 'none' || v === 'omit') return undefined;
  return { type: v === 'adaptive' ? 'adaptive' : 'between_tools' };
}

function effortConfig(env: Env): string | undefined {
  const v = (env.ANTHROPIC_EFFORT || '').trim().toLowerCase();
  return v === 'low' || v === 'medium' || v === 'high' ? v : undefined;
}

function buildRequest(
  input: AnthropicCallInput,
  stream: boolean,
): { model: string; payload: string } {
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
  const thinking = thinkingConfig(input.env);
  if (thinking) body.thinking = thinking;
  const effort = effortConfig(input.env);
  if (effort) body.output_config = { effort };
  if (stream) body.stream = true;
  if (converted.system) body.system = converted.system;
  if (input.tools?.length) {
    body.tools = toAnthropicTools(input.tools);
    body.tool_choice = { type: input.toolChoice === 'required' ? 'any' : 'auto' };
  }
  return { model, payload: JSON.stringify(body) };
}

/**
 * Call the Anthropic Messages API directly. Throws AnthropicError (reason code only,
 * no content/keys) on any failure so the caller can fall back.
 */
export async function completeAnthropic(
  input: AnthropicCallInput,
): Promise<ChatCompletionResult & { provider: 'anthropic'; model: string }> {
  const { model, payload } = buildRequest(input, false);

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

// ---------------------------------------------------------------------------
// Streaming (Messages API with "stream": true)
// ---------------------------------------------------------------------------

type StreamBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; json: string }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

type StreamEvent = {
  type?: string;
  index?: number;
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  content_block?: { type?: string; id?: string; name?: string; text?: string; data?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string;
    thinking?: string;
    signature?: string;
  };
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string };
};

/** Parse one SSE block into its JSON data payload (the event name is also in `data.type`). */
function parseSseData(block: string): StreamEvent | null {
  const data = block
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trimStart())
    .join('\n');
  if (!data) return null;
  try {
    const v = JSON.parse(data) as unknown;
    return v && typeof v === 'object' ? (v as StreamEvent) : null;
  } catch {
    return null;
  }
}

type AttemptOutcome = {
  result?: ReturnType<typeof parseAnthropicResponse>;
  retryable: boolean;
  reason: string;
};

async function streamAttempt(
  apiKey: string,
  body: string,
  onTextDelta: (text: string) => void,
  emitted: { count: number },
  onToolStart?: (name: string) => void,
): Promise<AttemptOutcome> {
  const controller = new AbortController();
  // Idle timeout, reset on every received chunk so long replies are not cut off.
  let timer = setTimeout(() => controller.abort(), ANTHROPIC_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ANTHROPIC_TIMEOUT_MS);
  };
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
    if (!response.body) return { retryable: true, reason: 'bad_body' };

    const blocks: Array<StreamBlock | undefined> = [];
    let stopReason: string | undefined;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let finished = false;
    let streamError: string | undefined;

    const emit = (text: string) => {
      emitted.count++;
      onTextDelta(text);
    };

    const handle = (ev: StreamEvent) => {
      switch (ev.type) {
        case 'message_start':
          inputTokens = ev.message?.usage?.input_tokens ?? inputTokens;
          outputTokens = ev.message?.usage?.output_tokens ?? outputTokens;
          break;
        case 'content_block_start': {
          const cb = ev.content_block;
          const i = ev.index ?? blocks.length;
          if (cb?.type === 'text') {
            blocks[i] = { type: 'text', text: cb.text ?? '' };
            if (cb.text) emit(cb.text);
          } else if (cb?.type === 'tool_use') {
            blocks[i] = { type: 'tool_use', id: cb.id ?? '', name: cb.name ?? '', json: '' };
            if (cb.name) onToolStart?.(cb.name);
          } else if (cb?.type === 'thinking') {
            blocks[i] = { type: 'thinking', thinking: '', signature: '' };
          } else if (cb?.type === 'redacted_thinking') {
            blocks[i] = { type: 'redacted_thinking', data: cb.data ?? '' };
          }
          break;
        }
        case 'content_block_delta': {
          const b = blocks[ev.index ?? -1];
          const d = ev.delta;
          if (b?.type === 'text' && d?.type === 'text_delta' && d.text) {
            b.text += d.text;
            emit(d.text);
          } else if (b?.type === 'tool_use' && d?.type === 'input_json_delta') {
            b.json += d.partial_json ?? '';
          } else if (b?.type === 'thinking') {
            // Never emitted as tokens; kept verbatim for replay.
            if (d?.type === 'thinking_delta') b.thinking += d.thinking ?? '';
            else if (d?.type === 'signature_delta') b.signature += d.signature ?? '';
          }
          break;
        }
        case 'message_delta':
          stopReason = ev.delta?.stop_reason ?? stopReason;
          outputTokens = ev.usage?.output_tokens ?? outputTokens;
          break;
        case 'message_stop':
          finished = true;
          break;
        case 'error':
          streamError = `stream_${ev.error?.type ?? 'error'}`;
          break;
        default:
          break; // ping and unknown events are ignored
      }
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!streamError) {
        const { done, value } = await reader.read();
        if (done) break;
        touch();
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          const ev = parseSseData(part);
          if (ev) handle(ev);
        }
      }
      if (!streamError) {
        const tail = parseSseData(buffer);
        if (tail) handle(tail);
      }
    } catch {
      return { retryable: true, reason: controller.signal.aborted ? 'timeout' : 'stream_read' };
    }
    if (streamError) {
      void reader.cancel().catch(() => undefined);
      return { retryable: true, reason: streamError };
    }
    if (!finished) return { retryable: true, reason: 'stream_truncated' };

    const content: unknown[] = [];
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === 'text') {
        content.push({ type: 'text', text: b.text });
        continue;
      }
      if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        content.push(b);
        continue;
      }
      if (b.json.trim()) {
        try {
          JSON.parse(b.json);
        } catch {
          return { retryable: true, reason: 'bad_tool_json' };
        }
      }
      content.push({ type: 'tool_use', id: b.id, name: b.name, input: parseJsonObject(b.json) });
    }
    try {
      const parsed = parseAnthropicResponse({
        content,
        stop_reason: stopReason,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      });
      return { result: parsed, retryable: false, reason: '' };
    } catch (e) {
      return { retryable: true, reason: e instanceof AnthropicError ? e.reason : 'bad_body' };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streaming variant of completeAnthropic. `onTextDelta` receives each text delta as it
 * arrives; the resolved value equals what completeAnthropic would return.
 *
 * Failure rules: a retryable failure before any text delta was forwarded is retried once.
 * After text was forwarded there is no retry; the thrown AnthropicError has
 * `textEmitted = true` so the caller can tell the client to discard the partial text
 * before falling back.
 */
export async function completeAnthropicStream(
  input: AnthropicCallInput & {
    onTextDelta: (text: string) => void;
    onToolStart?: (name: string) => void;
  },
): Promise<ChatCompletionResult & { provider: 'anthropic'; model: string }> {
  const { model, payload } = buildRequest(input, true);
  const emitted = { count: 0 };
  const started = Date.now();

  const run = async () => {
    try {
      return await streamAttempt(input.apiKey, payload, input.onTextDelta, emitted, input.onToolStart);
    } catch (e) {
      if (e instanceof AnthropicError) throw new AnthropicError(e.reason, emitted.count > 0);
      throw e;
    }
  };
  let outcome = await run();
  if (!outcome.result && outcome.retryable && emitted.count === 0) outcome = await run();
  if (!outcome.result) throw new AnthropicError(outcome.reason, emitted.count > 0);

  const { usage, ...rest } = outcome.result;
  console.log(
    `llm: provider=anthropic model=${model} stream=1 latencyMs=${Date.now() - started} inTokens=${usage.inputTokens ?? '?'} outTokens=${usage.outputTokens ?? '?'}`,
  );
  return { ...rest, provider: 'anthropic', model };
}
