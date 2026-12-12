# RCA: chat-tool-evidence-and-recipe-folder

- `getRecentMessagesForModel` (src/db/chat.ts) replays only role+content; tool calls/results (stored in `response_type`/`card_data`) never reach the model.
- Tool list has no shopping-list reader.
- `createRecipe` (db + agent tool + POST /api/recipe) passes `folder_id ?? null`; `toRecipeDto` maps NULL to ''.
- `executePlanMeals` only links an existing recipe by name; never creates one.
- `addItemsToShoppingList` result has no addedCount/totalCount; prompt lacked rules against retracting / re-adding.
