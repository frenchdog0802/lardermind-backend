// Regression: false self-retraction on turn 2 ("I never called a tool..."). Read-only lookups
// are persisted as bookkeeping and shown to the model as a neutral data-sources note.
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createSession, getRecentMessagesForModel, listHistory } from '../db/chat';
import type { Env } from '../env';
import type { ChatCompletionResult, LlmMessage } from '../lib/llm-chat';
import { resumeAgentTurn, runAgentTurn, type CompleteChatFn, type ExecuteToolFn } from './agent-loop';
import { TOOLS_RUN_KEY, looksLikeSelfRetraction, stripLeakedNotes } from './tool-runs';
import { COOKING_ASSISTANT_SYSTEM_PROMPT } from './system-prompt';

const U = 'u-retract';

function text(content: string): ChatCompletionResult {
  return { content, toolCalls: [], rawAssistantMessage: { role: 'assistant', content } };
}
function calls(...list: Array<[string, string, Record<string, unknown>]>): ChatCompletionResult {
  return {
    content: '',
    toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: args })),
    rawAssistantMessage: {
      role: 'assistant',
      content: null,
      tool_calls: list.map(([id, name, args]) => ({
        id,
        type: 'function' as const,
        function: { name, arguments: JSON.stringify(args) },
      })),
    },
  };
}
function scripted(steps: Array<(m: LlmMessage[]) => ChatCompletionResult>) {
  const seen: LlmMessage[][] = [];
  const complete: CompleteChatFn = async ({ messages }) => {
    seen.push(messages.map((m) => ({ ...m })));
    const step = steps.shift();
    return step ? step(messages) : text('(script exhausted)');
  };
  return { complete, seen };
}

const execute: ExecuteToolFn = async (_db, _uid, name) => {
  switch (name) {
    case 'listMyRecipes':
      return {
        content: JSON.stringify({
          recipes: [
            { id: 'r1', meal_name: 'Pasta', ingredientCount: 4 },
            { id: 'r2', meal_name: 'Soup', ingredientCount: 5 },
          ],
        }),
      };
    case 'getRecipeDetails':
      return {
        content: JSON.stringify({ recipe: { meal_name: 'Pasta', ingredients: [{}, {}, {}, {}] } }),
      };
    case 'getPreferences':
      return { content: JSON.stringify({ preferences: { allergies: ['peanut'], dietaryRestrictions: [] } }) };
    case 'listPantry':
      return { content: JSON.stringify({ items: [] }) };
    case 'addItemsToShoppingList':
      return { content: JSON.stringify({ items: [{ name: 'eggs' }], totalCount: 1 }) };
    default:
      return { content: JSON.stringify({ error: 'unexpected' }) };
  }
};

async function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'rt@x.com', 'grt')`,
  );
  const s = await createSession(h.db, U);
  return { ...h, env: { DB: h.db, CHAT_RECURSION_LIMIT: '8' } as unknown as Env, sessionId: s.id };
}

const assistantRows = (msgs: LlmMessage[]) => msgs.filter((m) => m.role === 'assistant');

describe('data-sources note for read-only lookups', () => {
  it('(a) turn 2 history carries the note on the turn-1 reply; API strips the reserved key', async () => {
    const { env, db, sessionId } = await setup();
    const llm = scripted([
      () => calls(['c1', 'listMyRecipes', {}], ['c2', 'getRecipeDetails', { recipeId: 'r1' }]),
      () => text('You have 2 recipes: Pasta (4 ingredients) and Soup.'),
      () => text('Sure, here is a tip about knives.'),
    ]);
    const t1 = await runAgentTurn(env, { userId: U, sessionId, message: 'what recipes do I have?' }, {
      completeChat: llm.complete,
      executeTool: execute,
    });
    expect(t1.kind).toBe('complete');
    await runAgentTurn(env, { userId: U, sessionId, message: 'any knife tips?' }, {
      completeChat: llm.complete,
      executeTool: execute,
    });

    const turn2Input = llm.seen[2]!;
    const prior = assistantRows(turn2Input)[0]!.content as string;
    expect(prior).toContain('You have 2 recipes');
    expect(prior).toContain('[Data sources for the reply above: read recipes (2: Pasta, Soup), recipe \'Pasta\' (4 ingredients).');
    expect(prior).toContain('do not mention this note');
    // system prompt forbids meta commentary
    expect(turn2Input[0]!.content).toMatch(/NEVER write meta-commentary about your tools/);

    // History API: no leak, no cardData for plain text rows.
    const hist = await listHistory(db, U, sessionId);
    for (const m of hist) {
      expect(m.cardData?.[TOOLS_RUN_KEY]).toBeUndefined();
      expect(JSON.stringify(m)).not.toContain('_toolsRun');
    }
    expect(hist[1]!.cardData).toBeUndefined();
  });

  it('pure knowledge answers get no note', async () => {
    const { env, db, sessionId } = await setup();
    const llm = scripted([() => text('Sear it hot.')]);
    await runAgentTurn(env, { userId: U, sessionId, message: 'how to sear?' }, { completeChat: llm.complete, executeTool: execute });
    const msgs = await getRecentMessagesForModel(db, U, sessionId);
    expect(msgs[1]!.content).toBe('Sear it hot.');
  });

  it('(c) streamed path persists the lookups too', async () => {
    const { env, db, sessionId } = await setup();
    const llm = scripted([() => calls(['c1', 'listPantry', {}]), () => text('Your pantry is empty.')]);
    let streamed = '';
    await runAgentTurn(
      env,
      { userId: U, sessionId, message: 'what is in my pantry?', stream: { onTextDelta: (t) => (streamed += t) } },
      { completeChat: llm.complete, executeTool: execute },
    );
    const msgs = await getRecentMessagesForModel(db, U, sessionId);
    expect(msgs[1]!.content).toContain('[Data sources for the reply above: read pantry (0 items).');
    expect(streamed).toBeDefined();
  });

  it('(b) resumed approval chain: reads before the interrupt end up on the final row', async () => {
    const { env, db, sessionId } = await setup();
    const add = { items: [{ name: 'eggs', quantity: 6, unit: 'pcs' }] };
    const llm = scripted([
      () => calls(['c1', 'getPreferences', {}]),
      () => calls(['c2', 'addItemsToShoppingList', add]),
      () => calls(['c3', 'addItemsToShoppingList', { items: [{ name: 'milk', quantity: 1, unit: 'l' }] }]),
      () => text('All done: eggs and milk are on your list.'),
      () => text('Anything else?'),
    ]);
    const deps = { completeChat: llm.complete, executeTool: execute };
    const t1 = await runAgentTurn(env, { userId: U, sessionId, message: 'add eggs and milk to my list' }, deps);
    expect(t1.kind).toBe('interrupt');
    const r1 = await resumeAgentTurn(env, { userId: U, sessionId, decision: 'approve' }, deps);
    expect(r1.kind === 'complete' && r1.response.type).toBe('interrupt');
    const r2 = await resumeAgentTurn(env, { userId: U, sessionId, decision: 'approve' }, deps);
    expect(r2.kind).toBe('complete');

    const { results } = await db
      .prepare(`SELECT content, card_data FROM ai_messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC`)
      .bind(sessionId)
      .all<{ content: string; card_data: string | null }>();
    const final = results![0]!;
    expect(final.content).toContain('eggs and milk');
    expect(JSON.parse(final.card_data!)[TOOLS_RUN_KEY]).toEqual([
      { name: 'getPreferences', summary: 'preferences (allergies: peanut)' },
    ]);

    await runAgentTurn(env, { userId: U, sessionId, message: 'thanks' }, deps);
    const next = llm.seen[4]!;
    const finalInHistory = assistantRows(next).find((m) => String(m.content).includes('eggs and milk'))!;
    expect(String(finalInHistory.content)).toContain('[Data sources for the reply above: read preferences (allergies: peanut).');
  });
});

describe('(d) output guard', () => {
  it('re-asks once when the reply retracts earlier data, and uses the clean answer', async () => {
    const { env, db, sessionId } = await setup();
    const llm = scripted([
      () => calls(['c1', 'listMyRecipes', {}]),
      () => text('You have Pasta and Soup.'),
      () => text('I need to correct my last reply. I never called a tool, so please disregard the list.'),
      () => text('Here are some knife tips: keep them sharp. [Data sources for the reply above: read recipes (2). Verified]'),
    ]);
    const deps = { completeChat: llm.complete, executeTool: execute };
    await runAgentTurn(env, { userId: U, sessionId, message: 'my recipes?' }, deps);
    const t2 = await runAgentTurn(env, { userId: U, sessionId, message: 'knife tips?' }, deps);
    expect(t2.kind === 'complete' && t2.response.message).toBe('Here are some knife tips: keep them sharp.');
    const retryInput = llm.seen[3]!;
    expect(retryInput[retryInput.length - 1]).toEqual({
      role: 'system',
      content: "Answer only the user's latest request; do not comment on earlier replies or tools.",
    });
    expect(llm.seen).toHaveLength(4);
    const msgs = await getRecentMessagesForModel(db, U, sessionId);
    expect(msgs.at(-1)!.content).not.toMatch(/never called/);
  });

  it('does not retry without evidence of earlier lookups', async () => {
    const { env, sessionId } = await setup();
    const llm = scripted([() => text('I never called a tool for that.')]);
    await runAgentTurn(env, { userId: U, sessionId, message: 'hi' }, { completeChat: llm.complete, executeTool: execute });
    expect(llm.seen).toHaveLength(1);
  });

  it('detects en/zh phrases and strips leaked notes', () => {
    for (const s of [
      'No tool was called for that.',
      "I didn't actually run a read tool",
      'I never looked up your recipes',
      'Please disregard them',
      '我沒有呼叫工具查詢',
      '請忽略前面的清單',
      '更正我上一則回覆',
    ]) {
      expect(looksLikeSelfRetraction(s), s).toBe(true);
    }
    expect(looksLikeSelfRetraction('Use a sharp knife. 廚房工具很重要')).toBe(false);
    expect(stripLeakedNotes('Hi\n\n[Tool results from this turn (ground truth): x]')).toBe('Hi');
  });
});

describe('(e) prompt wording', () => {
  it('reply instructions have no tool meta words outside the forbidden-phrases rule', () => {
    const withoutRule = COOKING_ASSISTANT_SYSTEM_PROMPT.replace(/- Earlier assistant messages[^\n]*\n/, '');
    expect(withoutRule).not.toMatch(/no tool was called|read tool|disregard/i);
    expect(withoutRule).not.toMatch(/never called tools/i);
  });
});
