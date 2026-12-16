# Recipe nutrition (per-serving estimate) — Step 1

Source analysis: `NUTRITION_ASSESSMENT.md` (opus-handoff). Owner approval and gating decisions: `SONNET_TASK_nutrition_build.md`.

## What / why
Show an estimated per-serving nutrition label (kcal, protein, carbs, fat, optional fiber/sugar/sodium) on recipes.
Step 2 (food log, goals) is out of scope here.

## Scope (backend, this repo)
- Additive migration `0019_recipe_nutrition.sql` (`servings`, `nutrition_json`, `nutrition_source`, `nutrition_updated_at`).
- Recipe DTO gains `servings` and `nutrition`; POST/PUT accept both; servings falls back to the legacy "Serves N." line.
- AI tools (`createRecipe`, `updateRecipe`, `planMeals`) persist servings + an LLM estimate at creation, free for all tiers.
- `POST /api/recipe/:id/nutrition`: Pro-only estimate/refresh; does not use the AI message quota; per-user rate limit.
- Editing ingredients/servings invalidates the stored estimate (AI edits recompute it).
- Staging/local-only, dry-run-by-default backfill script.

## Out of scope
Web/iOS UI (Parts B/C), USDA-backed hybrid, food logging, goals, production backfill.

## Edge cases
Recipes without ingredients (no estimate); servings unknown (default 2, flagged low-confidence in backfill);
estimate failure never fails recipe save; user-typed figures are never overwritten by the backfill; guests get `signup_required`.

## Disclaimers
Figures are estimates, "Not medical or dietary advice" (clients); the system prompt never lets the model call them exact or medical.
