import type { Env } from '../env';
import {
  CHAT_REPLY_FAILED_CODE,
  isInternalParseError,
  userSafeErrorMessage,
} from '../lib/safe-error';
import { formatSseEvent, sseResponse } from '../lib/sse';
import { runAgentTurn } from './agent-loop';
import { normalizeChatLanguage, resolveChatLanguage, t } from './language';
import { maybeAutoTitleSession } from './auto-title';

type StreamChatInput = {
  userId: string;
  sessionId: string;
  message: string;
  clientLocalDate?: string;
  isGuest?: boolean;
  /** Optional client reply language (language tag). */
  language?: string;
  /** Workers `ctx.waitUntil`: keeps the turn running (and persisted) if the client disconnects. */
  waitUntil?: (promise: Promise<unknown>) => void;
};

function chunkText(text: string, size = 24): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

/**
 * SSE contract (backward compatible; clients ignore events they do not know):
 *   session, status {tool?,message}, token "<text>", reset {} (legacy, no longer sent),
 *   session_title, interrupt, done, error.
 * `token` events are a live preview. `done` / `interrupt` carry the authoritative final
 * message; it always starts with the text already streamed (streamed text is never
 * discarded, rounds are joined with a "

" token), so clients can show it as-is.
 */
export function streamCookingChat(env: Env, input: StreamChatInput): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  // Writes are serialized through one promise chain so synchronous model callbacks keep
  // their order. A failed write (client gone) is swallowed: the turn must still finish
  // and be persisted.
  let chain: Promise<void> = Promise.resolve();
  const writeEvent = (event: string, data: string): Promise<void> => {
    chain = chain.then(() =>
      writer.write(encoder.encode(formatSseEvent(event, data))).catch(() => undefined),
    );
    return chain;
  };

  // Text streamed so far, to know whether the final reply was already shown.
  let streamedText = '';

  // Status text is a UI string: it follows the client UI language (`language`), falling back to the
  // message language. The reply language logic (runAgentTurn) is unchanged.
  const statusLanguage = normalizeChatLanguage(input.language) ?? resolveChatLanguage(undefined, [input.message]);

  const run = (async () => {
    try {
      // Tell the client which session this turn belongs to so follow-up messages
      // reuse it (otherwise a client without a session id spawns a new one per turn).
      await writeEvent(
        'session',
        JSON.stringify({ sessionId: input.sessionId }),
      );
      await writeEvent(
        'status',
        JSON.stringify({ message: t('thinking', statusLanguage) }),
      );

      const turn = await runAgentTurn(env, {
        userId: input.userId,
        sessionId: input.sessionId,
        message: input.message,
        clientLocalDate: input.clientLocalDate,
        isGuest: input.isGuest,
        language: input.language,
        stream: {
          onTextDelta: (text) => {
            streamedText += text;
            void writeEvent('token', JSON.stringify(text));
          },
          onStatus: (status) => {
            void writeEvent('status', JSON.stringify(status));
          },
        },
      });

      if (turn.kind === 'busy' || turn.kind === 'error' || turn.kind === 'quota') {
        await writeEvent(
          'error',
          JSON.stringify({
            message: turn.message,
            ...(turn.kind === 'error' && turn.code ? { code: turn.code } : {}),
          }),
        );
        return;
      }

      if (turn.kind === 'interrupt') {
        try {
          const titled = await maybeAutoTitleSession({
            env,
            db: env.DB,
            userId: input.userId,
            sessionId: input.sessionId,
            userMessage: input.message,
          });
          if (titled) {
            await writeEvent('session_title', JSON.stringify({ sessionId: input.sessionId, title: titled.title }));
          }
        } catch {
          // Title failures must not block the chat turn.
        }
        await writeEvent(
          'interrupt',
          JSON.stringify({
            type: 'interrupt',
            message: turn.message,
            data: turn.data,
          }),
        );
        return;
      }

      // Title only after a completed turn (no pending HITL) so Recents stay accurate.
      try {
        const titled = await maybeAutoTitleSession({
          env,
          db: env.DB,
          userId: input.userId,
          sessionId: input.sessionId,
          userMessage: input.message,
        });
        if (titled) {
          await writeEvent(
            'session_title',
            JSON.stringify({
              sessionId: input.sessionId,
              title: titled.title,
            }),
          );
        }
      } catch {
        // Title failures must not block the chat turn.
      }

      // Nothing was streamed live (non-streaming path, e.g. typed approval or a mocked
      // model): fall back to chunking the final text so clients still see progress.
      if (!streamedText) {
        for (const token of chunkText(turn.response.message)) {
          await writeEvent('token', JSON.stringify(token));
        }
      }

      await writeEvent(
        'done',
        JSON.stringify({
          type: turn.response.type,
          message: turn.response.message,
          data: turn.response.data,
        }),
      );
    } catch (error) {
      const message = userSafeErrorMessage(error, 'Chat stream failed');
      await writeEvent(
        'error',
        JSON.stringify({
          message,
          ...(isInternalParseError(error) ? { code: CHAT_REPLY_FAILED_CODE } : {}),
        }),
      );
    } finally {
      try {
        await chain;
        await writer.close();
      } catch {
        // already closed
      }
    }
  })();
  input.waitUntil?.(run);

  return sseResponse(readable);
}
