import type { Env } from '../env';
import {
  CHAT_REPLY_FAILED_CODE,
  isInternalParseError,
  userSafeErrorMessage,
} from '../lib/safe-error';
import { formatSseEvent, sseResponse } from '../lib/sse';
import { runAgentTurn } from './agent-loop';
import { maybeAutoTitleSession } from './auto-title';

type StreamChatInput = {
  userId: string;
  sessionId: string;
  message: string;
  clientLocalDate?: string;
  isGuest?: boolean;
  /** Optional client reply language (language tag). */
  language?: string;
};

function chunkText(text: string, size = 24): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

export function streamCookingChat(env: Env, input: StreamChatInput): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  const writeEvent = async (event: string, data: string) => {
    await writer.write(encoder.encode(formatSseEvent(event, data)));
  };

  void (async () => {
    try {
      // Tell the client which session this turn belongs to so follow-up messages
      // reuse it (otherwise a client without a session id spawns a new one per turn).
      await writeEvent(
        'session',
        JSON.stringify({ sessionId: input.sessionId }),
      );
      await writeEvent(
        'status',
        JSON.stringify({ message: 'Thinking about your meal…' }),
      );

      const turn = await runAgentTurn(env, {
        userId: input.userId,
        sessionId: input.sessionId,
        message: input.message,
        clientLocalDate: input.clientLocalDate,
        isGuest: input.isGuest,
        language: input.language,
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

      for (const token of chunkText(turn.response.message)) {
        await writeEvent('token', JSON.stringify(token));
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
        await writer.close();
      } catch {
        // already closed
      }
    }
  })();

  return sseResponse(readable);
}
