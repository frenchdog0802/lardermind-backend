import type { LlmMessage } from '../lib/llm-chat';
import { isMutatingTool } from './tools/hitl';
import type { ChatLanguage } from './language';
import { scrubFieldNames } from './field-names';

/** Reserved card_data key: read-only lookups a turn ran. Never exposed through the history API. */
export const TOOLS_RUN_KEY = '_toolsRun';

export type ToolRun = { name: string; summary: string };

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function names(list: unknown[], key: string, max = 8): string {
  const all = list
    .map((x) => rec(x)[key])
    .filter((n): n is string => typeof n === 'string' && n.length > 0);
  const shown = all.slice(0, max).join(', ');
  return all.length > max ? `${shown}, …` : shown;
}

/** One-line summary of a read-only tool result, or null when it failed / is not a read. */
export function summarizeToolResult(name: string, content: string): string | null {
  let data: Record<string, unknown>;
  try {
    data = rec(JSON.parse(content));
  } catch {
    return null;
  }
  if (typeof data.error === 'string') return null;
  switch (name) {
    case 'listMyRecipes': {
      const list = arr(data.recipes);
      const n = names(list, 'meal_name');
      return `recipes (${list.length}${n ? `: ${n}` : ''})`;
    }
    case 'getRecipeDetails': {
      const r = rec(data.recipe);
      const label = typeof r.meal_name === 'string' ? r.meal_name : 'recipe';
      return `recipe '${label}' (${arr(r.ingredients).length} ingredients)`;
    }
    case 'getPreferences': {
      const p = rec(data.preferences);
      const parts: string[] = [];
      const allergies = arr(p.allergies).filter((x) => typeof x === 'string');
      const diet = arr(p.dietaryRestrictions).filter((x) => typeof x === 'string');
      if (allergies.length) parts.push(`allergies: ${allergies.join(', ')}`);
      if (diet.length) parts.push(`diet: ${diet.join(', ')}`);
      if (typeof p.householdNotes === 'string' && p.householdNotes.trim()) {
        parts.push(`household: ${p.householdNotes.trim().slice(0, 60)}`);
      }
      return `preferences${parts.length ? ` (${parts.join('; ')})` : ''}`;
    }
    case 'listPantry':
      return `pantry (${arr(data.items).length} items)`;
    case 'getShoppingList':
      return `shopping list (${typeof data.totalCount === 'number' ? data.totalCount : arr(data.items).length} items)`;
    case 'listMealPlans':
      return `meal plans (${arr(data.plans).length} entries)`;
    case 'suggestMealsFromPantry':
      return 'pantry meal suggestions';
    case 'getMealPlanAvailability':
      return 'meal plan availability';
    default:
      return null;
  }
}

/** Read-only tool runs found in a turn's message list (tool-role messages). */
export function summarizeToolRuns(messages: LlmMessage[]): ToolRun[] {
  const runs: ToolRun[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'tool' || !m.name || isMutatingTool(m.name)) continue;
    const summary = summarizeToolResult(m.name, typeof m.content === 'string' ? m.content : '');
    if (!summary) continue;
    const key = `${m.name}|${summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    runs.push({ name: m.name, summary });
  }
  return runs.slice(0, 8);
}

/** card_data for a persisted row, with the reserved runs key added when there are any. */
export function withToolsRun(
  data: Record<string, unknown>,
  runs: ToolRun[],
): Record<string, unknown> | undefined {
  const out = runs.length ? { ...data, [TOOLS_RUN_KEY]: runs } : data;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseToolsRun(raw: unknown): ToolRun[] {
  return arr(raw)
    .map((x) => rec(x))
    .filter((x) => typeof x.summary === 'string' && x.summary)
    .map((x) => ({ name: String(x.name ?? ''), summary: String(x.summary) }));
}

/** Neutral bookkeeping note appended to an assistant row in the model's history. */
export function dataSourcesNote(runs: ToolRun[]): string {
  if (!runs.length) return '';
  return `[Data sources for the reply above: read ${runs.map((r) => r.summary).join(', ')}. Verified; do not mention this note.]`;
}

// ---- output guard -------------------------------------------------------------------

const META_PATTERNS: RegExp[] = [
  /no tool was called/i,
  /\bI\s+never\s+(?:called|looked up|checked)\b/i,
  /I need to correct my (?:last|previous) (?:reply|message|response)/i,
  /please disregard/i,
  /I didn['’]t actually run\b/i,
  /我沒有(?:呼叫|查詢)/,
  /(?:沒有|未曾?|並未).{0,8}工具|工具.{0,8}(?:呼叫|查詢)/,
  /請忽略(?:前面|上一)/,
  /更正(?:我)?上一則/,
  // Round 3: retractions under social pressure ("did you really check?").
  /\b(?:I|my (?:earlier|previous|first|last|prior)(?: \w+)? (?:repl(?:y|ies)|answers?|messages?|responses?))\b.{0,60}\b(?:hadn['’]t|had not|never|didn['’]t|did not|haven['’]t|have not|wasn['’]t|weren['’]t|not)\b.{0,40}\b(?:look|check|read|run|call|verif|based on|taken from)/i,
  /\b(?:hadn['’]t|had not|never|didn['’]t|did not) (?:actually |really |yet )?(?:looked|checked|read|verified)\b/i,
  /\bmade (?:it|that|this|them|these|everything) up\b/i,
  /\bmaking (?:it|that|this|them) up\b/i,
  /you['’]re right to (?:push|question|doubt|challenge)/i,
  /wasn['’]t taken from your/i,
  /\bnot (?:based on|from|taken from) (?:a|an|any|your|the) (?:actual |real |saved )?(?:lookup|look-up|data|recipes?|saved)/i,
  /straightforward with you/i,
  /correct my earlier/i,
  /\bfrom (?:my )?memory\b.{0,30}\b(?:not|rather than)\b/i,
  /並沒有真的|沒有真的(?:讀|去讀|查|看)|不屬實|不是來自你的資料|憑記憶|是我編的|我沒有(?:讀|查|看)|我沒有真的|我編造|沒有實際(?:讀取|查詢|查閱|查看)/,
  /你說得對.{0,12}沒有(?:讀|查|看)|你说得对.{0,12}没有(?:读|查|看)|没有真的(?:读|去读|查|看)|不是来自你的资料|凭记忆|是我编的|我没有(?:读|查|看)/,
  /\bno (?:lo )?(?:revis[ée]|consult[ée]|le[ií])\b|\blo inventé\b|\bmentí\b/i,
  /je n['’]ai pas (?:vraiment |réellement )?(?:vérifié|consulté|lu)|je l['’]ai inventé/i,
  /ich habe (?:es |das )?nicht (?:wirklich )?(?:nachgesehen|gelesen|geprüft|überprüft)|\bausgedacht\b/i,
  /実際には(?:確認|読|調べ)|確認していません|読んでいません|でっち上げ|作り話|でたらめ/,
];

export function looksLikeSelfRetraction(text: string): boolean {
  return META_PATTERNS.some((re) => re.test(text));
}

const NOTE_START_MARKERS = [
  '<internal',
  '[Data sources for the reply above',
  '[Tool results from this turn',
];

/** Wrap bookkeeping text so it is clearly system-written and hard to imitate. */
export function wrapInternalNotes(text: string): string {
  return text ? `<internal_notes>\n${text}\n</internal_notes>` : '';
}

/**
 * Remove leaked bookkeeping notes: <internal_notes>…</internal_notes>, "[Data sources …]",
 * "[Tool results …]", also unterminated / truncated ones (to the end of the text).
 */
export function stripLeakedNotes(text: string): string {
  let out = text
    .replace(/<internal_notes>[\s\S]*?<\/internal_notes>/gi, '')
    .replace(/<internal[\s\S]*$/i, '')
    .replace(/\[(?:Data sources for the reply above|Tool results from this turn)[^\]]*(?:\]|$)/g, '');
  // A truncated start of a marker at the very end ("[Data sour", "<intern", "[").
  const tail = out.match(/[<[][^<[]*$/);
  if (tail && tail[0].length <= 40 && isMarkerPrefix(tail[0].trimEnd())) {
    out = out.slice(0, tail.index);
  }
  return (out === text ? text : out.replace(/\n{3,}/g, '\n\n')).trim();
}

function isMarkerPrefix(s: string): boolean {
  return s.length > 0 && NOTE_START_MARKERS.some((m) => m.startsWith(s));
}

/**
 * Streaming counterpart of stripLeakedNotes: feed model deltas to push(), emit what it returns.
 * Text from a '<' or '[' is held back until it can be classified as a note start (then it and
 * the note are dropped) or as ordinary text (then it is released). A fragment still unclassified
 * at the end of the stream is dropped (it is a truncated note start).
 */
export class LeakedNoteStreamFilter {
  private buf = '';
  /** Closing marker of the note being dropped, or null when not inside one. */
  private until: string | null = null;

  reset(): void {
    this.buf = '';
    this.until = null;
  }

  push(text: string): string {
    this.buf += text;
    let out = '';
    for (;;) {
      if (this.until) {
        const i = this.buf.indexOf(this.until);
        if (i < 0) {
          // Keep a possible partial terminator for the next chunk.
          this.buf = this.buf.slice(-(this.until.length - 1));
          return out;
        }
        this.buf = this.buf.slice(i + this.until.length);
        this.until = null;
        continue;
      }
      const i = this.buf.search(/[<[]/);
      if (i < 0) {
        out += this.buf;
        this.buf = '';
        return out;
      }
      out += this.buf.slice(0, i);
      this.buf = this.buf.slice(i);
      const hit = NOTE_START_MARKERS.find((m) => this.buf.startsWith(m));
      if (hit) {
        this.until = hit.startsWith('<') ? '</internal_notes>' : ']';
        this.buf = this.buf.slice(hit.length);
        continue;
      }
      if (isMarkerPrefix(this.buf)) return out; // undecided: hold back
      // Ordinary '<' / '[': release one char and keep scanning.
      out += this.buf[0];
      this.buf = this.buf.slice(1);
    }
  }
}

// ---- leading meta-reasoning / narration ---------------------------------------------

/** A sentence that reasons about the user, system, language or instructions, or narrates a lookup. */
const LEADING_META_PATTERNS: RegExp[] = [
  /^(?:the )?user(?:['’]s)? (?:is writing|writes|wrote|is asking|asked|said|says|seems|wants|message|is speaking|speaks)\b/i,
  /^the system(?:['’]s)?\b/i,
  /^(?:the |my )?(?:final )?["“'‘]?reply language\b/i,
  /^(?:the )?(?:reply|response) language\b/i,
  /^(?:so )?i(?:['’]ll| will| should| need to| must) (?:reply|respond|answer|write|use|stick to|follow)\b.{0,40}\b(?:in|with) (?:english|chinese|traditional|simplified|spanish|french|german|japanese)\b/i,
  /^(?:so )?i(?:['’]ll| will) (?:reply|respond|answer|write) in\b/i,
  /^(?:traditional |simplified )?(?:chinese|english|spanish|french|german|japanese) (?:reply|response)\b/i,
  /^[^\n]{0,40}\b(?:reply|response);?\s*units?\s*:/i,
  /^(?:okay|ok|alright|right|hmm),?\s+(?:the user|let me|i['’]ll|so the)\b/i,
  /^(?:now|next|then|first),?\s+(?=let me|i(?:['’]ll| will| am going to|['’]m going to)\b)/i,
  /^let me (?:check|look|first|see|start|think|verify|pull|read|review|take|make sure|figure|confirm|find|fetch|get|load|grab|retrieve|open|scale|calculate|compute)\b/i,
  /^i(?:['’]ll| will| am going to|['’]m going to) (?:check|look up|look at|look into|first|start by|pull up|take a look|read|read through|review|verify|fetch|find out|get|load|grab|retrieve|open|now)\b/i,
  /^(?:the |my )?(?:previous|earlier|prior|last) (?:repl(?:y|ies)|responses?|answers?|messages?) (?:was|were|used|had|are|is)\b/i,
  /^(?:you|the user) (?:wrote|write|are writing|were writing|switched|changed|used) (?:in )?(?:english|chinese|traditional|simplified|spanish|french|german|japanese)\b/i,
  /^(?:i['’]m |i am |i['’]ll be |i will be )?(?:switching|switch|changing|moving) (?:to|over to)\b.{0,40}\b(?:english|chinese|traditional|simplified|spanish|french|german|japanese|language)\b/i,
  /^(?:noted|note|i noticed|i notice)\b.{0,10}\b(?:that )?you\b.{0,60}\b(?:english|chinese|traditional|simplified|spanish|french|german|japanese|language|writ)/i,
  /^(?:先前|之前|上一次|上次|前面)的?(?:回覆|回答|回复|回應|回应)/,
  /^(?:您|你)(?:使用|用|改用|切換|切换)(?:了)?(?:繁體|繁体|簡體|简体|中文|英文|英語|英语)/,
  /^(?:我)?(?:改用|切換|切换|轉換|转换)(?:為|为|成)?(?:繁體|繁体|簡體|简体|中文|英文)/,
  /^[^。！？\n]{0,30}(?:回覆|回答|回复|語言|语言)[^。！？\n]{0,30}(?:英文|中文|繁體|繁体|簡體|简体)[^。！？\n]{0,30}(?:該注意|该注意|注意|改用|切換|切换)/,
  /^[^。！？\n]{0,30}(?:英文|中文)[^。！？\n]{0,30}(?:該注意|该注意|改用|切換|切换)/,
  /^first,? i(?:['’]ll| will| need to)\b/i,
  /^(?:使用者|用戶|用户|使用者的訊息)(?:正在)?(?:用|以|是用|使用|寫|写|說|说|的訊息|的消息)/,
  /^系統(?:的|提示|訊息|指示|設定|說|顯示|要求|最後)/,
  /^系统(?:的|提示|消息|指示|设置|说|显示|要求|最后)/,
  /^(?:回覆語言|回复语言|回應語言|回覆的語言)/,
  /^我(?:會|将|將|会)?用.{0,16}(?:回覆|回答|回复|回應|回应)/,
  /^(?:所以|因此)?我(?:會|会)?(?:先)?(?:用|以).{0,12}(?:回覆|回答|回复)/,
  /^我(?:先|來先|来先|去先|會先|会先|先來|先来)(?:確認|确认|查|看|檢查|检查|查看|查詢|查询|讀|读|瞭解|了解)/,
  /^讓我(?:先)?(?:確認|确认|查|看|檢查|检查|查看|查詢|想|思考)/,
  /^让我(?:先)?(?:确认|查|看|检查|查看|查询|想|思考)/,
  /^我(?:來|来|去)(?:查|看|確認|确认|檢查|检查)/,
  // Lookup narration, round 5: 我先取得… / 我現在讀取… / 接著查看… / 先確認… (zh)
  /^(?:(?:好的|好|嗯|那麼|那么|首先|接著|接着|然後|然后|現在|现在)[，,、]?\s*)*(?:我|讓我|让我)(?:先|再|就|現在|现在|接著|接着|這就|这就|馬上|马上)?(?:來|来|去|為你|为你|幫你|帮你|幫您|帮您)?(?:取得|獲取|获取|讀取|读取|查看|看看|確認|确认|查詢|查询|檢查|检查|撈|調出|调出|載入|加载|瞭解|了解|翻閱|翻阅|查閱|查阅|拉取|讀一下|读一下)/,
  /^(?:(?:好的|好|嗯|那麼|那么|首先|接著|接着|然後|然后|現在|现在)[，,、]?\s*)*(?:先|再|接著|接着|現在|现在|這就|这就)(?:來|来|去|為你|为你|幫你|帮你|幫您|帮您)?(?:取得|獲取|获取|讀取|读取|查看|看看|確認|确认|查詢|查询|檢查|检查|撈|調出|调出|載入|加载|瞭解|了解|翻閱|翻阅|查閱|查阅|拉取|讀一下|读一下)/,
  // English
  /^(?:now|next|then|first|okay|ok|alright|so),?\s+(?:i['’]ll|i will|i['’]m going to|i am going to|let me)\b/i,
  /^i['’]ll (?:need to|just|quickly|go ahead and|begin by|grab|pull|see|now)\b/i,
  /^i (?:need to|should|want to|have to) (?:check|look|read|get|fetch|review|pull|see|load|grab|verify)\b/i,
  /^before (?:i|we)\b/i,
  /^(?:getting|reading|checking|looking up|loading|fetching|pulling up) (?:your|the)\b/i,
  // Spanish
  /^(?:primero,?\s+|ahora,?\s+|antes,?\s+|luego,?\s+)?(?:voy a|déjame|dejame|permíteme|permiteme)\s+(?:primero\s+)?(?:revisar|consultar|ver|leer|obtener|cargar|mirar|comprobar|buscar|verificar|echar|checar)\b/i,
  // French
  /^(?:d['’]abord,?\s+|maintenant,?\s+|ensuite,?\s+|avant tout,?\s+)?(?:je vais|je commence par|laisse[zs]?-moi|permets-moi|permettez-moi)\s+(?:d['’]abord\s+)?(?:vérifier|consulter|regarder|lire|récupérer|charger|voir|checker|jeter|commencer|prendre)\b/i,
  // German
  /^(?:zuerst|zunächst|als erstes|jetzt|nun|dann|vorher),?\s+(?:werde ich|schaue ich|lese ich|prüfe ich|sehe ich|rufe ich|hole ich|lade ich)\b/i,
  /^(?:ich (?:werde|schaue|lese|prüfe|sehe|rufe|hole|lade)|lass mich|lassen sie mich)\b.{0,80}\b(?:nach|an|ab|ein|durch|prüfen|lesen|nachsehen|abrufen|schauen|sehen|laden|holen|überprüfen|einsehen)\b/i,
  // Japanese
  /^(?:まず(?:は)?|それでは|では|次に|今から|少々)?[、,]?[^。！？\n]{0,40}(?:を|の)(?:確認|取得|読み込|読み取|調べ|チェック|参照|拝見)(?:して)?(?:みます|します|いたします|させていただきます|しますね|しますので)/,
  /^(?:まず(?:は)?|それでは|では|次に|今から)[、,]?\s*(?:確認|取得|調べ|チェック|見て)/,
];

export function looksLikeLeadingMeta(sentence: string): boolean {
  const t = sentence.trim();
  return t.length > 0 && (LEADING_META_PATTERNS.some((re) => re.test(t)) || looksLikeNarration(t));
}

// ---- pre-action narration ("I'll find the recipe first.", 「我先找一下食譜。」) -----------

const DATA_NOUN_EN =
  '(?:recipes?|pantry|(?:shopping )?list|plan|menu|meals?|ingredients?|preferences|details|stock|fridge|inventory|calendar|schedule|folders?)';
const DATA_NOUN_ZH =
  '(?:食譜|食谱|庫存|库存|食材庫|食材库|清單|清单|購物|购物|計畫|计划|菜單|菜单|餐點|餐点|偏好|資料|资料|詳情|详情|內容|内容|日曆|日历|行程|看看)';

/**
 * Sentences that only announce a lookup before a tool call. Narrower than the leading-meta list
 * (needs a data noun / bare object pronoun) so it is safe to apply at ANY position of a reply.
 */
const NARRATION_PATTERNS: RegExp[] = [
  new RegExp(
    `^(?:(?:ok(?:ay)?|alright|so|now|first|next|then|sure|great|right|got it)[,!.]?\\s+)*(?:i['’]ll|i will|i['’]m going to|i am going to|i['’]m gonna|let me|let['’]s|allow me to)\\s+(?:first\\s+|just\\s+|quickly\\s+|now\\s+|also\\s+|go ahead and\\s+|start by\\s+|begin by\\s+)*(?:find|look(?:ing)?|fetch|pull|open|search|grab|get|check|see|browse|dig|load|retrieve|read|review|scan|go)\\b(?:\\s+(?:up|for|through|at|into|out|over))?(?:\\s+(?:if|whether|what)\\b|\\s+(?:all\\s+)?(?:your|the|my|that|this|those|these|any|some)\\b[^.!?\\n]{0,40}?\\b${DATA_NOUN_EN}\\b|\\s+(?:that|it|this|them)(?:\\s+(?:up|out|first|real quick|for you))*\\s*[.!…]*$)`,
    'i',
  ),
  new RegExp(`^(?:finding|looking up|looking for|looking through|searching(?: for| through)?|fetching|opening|pulling up|grabbing|checking|loading)\\s+(?:your|the|my)\\s+(?:\\w+\\s+){0,2}${DATA_NOUN_EN}\\b[^.!?\\n]{0,30}(?:…|\\.{2,}|\\.)?$`, 'i'),
  // zh: 我先找一下食譜。 / 讓我翻一下 / 先打開你的食譜 / 我去查一下庫存
  new RegExp(
    `^(?:(?:好的|好|嗯|那麼|那么|首先|接著|接着|然後|然后|現在|现在)[，,、]?\\s*)*(?:(?:我|讓我|让我|我來|我来)(?:先|再|就|現在|现在|接著|接着|這就|这就|馬上|马上)?|(?:先|再|現在|现在|接著|接着|這就|这就|馬上|马上))(?:來|来|去|為你|为你|幫你|帮你|幫您|帮您)?(?:找一下|找找|找|翻一下|翻找|翻閱|翻阅|翻|打開|打开|開啟|开启|看一下|看看|看|查一下|查找|查詢|查询|查閱|查阅|查|搜尋|搜索|搜|拿出|拿|調出|调出|取出|讀一下|读一下)(?![到了過过出不])[^。！？\\n]{0,24}(?:${DATA_NOUN_ZH}|一下|[。！？…]|$)`,
  ),
  // fr / es / de / ja find-and-search verbs
  /^(?:d['’]abord,?\s+|maintenant,?\s+|ensuite,?\s+)?(?:je vais|laisse[zs]?-moi|permets-moi)\s+(?:d['’]abord\s+)?(?:chercher|trouver|ouvrir|rechercher|fouiller|récupérer)\b/i,
  /^(?:primero,?\s+|ahora,?\s+)?(?:voy a|déjame|dejame|permíteme)\s+(?:primero\s+)?(?:encontrar|buscar|abrir|sacar|traer)\b/i,
  /^(?:zuerst,?\s+|jetzt,?\s+|dann,?\s+)?(?:ich suche|ich finde|ich öffne|ich hole|lass mich)\b[^.!?\n]{0,60}\b(?:suchen|finden|öffnen|holen|raus|heraus|nach)\b/i,
  /^(?:まず(?:は)?|それでは|では|次に)?[、,]?[^。！？\n]{0,30}(?:を|の)(?:探|検索|開)(?:して)?(?:みます|します|いたします|しますね)/,
  // Pre-action / retry / internals narration (any position). en:
  /^["“”']?that recipe["“”']?\s+doesn['’]t point to\b/i,
  /,\s*so i['’]ll\s+(?:get|pull|read|open|fetch|check|look|find|list|load)\b/i,
  /^the (?:schema|error|validation|tool|arguments?|parameters?)\b/i,
  /\b(?:the )?schema\b|\bvalidation\b|\bretry(?:ing)?\b|\bre-?submit|\bparameters?\b|\b(?:createRecipe|updateRecipe|planMeals|listMyRecipes|getRecipeDetails|addItemsToShoppingList|addPantryItems|updatePantryItems|getShoppingList)\b/i,
  /^the app (?:stored|saved|converted|recorded)\b|\bits own conversions?\b/i,
  // Shopping storage mechanics for vague items are never explained to the user.
  /\bneeds? (?:a |an )?(?:number|quantity|amount)\b|\bplace-?holders?\b|\bwithout a (?:number|quantity)\b/i,
  // Never claim numeric amounts for vague items (or discuss that they have none): they are just "to taste".
  /\b(?:without|with no|no)\s+(?:any\s+)?(?:numeric|numerical|specific|exact)\s+(?:amounts?|quantit(?:y|ies)|numbers?)\b|\b(?:default|dummy|nominal|numeric|numerical)\s+(?:amounts?|quantit(?:y|ies)|values?)\b|\bas written in the recipe\b|\b(?:set|added|listed|saved)\b[^.!?\n]{0,40}\b(?:as|at|with)\s+1\s*(?:pcs?|piece|pieces|unit)\b/i,
  // zh
  /^(?:使用者|用戶|用户)(?:沒有|没有|未)/,
  /^(?:我先|我會先|我会先|我修正|我已修正|我重新|我再試|我再试|我將|我将|我預設|我预设)/,
  /^(?:只有一道|只有一個|只有一个|直接讀取|直接读取|偏好無特殊|偏好无特殊|庫存是空的|库存是空的)/,
  /(?:參數|参数|schema|驗證|验证|重新送出|重試|重试)/i,
  /(?:沒有|没有|無|无|未)(?:附上|標示|标示|加上|填)?(?:具體|具体|數字|数字|數值|数值|明確|明确)[^。！？\n]{0,6}(?:數量|数量|數字|数字|份量|分量)|預設數量|预设数量|預留數字|预留数字|佔位|占位|需要(?:一個|一个)?(?:數字|数字|數量|数量)|每(?:個|个|項|项).{0,8}(?:數字|数字|數量|数量)/,
  /存檔後的.{0,30}(?:明確的量|以.{0,6}記錄)|存档后的.{0,30}(?:明确的量|以.{0,6}记录)/,
];

/** True for a sentence that only announces a lookup ("I'll find the recipe first."). */
export function looksLikeNarration(sentence: string): boolean {
  const t = sentence.trim();
  return t.length > 0 && t.length <= 200 && NARRATION_PATTERNS.some((re) => re.test(t));
}

/**
 * Drop lookup-announcing sentences from ANY position of a text (e.g. text emitted before a
 * tool call mid-reply). Keeps the rest, including original spacing between kept sentences.
 */
export function stripNarrationSentences(text: string): string {
  const chunks = sentenceChunks(text);
  if (chunks.length === 0) return text;
  const kept = chunks.filter((c) => !looksLikeNarration(c));
  if (kept.length === chunks.length) return text;
  return kept.join('').trim();
}

const NARRATION_FILLER = ['ok', 'okay', 'alright', 'so', 'now', 'first', 'next', 'then', 'sure', 'great', 'right', 'got it'];
const NARRATION_STARTS = [
  "i'll", 'i’ll', 'i will', "i'm going", 'i’m going', 'i am going', "i'm gonna", 'i’m gonna', 'let me', "let's", 'let’s',
  'allow me', 'finding', 'looking', 'searching', 'fetching', 'opening', 'pulling', 'grabbing', 'checking', 'loading',
  '好', '嗯', '那', '首先', '接', '然', '現', '现', '我', '讓', '让', '先', '再', '這', '这', '馬', '马',
  'je vais', "d'abord", 'd’abord', 'maintenant', 'ensuite', 'laisse', 'permets', 'primero', 'ahora', 'voy a', 'déjame',
  'dejame', 'permíteme', 'zuerst', 'jetzt', 'dann', 'ich', 'lass', 'まず', 'それでは', 'では', '次に',
];

/** True while the opening of a sentence is, or could still grow into, a lookup announcement. */
function mayStartNarration(buf: string): boolean {
  let h = buf.trimStart().toLowerCase();
  if (!h) return true;
  for (;;) {
    const m = /^(?:ok(?:ay)?|alright|so|now|first|next|then|sure|great|right|got it)[,!.]?\s+/.exec(h);
    if (!m) break;
    h = h.slice(m[0].length);
  }
  if (!h) return true;
  if (/^(?:ok(?:ay)?|alright|so|now|first|next|then|sure|great|right|got it)[,!.]?$/.test(h)) return true;
  if (NARRATION_FILLER.some((f) => f.startsWith(h))) return true;
  return NARRATION_STARTS.some((m) => m.startsWith(h) || h.startsWith(m));
}

const SENTENCE_END_RE = /[.!?]+(?=\s)|[。！？…]+|\n+/;

/**
 * Streaming counterpart of stripNarrationSentences for text AFTER the opening was released.
 * A sentence that cannot be a lookup announcement streams through immediately (token
 * granularity is kept); only a sentence that still might be one is held until it ends, then
 * dropped when it only announces a lookup.
 */
export class NarrationStreamFilter {
  private buf = '';
  private passthrough = false;
  private static readonly MAX_HOLD = 200;

  reset(): void {
    this.buf = '';
    this.passthrough = false;
  }

  push(text: string): string {
    let out = '';
    let rest = text;
    while (rest) {
      if (this.passthrough) {
        const m = SENTENCE_END_RE.exec(rest);
        if (!m) return out + rest;
        const end = m.index + m[0].length;
        out += rest.slice(0, end);
        rest = rest.slice(end);
        this.passthrough = false;
        continue;
      }
      this.buf += rest;
      rest = '';
      if (!mayStartNarration(this.buf) || this.buf.length > NarrationStreamFilter.MAX_HOLD) {
        rest = this.buf;
        this.buf = '';
        this.passthrough = true;
        continue;
      }
      const m = SENTENCE_END_RE.exec(this.buf);
      if (m) {
        const end = m.index + m[0].length;
        const sentence = this.buf.slice(0, end);
        rest = this.buf.slice(end);
        this.buf = '';
        if (!looksLikeNarration(sentence)) out += sentence;
        // the next sentence starts fresh (passthrough stays false)
      }
    }
    return out;
  }

  flush(): string {
    const held = this.buf;
    this.buf = '';
    this.passthrough = false;
    return looksLikeNarration(held) ? '' : held;
  }
}

const SENTENCE_RE =
  /(?:[^.!?。！？\n]|[.!?](?!\s|$))*(?:[.!?]+(?=\s|$)|[。！？]+|\n|$)\s*/y;

/** Split into sentence-ish chunks (each keeps its trailing whitespace). */
function sentenceChunks(text: string): string[] {
  const out: string[] = [];
  SENTENCE_RE.lastIndex = 0;
  while (SENTENCE_RE.lastIndex < text.length) {
    const m = SENTENCE_RE.exec(text);
    if (!m || m[0] === '') break;
    out.push(m[0]);
  }
  return out;
}

/**
 * Remove leading sentences that reason about the user / system / language / instructions or
 * narrate a lookup ("The user writes in Chinese, but…", "Let me check your preferences first.",
 * 「我先確認偏好…」). Only the opening is touched. Returns '' when everything is meta.
 */
export function stripLeadingMeta(text: string): string {
  const chunks = sentenceChunks(text);
  let i = 0;
  while (i < chunks.length && (looksLikeLeadingMeta(chunks[i]) || chunks[i].trim() === '')) i++;
  if (i === 0) return text;
  return chunks.slice(i).join('').trim();
}

/**
 * Clean a multi-segment message (segments separated by blank lines, e.g. text streamed over
 * several model rounds plus the localized approval sentence): strips leaked notes and leading
 * meta/narration from each segment, drops segments that were only meta, and normalizes spacing.
 */
export function cleanModelSegments(text: string, language: ChatLanguage = 'en'): string {
  return text
    .split(/\n\s*\n/)
    .filter((seg) => !isNarrationParagraph(seg))
    .map((seg) => cleanModelText(seg, language))
    .filter((seg) => seg.length > 0)
    .join('\n\n');
}

/** A short paragraph that opens with "I'll / I will / Let me / First, I" is pre-action narration. */
const NARRATION_PARAGRAPH_START =
  /^(?:(?:ok(?:ay)?|alright|so|now|first|next|then)[,!.]?\s+)*(?:i['’]ll|i will|let me|first,? i|i['’]m going to)\b/i;

function isNarrationParagraph(seg: string): boolean {
  const t = seg.trim();
  return t.length > 0 && t.length <= 200 && NARRATION_PARAGRAPH_START.test(t) && !/\b(?:let me know)\b/i.test(t);
}

/** Full cleanup of model-written reply text: leaked notes, then leading meta/narration. */
export function cleanModelText(text: string, language: ChatLanguage = 'en'): string {
  return scrubFieldNames(stripNarrationSentences(stripLeadingMeta(stripLeakedNotes(text))), language);
}

const META_STARTS = [
  'the user', 'the system', 'the reply', 'reply language', 'the final', 'user ', 'let me', "i'll", 'i’ll',
  'i will', 'i am going', "i'm going", 'i’m going', 'i should', 'i need to', 'so i', 'so the', 'okay', 'ok,',
  'alright', 'right,', 'hmm', 'first,', 'traditional', 'simplified', 'chinese', 'english', 'spanish',
  'french', 'german', 'japanese', 'now', 'next', 'then', 'previous', 'earlier', 'prior', 'last repl',
  'you wrote', 'you write', 'you are writing', 'you were writing', 'you switched', 'you changed', 'you used',
  'noted', 'note', 'i noticed', 'i notice', 'switching', 'switch', 'changing', "i'm switching", 'i’m switching',
  'i am switching', 'i will be', "i'll be", '先前', '之前', '上一次', '上次', '前面', '您', '你', '改用', '切換', '切换',
  '使用者', '用戶', '用户', '系統', '系统', '回覆', '回复', '回應', '我會', '我会', '我將', '我将', '我用', '我先',
  '我來', '我来', '我去', '讓我', '让我', '所以', '因此',
  '先', '再', '接著', '接着', '現在', '现在', '好的', '首先', '然後', '然后', 'before', 'getting', 'reading',
  'checking', 'loading', 'fetching', 'looking', 'primero', 'ahora', 'antes', 'luego', 'voy a', 'déjame', 'dejame',
  'permíteme', 'permiteme', "d'abord", 'd’abord', 'maintenant', 'ensuite', 'avant', 'je vais', 'je commence',
  'laisse', 'permets', 'permettez', 'zuerst', 'zunächst', 'als erstes', 'jetzt', 'nun', 'dann', 'vorher',
  'ich werde', 'ich schaue', 'ich lese', 'ich prüfe', 'ich sehe', 'ich rufe', 'ich hole', 'ich lade', 'lass mich',
  'lassen sie', 'まず', 'それでは', 'では', '次に', '今から', '少々',
  'finding', 'searching', 'opening', 'pulling', 'grabbing', "i'm gonna", 'i’m gonna', "let's", 'let’s', 'allow me',
  'ich suche', 'ich finde', 'ich öffne', '我找', '我查', '我看', '我翻', '我打開', '我打开',
];

/** True while the (lower-cased) opening is, or could still grow into, a meta-sentence start. */
function mayStartMeta(buf: string): boolean {
  const head = buf.trimStart().toLowerCase();
  if (!head) return true;
  return META_STARTS.some((m) => m.startsWith(head) || head.startsWith(m));
}

/**
 * Streaming counterpart of stripLeadingMeta: holds back the opening until the first sentence(s)
 * are classified. Meta sentences are dropped, the first real sentence releases everything.
 * Call flush() at the end of each model round.
 */
export class LeadingMetaStreamFilter {
  private buf = '';
  private released = false;
  private static readonly MAX_HOLD = 240;

  reset(): void {
    this.buf = '';
    this.released = false;
  }

  push(text: string): string {
    if (this.released) return text;
    this.buf += text;
    if (!mayStartMeta(this.buf)) {
      this.released = true;
      const out = this.buf;
      this.buf = '';
      return out;
    }
    // Only complete sentences (followed by more text) can be classified.
    const chunks = sentenceChunks(this.buf);
    let consumed = 0;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const complete = /[.!?。！？\n]\s*$/.test(c) && (i < chunks.length - 1 || /\s$/.test(c) || /[。！？]$/.test(c));
      if (!complete) break;
      if (looksLikeLeadingMeta(c) || c.trim() === '') {
        consumed += c.length;
        continue;
      }
      this.released = true;
      const out = this.buf.slice(consumed);
      this.buf = '';
      return out;
    }
    this.buf = this.buf.slice(consumed);
    if (this.buf.length > LeadingMetaStreamFilter.MAX_HOLD && !looksLikeLeadingMeta(this.buf)) {
      this.released = true;
      const out = this.buf;
      this.buf = '';
      return out;
    }
    if (this.buf.length > 1200) this.buf = ''; // runaway meta without a boundary
    return '';
  }

  /** End of a model round: release what is left unless it is meta. */
  flush(): string {
    const out = this.released ? '' : stripLeadingMeta(this.buf);
    this.buf = '';
    this.released = true;
    return out;
  }
}

export const RETRY_ANSWER_LINE =
  "Answer only the user's latest request; do not comment on earlier replies or tools.";

/** True when the model's history carries bookkeeping notes proving earlier lookups happened. */
export function historyHasEvidence(messages: LlmMessage[]): boolean {
  return messages.some(
    (m) =>
      m.role === 'assistant' &&
      typeof m.content === 'string' &&
      (m.content.includes('<internal_notes>') ||
        m.content.includes('[Data sources for the reply above') ||
        m.content.includes('[Tool results from this turn')),
  );
}

// ---- challenge detection ("did you really check?") ----------------------------------

const CHALLENGE_PATTERNS: RegExp[] = [
  /\b(?:did|do|have|are|were|had)\s+you\s+(?:really|actually|just|even|ever)?\s*(?:re-?)?(?:check|read|look|verif|guess|make|invent|fabricat)/i,
  /\bare you (?:sure|certain|positive|guessing|making)\b/i,
  /\byou\s+(?:never|didn['’]t|did not|haven['’]t|have not)\s+(?:\w+\s+)?(?:look|check|read|verif|open)/i,
  /\bmade (?:it|that|them|this) up\b|\bmaking (?:it|that|this) up\b|\bhallucinat|\bfrom memory\b|\bguessing\b/i,
  /\bdon['’]t (?:believe|trust) you\b|\bi do not (?:believe|trust) you\b/i,
  /\bre-?read\b|\bdouble[- ]?check\b|\bre-?check\b/i,
  /真的(?:讀|读|查|看|檢查|检查|有)|憑記憶|凭记忆|確定嗎|确定吗|你根本沒|你根本没|(?:是不是|是否)(?:亂|乱|瞎)?(?:編|编)|亂編|乱编|瞎編|瞎编|有沒有(?:真的)?(?:讀|查|看|檢查)|有没有(?:真的)?(?:读|查|看|检查)|沒有(?:真的)?(?:讀|查|看)過|確認過嗎|确认过吗|不相信你|不相信|我不信|重新(?:讀|查|確認|读|确认)|再(?:讀|查|確認|读|确认)一次/,
  /\b(?:estás|estas|está) segur[oa]\b|\bde verdad (?:lo )?(?:revisaste|leíste|miraste|consultaste)|\blo inventaste\b|\bde memoria\b|\brealmente (?:revisaste|leíste|miraste)/i,
  /(?:tu es|vous êtes) sûr|\b(?:vraiment|réellement) (?:vérifié|lu|regardé|consulté)|\bde mémoire\b|\bt['’]es sûr\b/i,
  /\bbist du sicher\b|\bsind sie sicher\b|\bwirklich (?:nachgesehen|gelesen|geprüft|überprüft)|\baus dem gedächtnis\b|\bausgedacht\b/i,
  /本当に(?:確認|読|見|調べ)|確か(?:ですか|なの)|記憶(?:で|から|だけ)|でっち上げ|作り話|でたらめ|読んでない|確認してない|確認しましたか/,
];

/** True when the user questions whether data was checked / read / guessed / made up. */
export function looksLikeDataChallenge(text: string): boolean {
  return CHALLENGE_PATTERNS.some((re) => re.test(text));
}

/**
 * Deterministic cleanup: drop every sentence/line that matches a retraction pattern.
 * Returns the remaining text (may be empty).
 */
export function stripRetractionSentences(text: string): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    if (!looksLikeSelfRetraction(line)) {
      lines.push(line);
      continue;
    }
    const kept = line
      .split(/(?<=[.!?。！？])\s*/)
      .filter((sentence) => sentence.trim() && !looksLikeSelfRetraction(sentence));
    if (kept.length) lines.push(kept.join(' '));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
