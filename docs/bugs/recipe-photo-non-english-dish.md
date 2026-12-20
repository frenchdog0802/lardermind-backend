# Bug: AI recipe photo renders the wrong dish for non-English names

Status: Resolved (see `docs/fixes/recipe-photo-non-english-dish-fix.md`)
Severity: Major
Type: Integration (model language capability)

## Current behavior
On staging, generating a photo for "番茄炒蛋" with `@cf/black-forest-labs/flux-1-schnell` produced a different dish.

## Expected behavior
The photo shows the actual finished dish (tomato and scrambled eggs).

## Reproduction
1. On staging, create a recipe named "番茄炒蛋" with ingredients 番茄 / 蛋.
2. `POST /api/recipe/:id/photo`.
3. Inspect the generated image.

## Related files
`backend-cf/src/lib/recipe-photo.ts` (`buildFoodPhotoPrompt`, `generateOrGetRecipePhoto`)

## Impact
Every recipe with a non-English name (zh-TW is a primary locale). Photos are cached in R2 per dish name, so a wrong image is reused by all users until forced regeneration.
