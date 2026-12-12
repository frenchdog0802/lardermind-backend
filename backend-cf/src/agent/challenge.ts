import type { LlmMessage } from '../lib/llm-chat';
import type { ChatLanguage } from './language';
import type { ToolExecResult } from './tools/execute';
import { historyHasEvidence } from './tool-runs';

/**
 * "Did you really check?" turns. The server (not the model) re-reads the relevant stored data
 * before the model answers, so the model reports current data instead of caving to pressure
 * and retracting correct earlier answers.
 */

type Topic = 'recipes' | 'shopping' | 'plan' | 'pantry';

const TOPIC_PATTERNS: Array<[Topic, RegExp]> = [
  ['recipes', /recipe|食譜|食谱|receta|recette|rezept|レシピ|ingredient|食材|材料/i],
  ['shopping', /shopping|grocer|購物|购物|買い物|compras|courses|einkauf|(?:^|\W)list\b|清單|清单/i],
  ['plan', /meal ?plan|calendar|schedul|行事曆|行事历|餐單|calendario|calendrier|kalender|カレンダー|planned/i],
  ['pantry', /pantry|庫存|库存|despensa|garde-manger|vorrat|パントリー/i],
];

function topicsIn(text: string): Topic[] {
  return TOPIC_PATTERNS.filter(([, re]) => re.test(text)).map(([topic]) => topic);
}

const textOf = (m: LlmMessage): string => (typeof m.content === 'string' ? m.content : '');

/** Per-language labels: [recipes, shopping, plan, pantry, ingredients, steps, empty, intro]. */
const L: Record<
  ChatLanguage,
  {
    thing: Record<Topic, string>;
    ingredients: string;
    steps: string;
    empty: string;
    intro: (thing: string) => string;
  }
> = {
  en: {
    thing: { recipes: 'saved recipes', shopping: 'shopping list', plan: 'Calendar', pantry: 'Pantry' },
    ingredients: 'Ingredients',
    steps: 'Steps',
    empty: 'nothing saved yet',
    intro: (t) => `I just checked your ${t}:`,
  },
  zh: {
    thing: { recipes: '食譜', shopping: '購物清單', plan: '行事曆', pantry: '庫存' },
    ingredients: '食材',
    steps: '步驟',
    empty: '目前沒有資料',
    intro: (t) => `我剛剛查看了你的${t}:`,
  },
  es: {
    thing: { recipes: 'recetas guardadas', shopping: 'lista de compras', plan: 'Calendario', pantry: 'Despensa' },
    ingredients: 'Ingredientes',
    steps: 'Pasos',
    empty: 'todavía no hay nada guardado',
    intro: (t) => `Acabo de revisar tu ${t}:`,
  },
  fr: {
    thing: { recipes: 'recettes enregistrées', shopping: 'liste de courses', plan: 'Calendrier', pantry: 'Garde-manger' },
    ingredients: 'Ingrédients',
    steps: 'Étapes',
    empty: 'rien d’enregistré pour l’instant',
    intro: (t) => `Je viens de vérifier votre ${t} :`,
  },
  de: {
    thing: { recipes: 'gespeicherten Rezepte', shopping: 'Einkaufsliste', plan: 'Kalender', pantry: 'Vorrat' },
    ingredients: 'Zutaten',
    steps: 'Schritte',
    empty: 'noch nichts gespeichert',
    intro: (t) => `Ich habe gerade Ihre ${t} geprüft:`,
  },
  ja: {
    thing: { recipes: '保存したレシピ', shopping: '買い物リスト', plan: 'カレンダー', pantry: 'パントリー' },
    ingredients: '材料',
    steps: '手順',
    empty: 'まだ何もありません',
    intro: (t) => `今、${t}を確認しました:`,
  },
};

export type ForcedRead = {
  /** Intro line of the first section, e.g. "I just checked your saved recipes:". */
  intro: string;
  /** Deterministic reply built only from the fresh results (used when the model keeps retracting). */
  template: string;
  /** Identifying strings of the fresh data (names), used to check a cleaned-up reply still has data. */
  keys: string[];
};

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function parse(content: string): Record<string, unknown> | null {
  try {
    const d = rec(JSON.parse(content));
    return typeof d.error === 'string' ? null : d;
  } catch {
    return null;
  }
}
function qtyLabel(i: Record<string, unknown>): string {
  const q = typeof i.quantity === 'number' ? ` ${i.quantity}` : '';
  const u = typeof i.unit === 'string' && i.unit && q ? ` ${i.unit}` : '';
  return `${q}${u}`;
}

/** Topics to re-read for a challenge: the challenge's own words, else the last reply, else defaults. */
export function challengeTopics(messages: LlmMessage[], userMessage: string): Topic[] {
  const history = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant');
  const fromUser = topicsIn(userMessage);
  if (fromUser.length) return fromUser;
  const fromReply = lastAssistant ? topicsIn(textOf(lastAssistant)) : [];
  if (fromReply.length) return fromReply;
  const anywhere = history.some((m) => topicsIn(textOf(m)).length > 0) || historyHasEvidence(messages);
  return anywhere ? ['recipes', 'shopping'] : [];
}

type Runner = (name: string, args: Record<string, unknown>) => Promise<ToolExecResult>;

/**
 * Re-read stored data the way the model would (tool_use + tool_result messages appended to
 * `messages`, so they are recorded in _toolsRun like any lookup) and build the fallback reply.
 * Returns null when there is nothing to re-read or every read failed.
 */
export async function runForcedRead(
  messages: LlmMessage[],
  userMessage: string,
  language: ChatLanguage,
  run: Runner,
  onStatus?: (tool: string) => void,
): Promise<ForcedRead | null> {
  const topics = challengeTopics(messages, userMessage);
  if (!topics.length) return null;
  const labels = L[language];
  const lastAssistant = textOf([...messages].reverse().find((m) => m.role === 'assistant') ?? {
    role: 'assistant',
  });

  let seq = 0;
  const batch = async (
    calls: Array<[string, Record<string, unknown>]>,
  ): Promise<Array<[string, Record<string, unknown> | null]>> => {
    const ids = calls.map(() => `forced_read_${++seq}`);
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: calls.map(([name, args], i) => ({
        id: ids[i]!,
        type: 'function' as const,
        function: { name, arguments: JSON.stringify(args) },
      })),
    });
    const out: Array<[string, Record<string, unknown> | null]> = [];
    for (let i = 0; i < calls.length; i++) {
      const [name, args] = calls[i]!;
      onStatus?.(name);
      let content: string;
      try {
        content = (await run(name, args)).content;
      } catch {
        content = JSON.stringify({ error: 'read failed' });
      }
      messages.push({ role: 'tool', tool_call_id: ids[i]!, name, content });
      out.push([name, parse(content)]);
    }
    return out;
  };

  const first: Array<[string, Record<string, unknown>]> = [];
  if (topics.includes('recipes')) first.push(['listMyRecipes', {}]);
  if (topics.includes('shopping')) first.push(['getShoppingList', {}]);
  if (topics.includes('plan')) first.push(['listMealPlans', {}]);
  if (topics.includes('pantry')) first.push(['listPantry', {}]);
  const results = new Map(await batch(first));

  const sections: Array<{ thing: string; body: string }> = [];
  const keys: string[] = [];

  const list = results.get('listMyRecipes');
  if (list) {
    const recipes = arr(list.recipes).map(rec);
    const lower = lastAssistant.toLowerCase();
    let chosen = recipes.filter(
      (r) => typeof r.meal_name === 'string' && r.meal_name && lower.includes(r.meal_name.toLowerCase()),
    );
    if (!chosen.length && recipes.length === 1) chosen = recipes;
    chosen = chosen.slice(0, 3);
    const detailed = new Map<string, Record<string, unknown>>();
    if (chosen.length) {
      const details = await batch(chosen.map((r) => ['getRecipeDetails', { recipeId: String(r.id) }]));
      details.forEach(([, d], i) => {
        const recipe = d ? rec(d.recipe) : null;
        if (recipe && chosen[i]) detailed.set(String(chosen[i]!.id), recipe);
      });
    }
    const blocks = recipes.slice(0, 20).map((r) => {
      const name = String(r.meal_name ?? '');
      if (name) keys.push(name);
      const d = detailed.get(String(r.id));
      if (!d) return `- ${name}`;
      const ing = arr(d.ingredients).map(rec).map((i) => `  - ${String(i.name ?? '')}${qtyLabel(i)}`);
      const steps = arr(d.instructions).map((s, n) => `  ${n + 1}. ${String(s)}`);
      return [
        `**${name}**`,
        ing.length ? `${labels.ingredients}:\n${ing.join('\n')}` : '',
        steps.length ? `${labels.steps}:\n${steps.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    });
    sections.push({ thing: labels.thing.recipes, body: blocks.join('\n\n') || labels.empty });
  }

  const shop = results.get('getShoppingList');
  if (shop) {
    const items = arr(shop.items).map(rec);
    for (const i of items) if (typeof i.name === 'string') keys.push(i.name);
    sections.push({
      thing: labels.thing.shopping,
      body: items.map((i) => `- ${String(i.name ?? '')}${qtyLabel(i)}`).join('\n') || labels.empty,
    });
  }

  const plans = results.get('listMealPlans');
  if (plans) {
    const rows = arr(plans.plans).map(rec);
    for (const p of rows) if (typeof p.meal_name === 'string') keys.push(p.meal_name);
    sections.push({
      thing: labels.thing.plan,
      body:
        rows
          .slice(0, 40)
          .map((p) => `- ${String(p.serving_date ?? '')} ${String(p.meal_type ?? '')}: ${String(p.meal_name ?? '')}`)
          .join('\n') || labels.empty,
    });
  }

  const pantry = results.get('listPantry');
  if (pantry) {
    const items = arr(pantry.items).map(rec);
    for (const i of items) if (typeof i.name === 'string') keys.push(i.name);
    sections.push({
      thing: labels.thing.pantry,
      body: items.map((i) => `- ${String(i.name ?? '')}${qtyLabel(i)}`).join('\n') || labels.empty,
    });
  }

  if (!sections.length) return null;
  return {
    intro: labels.intro(sections[0]!.thing),
    template: sections.map((s) => `${labels.intro(s.thing)}\n${s.body}`).join('\n\n'),
    keys,
  };
}

/** System instruction added for the challenge turn after the fresh read. */
export function challengeInstruction(forced: ForcedRead): string {
  return `The user is asking whether you checked. You have JUST read the data fresh (see the lookup results above). Start with "${forced.intro}" and state the current data. Do NOT say anything about what earlier replies did or did not check, do not apologise, do not say you made anything up. Everything in earlier assistant messages was produced with real lookups; never doubt or disown it.`;
}

/** Cleaned-up retraction fallback: keep the model's text only when it still carries the fresh data. */
export function hasFreshData(text: string, forced: ForcedRead): boolean {
  const lower = text.toLowerCase();
  return forced.keys.length === 0 || forced.keys.some((k) => lower.includes(k.toLowerCase()));
}
