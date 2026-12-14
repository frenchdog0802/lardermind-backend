# Fix
- `normalizeRecipeName` (case/whitespace/punctuation/NFKC) used for plan->recipe resolution, planMeals duplicate checks and createRecipe duplicate check.
- computeWeekAvailability returns `coveredByPantry` and `unresolvedMeals` (no_linked_recipe / recipe_has_no_ingredients).
- Tool result `skipped` lists already_on_list / covered_by_pantry / no_linked_recipe / recipe_has_no_ingredients; `summary` text forbids "all already on your list" unless all reasons are already_on_list. planMeals passes skipped+summary through. Prompt updated.
Tests: src/agent/tools/shortage-skips.sqlite.test.ts.
