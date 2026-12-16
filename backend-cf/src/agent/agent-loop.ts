import type { Env } from '../env';
import {
  CHAT_REPLY_FAILED_CODE,
  isInternalParseError,
  userSafeErrorMessage,
} from '../lib/safe-error';
import {
  claimPendingInterrupt,
  expiresAtOf,
  finishHitlCheckpoint,
  HITL_PENDING_TTL_SECONDS,
  getPendingInterrupt,
  getRecentMessagesForModel,
  getSessionForUser,
  insertHitlOutcomeMessage,
  insertMessage,
  interruptIdOf,
  isPendingExpired,
  parseHitlCheckpoint,
  reclaimStaleHitlClaim,
  releaseSessionLock,
  saveHitlResultsAndClearPending,
  setPendingInterrupt,
  tryAcquireSessionLock,
  type HitlCheckpoint,
  type HitlToolResult,
  type PendingInterrupt,
} from '../db/chat';
import { FieldNameStreamFilter, scrubFieldNames } from './field-names';
import { findUserById } from '../db/users';
import { resolveEntitlement } from '../db/subscriptions';
import {
  checkAndIncrementAiMessage,
  QuotaExceededError,
} from '../db/quotas';
import {
  completeChat,
  type ChatCompletionResult,
  type LlmMessage,
  type LlmProfile,
  type ParsedToolCall,
} from '../lib/llm-chat';
import { nowUnixSeconds } from '../lib/time';
import {
  buildCookingAssistantSystemPrompt,
  resolveTodayLocalDate,
} from './system-prompt';
import { COOKING_TOOLS, cookingToolsForGuest } from './tools/definitions';
import { GUEST_TOOL_ALLOWLIST, isGuestAllowedTool } from './tools/guest-allowlist';
import { aggregateCard, type ToolCardEvent } from './tools/cards';
import { executeTool, type ToolExecResult } from './tools/execute';
import { isMutatingTool, toPendingToolsWithContext } from './tools/hitl';
import {
  RETRY_ANSWER_LINE,
  historyHasEvidence,
  looksLikeDataChallenge,
  looksLikeSelfRetraction,
  stripRetractionSentences,
  LeakedNoteStreamFilter,
  cleanModelText,
  cleanModelSegments,
  LeadingMetaStreamFilter,
  NarrationStreamFilter,
  summarizeToolRuns,
  withToolsRun,
} from './tool-runs';
import {
  challengeInstruction,
  hasFreshData,
  runForcedRead,
  type ForcedRead,
} from './challenge';
import { invalidArgsToolContent, validateToolArgs } from './tools/validate-args';
import { recheckMutatingTargets } from './tools/recheck-targets';
import { normalizeToolCallArgs } from './tools/normalize-args';
import { ErrorCodes } from '../lib/error-codes';
import {
  looksLikeFalseMutationSuccess,
  looksLikeConfirmingWriteOffer,
  looksLikeMutatingUserRequest,
  isAffirmativeReply,
  isNegativeReply,
  MUTATION_NO_TOOL_FALLBACK,
  MUTATION_TOOL_NUDGE,
} from './tools/mutating-intent';
import { looksLikeMealPlanRequest } from './tools/plan-intent';
import { isGuestUserRow } from '../db/guests';
import {
  detectConversationLanguage,
  detectMessageLanguage,
  normalizeChatLanguage,
  resolveChatLanguage,
  t,
  toolStatusMessage,
  userTextsOf,
  type ChatLanguage,
} from './language';

export type ChatResponsePayload = {
  type: string;
  message: string;
  data: Record<string, unknown>;
};

export type AgentTurnResult =
  | { kind: 'complete'; response: ChatResponsePayload }
  | {
      kind: 'interrupt';
      message: string;
      data: {
        sessionId: string;
        interruptId: string;
        expiresAt: number;
        pendingTools: PendingInterrupt['pendingTools'];
      };
    }
  | { kind: 'busy'; message: string }
  | { kind: 'quota'; message: string }
  | { kind: 'error'; message: string; status?: number; code?: string };

export type CompleteChatFn = (input: {
  env: Env;
  messages: LlmMessage[];
  tools?: typeof COOKING_TOOLS;
  toolChoice?: 'auto' | 'required';
  profile?: LlmProfile;
  onTextDelta?: (text: string) => void;
  onTextReset?: () => void;
  onToolStart?: (name: string) => void;
}) => Promise<ChatCompletionResult>;

/**
 * Optional live-output hooks (only the /api/chat/stream route passes them).
 * The final answer is still the returned AgentTurnResult; streamed text is a preview.
 */
export type AgentStreamHooks = {
  /** Text of the model call currently in flight. */
  onTextDelta?: (text: string) => void;
  /** @deprecated No longer called: streamed text is kept, never discarded. */
  onReset?: () => void;
  /** Friendly progress text while tools run. */
  onStatus?: (status: { tool: string; message: string }) => void;
};

export type ExecuteToolFn = (
  db: D1Database,
  userId: string,
  name: string,
  args: Record<string, unknown>,
  ctx?: { language?: ChatLanguage; env?: Env },
) => Promise<ToolExecResult>;

type AgentDeps = {
  completeChat?: CompleteChatFn;
  executeTool?: ExecuteToolFn;
};

function recursionLimit(env: Env): number {
  const raw = Number(env.CHAT_RECURSION_LIMIT ?? '8');
  if (!Number.isFinite(raw) || raw < 1) return 8;
  return Math.min(Math.floor(raw), 32);
}

function messagesToPending(
  messages: LlmMessage[],
): Array<Record<string, unknown>> {
  return messages.map((m) => {
    const out: Record<string, unknown> = { role: m.role };
    if (m.content !== undefined) out.content = m.content;
    if (m.tool_calls) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
    if (m.reasoning_content) out.reasoning_content = m.reasoning_content;
    if (m.anthropic_thinking?.length) out.anthropic_thinking = m.anthropic_thinking;
    return out;
  });
}

function pendingToMessages(
  pending: Array<Record<string, unknown>>,
): LlmMessage[] {
  return pending.map((m) => {
    const role = String(m.role) as LlmMessage['role'];
    const msg: LlmMessage = { role };
    if (typeof m.content === 'string' || m.content === null) {
      msg.content = m.content as string | null;
    }
    if (Array.isArray(m.tool_calls)) {
      msg.tool_calls = m.tool_calls as LlmMessage['tool_calls'];
    }
    if (typeof m.tool_call_id === 'string') {
      msg.tool_call_id = m.tool_call_id;
    }
    if (typeof m.name === 'string') {
      msg.name = m.name;
    }
    if (typeof m.reasoning_content === 'string') {
      msg.reasoning_content = m.reasoning_content;
    }
    if (Array.isArray(m.anthropic_thinking)) {
      msg.anthropic_thinking = m.anthropic_thinking;
    }
    return msg;
  });
}

function bindLanguage(execute: ExecuteToolFn, language: ChatLanguage, env?: Env): ExecuteToolFn {
  return (db, userId, name, args, ctx) => execute(db, userId, name, args, { language, env, ...ctx });
}

async function appendToolResults(
  db: D1Database,
  userId: string,
  messages: LlmMessage[],
  toolCalls: ParsedToolCall[],
  cardEvents: ToolCardEvent[],
  options?: { skipMutating?: boolean; execute?: ExecuteToolFn },
): Promise<HitlToolResult[]> {
  const run = options?.execute ?? executeTool;
  const saved: HitlToolResult[] = [];
  for (const tc of toolCalls) {
    if (options?.skipMutating && isMutatingTool(tc.name)) {
      const content = JSON.stringify({
        skipped: true,
        reason: 'User rejected this action',
      });
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.name,
        content,
      });
      saved.push({ id: tc.id, name: tc.name, content });
      continue;
    }

    const result = await run(db, userId, tc.name, tc.arguments);
    messages.push({
      role: 'tool',
      tool_call_id: tc.id,
      name: tc.name,
      content: result.content,
    });
    if (result.cardType) {
      cardEvents.push({
        toolName: tc.name,
        cardType: result.cardType,
        data: result.cardData ?? {},
      });
    }
    saved.push({
      id: tc.id,
      name: tc.name,
      content: result.content,
      ...(result.cardType ? { cardType: result.cardType } : {}),
      ...(result.cardData ? { cardData: result.cardData } : {}),
    });
  }
  return saved;
}

// note: appendToolResults uses options.execute when provided via runToolLoop

/** Schema errors per mutating tool call id (empty map = every call is valid). */
function mutatingArgErrors(toolCalls: ParsedToolCall[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const tc of toolCalls) {
    if (!isMutatingTool(tc.name)) continue;
    const errors = validateToolArgs(tc.name, tc.arguments);
    if (errors.length) out.set(tc.id, errors);
  }
  return out;
}

/**
 * Invalid mutating arguments are caught BEFORE the approval card: the model
 * gets the validation errors as tool results (so it can correct itself within
 * the round budget) and no interrupt is stored. Valid mutating calls in the
 * same batch are not run either (they need approval and must be re-sent with
 * the fix); read-only calls run as usual so every tool_call id is answered.
 */
async function answerInvalidMutatingBatch(
  db: D1Database,
  userId: string,
  messages: LlmMessage[],
  toolCalls: ParsedToolCall[],
  errorsById: Map<string, string[]>,
  cardEvents: ToolCardEvent[],
  execute: ExecuteToolFn,
): Promise<void> {
  for (const tc of toolCalls) {
    const errors = errorsById.get(tc.id);
    if (errors) {
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.name,
        content: invalidArgsToolContent(tc.name, errors),
      });
    } else if (isMutatingTool(tc.name)) {
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.name,
        content: JSON.stringify({
          skipped: true,
          reason:
            'Not run and not sent for approval: another change in this batch had invalid arguments. Call it again together with the corrected call.',
        }),
      });
    } else {
      await appendToolResults(db, userId, messages, [tc], cardEvents, { execute });
    }
  }
}

/**
 * Output guard: a reply that retracts earlier answers / talks about tools although the history
 * proves the lookups happened is re-asked once; leaked bookkeeping notes are stripped.
 */
export async function guardReplyText(
  env: Env,
  messages: LlmMessage[],
  text: string,
  complete: CompleteChatFn,
  profile: LlmProfile = 'chat',
  challenge: { challenged?: boolean; forced?: ForcedRead | null; language?: ChatLanguage } = {},
): Promise<{ text: string; replaced: boolean }> {
  const forced = challenge.forced ?? null;
  const fallback = 'Sorry, I could not generate a reply. Please try again.';
  const cleaned = cleanModelText(text, challenge.language) || (forced ? forced.template : fallback);
  if (!looksLikeSelfRetraction(cleaned) || !(challenge.challenged || historyHasEvidence(messages))) {
    return { text: cleaned, replaced: false };
  }
  let retried = '';
  try {
    const retry = await complete({
      env,
      profile,
      messages: [
        ...messages,
        {
          role: 'system',
          content: forced ? `${RETRY_ANSWER_LINE} ${challengeInstruction(forced)}` : RETRY_ANSWER_LINE,
        },
      ],
    });
    retried = cleanModelText(retry.content ?? '', challenge.language);
    if (retried && !looksLikeSelfRetraction(retried)) return { text: retried, replaced: true };
  } catch {
    // fall through to the deterministic cleanup
  }
  // Deterministic cleanup: drop the retracting sentences, keep what is left of the fresh data.
  for (const candidate of [retried, cleaned]) {
    const remainder = stripRetractionSentences(candidate);
    if (remainder.length >= 20 && (!forced || hasFreshData(remainder, forced))) {
      return { text: remainder, replaced: true };
    }
  }
  return { text: forced ? forced.template : stripRetractionSentences(cleaned) || fallback, replaced: true };
}

async function finalizeText(
  env: Env,
  messages: LlmMessage[],
  cardEvents: ToolCardEvent[],
  complete: CompleteChatFn,
  profile: LlmProfile = 'chat',
  language: ChatLanguage = 'en',
): Promise<ChatResponsePayload> {
  // If last turn already produced assistant text with no tools, use it.
  // Otherwise ask once more without forcing tools for a wrap-up.
  const last = messages[messages.length - 1];
  let text = '';
  if (
    last?.role === 'assistant' &&
    typeof last.content === 'string' &&
    last.content.trim() &&
    !last.tool_calls?.length
  ) {
    text = last.content.trim();
  } else {
    const wrap = await complete({
      env,
      profile,
      messages: [
        ...messages,
        {
          role: 'user',
          content:
            'Briefly confirm the outcome for the user based on the tool results above. Do not call tools.',
        },
      ],
    });
    text =
      wrap.content.trim() ||
      'Done. Let me know if you need anything else.';
  }
  text = (await guardReplyText(env, messages, text, complete, profile, { language })).text;

  const card = aggregateCard(cardEvents);
  return {
    type: card.type,
    message: text,
    data: card.data,
  };
}

/**
 * Streaming turns only: make the authoritative final message start with the text that
 * was already streamed to the user (so nothing the user watched appear can vanish and
 * the persisted history matches what was shown).
 */
export function mergeStreamedText(streamed: string, finalText: string): string {
  const prefix = streamed.trim();
  if (!prefix) return finalText;
  if (finalText.trim().startsWith(prefix)) return finalText;
  // The final text is the last streamed segment (earlier segments precede it): the
  // streamed text already is the complete message.
  const tail = finalText.trim();
  if (tail && prefix.endsWith(tail)) return prefix;
  return `${prefix}\n\n${finalText}`;
}

async function runToolLoop(
  env: Env,
  db: D1Database,
  userId: string,
  sessionId: string,
  messages: LlmMessage[],
  complete: CompleteChatFn,
  execute: ExecuteToolFn,
  originalUserMessage: string,
  options: Parameters<typeof runToolLoopInner>[8] = {},
): Promise<AgentTurnResult> {
  const guardState = { replaced: false };
  options = { ...options, guardState };
  const hooks = options.stream;
  if (hooks?.onTextDelta && looksLikeDataChallenge(originalUserMessage)) {
    // "Did you really check?": never preview live text (it could be a retraction). Buffer the
    // turn and send only the guarded final text, chunked.
    const { onTextDelta, ...rest } = hooks;
    const turn = await runToolLoopInner(
      env, db, userId, sessionId, messages, complete, execute, originalUserMessage,
      { ...options, stream: rest },
    );
    const finalText =
      turn.kind === 'complete' ? turn.response.message : turn.kind === 'interrupt' ? turn.message : '';
    for (let i = 0; i < finalText.length; i += 24) onTextDelta(finalText.slice(i, i + 24));
    return turn;
  }
  if (!hooks?.onTextDelta) {
    return runToolLoopInner(
      env, db, userId, sessionId, messages, complete, execute, originalUserMessage, options,
    );
  }
  // Every token the client saw (including separator tokens between model rounds).
  let streamed = '';
  const wrapped: AgentStreamHooks = {
    ...hooks,
    onTextDelta: (text) => {
      streamed += text;
      hooks.onTextDelta?.(text);
    },
  };
  const turn = await runToolLoopInner(
    env, db, userId, sessionId, messages, complete, execute, originalUserMessage,
    { ...options, stream: wrapped },
  );
  if (turn.kind === 'complete') {
    return {
      ...turn,
      response: {
        ...turn.response,
        message: guardState.replaced
          ? turn.response.message
          : scrubFieldNames(
              cleanModelSegments(
                mergeStreamedText(streamed, turn.response.message),
                options.language ?? 'en',
              ) || mergeStreamedText(streamed, turn.response.message),
              options.language ?? 'en',
            ),
      },
    };
  }
  if (turn.kind === 'interrupt') {
    const merged = cleanModelSegments(mergeStreamedText(streamed, turn.message), options.language ?? 'en');
    return { ...turn, message: merged || t('approvalNeeded', options.uiLanguage ?? options.language ?? 'en') };
  }
  return turn;
}

async function runToolLoopInner(
  env: Env,
  db: D1Database,
  userId: string,
  sessionId: string,
  messages: LlmMessage[],
  complete: CompleteChatFn,
  execute: ExecuteToolFn,
  originalUserMessage: string,
  options: {
    isGuest?: boolean;
    previousAssistantText?: string | null;
    language?: ChatLanguage;
    /** Client UI language: server-generated UI strings (status, approval sentence/summaries). */
    uiLanguage?: ChatLanguage;
    profile?: LlmProfile;
    stream?: AgentStreamHooks;
    guardState?: { replaced: boolean };
  } = {},
): Promise<AgentTurnResult> {
  const language = options.language ?? 'en';
  const uiLanguage = options.uiLanguage ?? language;
  const hooks = options.stream;
  const profile = options.profile ?? 'chat';
  const cardEvents: ToolCardEvent[] = [];
  const maxRounds = recursionLimit(env);
  let mutationNudgeUsed = false;
  let streamedAny = false;
  let toolChoice: 'auto' | 'required' = 'auto';
  // Guests have no mutating tools, so a "save it" request must never force a tool call.
  const mutatingIntent =
    !options.isGuest &&
    !looksLikeDataChallenge(originalUserMessage ?? '') &&
    (looksLikeMutatingUserRequest(originalUserMessage) ||
      looksLikeConfirmingWriteOffer(
        originalUserMessage,
        options.previousAssistantText,
      ));
  const tools = options.isGuest
    ? cookingToolsForGuest(GUEST_TOOL_ALLOWLIST)
    : COOKING_TOOLS;
  const runExecute: ExecuteToolFn = async (database, uid, name, args) => {
    if (options.isGuest && !isGuestAllowedTool(name)) {
      return {
        content: JSON.stringify({
          error: 'signup_required',
          message:
            'Sign up to save your kitchen and use planning, shopping, or other advanced tools.',
        }),
      };
    }
    return execute(database, uid, name, args, { language, env });
  };

  // Challenge turn: re-read the data ourselves before the model answers (see challenge.ts).
  const challenged = !!originalUserMessage && looksLikeDataChallenge(originalUserMessage);
  let forced: ForcedRead | null = null;
  if (challenged && !options.isGuest) {
    forced = await runForcedRead(messages, originalUserMessage, language, (name, args) =>
      runExecute(db, userId, name, args), (tool) => {
        hooks?.onStatus?.({ tool, message: toolStatusMessage(tool, uiLanguage) });
      });
    if (forced) messages.push({ role: 'system', content: challengeInstruction(forced) });
  }

  for (let round = 0; round < maxRounds; round++) {
    // Streamed text is never discarded. When this round streams after earlier text
    // (pre-tool text, a nudge draft, a failed partial stream) it starts with a separator token.
    // Text is buffered per round: only the FINAL round (no tool calls) is shown to the user.
    let roundText = '';
    const noteFilter = new LeakedNoteStreamFilter();
    const metaFilter = new LeadingMetaStreamFilter();
    // Lookup announcements anywhere in the text (e.g. right before a tool call).
    const narrationFilter = new NarrationStreamFilter();
    const fieldFilter = new FieldNameStreamFilter(language);
    // Status messages already sent early (tool_use block start), so they are not repeated.
    const earlyStatus = new Set<string>();
    const result = await complete({
      env,
      messages,
      tools,
      toolChoice,
      profile,
      ...(hooks?.onStatus
        ? {
            onToolStart: (name: string) => {
              const message = toolStatusMessage(name, uiLanguage);
              if (earlyStatus.has(message)) return;
              earlyStatus.add(message);
              hooks.onStatus?.({ tool: name, message });
            },
          }
        : {}),
      ...(hooks?.onTextDelta
        ? {
            onTextDelta: (raw: string) => {
              // Hold back anything that may be the start of an internal bookkeeping note.
              const text = fieldFilter.push(narrationFilter.push(metaFilter.push(noteFilter.push(raw))));
              if (text) roundText += text;
            },
            // Mid-stream provider failure: the partial text of this round is dropped.
            onTextReset: () => {
              roundText = '';
              noteFilter.reset();
              metaFilter.reset();
              narrationFilter.reset();
              fieldFilter.reset();
            },
          }
        : {}),
    });
    toolChoice = 'auto';
    {
      // End of the round: collect any held-back opening that turned out not to be meta.
      const rest = hooks?.onTextDelta
        ? fieldFilter.push(narrationFilter.push(metaFilter.flush()) + narrationFilter.flush()) + fieldFilter.flush()
        : '';
      if (rest) roundText += rest;
    }

    // Narration before/between tool calls ("I'll look that up", retries) is never shown.
    const emitFinalRound = () => {
      const clean = cleanModelSegments(roundText, language);
      if (clean && hooks?.onTextDelta) {
        streamedAny = true;
        hooks.onTextDelta(clean);
      }
    };

    if (result.toolCalls.length === 0) {
      if (mutatingIntent && cardEvents.length === 0) {
        if (!mutationNudgeUsed) {
          mutationNudgeUsed = true;
          messages.push({ role: 'user', content: MUTATION_TOOL_NUDGE });
          toolChoice = 'required';
          continue;
        }
        // Prefer drafted text for false-positive mutation intent (planning replies).
        // Hard-fallback when empty or when the model falsely claims a write succeeded.
        emitFinalRound();
        const drafted = cleanModelText(result.content, language);
        const message =
          !drafted || looksLikeFalseMutationSuccess(drafted)
            ? MUTATION_NO_TOOL_FALLBACK
            : drafted;
        return {
          kind: 'complete',
          response: {
            type: 'text',
            message,
            data: {},
          },
        };
      }

      const guarded = await guardReplyText(
        env,
        messages,
        result.content.trim() || 'Sorry, I could not generate a reply. Please try again.',
        complete,
        profile,
        { challenged, forced, language },
      );
      if (guarded.replaced && options.guardState) options.guardState.replaced = true;
      if (!guarded.replaced) emitFinalRound();
      const text = guarded.text;
      const card = aggregateCard(cardEvents);
      return {
        kind: 'complete',
        response: {
          type: card.type === 'text' && cardEvents.length === 0 ? 'text' : card.type,
          message: text,
          data: card.data,
        },
      };
    }

    // Pre-tool text stays visible; just show tool progress.
    if (hooks?.onStatus) {
      const seen = new Set<string>();
      for (const tc of result.toolCalls) {
        const message = toolStatusMessage(tc.name, uiLanguage);
        if (seen.has(message) || earlyStatus.has(message)) continue;
        seen.add(message);
        hooks.onStatus({ tool: tc.name, message });
      }
    }

    messages.push(result.rawAssistantMessage);

    // Guests never produce approval cards: a mutating call is answered with signup_required.
    const hasMutating =
      !options.isGuest && result.toolCalls.some((tc) => isMutatingTool(tc.name));
    if (hasMutating) {
      const createdAt = nowUnixSeconds();
      // Units are constrained to the app list before the card is built / stored.
      const toolCalls = await normalizeToolCallArgs(db, userId, result.toolCalls);
      const argErrors = mutatingArgErrors(toolCalls);
      if (argErrors.size > 0) {
        await answerInvalidMutatingBatch(
          db,
          userId,
          messages,
          toolCalls,
          argErrors,
          cardEvents,
          runExecute,
        );
        continue;
      }
      const pending: PendingInterrupt = {
        createdAt,
        interruptId: crypto.randomUUID(),
        expiresAt: createdAt + HITL_PENDING_TTL_SECONDS,
        pendingTools: await toPendingToolsWithContext(db, userId, toolCalls, uiLanguage),
        toolCalls: toolCalls.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        })),
        messages: messagesToPending(messages),
        language,
        profile,
      };
      await setPendingInterrupt(db, userId, sessionId, pending);
      return {
        kind: 'interrupt',
        message: t('approvalNeeded', uiLanguage),
        data: {
          sessionId,
          interruptId: interruptIdOf(pending),
          expiresAt: pending.expiresAt ?? createdAt + HITL_PENDING_TTL_SECONDS,
          pendingTools: pending.pendingTools,
        },
      };
    }

    await appendToolResults(
      db,
      userId,
      messages,
      result.toolCalls,
      cardEvents,
      { execute: runExecute },
    );
  }

  return {
    kind: 'complete',
    response: {
      type: 'text',
      message:
        'I hit a step limit while working on that. Please try a simpler request.',
      data: {},
    },
  };
}

const CONTINUE_AFTER_APPROVAL_NUDGE =
  'The approved changes above were applied. If the user\'s request still has steps left that need tools (for example scheduling the recipes you just created with planMeals, or adding missing items to the shopping list), call those tools now. Otherwise briefly confirm the outcome for the user without calling tools. Write the reply only from the real tool results above: state counts exactly, and say plainly anything that failed or was not saved.';
const CONTINUE_MAX_ROUNDS = 4;

type ContinueResult =
  | { kind: 'complete'; response: ChatResponsePayload }
  | {
      kind: 'interrupt';
      message: string;
      pending: PendingInterrupt;
      priorCard: { type: string; data: Record<string, unknown> };
    };

/**
 * After an approved batch, let the model keep going within the same turn so
 * multi-step plans (createRecipe -> planMeals) finish without another user
 * message. Mutating tools still stop at a fresh HITL interrupt; read-only
 * tools run inline. Guests keep their tool allowlist.
 */
async function continueAfterApproval(
  env: Env,
  db: D1Database,
  userId: string,
  sessionId: string,
  messages: LlmMessage[],
  cardEvents: ToolCardEvent[],
  complete: CompleteChatFn,
  execute: ExecuteToolFn,
  language: ChatLanguage = 'en',
  profile: LlmProfile = 'chat',
  uiLanguage: ChatLanguage = language,
): Promise<ContinueResult> {
  const user = await findUserById(db, userId);
  const isGuest = isGuestUserRow(user ?? null);
  const tools = isGuest
    ? cookingToolsForGuest(GUEST_TOOL_ALLOWLIST)
    : COOKING_TOOLS;
  const runExecute: ExecuteToolFn = async (database, uid, name, args) => {
    if (isGuest && !isGuestAllowedTool(name)) {
      return {
        content: JSON.stringify({
          error: 'signup_required',
          message:
            'Sign up to save your kitchen and use planning, shopping, or other advanced tools.',
        }),
      };
    }
    return execute(database, uid, name, args, { language, env });
  };

  messages.push({ role: 'user', content: CONTINUE_AFTER_APPROVAL_NUDGE });
  for (let round = 0; round < CONTINUE_MAX_ROUNDS; round++) {
    const result = await complete({
      env,
      messages,
      tools,
      toolChoice: 'auto',
      profile,
    });

    if (result.toolCalls.length === 0) {
      const text = (
        await guardReplyText(
          env,
          messages,
          result.content.trim() || 'Done. Let me know if you need anything else.',
          complete,
          profile,
          { language },
        )
      ).text;
      const card = aggregateCard(cardEvents);
      return {
        kind: 'complete',
        response: { type: card.type, message: text, data: card.data },
      };
    }

    messages.push(result.rawAssistantMessage);
    if (!isGuest && result.toolCalls.some((tc) => isMutatingTool(tc.name))) {
      const createdAt = nowUnixSeconds();
      const toolCalls = await normalizeToolCallArgs(db, userId, result.toolCalls);
      const argErrors = mutatingArgErrors(toolCalls);
      if (argErrors.size > 0) {
        await answerInvalidMutatingBatch(
          db,
          userId,
          messages,
          toolCalls,
          argErrors,
          cardEvents,
          runExecute,
        );
        continue;
      }
      const pending: PendingInterrupt = {
        createdAt,
        interruptId: crypto.randomUUID(),
        expiresAt: createdAt + HITL_PENDING_TTL_SECONDS,
        pendingTools: await toPendingToolsWithContext(db, userId, toolCalls, uiLanguage),
        toolCalls: toolCalls.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        })),
        messages: messagesToPending(messages),
        language,
        profile,
      };
      // Only the fixed localized approval sentence: model text beside a tool call is narration.
      return {
        kind: 'interrupt',
        message: t('approvalNeeded', uiLanguage),
        pending,
        priorCard: aggregateCard(cardEvents),
      };
    }

    await appendToolResults(db, userId, messages, result.toolCalls, cardEvents, {
      execute: runExecute,
    });
  }

  const card = aggregateCard(cardEvents);
  return {
    kind: 'complete',
    response: {
      type: card.type,
      message: 'Done with the approved changes. Let me know what to do next.',
      data: card.data,
    },
  };
}

/** Reply language stored on a pending interrupt, else detected from its messages. */
function pendingLanguage(
  pending: PendingInterrupt,
  explicit?: string,
): ChatLanguage {
  return (
    pending.language ??
    (detectMessageLanguage(userTextsOf(pending.messages).at(-1) ?? '') ||
      undefined) ??
    normalizeChatLanguage(explicit) ??
    detectConversationLanguage(userTextsOf(pending.messages))
  );
}

/** Server-generated UI strings follow the client UI language (`language`), else the reply language. */
function uiLanguageOf(explicit: string | undefined, fallback: ChatLanguage): ChatLanguage {
  return normalizeChatLanguage(explicit) ?? fallback;
}

function pendingBusyResult(
  pending: PendingInterrupt,
  sessionId: string,
  explicitLanguage?: string,
): AgentTurnResult {
  return {
    kind: 'interrupt',
    message: t('pendingReminder', uiLanguageOf(explicitLanguage, pendingLanguage(pending, explicitLanguage))),
    data: {
      sessionId,
      interruptId: interruptIdOf(pending),
      expiresAt: expiresAtOf(pending),
      pendingTools: pending.pendingTools,
    },
  };
}

export async function runAgentTurn(
  env: Env,
  input: {
    userId: string;
    sessionId: string;
    message: string;
    /** Client local calendar date YYYY-MM-DD; UTC fallback if missing/invalid. */
    clientLocalDate?: string;
    /** When false, skip quota increment (not used for resume). */
    chargeQuota?: boolean;
    isGuest?: boolean;
    /** Optional client reply language ('zh' | 'en' | locale tag); detected when absent. */
    language?: string;
    /** Live-output hooks; only the stream route sets this. */
    stream?: AgentStreamHooks;
  },
  deps?: AgentDeps,
): Promise<AgentTurnResult> {
  const db = env.DB;
  const complete = deps?.completeChat ?? completeChat;
  const execute = deps?.executeTool ?? executeTool;
  const chargeQuota = input.chargeQuota !== false;

  const existingPending = await getPendingInterrupt(
    db,
    input.userId,
    input.sessionId,
  );
  if (existingPending) {
    if (isPendingExpired(existingPending)) {
      const dismissed = await dismissExpiredPending(
        env,
        input.userId,
        input.sessionId,
        existingPending,
      );
      if (!dismissed) {
        return pendingBusyResult(existingPending, input.sessionId, input.language);
      }
    } else {
      // A typed yes/no resolves the pending action through the normal resume
      // path (no quota charge, same claim/double-execution guards as the buttons).
      const decision = isAffirmativeReply(input.message)
        ? 'approve'
        : isNegativeReply(input.message)
          ? 'reject'
          : null;
      if (decision) {
        return resumeAgentTurn(
          env,
          {
            userId: input.userId,
            sessionId: input.sessionId,
            decision,
            interruptId: interruptIdOf(existingPending),
            language: input.language,
          },
          deps,
        );
      }
      // Anything else: keep the action pending and hand the card back so the
      // client can show Approve / Reject again. No new turn, no quota charge.
      return pendingBusyResult(existingPending, input.sessionId, input.language);
    }
  }

  const locked = await tryAcquireSessionLock(
    db,
    input.userId,
    input.sessionId,
  );
  if (!locked) {
    return {
      kind: 'busy',
      message: 'This chat is busy. Please wait a moment and try again.',
    };
  }

  try {
    const user = await findUserById(db, input.userId);
    const isGuest =
      input.isGuest === true || isGuestUserRow(user ?? null);

    if (chargeQuota) {
      const entitlement = await resolveEntitlement(
        db,
        input.userId,
        user?.role,
      );
      try {
        await checkAndIncrementAiMessage(db, input.userId, {
          isPro: entitlement.isPro,
          isAdmin: entitlement.isAdmin,
          isGuest,
        });
      } catch (error) {
        if (error instanceof QuotaExceededError) {
          return { kind: 'quota', message: error.message };
        }
        throw error;
      }
    }

    await insertMessage(db, {
      userId: input.userId,
      sessionId: input.sessionId,
      role: 'user',
      content: input.message,
    });

    const history = await getRecentMessagesForModel(
      db,
      input.userId,
      input.sessionId,
    );
    const todayLocalDate = resolveTodayLocalDate(input.clientLocalDate);
    // History already includes this message; short replies ("A", "ok") fall
    // back to earlier substantive user messages.
    const language = resolveChatLanguage(input.language, userTextsOf(history));
    const messages: LlmMessage[] = [
      {
        role: 'system',
        content: buildCookingAssistantSystemPrompt({ todayLocalDate, language, isGuest }),
      },
      ...history.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      })),
    ];

    const previousAssistantText = [...history]
      .reverse()
      .find((m) => m.role === 'assistant')?.content;
    const profile: LlmProfile =
      looksLikeMealPlanRequest(input.message) ||
      (looksLikeConfirmingWriteOffer(input.message, previousAssistantText) &&
        looksLikeMealPlanRequest(previousAssistantText))
        ? 'planner'
        : 'chat';

    const turn = await runToolLoop(
      env,
      db,
      input.userId,
      input.sessionId,
      messages,
      complete,
      execute,
      input.message,
      {
        isGuest,
        language,
        uiLanguage: uiLanguageOf(input.language, language),
        previousAssistantText,
        profile,
        stream: input.stream,
      },
    );

    if (turn.kind === 'complete') {
      await insertMessage(db, {
        userId: input.userId,
        sessionId: input.sessionId,
        role: 'assistant',
        content: turn.response.message,
        responseType: turn.response.type,
        cardData: withToolsRun(turn.response.data, summarizeToolRuns(messages)),
      });
      await releaseSessionLock(db, input.userId, input.sessionId);
    } else if (turn.kind === 'interrupt') {
      await insertMessage(db, {
        userId: input.userId,
        sessionId: input.sessionId,
        role: 'assistant',
        content: turn.message,
        responseType: 'interrupt',
        cardData: withToolsRun(
          {
            sessionId: turn.data.sessionId,
            interruptId: turn.data.interruptId,
            expiresAt: turn.data.expiresAt,
            pendingTools: turn.data.pendingTools,
          },
          summarizeToolRuns(messages),
        ),
      });
      // interrupt: keep lock + pending
    }

    return turn;
  } catch (error) {
    await releaseSessionLock(db, input.userId, input.sessionId).catch(
      () => undefined,
    );
    const message = userSafeErrorMessage(error, 'Chat agent failed');
    return {
      kind: 'error',
      message,
      ...(isInternalParseError(error) ? { code: CHAT_REPLY_FAILED_CODE } : {}),
    };
  }
}


function fallbackFromResults(
  decision: HitlCheckpoint['decision'],
  interruptId: string,
  toolResults: HitlToolResult[],
  language: ChatLanguage = 'en',
): ChatResponsePayload {
  if (decision === 'expire') {
    return {
      type: 'text',
      message: t('approvalExpired', language),
      data: { expired: true, interruptId },
    };
  }
  if (decision === 'reject') {
    return {
      type: 'text',
      message: t('changesRejected', language),
      data: { interruptId },
    };
  }
  const cardEvents: ToolCardEvent[] = toolResults
    .filter((result) => result.cardType)
    .map((result) => ({
      toolName: result.name,
      cardType: result.cardType as string,
      data: result.cardData ?? {},
    }));
  const card = aggregateCard(cardEvents);
  const detail = toolResults
    .map((result) => result.content)
    .filter(Boolean)
    .join('\n')
    .slice(0, 1500);
  return {
    type: card.type,
    message: detail
      ? `I applied the approved changes, but could not write a summary. ${detail}`
      : 'I applied the approved changes, but could not write a summary.',
    data: { ...card.data, interruptId },
  };
}

function outcomeFromCheckpoint(checkpoint: HitlCheckpoint): AgentTurnResult {
  if (!checkpoint.response || checkpoint.httpStatus >= 400) {
    return {
      kind: 'error',
      message: checkpoint.response?.message ?? 'Resume failed',
      status: checkpoint.httpStatus || 500,
      code: checkpoint.errorCode ?? ErrorCodes.ERROR,
    };
  }
  return { kind: 'complete', response: checkpoint.response };
}

function checkpointAllows(
  requested: string | undefined,
  checkpoint: HitlCheckpoint,
): boolean {
  if (!requested) return true;
  return requested === checkpoint.interruptId;
}

async function persistResumeOutcome(
  db: D1Database,
  input: { userId: string; sessionId: string },
  claimToken: string,
  checkpoint: HitlCheckpoint,
): Promise<void> {
  const saved: HitlCheckpoint = { ...checkpoint, phase: 'results_saved' };
  await saveHitlResultsAndClearPending(
    db,
    input.userId,
    input.sessionId,
    claimToken,
    saved,
  );
  if (checkpoint.response) {
    await insertHitlOutcomeMessage(db, {
      interruptId: checkpoint.interruptId,
      decision: checkpoint.decision,
      userId: input.userId,
      sessionId: input.sessionId,
      content: checkpoint.response.message,
      responseType: checkpoint.response.type,
      cardData:
        Object.keys(checkpoint.response.data).length > 0
          ? checkpoint.response.data
          : undefined,
    });
  }
  await finishHitlCheckpoint(db, input.userId, input.sessionId, claimToken, {
    ...checkpoint,
    phase: 'complete',
  });
}

async function dismissExpiredPending(
  env: Env,
  userId: string,
  sessionId: string,
  pending: PendingInterrupt,
): Promise<boolean> {
  const token = crypto.randomUUID();
  const claimed = await claimPendingInterrupt(env.DB, userId, sessionId, token);
  if (!claimed) return false;
  const interruptId = interruptIdOf(pending);
  const response = fallbackFromResults('expire', interruptId, [], pendingLanguage(pending));
  await persistResumeOutcome(env.DB, { userId, sessionId }, token, {
    interruptId,
    phase: 'complete',
    decision: 'expire',
    toolResults: [],
    httpStatus: 200,
    response,
  });
  return true;
}

export async function resumeAgentTurn(
  env: Env,
  input: {
    userId: string;
    sessionId: string;
    decision: 'approve' | 'reject';
    note?: string;
    interruptId?: string;
    /** Optional client reply language; else the pending turn's language. */
    language?: string;
  },
  deps?: AgentDeps,
): Promise<AgentTurnResult> {
  const db = env.DB;
  const complete = deps?.completeChat ?? completeChat;
  const execute = deps?.executeTool ?? executeTool;
  const requested = input.interruptId?.trim() || undefined;

  const session = await getSessionForUser(db, input.userId, input.sessionId);
  if (!session) {
    return {
      kind: 'error',
      message: 'Session not found',
      status: 404,
      code: ErrorCodes.NOT_FOUND,
    };
  }

  const pending = await getPendingInterrupt(db, input.userId, input.sessionId);
  const checkpoint = parseHitlCheckpoint(session.hitl_checkpoint_json);

  if (pending && requested && requested !== interruptIdOf(pending)) {
    return {
      kind: 'error',
      message: 'interruptId does not match the pending action',
      status: 409,
      code: ErrorCodes.INTERRUPT_MISMATCH,
    };
  }

  if (!pending) {
    if (checkpoint?.phase === 'complete' && checkpointAllows(requested, checkpoint)) {
      return outcomeFromCheckpoint(checkpoint);
    }
    if (checkpoint && requested && requested !== checkpoint.interruptId) {
      return {
        kind: 'error',
        message: 'interruptId does not match the pending action',
        status: 409,
        code: ErrorCodes.INTERRUPT_MISMATCH,
      };
    }
    if (checkpoint?.phase === 'results_saved') {
      const token = crypto.randomUUID();
      const reclaimed = await reclaimStaleHitlClaim(
        db,
        input.userId,
        input.sessionId,
        token,
      );
      if (!reclaimed) {
        return {
          kind: 'error',
          message: 'This approval is already being applied.',
          status: 409,
          code: ErrorCodes.RESUME_IN_PROGRESS,
        };
      }
      const response = fallbackFromResults(
        checkpoint.decision,
        checkpoint.interruptId,
        checkpoint.toolResults ?? [],
        normalizeChatLanguage(input.language) ?? 'en',
      );
      const done: HitlCheckpoint = {
        ...checkpoint,
        phase: 'complete',
        httpStatus: 200,
        response,
      };
      await insertHitlOutcomeMessage(db, {
        interruptId: checkpoint.interruptId,
        decision: checkpoint.decision,
        userId: input.userId,
        sessionId: input.sessionId,
        content: response.message,
        responseType: response.type,
        cardData: withToolsRun(
          response.data,
          summarizeToolRuns(
            (checkpoint.toolResults ?? []).map((r) => ({
              role: 'tool' as const,
              tool_call_id: r.id,
              name: r.name,
              content: r.content,
            })),
          ),
        ),
      });
      await finishHitlCheckpoint(db, input.userId, input.sessionId, token, done);
      return { kind: 'complete', response };
    }
    return {
      kind: 'error',
      message: t('approvalHandled', resolveChatLanguage(input.language, [])),
      status: 404,
      code: ErrorCodes.NO_PENDING_ACTION,
    };
  }

  const claimToken = crypto.randomUUID();
  const claimed = await claimPendingInterrupt(
    db,
    input.userId,
    input.sessionId,
    claimToken,
  );
  if (!claimed) {
    const again = await getSessionForUser(db, input.userId, input.sessionId);
    const againCheckpoint = parseHitlCheckpoint(again?.hitl_checkpoint_json);
    if (
      againCheckpoint?.phase === 'complete' &&
      checkpointAllows(requested, againCheckpoint)
    ) {
      return outcomeFromCheckpoint(againCheckpoint);
    }
    const lockedAt = again?.locked_at ?? null;
    const stale =
      lockedAt != null &&
      lockedAt < nowUnixSeconds() - 90 &&
      again?.pending_claim_token;
    if (stale) {
      const token = crypto.randomUUID();
      const reclaimed = await reclaimStaleHitlClaim(
        db,
        input.userId,
        input.sessionId,
        token,
      );
      if (reclaimed) {
        const interruptId = interruptIdOf(pending);
        const response = {
          type: 'text',
          message: t('approvalInterrupted', normalizeChatLanguage(input.language) ?? 'en'),
          data: { interruptId },
        };
        await persistResumeOutcome(db, input, token, {
          interruptId,
          phase: 'complete',
          decision: 'reject',
          toolResults: [],
          httpStatus: 200,
          response,
        });
        return { kind: 'complete', response };
      }
    }
    return {
      kind: 'error',
      message: 'This approval is already being applied.',
      status: 409,
      code: ErrorCodes.RESUME_IN_PROGRESS,
    };
  }

  const interruptId = interruptIdOf(pending);
  const expired = isPendingExpired(pending);
  const decision: HitlCheckpoint['decision'] = expired
    ? 'expire'
    : input.decision;

  const toolCalls: ParsedToolCall[] = pending.toolCalls.map((tc) => ({
    id: tc.id,
    name: tc.name,
    arguments: tc.arguments,
  }));

  if (decision === 'approve') {
    // Safety net: args are validated before the approval card too, but rows
    // stored before that check (or a schema change) are re-checked here.
    const argErrors = toolCalls.flatMap((tc) =>
      validateToolArgs(tc.name, tc.arguments),
    );
    if (argErrors.length) {
      const message = argErrors.slice(0, 5).join('; ');
      const response = { type: 'text', message, data: { interruptId } };
      await persistResumeOutcome(db, input, claimToken, {
        interruptId,
        phase: 'complete',
        decision: 'reject',
        toolResults: [],
        httpStatus: 400,
        errorCode: ErrorCodes.TOOL_ARGS_INVALID,
        response,
      });
      return {
        kind: 'error',
        message,
        status: 400,
        code: ErrorCodes.TOOL_ARGS_INVALID,
      };
    }
    const missing = await recheckMutatingTargets(db, input.userId, toolCalls);
    if (missing.length) {
      const message =
        'Some items are no longer available, so nothing was changed.';
      const response = {
        type: 'text',
        message,
        data: { interruptId, missing },
      };
      await persistResumeOutcome(db, input, claimToken, {
        interruptId,
        phase: 'complete',
        decision: 'reject',
        toolResults: [],
        httpStatus: 409,
        errorCode: ErrorCodes.TARGET_MISSING,
        response,
      });
      return {
        kind: 'error',
        message,
        status: 409,
        code: ErrorCodes.TARGET_MISSING,
      };
    }
  }

  if (decision === 'expire') {
    const response = fallbackFromResults('expire', interruptId, [], uiLanguageOf(input.language, pendingLanguage(pending, input.language)));
    await persistResumeOutcome(db, input, claimToken, {
      interruptId,
      phase: 'complete',
      decision: 'expire',
      toolResults: [],
      httpStatus: 200,
      response,
    });
    return { kind: 'complete', response };
  }

  const messages = pendingToMessages(pending.messages);
  const cardEvents: ToolCardEvent[] = [];
  let toolResults: HitlToolResult[] = [];
  try {
    if (decision === 'approve') {
      toolResults = await appendToolResults(
        db,
        input.userId,
        messages,
        toolCalls,
        cardEvents,
        { execute: bindLanguage(execute, pendingLanguage(pending, input.language), env) },
      );
    } else {
      toolResults = await appendToolResults(
        db,
        input.userId,
        messages,
        toolCalls,
        cardEvents,
        { skipMutating: true, execute: bindLanguage(execute, pendingLanguage(pending, input.language), env) },
      );
      messages.push({
        role: 'user',
        content: input.note?.trim()
          ? `I rejected the proposed changes. Note: ${input.note.trim()}`
          : 'I rejected the proposed changes. Please acknowledge briefly.',
      });
    }

    const partial: HitlCheckpoint = {
      interruptId,
      phase: 'results_saved',
      decision,
      toolResults,
      httpStatus: 200,
    };
    await saveHitlResultsAndClearPending(
      db,
      input.userId,
      input.sessionId,
      claimToken,
      partial,
    );

    let response: ChatResponsePayload;
    try {
      if (decision === 'approve') {
        const continued = await continueAfterApproval(
          env,
          db,
          input.userId,
          input.sessionId,
          messages,
          cardEvents,
          complete,
          execute,
          pendingLanguage(pending, input.language),
          pending.profile ?? 'chat',
          uiLanguageOf(input.language, pendingLanguage(pending, input.language)),
        );
        if (continued.kind === 'interrupt') {
          // The model needs another approved step (e.g. planMeals after createRecipe).
          // Store the new pending interrupt first (claim token still held), then
          // finish this checkpoint, which releases the claim.
          await setPendingInterrupt(
            db,
            input.userId,
            input.sessionId,
            continued.pending,
          );
          response = {
            type: 'interrupt',
            message: continued.message,
            data: {
              sessionId: input.sessionId,
              interruptId: interruptIdOf(continued.pending),
              expiresAt: expiresAtOf(continued.pending),
              pendingTools: continued.pending.pendingTools,
              ...(continued.priorCard.type !== 'text'
                ? { priorCard: continued.priorCard }
                : {}),
            },
          };
        } else {
          response = continued.response;
        }
      } else {
        response = await finalizeText(
          env,
          messages,
          cardEvents,
          complete,
          pending.profile ?? 'chat',
          pendingLanguage(pending, input.language),
        );
      }
      if (decision === 'reject' && response.type !== 'text') {
        const readOnlyEvents = cardEvents.filter(
          (event) => !isMutatingTool(event.toolName),
        );
        const card = aggregateCard(readOnlyEvents);
        response.type = card.type;
        response.data = card.data;
      }
    } catch {
      response = fallbackFromResults(decision, interruptId, toolResults, uiLanguageOf(input.language, pendingLanguage(pending, input.language)));
    }

    await insertHitlOutcomeMessage(db, {
      interruptId,
      decision,
      userId: input.userId,
      sessionId: input.sessionId,
      content: response.message,
      responseType: response.type,
      cardData: withToolsRun(response.data, summarizeToolRuns(messages)),
    });
    await finishHitlCheckpoint(db, input.userId, input.sessionId, claimToken, {
      ...partial,
      phase: 'complete',
      httpStatus: 200,
      response,
    });
    return { kind: 'complete', response };
  } catch (error) {
    await releaseSessionLock(db, input.userId, input.sessionId).catch(
      () => undefined,
    );
    const message = userSafeErrorMessage(error, 'Resume failed');
    return { kind: 'error', message, status: 500, code: ErrorCodes.INTERNAL };
  }
}
