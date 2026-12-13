/**
 * Display strings of the availability banner. The backend formats names and quantities so web
 * and iOS render them verbatim (no client-side formatting, alias tables or unit tables).
 */
import { INGREDIENT_ALIAS_LINES } from './ingredient-aliases';
import { roundDisplayQuantity } from './units';

export type LabelLang = 'en' | 'zh';

/** 'zh', 'zh-TW', 'zh-Hant,en;q=0.8' -> 'zh'; anything else -> 'en'. */
export function labelLangFrom(raw: string | null | undefined): LabelLang {
  const first = (raw ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  return first.startsWith('zh') ? 'zh' : 'en';
}

const CJK = /[㐀-鿿]/;

const ZH_UNITS: Record<string, string> = {
  pcs: '個',
  pc: '個',
  piece: '個',
  tbsp: '湯匙',
  tsp: '茶匙',
  cup: '杯',
  clove: '瓣',
  bunch: '把',
  can: '罐',
  slice: '片',
  pack: '包',
  bottle: '瓶',
};

const NAMES_BY_KEY = new Map<string, { zh: string | null; en: string }>();
for (const [canonical, aliases] of INGREDIENT_ALIAS_LINES) {
  NAMES_BY_KEY.set(canonical, {
    zh: aliases.find((a) => CJK.test(a)) ?? null,
    en: canonical.charAt(0).toUpperCase() + canonical.slice(1),
  });
}

/** Name in the request language when the canonical key is known; else the recipe/list name. */
export function displayNameFor(name: string, key: string, lang: LabelLang): string {
  const known = NAMES_BY_KEY.get(key);
  if (!known) return name;
  if (lang === 'zh') return CJK.test(name) ? name : (known.zh ?? name);
  return CJK.test(name) ? known.en : name;
}

export function unitLabel(unit: string | null | undefined, lang: LabelLang): string {
  const u = (unit ?? '').trim();
  if (lang === 'zh') return ZH_UNITS[u.toLowerCase()] ?? u;
  return u;
}

/** "2 pcs" / "2個" / "210 g"; vague items use their note; '' when there is nothing to show. */
export function quantityLabelFor(
  quantity: number | null | undefined,
  unit: string | null | undefined,
  note: string | null | undefined,
  lang: LabelLang,
): string {
  if (note && !(quantity ?? 0)) return note;
  if (quantity == null || !(quantity > 0)) return '';
  const q = roundDisplayQuantity(quantity, unit);
  const u = unitLabel(unit, lang);
  if (!u) return String(q);
  return CJK.test(u) ? `${q}${u}` : `${q} ${u}`;
}
