# Recipe nutrition — design (backend)

Requirements: `docs/features/recipe-nutrition.md`. API shapes: `/workspace/opus-handoff/NUTRITION_CONTRACT.md`.

## Data
`recipes.servings INTEGER`, `nutrition_json TEXT` (`{kcal, protein_g, carbs_g, fat_g, fiber_g?, sugar_g?, sodium_mg?}` per serving),
`nutrition_source` (`llm`|`user`), `nutrition_updated_at`. All nullable. DTO: `servings` (stored → legacy "Serves N." → null), `nutrition` (flat numbers + `source` + `updated_at`).

## Estimate (LLM, option (a) of the assessment)
`src/lib/nutrition.ts`: `estimateNutrition(env, recipe)` = one forced tool call (`recordNutrition`) via `completeChat`
(Anthropic, gateway fallback). Output is sanitised/clamped (kcal 0–3000 …); user input is validated strictly (400).
`src/db/recipe-nutrition.ts` loads the recipe, estimates and stores (`source: llm`). Estimating bypasses the chat route, so the AI message quota is never touched.

## Gating
- AI-created recipes: estimate stored for all tiers (cost is a fraction of a cent).
- `POST /api/recipe/:id/nutrition`: `resolveEntitlement().isPro` else `403 pro_required`; guests `403 signup_required`;
  30/hour/user via the existing fixed-window counter (`assertAuthAllowed`, subject `nutrition:user:<id>`).

## AI tools
`createRecipe`/`updateRecipe`: optional `servings` and `nutrition_per_serving` (inline, small). If absent, a post-save server estimate runs.
`planMeals`: only optional `servings` per entry (no inline figures: 28 entries would bloat the already large arguments); recipes it creates
get `servings` (entry → household size → 2) and a post-save estimate for at most 6 recipes per call, 3 in parallel, best-effort.
The executor receives `env` through `ToolExecContext`; callers without it (tests) skip estimation.

## Invalidation
`updateRecipe` clears the estimate when the ingredient fingerprint (name|qty|unit|note, order-insensitive) or servings change and no `nutrition` is sent.
AI `updateRecipe` then recomputes it.

## Backfill
`scripts/backfill-recipe-nutrition.mjs` + `src/db/backfill-nutrition.ts` (pure planner, tested). Staging/local only, dry run default (no model calls),
`--limit` 1–50 (default 10), Haiku by default, guarded `UPDATE … AND nutrition_json IS NULL` (idempotent, never overwrites).

## Risks
Estimate accuracy (±15–30%; mitigated by labelling), planMeals latency (+ ≤2 sequential rounds of 3 calls), servings ambiguity for old recipes.
