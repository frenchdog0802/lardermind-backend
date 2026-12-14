import type { ChatLanguage } from './language';

/** Internal tool-result keys / tool names the model sometimes echoes into user-facing text. */
type Labels = Record<ChatLanguage, string>;
const L = (en: string, zh: string, es: string, fr: string, de: string, ja: string): Labels => ({
  en, zh, es, fr, de, ja,
});

const FIELD_LABELS: Record<string, Labels> = {
  recipesCreated: L('recipes created', '已建立食譜', 'recetas creadas', 'recettes créées', 'erstellte Rezepte', '作成したレシピ'),
  recipesLinked: L('recipes linked', '已連結食譜', 'recetas vinculadas', 'recettes liées', 'verknüpfte Rezepte', 'リンクしたレシピ'),
  mealsScheduled: L('meals scheduled', '已排入餐點', 'comidas programadas', 'repas planifiés', 'geplante Mahlzeiten', '予定した食事'),
  addedCount: L('items added', '已新增項目', 'elementos añadidos', 'articles ajoutés', 'hinzugefügte Artikel', '追加した項目'),
  totalCount: L('total', '總數', 'total', 'total', 'gesamt', '合計'),
  alreadyPlanned: L('already planned', '已排定', 'ya planificadas', 'déjà planifiés', 'bereits geplant', '計画済み'),
  already_on_list: L('already on the list', '已在清單上', 'ya en la lista', 'déjà sur la liste', 'bereits auf der Liste', 'リストに追加済み'),
  mergedCount: L('items merged', '已合併項目', 'elementos combinados', 'articles fusionnés', 'zusammengeführt', '統合した項目'),
  ingredientCount: L('ingredients', '食材數', 'ingredientes', 'ingrédients', 'Zutaten', '材料数'),
  skipped: L('skipped', '略過', 'omitidos', 'ignorés', 'übersprungen', 'スキップ'),
  signup_required: L('sign-up required', '需要註冊', 'registro necesario', 'inscription requise', 'Registrierung erforderlich', '登録が必要'),
  planMeals: L('meal planning', '排餐', 'planificación de comidas', 'planification des repas', 'Essensplanung', '食事プラン'),
  listMyRecipes: L('your recipes', '你的食譜', 'tus recetas', 'vos recettes', 'deine Rezepte', 'レシピ一覧'),
  getShoppingList: L('shopping list', '購物清單', 'lista de compras', 'liste de courses', 'Einkaufsliste', '買い物リスト'),
};

/** Plain English words that are only internal keys in "word 3" / "word: 3" form. */
const PLAIN_KEYS = new Set(['skipped']);

const PROTECTED_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/[^\s)]+/g;

const CAMEL = '[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+';
const SNAKE = '[a-z][a-z0-9]*(?:_[a-z0-9]+)+';
const IDENT = `(?:${CAMEL}|${SNAKE})`;
const NOT_WORD_BEFORE = '(?<![\\w./@#-])';
const NOT_WORD_AFTER = '(?![\\w@]|\\.\\w|\\/)';

const labelFor = (key: string, language: ChatLanguage): string | undefined => FIELD_LABELS[key]?.[language];

function humanizeIdent(id: string): string {
  return id.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
}

/** "(converted from 1 tsp)" / 「（由 1 茶匙換算）」: the server never converts vague amounts, so such notes are invented. */
const CONVERSION_NOTE_RE =
  /\s*[（(]\s*(?:(?:auto(?:matically)?[- ]?)?converted|conversion|approx(?:imately)?\.? (?:from|converted)|換算|换算|轉換|转换|折算|由[^）)]{0,12}(?:換算|换算|轉換|转换|折算))[^）)]*[)）]/gi;

function scrubPlain(text: string, language: ChatLanguage): string {
  let out = text.replace(CONVERSION_NOTE_RE, '');
  // 1. Parenthetical key/value dumps with an unknown key: "(fooBar 3)", "(foo_bar: 3, baz: 1)" -> dropped.
  const kv = `${IDENT}\\s*[:=]?\\s*[\\w.-]+`;
  const dump = new RegExp(`\\s*[（(]\\s*${kv}(?:\\s*[,，、;]\\s*${kv})*\\s*[)）]`, 'g');
  out = out.replace(dump, (m) => {
    // Keep it (with readable labels, done in step 2) when every key is a known one.
    const keys = [...m.matchAll(new RegExp(IDENT, 'g'))].map((k) => k[0]);
    return keys.every((k) => labelFor(k, language)) ? m : '';
  });
  // 2. Known keys -> localized words.
  out = out.replace(new RegExp(`${NOT_WORD_BEFORE}(${IDENT})${NOT_WORD_AFTER}`, 'g'), (m, key: string) => {
    const label = labelFor(key, language);
    if (label) return label;
    // Unknown camelCase may be a normal word (eBay, YouTube-style); only snake_case is humanized.
    return key.includes('_') ? humanizeIdent(key) : m;
  });
  // 3. Plain-word keys only in "(skipped 2)" / "skipped: 2" form.
  for (const k of PLAIN_KEYS) {
    out = out.replace(new RegExp(`\\b${k}\\s*[:=]\\s*(\\d+)`, 'g'), (_m, n: string) => `${labelFor(k, language)} ${n}`);
    out = out.replace(new RegExp(`([（(])\\s*${k}\\s+(\\d+)\\s*([)）])`, 'g'), (_m, a: string, n: string, b: string) => `${a}${labelFor(k, language)} ${n}${b}`);
  }
  return out;
}

/**
 * Replace internal field / tool names (recipesCreated, already_on_list, planMeals, …) in
 * user-facing text with readable localized words. Code blocks, inline code, links and URLs
 * are left untouched.
 */
export function scrubFieldNames(text: string, language: ChatLanguage = 'en'): string {
  if (!text) return text;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(PROTECTED_RE)) {
    out += scrubPlain(text.slice(last, m.index), language) + m[0];
    last = m.index + m[0].length;
  }
  return out + scrubPlain(text.slice(last), language);
}

/**
 * Streaming counterpart: holds back a trailing identifier-like run (and an unclosed "(" group)
 * so a field name split across deltas is still replaced. Text inside an open code span/fence is
 * passed through untouched at the end by flush().
 */
export class FieldNameStreamFilter {
  private buf = '';
  constructor(private language: ChatLanguage = 'en') {}

  reset(): void {
    this.buf = '';
  }

  push(text: string): string {
    this.buf += text;
    // Hold from the last unclosed "(" within 80 chars, a backtick, or a trailing word-ish run.
    let hold = this.buf.length;
    const tail = /[A-Za-z0-9_]*$/.exec(this.buf);
    if (tail) hold = tail.index;
    const open = Math.max(this.buf.lastIndexOf('('), this.buf.lastIndexOf('（'));
    const closeAfter = Math.max(this.buf.lastIndexOf(')'), this.buf.lastIndexOf('）'));
    if (open > closeAfter && this.buf.length - open <= 80) hold = Math.min(hold, open);
    const fence = this.buf.lastIndexOf('`');
    if (fence >= 0 && (this.buf.slice(0, fence + 1).match(/`/g)?.length ?? 0) % 2 === 1) hold = Math.min(hold, fence);
    if (this.buf.length - hold > 200) hold = this.buf.length;
    const out = this.buf.slice(0, hold);
    this.buf = this.buf.slice(hold);
    return scrubFieldNames(out, this.language);
  }

  flush(): string {
    const out = scrubFieldNames(this.buf, this.language);
    this.buf = '';
    return out;
  }
}
