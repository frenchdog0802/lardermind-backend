/**
 * Single source of truth for ingredient identity and vague amounts.
 *
 * Everything that decides "what ingredient is this" (cross-language canonical key) and "is the
 * amount vague" ("少許", "a pinch", "Parsley / a few sprigs") goes through this module:
 *  - WRITES store a CLEAN name + `amount_note` + `canonical_key` (never a "name（少許）" suffix).
 *  - READS use the stored `amount_note` / `canonical_key`; legacy suffix parsing and key
 *    recomputation exist only as a fallback for rows written before migration 0018.
 *  - Every comparison (merge, dedupe, shortages, subtraction, pantry) uses `keyOfRow`.
 */
import {
  canonicalIngredientKey,
  cleanVagueName,
  splitVagueName,
  vagueAmountNote,
  vagueIngredient,
} from './units';

export type IdentityLineInput = {
  name: string;
  quantity?: number | string | null;
  unit?: string | null;
  amount_note?: string | null;
  /** The model's english singular hint; wins over the name when present. */
  canonical_en?: string | null;
};

export type IdentityLine = {
  /** Clean display name: never carries a vague-amount suffix. */
  name: string;
  /** 0 for vague lines. */
  quantity: number;
  /** '' for vague lines. */
  unit: string;
  amount_note: string | null;
  canonical_key: string;
};

export type NormalizeOptions = {
  /** Treat `quantity 0` with no unit as vague ("to taste") — used by shopping adds. */
  zeroIsVague?: boolean;
  /** Unit used for numeric lines with an empty unit ('' keeps it empty). */
  defaultUnit?: string;
};

function numberOf(q: unknown): number {
  if (typeof q === 'number') return Number.isFinite(q) ? q : 0;
  if (typeof q === 'string' && q.trim() !== '') {
    const n = Number(q);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/**
 * Normalise ONE ingredient line from any source (REST body, model args, legacy rows).
 * Idempotent: normalising its own output returns the same line.
 */
export function normalizeIngredientLine(
  raw: IdentityLineInput,
  opts: NormalizeOptions = {},
): IdentityLine {
  const rawName = (raw.name ?? '').trim();
  const base = splitVagueName(rawName)?.base || rawName;
  const unitIn = (raw.unit ?? '').trim();
  const hint = typeof raw.canonical_en === 'string' ? raw.canonical_en : null;

  let note =
    vagueIngredient({
      name: rawName,
      quantity: raw.quantity ?? undefined,
      unit: raw.unit ?? undefined,
      amount_note: raw.amount_note ?? undefined,
    })?.note ?? null;
  if (!note && opts.zeroIsVague && numberOf(raw.quantity) === 0 && !unitIn) note = 'to taste';

  if (note) {
    return {
      name: base,
      quantity: 0,
      unit: '',
      amount_note: note,
      canonical_key: canonicalIngredientKey(base, hint),
    };
  }
  return {
    name: base,
    quantity: numberOf(raw.quantity),
    unit: unitIn || (opts.defaultUnit ?? ''),
    amount_note: null,
    canonical_key: canonicalIngredientKey(base, hint),
  };
}

type NamedRow = {
  name: string;
  quantity?: string | number | null;
  amount_note?: string | null;
  canonical_key?: string | null;
};

/**
 * The vague note of a stored row, with its clean name. `amount_note` wins; a legacy name
 * suffix is only a fallback (for recipes only while quantity is 0; `legacyAnyQty` is for
 * shopping placeholders that were stored as "1 pcs").
 */
export function readRowAmount(
  row: NamedRow,
  opts: { legacyAnyQty?: boolean } = {},
): { name: string; note: string | null } {
  const q = numberOf(row.quantity);
  const stored = row.amount_note?.trim();
  const clean = cleanVagueName(row.name).name;
  // A row with a real quantity is numeric even if a stale note survived an update.
  if (stored) return q > 0 ? { name: clean, note: null } : { name: clean, note: stored };
  if (q === 0 || opts.legacyAnyQty) {
    const legacy = splitVagueName(row.name);
    if (legacy) return { name: legacy.base || row.name, note: legacy.note };
  }
  return { name: row.name, note: null };
}

/** Cross-language identity of a stored row: the stored key, else recomputed from the clean name. */
export function keyOfRow(row: NamedRow): string {
  const stored = row.canonical_key?.trim();
  if (stored) return stored;
  return canonicalIngredientKey(cleanVagueName(row.name).name);
}

/** The clean name of any (possibly legacy-suffixed) name. */
export function cleanName(name: string): string {
  return cleanVagueName(name).name;
}

/** The vague note carried as a legacy name suffix, else null. */
export function legacyNameNote(name: string): string | null {
  return splitVagueName(name)?.note ?? null;
}

export { vagueAmountNote };
