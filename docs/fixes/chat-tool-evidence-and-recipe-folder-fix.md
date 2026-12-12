# Fix design: chat-tool-evidence-and-recipe-folder

1. History: `getRecentMessagesForModel` also selects `response_type`, `card_data`; pure helper `toolEvidenceNote` appends a capped `[Tool results from this turn (ground truth): ...]` to assistant content.
2. Prompt: ground-truth / no-retract / no-repeat / exact counts / saved-only-after-success rules; mention getShoppingList. Resume nudge asks for a reply from real tool results.
3. New read tool `getShoppingList` (guest-allowed, non-mutating).
4. `ensureUncategorizedFolder` (db/folder.ts); createRecipe (tool + route) defaults to it; recipe DTO listing/detail maps NULL/'' folder to it.
5. planMeals entries accept `ingredients`/`steps`; executor links by case-insensitive name else creates recipe in Uncategorized; reports recipesCreated/recipesLinked.
6. `addItemsToShoppingList` result adds addedCount/totalCount.

Alternatives: DB backfill migration (rejected: DTO mapping fixes old rows without touching prod data). Rollback: revert commits; no schema change.
Regression: vitest per item.
