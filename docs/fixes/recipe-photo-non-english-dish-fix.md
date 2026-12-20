# Fix: translate non-English dish names before image generation

## Approach
Add `translateDishForImagePrompt(env, mealName, ingredients)`. When the name or the top 4 ingredients contain non-ASCII characters (`/[^\x00-\x7F]/`), call `@cf/meta/llama-3.2-1b-instruct` (max_tokens 60) for a short English food-photography description. `buildFoodPhotoPrompt` uses it in place of the raw name and ingredients. Pure-ASCII input skips the call entirely.

Any error or empty response returns null, and the prompt falls back to the original name and ingredients. Photo generation never fails because of translation.

## Alternatives considered
- Translate at recipe creation and store it: needs a schema change and a backfill. Rejected as heavier.
- Larger translation model: more latency and neurons for a short task.

## Scope
`backend-cf/src/lib/recipe-photo.ts`; tests in `src/routes/recipe-photo.sqlite.test.ts`.

## Migration / backfill
None. Existing cached photos can be refreshed with `force`.

## Rollback
Revert the commit. The change is additive and has no data dependency.

## Risks
- Extra Workers AI neurons and latency, only for non-ASCII dishes.
- A 1B model may translate imperfectly. It is still better than raw CJK, and the fallback is safe.

## Regression test plan
- Non-ASCII name: llama is called and the English description reaches flux.
- ASCII name: no llama call.
- Llama throws or returns empty: photo still generated with the fallback prompt.
