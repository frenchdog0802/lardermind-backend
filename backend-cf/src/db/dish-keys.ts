import { knownIngredientKey } from './units';

/**
 * Cross-language identity of a DISH name, so replanning in another language reuses saved
 * recipes: "番茄炒蛋配白飯" == "Tomato Egg Stir-Fry with Rice", "馬鈴薯燉牛肉" == "Beef and
 * Potato Stew", "麻婆豆腐" == "Mapo Tofu". A dish is the set of canonical ingredient keys
 * plus cooking-method keys in its name; side words (rice, 配, with, and) are dropped.
 * Anything not understood stays in the set as-is, so unrelated dishes never collapse.
 */

/** Whole-dish names, matched first and consumed whole (key, patterns). */
const DISH_PHRASES: ReadonlyArray<readonly [string, RegExp]> = [
  ['mapo tofu', /麻婆豆腐|麻婆|mapo\s*(?:tofu|doufu|dofu)/g],
  ['fried rice', /炒飯|炒饭|蛋炒飯|fried\s+rice/g],
  ['curry', /咖哩|咖喱|curry/g],
  ['kung pao', /宮保|宫保|kung\s*pao|gong\s*bao/g],
];

/** Cooking methods (key, patterns); longer / more specific patterns first. */
const METHODS: ReadonlyArray<readonly [string, RegExp]> = [
  ['stir-fry', /stir[\s-]*fr(?:y|ied)|sauteed|saut[eé]|炒/g],
  ['stew', /stewed|stew|braised|braise|燉|炖|燜|焖|紅燒|红烧/g],
  ['soup', /soup|湯|汤/g],
  ['roast', /roasted|roast|baked|bake|grilled|grill|烤|焗/g],
  ['steam', /steamed|steam|蒸/g],
  ['pan-fry', /pan[\s-]*fried|pan[\s-]*fry|煎/g],
  ['deep-fry', /deep[\s-]*fried|deep[\s-]*fry|fried|炸/g],
  ['salad', /salad|沙拉|沙律/g],
  ['noodle', /noodles?|pasta|spaghetti|拌麵|拌面|麵|面條|面条/g],
];

const STOP_EN = new Set(['with', 'and', 'the', 'of', 'a', 'an', 'in', 'on', 'style', 'over', 'served', 'side']);
const STOP_ZH = /[配搭和與与及跟、，,＋+\s]/g;
const CJK = /[㐀-鿿]/;

/** Longest known ingredient alias at the start of a CJK run, else null. */
function cjkIngredientAt(run: string, i: number): { key: string; len: number } | null {
  for (let len = Math.min(6, run.length - i); len >= 1; len--) {
    const k = knownIngredientKey(run.slice(i, i + len));
    if (k) return { key: k, len };
  }
  return null;
}

/** Key set of a dish name; empty when nothing recognizable remains. */
export function dishKeySet(name: string | null | undefined): Set<string> {
  let text = (name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[(（][^)）]*[)）]/g, ' ');
  const keys = new Set<string>();
  for (const [key, re] of [...DISH_PHRASES, ...METHODS]) {
    text = text.replace(re, () => {
      keys.add(key);
      return ' ';
    });
  }
  text = text.replace(STOP_ZH, ' ').replace(/[^\p{L}\p{N}㐀-鿿]+/gu, ' ');
  const tokens = text.split(/\s+/).filter((t) => t && !STOP_EN.has(t));
  const latin: string[] = [];
  const flushLatin = () => {
    let i = 0;
    while (i < latin.length) {
      let hit: { key: string; len: number } | null = null;
      for (let len = Math.min(3, latin.length - i); len >= 1 && !hit; len--) {
        const k = knownIngredientKey(latin.slice(i, i + len).join(' '));
        if (k) hit = { key: k, len };
      }
      if (hit) {
        keys.add(hit.key);
        i += hit.len;
      } else {
        keys.add(`?${latin[i]}`);
        i += 1;
      }
    }
    latin.length = 0;
  };
  for (const part of tokens) {
    if (!CJK.test(part)) {
      latin.push(part);
      continue;
    }
    flushLatin();
    let i = 0;
    let leftover = '';
    const flush = () => {
      if (leftover) keys.add(`?${leftover}`);
      leftover = '';
    };
    while (i < part.length) {
      const hit = cjkIngredientAt(part, i);
      if (hit) {
        flush();
        keys.add(hit.key);
        i += hit.len;
      } else {
        leftover += part[i];
        i += 1;
      }
    }
    flush();
  }
  flushLatin();
  // Plain rice is a side ("配白飯", "with rice"), not part of the dish identity. Fried rice
  // was consumed above as its own dish key.
  keys.delete('rice');
  return keys;
}

/** True when both names are the same dish (equal non-empty key sets). */
export function sameDish(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = dishKeySet(a);
  const kb = dishKeySet(b);
  if (ka.size === 0 || ka.size !== kb.size) return false;
  for (const k of ka) if (!kb.has(k)) return false;
  return true;
}

/** First recipe (in list order) whose name is the same dish as `mealName`, else null. */
export function findSameDishRecipe<T extends { meal_name: string }>(
  rows: readonly T[],
  mealName: string,
): T | null {
  const ka = dishKeySet(mealName);
  if (ka.size === 0) return null;
  return (
    rows.find((r) => {
      const kb = dishKeySet(r.meal_name);
      return kb.size === ka.size && [...ka].every((k) => kb.has(k));
    }) ?? null
  );
}
