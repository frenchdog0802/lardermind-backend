import { findPantryByNameLoose, getPantryItem } from '../../db/pantry';
import { normalizeToolQuantity, normalizeToolUnit } from '../../db/units';
import { normalizeIngredientLine } from '../../db/ingredient-identity';

type ToolCallLike = { name: string; arguments: Record<string, unknown> };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}


const ALTERNATIVE_SEPARATOR = /\s*[,;(]?\s+or\s+/i;

/**
 * A meal slot holds exactly one dish per entry. If the model writes alternatives into a single
 * dish name ("Buttered Carrots, or Sliced Tomato Salad if you have tomatoes"), keep the first
 * alternative only so approval never fans out into several recipes / calendar rows.
 */
export function pickDishAlternative(name: string): string {
  const trimmed = name.trim();
  const first = trimmed.split(ALTERNATIVE_SEPARATOR)[0]?.trim().replace(/[,;(]+$/, '').trim();
  return first || trimmed;
}

const RICE_NAME_RE =
  /^(?:白飯|白饭|白米飯|白米饭|米飯|米饭|飯|饭|白米|steamed rice|cooked rice|white rice|plain rice|rice|arroz(?: blanco)?|riz(?: blanc)?|reis|ご飯|ごはん|白ご飯)$/i;
const SIDE_NAME_RE = /小菜|配菜|\bside dish(?:es)?\b|\bsides?\b|\bguarnici[oó]n\b|\bbeilage\b|\baccompagnement\b|副菜/i;

/** Obvious sides / staples that belong with the main dish of a slot (rice, 小菜, side dishes). */
export function isSideDishName(name: string): boolean {
  const n = name.trim();
  return RICE_NAME_RE.test(n) || SIDE_NAME_RE.test(n);
}

function joinDishNames(main: string, extrasIn: string[], kind: 'side' | 'dish'): string {
  const cjk = /[\u3400-\u9fff]/.test(main);
  if (cjk) return kind === 'side' ? `${main}配${extrasIn.join('、')}` : `${main}、${extrasIn.join('、')}`;
  const extras = extrasIn.map((e) => (RICE_NAME_RE.test(e.trim()) && /^[\x00-\x7f]*$/.test(main) ? 'rice' : e));
  if (/^[\x00-\x7f]*$/.test(main) && extras.every((e) => /^[\x00-\x7f]*$/.test(e))) {
    return kind === 'side' ? `${main} with ${extras.join(' and ')}` : `${main} + ${extras.join(' + ')}`;
  }
  return `${main} + ${extras.join(' + ')}`;
}

/**
 * Main dish of a folded calendar name: 「番茄炒蛋配白飯」→ 番茄炒蛋, "Tomato Eggs with rice" →
 * "Tomato Eggs", "A + B" → "A". Returns the trimmed input when it is not a folded name.
 */
export function mainDishOfFoldedName(name: string): string {
  const n = name.trim();
  const first = n.split(/\s*(?:搭配|配|、|＋|\+)\s*|\s+(?:with|and|con|avec|mit|y|et|und)\s+/i)[0]?.trim();
  return first || n;
}

export type PlanFoldNote = { serving_date: string; meal_type: string; into: string; from: string[] };

/**
 * One calendar entry per (date, meal_type) slot: sides (rice, 小菜, side dishes) are folded into
 * the main dish name and recipe; in a dinners-only plan spanning several days other extra dishes
 * are folded too. Returns the entries plus what was merged.
 */
export function foldPlanSlots(entries: unknown[]): { entries: unknown[]; merged: PlanFoldNote[] } {
  const groups = new Map<string, number[]>();
  entries.forEach((raw, i) => {
    const e = asRecord(raw);
    if (!e || typeof e.meal_name !== 'string' || !e.meal_name.trim()) return;
    if (typeof e.serving_date !== 'string' || typeof e.meal_type !== 'string') return;
    const key = `${e.serving_date}|${e.meal_type.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const typed = entries.map(asRecord).filter((e) => e && typeof e.meal_type === 'string');
  const dinnerOnly =
    typed.length > 0 &&
    typed.every((e) => String(e!.meal_type).toLowerCase() === 'dinner') &&
    new Set(typed.map((e) => e!.serving_date)).size >= 3;
  const drop = new Set<number>();
  const replace = new Map<number, Record<string, unknown>>();
  const merged: PlanFoldNote[] = [];
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const rec = (i: number) => entries[i] as Record<string, unknown>;
    const mainIdx = idxs.find((i) => !isSideDishName(rec(i).meal_name as string)) ?? idxs[0];
    const sides = idxs.filter((i) => i !== mainIdx && isSideDishName(rec(i).meal_name as string));
    const others = idxs.filter((i) => i !== mainIdx && !sides.includes(i));
    const foldOthers = dinnerOnly ? others : [];
    if (sides.length === 0 && foldOthers.length === 0) continue;
    let main = { ...rec(mainIdx) };
    let name = (main.meal_name as string).trim();
    const from: string[] = [];
    const absorb = (i: number) => {
      const src = rec(i);
      drop.add(i);
      from.push((src.meal_name as string).trim());
      if (Array.isArray(src.ingredients)) {
        main.ingredients = [...(Array.isArray(main.ingredients) ? main.ingredients : []), ...src.ingredients];
      }
      if (Array.isArray(src.steps) && src.steps.length > 0) {
        main.steps = [...(Array.isArray(main.steps) ? main.steps : []), ...src.steps];
      }
    };
    sides.forEach(absorb);
    if (sides.length) name = joinDishNames(name, from.slice(), 'side');
    const before = from.length;
    foldOthers.forEach(absorb);
    if (foldOthers.length) name = joinDishNames(name, from.slice(before), 'dish');
    // Remember the main dish's own name so approval can link the user's existing recipe for it.
    main = { ...main, meal_name: name, main_meal_name: main.main_meal_name ?? (main.meal_name as string).trim() };
    replace.set(mainIdx, main);
    merged.push({
      serving_date: String(main.serving_date),
      meal_type: String(main.meal_type),
      into: name,
      from,
    });
  }
  if (merged.length === 0) return { entries, merged };
  return { entries: entries.map((e, i) => replace.get(i) ?? e).filter((_, i) => !drop.has(i)), merged };
}

function lineInput(o: Record<string, unknown>) {
  return {
    name: typeof o.name === 'string' ? o.name : '',
    quantity: o.quantity as number | string | undefined,
    unit: typeof o.unit === 'string' ? o.unit : undefined,
    amount_note: typeof o.amount_note === 'string' ? o.amount_note : undefined,
  };
}

/** Vague amounts stay vague (quantity 0, unit '', note kept); the number is dropped. */
function normalizeVagueIngredients(raw: unknown): { ingredients?: unknown[] } {
  if (!Array.isArray(raw)) return {};
  return {
    ingredients: raw.map((r) => {
      const ing = asRecord(r);
      const line = ing ? normalizeIngredientLine(lineInput(ing)) : null;
      return ing && line?.amount_note
        ? { ...ing, name: line.name, quantity: 0, unit: '', amount_note: line.amount_note }
        : r;
    }),
  };
}

function normalizePlanMealEntries(meals: unknown[]): { meals: unknown[]; merged: PlanFoldNote[] } {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const raw of meals) {
    const entry = asRecord(raw);
    if (!entry || typeof entry.meal_name !== 'string') {
      out.push(raw);
      continue;
    }
    const meal_name = pickDishAlternative(entry.meal_name);
    const key = `${entry.serving_date}|${entry.meal_type}|${meal_name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...entry, meal_name, ...normalizeVagueIngredients(entry.ingredients) });
  }
  const folded = foldPlanSlots(out);
  return { meals: folded.entries, merged: folded.merged };
}

/**
 * Constrain units to the app unit list BEFORE the approval card is built and the
 * pending call is stored, so the card shows (and approval applies) the real unit:
 * invented units (bottle, carton, loaf) are mapped, missing units are defaulted,
 * and a pantry quantity update without a unit inherits the row's current unit.
 */
export async function normalizeToolCallArgs<T extends ToolCallLike>(
  db: D1Database,
  userId: string,
  toolCalls: T[],
): Promise<T[]> {
  const out: T[] = [];
  for (const call of toolCalls) {
    const args = call.arguments ?? {};
    let next: Record<string, unknown> | null = null;

    if (call.name === 'addPantryItems' || call.name === 'addItemsToShoppingList') {
      const items = Array.isArray(args.items) ? args.items : [];
      next = {
        ...args,
        items: items.map((raw) => {
          const item = asRecord(raw);
          if (!item) return raw;
          const name = typeof item.name === 'string' ? item.name : '';
          // Shopping keeps vague items number-less (clean name + amount_note); the pantry has no
          // place for a note, so it keeps the 1 pcs convention.
          const line = normalizeIngredientLine(lineInput(item), {
            zeroIsVague: call.name === 'addItemsToShoppingList',
          });
          if (line.amount_note) {
            return call.name === 'addItemsToShoppingList'
              ? { ...item, name: line.name, quantity: 0, unit: '', amount_note: line.amount_note }
              : { ...item, name: line.name, quantity: 1, unit: 'pcs' };
          }
          return {
            ...item,
            ...normalizeToolQuantity(
              name,
              num(item.quantity, 1),
              typeof item.unit === 'string' ? item.unit : '',
            ),
          };
        }),
      };
    } else if (call.name === 'updatePantryItems') {
      const items = Array.isArray(args.items) ? args.items : [];
      const mapped: unknown[] = [];
      for (const raw of items) {
        const item = asRecord(raw);
        if (!item) {
          mapped.push(raw);
          continue;
        }
        const id =
          typeof item.pantry_item_id === 'string' ? item.pantry_item_id.trim() : '';
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        const row = id
          ? await getPantryItem(db, userId, id)
          : name
            ? await findPantryByNameLoose(db, userId, name)
            : null;
        const rawUnit = typeof item.unit === 'string' ? item.unit.trim() : '';
        const label = name || row?.name || '';
        const qty = num(item.quantity, num(item.delta, 1));
        if (rawUnit) {
          const norm = normalizeToolQuantity(label, qty, rawUnit);
          const converted = norm.unit !== rawUnit.toLowerCase() && norm.quantity !== qty;
          const patch: Record<string, unknown> = { unit: norm.unit };
          if (converted) {
            if (typeof item.delta === 'number') patch.delta = norm.quantity;
            else patch.quantity = norm.quantity;
          }
          mapped.push({ ...item, ...patch });
          continue;
        }
        const unit = row?.unit?.trim() || normalizeToolUnit(label, '', qty);
        mapped.push({ ...item, unit });
      }
      next = { ...args, items: mapped };
    } else if (call.name === 'planMeals' && Array.isArray(args.meals)) {
      const norm = normalizePlanMealEntries(args.meals);
      next = {
        ...args,
        meals: norm.meals,
        ...(norm.merged.length > 0 ? { merged_into_main: norm.merged } : {}),
      };
    } else if (call.name === 'createRecipe' || call.name === 'updateRecipe') {
      if (typeof args.meal_name === 'string' && call.name === 'createRecipe') {
        next = { ...args, meal_name: pickDishAlternative(args.meal_name) };
      }
      if (Array.isArray(args.ingredients)) {
        next = {
          ...(next ?? args),
          ingredients: args.ingredients.map((raw) => {
            const ing = asRecord(raw);
            if (!ing) return raw;
            // Vague amounts stay vague: the card and the save show "黑胡椒（少許）", no number.
            const line = normalizeIngredientLine(lineInput(ing));
            if (line.amount_note) {
              return { ...ing, name: line.name, quantity: 0, unit: '', amount_note: line.amount_note };
            }
            return {
              ...ing,
              ...normalizeToolQuantity(
                typeof ing.name === 'string' ? ing.name : '',
                num(ing.quantity, 0),
                typeof ing.unit === 'string' ? ing.unit : '',
                'recipe',
              ),
            };
          }),
        };
      }
    }

    out.push(next ? { ...call, arguments: next } : call);
  }
  return out;
}
