// Early tool status: the status event is emitted as soon as the model starts a tool call
// (onToolStart) and is not repeated when the loop later reports the same tool.
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createSession } from '../db/chat';
import type { Env } from '../env';
import { runAgentTurn, type CompleteChatFn } from './agent-loop';

const U = 'u-early';

describe('early tool status', () => {
  it.each(['onToolStart', 'no onToolStart'])('emits one status for a HITL tool (%s)', async (mode) => {
    const h = createSqliteD1();
    h.sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'e@x.com', 'ge')`,
    );
    const session = await createSession(h.db, U);
    const env = { DB: h.db } as unknown as Env;
    const events: string[] = [];
    const complete: CompleteChatFn = async ({ onToolStart }) => {
      if (mode === 'onToolStart') {
        events.push('model-start-tool');
        onToolStart?.('planMeals');
      }
      events.push('model-done');
      const args = { meals: [{ meal_name: 'Soup', meal_type: 'dinner', serving_date: '2026-11-23' }] };
      return {
        content: '',
        toolCalls: [{ id: 'p1', name: 'planMeals', arguments: args }],
        rawAssistantMessage: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'p1', type: 'function', function: { name: 'planMeals', arguments: JSON.stringify(args) } }],
        },
      };
    };
    const turn = await runAgentTurn(
      env,
      {
        userId: U,
        sessionId: session.id,
        message: 'plan my meals for the week',
        chargeQuota: false,
        stream: { onStatus: (s) => events.push(`status:${s.tool}`) },
      },
      { completeChat: complete },
    );
    expect(turn.kind).toBe('interrupt');
    expect(events.filter((e) => e.startsWith('status:'))).toEqual(['status:planMeals']);
    if (mode === 'onToolStart') {
      expect(events.indexOf('status:planMeals')).toBeLessThan(events.indexOf('model-done'));
    }
  });
});
