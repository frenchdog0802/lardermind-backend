# Bug: chat forgets tool results; recipes land without folder; plans create no recipes

Status: Resolved (branch feat/slim-system-prompt)

## Current
- Follow-up turns: model says "I didn't see a save result", "I haven't called any tools", "can't read the Shopping list", retracts correct answers.
- No shopping-list read tool.
- `createRecipe` stores `folder_id` NULL (80/89 prod recipes) -> iOS shows 0 recipes.
- `planMeals` entries have `recipe_id` '' (plans create no recipes).
- "Did you save the dishes as recipes?" made the model re-add shopping items (eggs 14+12).
- Shopping result gives no explicit count, model estimates.

## Expected
- Model sees compact ground-truth notes of earlier tool results; can read the shopping list; states counts exactly.
- Recipes always have a folder (default "Uncategorized"); old NULL rows map to it in the API.
- Approving a plan saves/links recipes for each dish (product decision, no extra cards).

## Repro
Staging, fresh account, /api/chat/send + /api/chat/resume.
