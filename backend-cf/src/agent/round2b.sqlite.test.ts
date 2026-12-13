// Round 2B: guest mode (no approval cards), weekday table, kitchen rounding, servings,
// merged plan+shopping card, and internal-note echo stripping (streaming and non-streaming).
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createSession, getRecentMessagesForModel, getPendingInterrupt } from '../db/chat';
import { upsertPreferences } from '../db/preferences';
import { getRecipeDto, listRecipes } from '../db/recipe';
import { parseHouseholdSize, roundKitchenQuantity } from '../db/units';
import type { Env } from '../env';
import type { ChatCompletionResult, LlmMessage } from '../lib/llm-chat';
import { runAgentTurn, type CompleteChatFn, type ExecuteToolFn } from './agent-loop';
import { executeTool } from './tools/execute';
import { LeakedNoteStreamFilter, stripLeakedNotes } from './tool-runs';
import { buildCookingAssistantSystemPrompt, buildUpcomingDaysTable } from './system-prompt';
import { cookingToolsForGuest } from './tools/definitions';
import { GUEST_TOOL_ALLOWLIST } from './tools/guest-allowlist';
import type { ChatLanguage } from './language';

const U = 'u-2b';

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
function scripted(steps: Array<(m: LlmMessage[]) => ChatCompletionResult>, chunk = 0) {
  const seen: Array<{ messages: LlmMessage[]; toolNames: string[] }> = [];
  const complete: CompleteChatFn = async ({ messages, tools, onTextDelta }) => {
    seen.push({ messages: messages.map((m) => ({ ...m })), toolNames: (tools ?? []).map((t) => t.function.name) });
    const res = (steps.shift() ?? (() => text('(script exhausted)')))(messages);
    if (onTextDelta && res.content) {
      const size = chunk || res.content.length;
      for (let i = 0; i < res.content.length; i += size) onTextDelta(res.content.slice(i, i + size));
    }
    return res;
  };
  return { complete, seen };
}

async function setup() {
  const h = createSqliteD1();
  h.sqlite.exec(
    `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}', 'A', 'B', 'A B', 'b2@x.com', 'g2b')`,
  );
  const s = await createSession(h.db, U);
  return { ...h, env: { DB: h.db, CHAT_RECURSION_LIMIT: '8' } as unknown as Env, sessionId: s.id };
}

const neverExecute: ExecuteToolFn = async () => {
  throw new Error('mutating tool must not execute for a guest');
};

describe('guest mode never produces approval cards', () => {
  it('offers guests read-only tools only', () => {
    const names = cookingToolsForGuest(GUEST_TOOL_ALLOWLIST).map((t) => t.function.name);
    expect(names).not.toContain('createRecipe');
    expect(names).not.toContain('addPantryItems');
    expect(names).not.toContain('planMeals');
  });

  for (const streaming of [false, true]) {
    it(`guest asking to plan and save gets no interrupt (${streaming ? 'stream' : 'non-stream'} path)`, async () => {
      const { env, db, sessionId } = await setup();
      const llm = scripted([
        // The model tries mutating tools anyway.
        () =>
          calls(
            ['c1', 'createRecipe', { meal_name: 'Pasta', ingredients: [], instructions: ['Boil'] }],
            ['c2', 'planMeals', { meals: [{ meal_name: 'Pasta', meal_type: 'dinner', serving_date: '2026-12-12' }] }],
          ),
        () => text('Here is your plan: Pasta. Sign up free to save these recipes and your plan.'),
      ]);
      const tokens: string[] = [];
      const turn = await runAgentTurn(
        env,
        {
          userId: U,
          sessionId,
          message: 'plan my week and save the recipes',
          isGuest: true,
          ...(streaming ? { stream: { onTextDelta: (t: string) => tokens.push(t) } } : {}),
        },
        { completeChat: llm.complete, executeTool: neverExecute },
      );
      expect(turn.kind).toBe('complete');
      expect(await getPendingInterrupt(db, U, sessionId)).toBeNull();
      // Only the two scripted rounds: no forced-tool nudge for a guest.
      expect(llm.seen).toHaveLength(2);
      const toolMsgs = llm.seen[1]!.messages.filter((m) => m.role === 'tool');
      expect(toolMsgs).toHaveLength(2);
      for (const m of toolMsgs) expect(String(m.content)).toContain('signup_required');
      if (turn.kind === 'complete') expect(turn.response.type).toBe('text');
    });
  }

  it('guest prompt tail says nothing can be saved; member prompt does not', () => {
    const base = { todayLocalDate: '2026-12-12', language: 'en' as ChatLanguage };
    const guest = buildCookingAssistantSystemPrompt({ ...base, isGuest: true });
    expect(guest).toMatch(/This user is a guest: nothing can be saved/);
    expect(guest).toMatch(/Sign up free to save these recipes and your plan/);
    expect(buildCookingAssistantSystemPrompt(base)).not.toMatch(/This user is a guest/);
  });

  it('runAgentTurn puts the guest line into the system prompt', async () => {
    const { env, sessionId } = await setup();
    const llm = scripted([() => text('hi')]);
    await runAgentTurn(env, { userId: U, sessionId, message: 'hello', isGuest: true }, { completeChat: llm.complete, executeTool: neverExecute });
    expect(String(llm.seen[0]!.messages[0]!.content)).toMatch(/This user is a guest/);
  });
});

describe('weekday table', () => {
  const expected: Record<ChatLanguage, string> = {
    en: '2026-12-12 = Saturday',
    zh: '2026-12-12 = Saturday (六)',
    es: '2026-12-12 = Saturday (Sábado)',
    fr: '2026-12-12 = Saturday (Samedi)',
    de: '2026-12-12 = Saturday (Samstag)',
    ja: '2026-12-12 = Saturday (土曜日)',
  };
  for (const [lang, row] of Object.entries(expected) as Array<[ChatLanguage, string]>) {
    it(`2026-12-12 is Saturday in ${lang}`, () => {
      const rows = buildUpcomingDaysTable('2026-12-12', lang);
      expect(rows).toHaveLength(14);
      expect(rows[0]).toBe(row);
      expect(rows[1]!.startsWith('2026-12-13 = Sunday')).toBe(true);
      expect(rows[13]!.startsWith('2026-12-25 = Friday')).toBe(true);
      const prompt = buildCookingAssistantSystemPrompt({ todayLocalDate: '2026-12-12', language: lang });
      expect(prompt).toContain(row);
      expect(prompt).toMatch(/never compute weekdays yourself/);
    });
  }

  it('crosses month/year boundaries and rejects invalid dates', () => {
    expect(buildUpcomingDaysTable('2026-12-30', 'en').slice(0, 4)).toEqual([
      '2026-12-30 = Wednesday',
      '2026-12-31 = Thursday',
      '2027-01-01 = Friday',
      '2027-01-02 = Saturday',
    ]);
    expect(buildUpcomingDaysTable('2026-13-40', 'en')).toEqual([]);
  });
});

describe('roundKitchenQuantity / household size', () => {
  it('rounds g/ml by magnitude', () => {
    expect(roundKitchenQuantity(52.5, 'ml')).toBe(55);
    expect(roundKitchenQuantity(4.3, 'g')).toBe(4);
    expect(roundKitchenQuantity(2.6, 'g')).toBe(3);
    expect(roundKitchenQuantity(0.3, 'g')).toBe(1);
    expect(roundKitchenQuantity(306, 'g')).toBe(310);
    expect(roundKitchenQuantity(4.3, 'g', 'up')).toBe(5);
    expect(roundKitchenQuantity(52.5, 'ml', 'up')).toBe(55);
    expect(roundKitchenQuantity(101, 'g', 'up')).toBe(105);
    expect(roundKitchenQuantity(201, 'g', 'up')).toBe(210);
    expect(roundKitchenQuantity(12, 'g')).toBe(12);
    expect(roundKitchenQuantity(37, 'g', 'up')).toBe(37);
    expect(roundKitchenQuantity(130, 'ml')).toBe(130);
    expect(roundKitchenQuantity(52.5, 'g')).toBe(55);
    expect(roundKitchenQuantity(12.4, 'ml')).toBe(12);
    expect(roundKitchenQuantity(50, 'g', 'up')).toBe(50);
  });
  it('rounds kg/l, spoons and counts', () => {
    expect(roundKitchenQuantity(1.1, 'kg')).toBe(1);
    expect(roundKitchenQuantity(1.1, 'kg', 'up')).toBe(1.25);
    expect(roundKitchenQuantity(0.01, 'l')).toBe(0.25);
    expect(roundKitchenQuantity(0.3, 'tsp')).toBe(0.25);
    expect(roundKitchenQuantity(1.4, 'tbsp')).toBe(1.5);
    expect(roundKitchenQuantity(0.5, 'pcs')).toBe(1);
    expect(roundKitchenQuantity(2.2, 'clove')).toBe(3);
    expect(roundKitchenQuantity(3, 'can', 'up')).toBe(3);
  });
  it('leaves unknown units and bad numbers alone', () => {
    expect(roundKitchenQuantity(1.234, 'bottle')).toBe(1.234);
    expect(roundKitchenQuantity(0, 'g')).toBe(0);
    expect(roundKitchenQuantity(Number.NaN, 'g')).toBeNaN();
  });
  it('parses household size from notes', () => {
    expect(parseHouseholdSize('family of 4, no pork')).toBe(4);
    expect(parseHouseholdSize('3 people')).toBe(3);
    expect(parseHouseholdSize('家裡有四口人')).toBe(4);
    expect(parseHouseholdSize('2人')).toBe(2);
    expect(parseHouseholdSize('likes spicy food')).toBeNull();
    expect(parseHouseholdSize('')).toBeNull();
  });
});

describe('planMeals: servings, rounding and merged shopping step', () => {
  const meals = (extra: Record<string, unknown> = {}) => ({
    meals: [
      {
        meal_name: 'Soy Chicken',
        meal_type: 'dinner',
        serving_date: '2026-12-12',
        ingredients: [
          { name: 'soy sauce', quantity: 52.5, unit: 'ml' },
          { name: 'black pepper', quantity: 2.6, unit: 'g' },
          { name: 'garlic', quantity: 0.5, unit: 'clove' },
        ],
        steps: ['Marinate', 'Roast'],
      },
    ],
    ...extra,
  });

  it('reports servings (2 by default) without a "Serves" step, rounds recipe amounts, adds shortages in the same result', async () => {
    const { db } = await setup();
    const res = await executeTool(db, U, 'planMeals', meals());
    const body = JSON.parse(res.content);
    expect(body.createdCount).toBe(1);
    const [r] = await listRecipes(db, U);
    const dto = (await getRecipeDto(db, U, r!.id))!;
    expect(dto.instructions).toEqual(['Marinate', 'Roast']);
    expect(body.servings).toBe(2);
    const q = Object.fromEntries(dto.ingredients.map((i) => [i.name, `${i.quantity} ${i.unit}`]));
    expect(q['soy sauce']).toBe('55 ml');
    expect(q['black pepper']).toBe('3 g');
    expect(q.garlic).toBe('1 clove');
    // One approval: plan + shopping inside a single multi_action card.
    expect(res.cardType).toBe('multi_action');
    const types = (res.cardData!.actions as Array<{ type: string }>).map((a) => a.type);
    expect(types).toEqual(['meal_plan_updated', 'shopping_list_updated']);
    expect(body.shoppingList.addedCount).toBe(3);
    const rows = db ? body.shoppingList.items : [];
    for (const it of rows) expect(Number.isInteger(it.quantity) || it.quantity % 0.25 === 0).toBe(true);
  });

  it('uses the household size from preferences', async () => {
    const { db } = await setup();
    await upsertPreferences(db, U, { householdNotes: 'family of 4' });
    const res = await executeTool(db, U, 'planMeals', meals({ addShortagesToShoppingList: false }));
    expect(JSON.parse(res.content).servings).toBe(4);
    const [r] = await listRecipes(db, U);
    expect((await getRecipeDto(db, U, r!.id))!.instructions).toEqual(['Marinate', 'Roast']);
  });

  it('addShortagesToShoppingList:false keeps the plain plan card', async () => {
    const { db } = await setup();
    const res = await executeTool(db, U, 'planMeals', meals({ addShortagesToShoppingList: false }));
    expect(res.cardType).toBe('meal_plan_updated');
    expect(JSON.parse(res.content).shoppingList).toBeUndefined();
  });

  it('shopping quantities round up', async () => {
    const { db } = await setup();
    const res = await executeTool(db, U, 'addItemsToShoppingList', {
      items: [
        { name: 'soy sauce', quantity: 52.5, unit: 'ml' },
        { name: 'onion', quantity: 0.5, unit: 'pcs' },
      ],
    });
    const items = JSON.parse(res.content).items as Array<{ name: string; quantity: number }>;
    expect(items.map((i) => i.quantity)).toEqual([55, 1]);
  });
});

describe('internal note echo is never shown or stored', () => {
  const echoes = [
    'Here is a plan.\n\n[Data sources for the reply above: preferences (no allergies/dislikes, assumeBasicSeasoning). Verified; do not mention this note.]',
    'Here is a plan.\n\n<internal_notes>\n[Data sources for the reply above: read preferences.]\n</internal_notes>',
    'Here is a plan.\n\n[Data sources for the reply above: preferences (no allergies/dislikes, assumeBasicSeasoning', // truncated
    'Here is a plan.\n\n<internal_notes>[Tool results from this turn (ground truth): recipe_created', // truncated
    'Here is a plan. [Data sour', // truncated marker start
  ];
  for (const echo of echoes) {
    for (const streaming of [false, true]) {
      it(`strips ${JSON.stringify(echo.slice(-30))} (${streaming ? 'stream' : 'non-stream'})`, async () => {
        const { env, db, sessionId } = await setup();
        const llm = scripted([() => text(echo)], 7);
        const tokens: string[] = [];
        const turn = await runAgentTurn(
          env,
          { userId: U, sessionId, message: 'plan', ...(streaming ? { stream: { onTextDelta: (t: string) => tokens.push(t) } } : {}) },
          { completeChat: llm.complete, executeTool: neverExecute },
        );
        expect(turn.kind === 'complete' && turn.response.message).toBe('Here is a plan.');
        if (streaming) {
          const shown = tokens.join('');
          expect(shown).not.toMatch(/Data sour|internal|Tool results|\[$/);
          expect(shown.trim()).toBe('Here is a plan.');
        }
        const rows = await getRecentMessagesForModel(db, U, sessionId);
        expect(rows.at(-1)!.content).toBe('Here is a plan.');
      });
    }
  }
});

describe('LeakedNoteStreamFilter / stripLeakedNotes', () => {
  const run = (chunks: string[]) => {
    const f = new LeakedNoteStreamFilter();
    return chunks.map((c) => f.push(c)).join('');
  };
  it('passes ordinary text, comparisons and links through unchanged', () => {
    expect(run(['a ', '< b and [link](http://x) ', 'ok'])).toBe('a < b and [link](http://x) ok');
    expect(run(['x [', 'Da', 'nger] y'])).toBe('x [Danger] y');
  });
  it('drops a note split across arbitrary chunks and resumes afterwards', () => {
    expect(run(['Hi ', '<inter', 'nal_notes>secret', ' more</internal', '_notes> bye'])).toBe('Hi  bye');
    expect(run(['Hi [Data sources for the reply a', 'bove: x] there'])).toBe('Hi  there');
  });
  it('holds back an undecided fragment at end of stream', () => {
    expect(run(['Hello [Tool res'])).toBe('Hello ');
  });
  it('stripLeakedNotes handles all forms and keeps normal text', () => {
    expect(stripLeakedNotes('a <internal_notes>x</internal_notes> b')).toBe('a  b');
    expect(stripLeakedNotes('Plain [text] and <b>')).toBe('Plain [text] and <b>');
    expect(stripLeakedNotes('Hi [Tool results from this turn (ground truth): x')).toBe('Hi');
  });
});
