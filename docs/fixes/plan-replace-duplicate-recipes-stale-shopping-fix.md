# Fix: plan replace reuses recipes, reconciles shopping (round 6e)

- `db/dish-keys.ts`: dish identity = canonical ingredient keys + cooking-method keys (stir-fry, stew, soup, curry, fried rice, mapo tofu, ...); side words (rice/白飯/配/with/and) dropped; unknown words kept so unrelated dishes never match. `planMeals` links a same-dish saved recipe before creating one. Result adds `linkedExistingCount` / `recipesCreatedCount` (real counts; `createdCount` stays the number of calendar entries).
- `subtractIngredientsFromShoppingList` (shopping-list.ts): replaced meals' recipe ingredients (already household-sized, so no extra scaling) are subtracted from unchecked, unsynced rows (canonical key, unit conversion incl. count<->mass); rows <= 0 are deleted; runs BEFORE the new shortages are added; reported as `shoppingReconciled {removedRows, reducedRows}`. `mode: "add"` never reconciles.
- Merge sums are stored kitchen-rounded (g/ml/count rounded up; kg/l/oz/lb 2 decimals).
- Vague adds are named `x (to taste)` / `x（少許）`, 1 pcs; a clean-name row always wins and a vague row is dropped (on add and merge-on-read).
- Prompt: call listMyRecipes and reuse before planMeals; mention reconciliation in one line.
- Tests: `agent/tools/round6e.sqlite.test.ts`. Rollback: revert the commit (no schema change).
