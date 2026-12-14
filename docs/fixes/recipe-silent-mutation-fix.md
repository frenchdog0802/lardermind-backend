# Fix design: Saved recipe appears to change without a user edit

## Approach
Lock the invariant with a sqlite snapshot test; tighten the prompt so updateRecipe is only used when the user explicitly asks to change/scale a recipe; keep the updateRecipe approval card diff. dish-key matching is tested not to link different dishes (Tomato Egg Stir-Fry vs Egg Fried Rice).

## Alternatives considered
Prompt-only changes (insufficient: the server must enforce the invariant).

## Rollback
Revert the commit. Migration 0017 (shopping_list_items.amount_note) is additive and nullable; the previous Worker ignores it.

## Regression plan
Sqlite-backed tests in backend-cf (real migrations, real SQL); full `npm test` + `npm run typecheck`.
