# Feature: Recipe photos

## Why
Recipe list, detail and weekly meal-plan cards have no appetizing imagery. Competitor (Pickle) shows photos for every dish.

## What
- Generate a photo per dish with Workers AI `@cf/black-forest-labs/flux-1-schnell`, cache permanently in R2 keyed by a hash of the normalized dish name (shared across users: "Tomato Egg" is generated once).
- Daily D1 quota guard (global `RECIPE_PHOTO_DAILY_LIMIT`, default 150; per user Free 10 / Pro 30). R2 cache hits never consume quota.
- `POST /api/recipe/:id/photo` (owner only, `{force?}`) -> `{recipe, image, cached, generated}`; 404 / 429 `RECIPE_PHOTO_QUOTA_EXCEEDED` / 502.
- Auto-attach on recipe creation (REST + agent `createRecipe`): attach cached photo immediately, else best-effort background generation. Creation never fails or slows.
- `GET /api/media/recipe-photos/:objectName` serves from R2.
- `MealPlanDto.recipe_image_url` (LEFT JOIN recipes).

## Out of scope
Backfilling existing recipes; moderation; user-uploaded photo replacement (existing upload flow unchanged); agent-turn plumbing of request origin / `waitUntil` (agent path uses optional `API_ORIGIN` env + optional ctx.waitUntil).

## Edge cases
Non-Latin dish names (hash of normalized text); AI returns base64 / bytes / stream; AI failure after quota increment -> decrement; recipe already has image -> no-op unless `force`; guests can't call the route.
