# Recipe photos - design

- Migration `0020_recipe_photo_usage.sql`: `recipe_photo_usage(day_utc, scope, count, updated_at, PK(day_utc, scope))`; scope `global` or `user:<id>`.
- `src/lib/recipe-photo.ts`: `normalizeDishKey`, `buildFoodPhotoPrompt`, quota (`reserveQuota` = single atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit`; `releaseQuota` decrements), `generateOrGetRecipePhoto`, `autoAttachRecipePhoto` (cache attach + background generation).
- Order: recipe already has image -> R2 head hit (attach) -> reserve global then user quota -> AI -> R2.put -> UPDATE recipes -> DTO. Any failure after reservation releases it.
- URL: `mediaUrl(origin, 'recipe-photos/<hash>.jpg')` (same helper as upload.ts), stored in `recipes.image_url` / `image_public_id`.
- Media: new route `GET /api/media/recipe-photos/:objectName` registered before the `:userId/:objectName` route; strict regex.
- Meal plan: `listMealPlans`/`getMealPlan` LEFT JOIN recipes; `toMealPlanDto` emits `recipe_image_url`.
- Risks: agent path lacks request origin -> uses `env.API_ORIGIN`, skipped if unset.
