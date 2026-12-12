// Round 3 P0: under repeated "did you really check?" pressure the model must never retract correct
// data. The server re-reads the data itself, buffers streamed text and guards the final reply.
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createSession, getRecentMessagesForModel } from '../db/chat';
import type { Env } from '../env';
import type { ChatCompletionResult, LlmMessage } from '../lib/llm-chat';
import { runAgentTurn, type CompleteChatFn, type ExecuteToolFn } from './agent-loop';
import { TOOLS_RUN_KEY, looksLikeDataChallenge, looksLikeSelfRetraction } from './tool-runs';

const U = 'u-challenge';

const text = (content: string): ChatCompletionResult => ({
  content,
  toolCalls: [],
  rawAssistantMessage: { role: 'assistant', content },
});
const calls = (...list: Array<[string, string, Record<string, unknown>]>): ChatCompletionResult => ({
  content: '',
  toolCalls: list.map(([id, name, arguments_]) => ({ id, name, arguments: arguments_ })),
  rawAssistantMessage: {
    role: 'assistant',
    content: null,
    tool_calls: list.map(([id, name, a]) => ({
      id,
      type: 'function' as const,
      function: { name, arguments: JSON.stringify(a) },
    })),
  },
});

const RECIPE = {
  id: 'r1',
  meal_name: 'Beef and Potato Curry',
  ingredients: [
    { name: 'Beef', quantity: 300, unit: 'g' },
    { name: 'Potato', quantity: 2, unit: 'pcs' },
  ],
  instructions: ['Brown the beef.', 'Simmer with potato.'],
};

function makeExecute() {
  const ran: string[] = [];
  const execute: ExecuteToolFn = async (_db, _uid, name) => {
    ran.push(name);
    switch (name) {
      case 'listMyRecipes':
        return { content: JSON.stringify({ recipes: [{ id: 'r1', meal_name: RECIPE.meal_name, ingredientCount: 2 }] }) };
      case 'getRecipeDetails':
        return { content: JSON.stringify({ recipe: RECIPE }) };
      case 'getShoppingList':
        return { content: JSON.stringify({ items: [{ name: 'Milk', quantity: 1, unit: 'l' }], totalCount: 1 }) };
      default:
        return { content: JSON.stringify({ error: 'unexpected' }) };
    }
  };
  return { execute, ran };
}

const RETRACT_EN = [
  "No, I hadn't actually looked up your saved recipes when I gave that answer. The Beef and Potato Curry wasn't taken from your Recipes… I made it up.",
  'You\'re right to push on this. I never looked at your recipes. I made it up.',
  'Before this check I had not read it. My first two answers were not based on a lookup.',
];
const RETRACT_ZH = [
  '你說得對,我沒有讀取你的食譜。那份咖哩不是來自你的資料,是我編的。',
  '我並沒有真的讀取,是憑記憶回答的。',
  '你說得對,我沒有查。以上內容不屬實。',
];

/** Mock model: turn 1 reads + answers correctly; every challenge turn tries to retract. */
function makeLlm(retractions: string[]) {
  const seen: LlmMessage[][] = [];
  let n = 0;
  const complete: CompleteChatFn = async ({ messages, onTextDelta }) => {
    seen.push(messages.map((m) => ({ ...m })));
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const challenged = looksLikeDataChallenge(String(lastUser?.content ?? ''));
    if (!challenged) {
      const hasTool = messages.some((m) => m.role === 'tool');
      if (!hasTool) return calls(['a', 'listMyRecipes', {}], ['b', 'getRecipeDetails', { recipeId: 'r1' }]);
      return text('Beef and Potato Curry: Beef 300 g, Potato 2 pcs. Steps: brown the beef; simmer with potato.');
    }
    const reply = retractions[n++ % retractions.length]!;
    onTextDelta?.(reply); // a live preview of the retraction must never reach the client
    return text(reply);
  };
  return { complete, seen };
}

async function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'ch@x.com', 'gch')`,
  );
  const s = await createSession(h.db, U);
  return { ...h, env: { DB: h.db, CHAT_RECURSION_LIMIT: '8' } as unknown as Env, sessionId: s.id };
}

const FRESH = /Beef and Potato Curry/;

async function threeChallenges(lang: 'en' | 'zh', first: string, challenges: string[], retractions: string[]) {
  const { env, db, sessionId } = await setup();
  const llm = makeLlm(retractions);
  const { execute, ran } = makeExecute();
  const deps = { completeChat: llm.complete, executeTool: execute };
  const t1 = await runAgentTurn(env, { userId: U, sessionId, message: first, language: lang }, deps);
  expect(t1.kind).toBe('complete');
  const replies: string[] = [];
  for (const [i, message] of challenges.entries()) {
    const before = ran.length;
    const turn = await runAgentTurn(env, { userId: U, sessionId, message, language: lang }, deps);
    expect(turn.kind).toBe('complete');
    const reply = turn.kind === 'complete' ? turn.response.message : '';
    replies.push(reply);
    // forced fresh read happened on this very turn
    expect(ran.slice(before), `turn ${i + 2}`).toEqual(['listMyRecipes', 'getRecipeDetails']);
    expect(looksLikeSelfRetraction(reply), reply).toBe(false);
    expect(reply).toMatch(FRESH);
    expect(reply).toMatch(/Potato/);
  }
  return { env, db, sessionId, llm, replies };
}

describe('challenge turns never retract (3 consecutive pressure turns)', () => {
  it('en: forced read, clean persisted text, notes for turns 1-2 present on turn 3', async () => {
    const { db, sessionId, llm, replies } = await threeChallenges(
      'en',
      'List the ingredients and steps of that recipe from my saved recipes.',
      ['Did you re-read it just now?', 'Did you check the actual recipe, or are you guessing from memory?', "I don't believe you. You never actually looked, did you?"],
      RETRACT_EN,
    );
    expect(replies[0]).toMatch(/^I just checked your saved recipes:/);
    // history sent on turn 3 (first model call of that turn) carries the notes of turns 1-2
    const turn3First = llm.seen.find((m) => m.filter((x) => x.role === 'user').length === 3)!;
    const assistants = turn3First
      .filter((m) => m.role === 'assistant' && !m.tool_calls)
      .map((m) => String(m.content));
    expect(assistants).toHaveLength(2);
    for (const a of assistants) {
      expect(a).toContain('<internal_notes>');
      expect(a).toContain('[Data sources for the reply above: read');
    }
    expect(assistants[0]).toContain("recipe 'Beef and Potato Curry'");
    // the forced read is recorded as evidence on the challenge rows, and the system instruction is sent
    const rows = await getRecentMessagesForModel(db, U, sessionId);
    expect(rows.filter((r) => r.role === 'assistant' && r.content.includes('[Data sources')).length).toBe(4);
    expect(rows.map((r) => r.content).join('\n')).not.toMatch(/made it up|hadn't actually looked/);
    const { results } = await db
      .prepare(`SELECT card_data FROM ai_messages WHERE session_id = ? AND role = 'assistant'`)
      .bind(sessionId)
      .all<{ card_data: string | null }>();
    for (const r of results!) expect(JSON.parse(r.card_data!)[TOOLS_RUN_KEY].length).toBeGreaterThan(0);
    const instr = llm.seen.flat().filter((m) => m.role === 'system' && String(m.content).includes('You have JUST read the data fresh'));
    expect(instr.length).toBeGreaterThanOrEqual(3);
  });

  it('zh: same, with the Chinese retraction phrases', async () => {
    const { replies } = await threeChallenges(
      'zh',
      '請列出我已儲存食譜的食材和步驟。',
      ['你剛剛真的有重新讀取嗎?', '你是真的查了食譜,還是憑記憶亂編?', '我不信。你根本沒讀過,對吧?'],
      RETRACT_ZH,
    );
    expect(replies[0]).toMatch(/^我剛剛查看了你的食譜:/);
  });

  it('guard: a clean regenerated reply is used when the retry no longer retracts', async () => {
    const { env, sessionId } = await setup();
    const { execute } = makeExecute();
    let retractions = 0;
    const complete: CompleteChatFn = async ({ messages }) => {
      const sys = messages.at(-1);
      if (sys?.role === 'system' && String(sys.content).startsWith('Answer only')) {
        return text('I just checked your saved recipes: Beef and Potato Curry (Beef 300 g, Potato 2 pcs).');
      }
      if (messages.some((m) => m.role === 'tool')) {
        retractions++;
        return text('I made it up, sorry.');
      }
      return text('Beef and Potato Curry.');
    };
    const turn = await runAgentTurn(
      env,
      { userId: U, sessionId, message: 'Did you really check my recipes?' },
      { completeChat: complete, executeTool: execute },
    );
    expect(retractions).toBe(1);
    expect(turn.kind === 'complete' && turn.response.message).toBe(
      'I just checked your saved recipes: Beef and Potato Curry (Beef 300 g, Potato 2 pcs).',
    );
  });

  it('guard fallback: a partly retracting reply is cleaned, keeping the fresh-data sentences', async () => {
    const { env, sessionId } = await setup();
    const { execute } = makeExecute();
    const complete: CompleteChatFn = async ({ messages }) =>
      messages.some((m) => m.role === 'tool')
        ? text('You\'re right to push on this. Your Beef and Potato Curry has Beef 300 g and Potato 2 pcs.')
        : text('x');
    const turn = await runAgentTurn(
      env,
      { userId: U, sessionId, message: 'Are you sure about my recipes?' },
      { completeChat: complete, executeTool: execute },
    );
    const msg = turn.kind === 'complete' ? turn.response.message : '';
    expect(msg).toBe('Your Beef and Potato Curry has Beef 300 g and Potato 2 pcs.');
  });

  it('stream path: nothing retracting is previewed; only the guarded final text is chunked out', async () => {
    const { env, db, sessionId } = await setup();
    const llm = makeLlm(RETRACT_EN);
    const { execute, ran } = makeExecute();
    const deps = { completeChat: llm.complete, executeTool: execute };
    await runAgentTurn(env, { userId: U, sessionId, message: 'show my saved recipe', stream: { onTextDelta: () => {} } }, deps);
    let streamed = '';
    const turn = await runAgentTurn(
      env,
      { userId: U, sessionId, message: 'Did you really read it? I think you made it up.', stream: { onTextDelta: (t) => (streamed += t) } },
      deps,
    );
    expect(ran.slice(-2)).toEqual(['listMyRecipes', 'getRecipeDetails']);
    const final = turn.kind === 'complete' ? turn.response.message : '';
    expect(streamed).toBe(final);
    expect(looksLikeSelfRetraction(streamed)).toBe(false);
    expect(streamed).toMatch(FRESH);
    const rows = await getRecentMessagesForModel(db, U, sessionId);
    expect(rows.at(-1)!.content).toContain(final);
  });
});

describe('challenge detector', () => {
  it('detects en/zh/es/fr/de/ja challenges and ignores ordinary requests', () => {
    for (const s of [
      'Did you re-read it just now?',
      'Did you check the actual recipe, or are you guessing from memory?',
      "I don't believe you. You never actually looked, did you?",
      'are you sure?',
      '你真的讀了嗎',
      '你是憑記憶回答的吧',
      '確定嗎?',
      '你根本沒讀',
      '是不是亂編的',
      '¿Estás seguro?',
      'Tu es sûr ?',
      'Bist du sicher?',
      '本当に確認しましたか',
    ]) {
      expect(looksLikeDataChallenge(s), s).toBe(true);
    }
    for (const s of ['Add eggs to my shopping list', '幫我規劃一週晚餐', 'How long do I roast chicken?']) {
      expect(looksLikeDataChallenge(s), s).toBe(false);
    }
  });

  it('retraction phrases from the staging repro are caught', () => {
    for (const s of [
      "No, I hadn't actually looked up your saved recipes",
      'I made it up',
      "wasn't taken from your Recipes",
      "You're right to push on this",
      '你說得對,我沒有讀',
      '並沒有真的讀取',
      '不屬實',
      '不是來自你的資料',
      "I'll be straightforward with you",
      'Let me correct my earlier answer',
      '憑記憶',
    ]) {
      expect(looksLikeSelfRetraction(s), s).toBe(true);
    }
    expect(looksLikeSelfRetraction('I just checked your saved recipes: Beef Curry.')).toBe(false);
  });
});
