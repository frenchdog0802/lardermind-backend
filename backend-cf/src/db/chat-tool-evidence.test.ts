import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../test-utils/sqlite-d1';
import { createSession, getRecentMessagesForModel, insertMessage, toolEvidenceNote } from './chat';

describe('toolEvidenceNote', () => {
  it('is empty for text / missing data', () => {
    expect(toolEvidenceNote('text', '{}')).toBe('');
    expect(toolEvidenceNote(null, null)).toBe('');
    expect(toolEvidenceNote('recipe_created', 'not json')).toBe('');
  });

  it('describes recipe_created', () => {
    const n = toolEvidenceNote(
      'recipe_created',
      JSON.stringify({ recipeId: 'r1', recipeName: 'Pasta', ingredientCount: 4 }),
    );
    expect(n).toContain('ground truth');
    expect(n).toContain("recipe_created 'Pasta' id=r1, ingredientCount=4");
  });

  it('describes shopping list items and counts', () => {
    const n = toolEvidenceNote(
      'shopping_list_updated',
      JSON.stringify({
        items: [
          { name: 'eggs', quantity: 12, unit: 'pcs' },
          { name: 'milk', quantity: 1, unit: 'l' },
        ],
        totalCount: 5,
      }),
    );
    expect(n).toContain('itemsAdded=2');
    expect(n).toContain('totalCount=5');
    expect(n).toContain('eggs 12 pcs, milk 1 l');
  });

  it('describes meal plans, multi_action and interrupts', () => {
    expect(
      toolEvidenceNote(
        'meal_plan_updated',
        JSON.stringify({ mealsScheduled: 7, recipesCreated: 6, recipesLinked: 1 }),
      ),
    ).toContain('mealsScheduled=7, recipesCreated=6, recipesLinked=1');
    const multi = toolEvidenceNote(
      'multi_action',
      JSON.stringify({
        actions: [
          { type: 'meal_plan_updated', data: { mealsScheduled: 3 } },
          { type: 'shopping_list_updated', data: { items: [{ name: 'rice' }] } },
        ],
      }),
    );
    expect(multi).toContain('mealsScheduled=3');
    expect(multi).toContain('shopping_list_updated itemsAdded=1: rice');
    expect(
      toolEvidenceNote('interrupt', JSON.stringify({ pendingTools: [{ name: 'planMeals' }] })),
    ).toContain('NOT yet executed: planMeals');
  });

  it('caps length', () => {
    const items = Array.from({ length: 200 }, (_, i) => ({ name: `item-number-${i}`, quantity: 1 }));
    const n = toolEvidenceNote('shopping_list_updated', JSON.stringify({ items }));
    expect(n.length).toBeLessThanOrEqual(600);
    expect(n.endsWith('…]')).toBe(true);
  });
});

describe('getRecentMessagesForModel tool evidence', () => {
  it('appends the note to assistant messages only', async () => {
    const { db, sqlite } = createSqliteD1();
    sqlite.exec(
      `INSERT INTO users (id, first_name, last_name, name, email, google_id) VALUES ('u1', 'A', 'B', 'A B', 'e@x.com', 'g1')`,
    );
    const s = await createSession(db, 'u1');
    await insertMessage(db, { userId: 'u1', sessionId: s.id, role: 'user', content: 'save pasta' });
    await insertMessage(db, {
      userId: 'u1',
      sessionId: s.id,
      role: 'assistant',
      content: 'Saved!',
      responseType: 'recipe_created',
      cardData: { recipeId: 'r1', recipeName: 'Pasta', ingredientCount: 3 },
    });
    const msgs = await getRecentMessagesForModel(db, 'u1', s.id);
    expect(msgs[0]).toEqual({ role: 'user', content: 'save pasta' });
    expect(msgs[1]!.content).toMatch(/^Saved!\n\n\[Tool results from this turn \(ground truth\): recipe_created 'Pasta'/);
  });
});

describe('toolEvidenceNote on resumed turns', () => {
  it('keeps steps already applied (priorCard) when a resume ends at a new approval card', () => {
    const note = toolEvidenceNote(
      'interrupt',
      JSON.stringify({
        pendingTools: [{ name: 'addMealPlanShortagesToShoppingList' }],
        priorCard: {
          type: 'meal_plan_updated',
          data: { mealsScheduled: 7, recipesCreated: 7, recipesLinked: 0 },
        },
      }),
    );
    expect(note).toContain('meal_plan_updated mealsScheduled=7, recipesCreated=7');
    expect(note).toContain('pending approval, NOT yet executed: addMealPlanShortagesToShoppingList');
  });

  it('reports alreadyPlanned and multi_action results from the final resumed message', () => {
    const note = toolEvidenceNote(
      'multi_action',
      JSON.stringify({
        actions: [
          { type: 'meal_plan_updated', data: { mealsScheduled: 0, alreadyPlanned: 7 } },
          { type: 'shopping_list_updated', data: { items: [{ name: 'eggs', quantity: 6, unit: 'pcs' }] } },
        ],
      }),
    );
    expect(note).toContain('alreadyPlanned=7');
    expect(note).toContain('eggs 6 pcs');
  });
});
