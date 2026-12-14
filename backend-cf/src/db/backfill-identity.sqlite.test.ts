import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { planIdentityBackfill } from './backfill-identity';
import { getRecipeDto } from './recipe';
import { listShoppingListItems, toShoppingListItemDto } from './shopping-list';

const U = 'u-bf';

function load(sqlite: ReturnType<typeof createSqliteD1>['sqlite']) {
  const all = (t: string) => sqlite.prepare(`SELECT * FROM ${t}`).all() as any[];
  return {
    recipeIngredients: all('recipe_ingredients'),
    shopping: all('shopping_list_items'),
    pantry: all('pantry_items'),
    folders: all('folders'),
  };
}

describe('identity backfill (legacy rows -> clean name + amount_note + canonical_key)', () => {
  it('parses legacy suffixes, fills keys, collapses duplicates, and is idempotent', async () => {
    const { db, sqlite } = createSqliteD1();
    sqlite.exec(`INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('${U}','A','B','A B','bf@x.com','gbf')`);
    sqlite.exec(`INSERT INTO recipes (id, user_id, meal_name, instructions) VALUES ('r1','${U}','Soup','x')`);
    const ing = (id: string, name: string, q: string, unit: string, o: number) =>
      sqlite.prepare(`INSERT INTO recipe_ingredients (id, recipe_id, name, quantity, unit, sort_order) VALUES (?, 'r1', ?, ?, ?, ?)`).run(id, name, q, unit, o);
    ing('i1', '鹽（一小撮）', '0', '', 0);
    ing('i2', '鹽（一小撮）（一小撮）', '0', '', 1);
    ing('i3', 'Salt (a pinch)', '0', '', 2);
    ing('i4', 'Eggs', '3', 'pcs', 3);
    ing('i5', 'Tofu (firm)', '200', 'g', 4);
    const shop = (id: string, name: string, q: string, unit: string, extra = '') =>
      sqlite.prepare(`INSERT INTO shopping_list_items (id, user_id, name, quantity, unit, checked, has_been_added_to_pantry, created_at, updated_at) VALUES (?, '${U}', ?, ?, ?, 0, 0, 1, 1)`).run(id, name, q, unit);
    shop('s1', 'Eggs', '6', 'pcs');
    shop('s2', '雞蛋', '4', 'pcs');
    shop('s3', 'black pepper (to taste)', '1', 'pcs'); // round-6d placeholder
    shop('s4', '黑胡椒（少許）', '0', '');
    sqlite.prepare(`INSERT INTO pantry_items (id, user_id, name, quantity, unit) VALUES ('p1', '${U}', '雞蛋', '2', 'pcs')`).run();
    sqlite.prepare(`INSERT INTO folders (id, user_id, name, icon) VALUES ('f1', '${U}', 'Favorites', ''), ('f2', '${U}', 'My Stuff', '')`).run();

    const plan = planIdentityBackfill(load(sqlite));
    expect(plan.statements.length).toBeGreaterThan(0);
    expect(plan.counts.collapsedShopping).toBe(2); // 雞蛋 into Eggs; one pepper row
    for (const s of plan.statements) sqlite.exec(s);

    const dto = (await getRecipeDto(db, U, 'r1'))!;
    expect(dto.ingredients).toEqual([
      { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
      { name: '鹽', quantity: 0, unit: '', amount_note: '一小撮' },
      { name: 'Salt', quantity: 0, unit: '', amount_note: 'a pinch' },
      { name: 'Eggs', quantity: 3, unit: 'pcs' },
      { name: 'Tofu (firm)', quantity: 200, unit: 'g' },
    ]);
    const raw = sqlite.prepare(`SELECT name, amount_note, canonical_key FROM recipe_ingredients ORDER BY sort_order`).all() as any[];
    expect(raw.map((r) => r.name)).toEqual(['鹽', '鹽', 'Salt', 'Eggs', 'Tofu (firm)']);
    expect(raw.map((r) => r.canonical_key)).toEqual(['salt', 'salt', 'salt', 'egg', raw[4].canonical_key]);

    const rows = await listShoppingListItems(db, U);
    expect(rows).toHaveLength(2);
    const dtos = rows.map(toShoppingListItemDto);
    expect(dtos.find((d) => d.name === 'Eggs')).toMatchObject({ quantity: 10, unit: 'pcs' });
    expect(dtos.find((d) => d.amount_note)).toMatchObject({ name: 'black pepper', quantity: 0, unit: '', amount_note: expect.any(String) });
    expect(sqlite.prepare(`SELECT canonical_key FROM pantry_items WHERE id='p1'`).get()).toEqual({ canonical_key: 'egg' });
    expect(sqlite.prepare(`SELECT id, system_key FROM folders WHERE id IN ('f1','f2') ORDER BY id`).all()).toEqual([
      { id: 'f1', system_key: 'favorites' },
      { id: 'f2', system_key: null },
    ]);

    // Idempotent: the second run plans nothing.
    const again = planIdentityBackfill(load(sqlite));
    expect(again.statements).toEqual([]);
  });
});
