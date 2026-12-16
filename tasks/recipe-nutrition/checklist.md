# Checklist

- [x] 1 Migration 0019, DTO/input/route changes, servings fallback
- [x] 2 estimateNutrition + Pro-only `POST /api/recipe/:id/nutrition` (no AI quota, rate limited)
- [x] 3 createRecipe/updateRecipe/planMeals persistence, prompt line
- [x] 4 OpenAPI
- [x] 5 Backfill script (staging/local, dry run default) + planner
- [x] 6 Tests, `NUTRITION_CONTRACT.md`, `nutrition-fixture.json`
- [ ] Apply 0019 to staging, deploy, run backfill dry run (orchestrator)
