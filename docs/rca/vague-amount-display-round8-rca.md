# RCA: vague amounts, round 8

- Recipe storage keeps vague lines as `name（note）` (no amount_note column on `recipe_ingredients`); `toIngredientDto` returned that stored name and `row.unit`, only adding `amount_note`. Clients rendered name + quantity.
- `hitl.ts` `itemQtyLabel` / `updateRecipeSummary` printed any numeric quantity, including 0.
- A shopping row's note counted as vague regardless of quantity, and `updateShoppingListItem` never cleared a note when only quantity/unit were patched, so a numeric row with a stale note was served as "0 / ''".
- The status line used `resolveChatLanguage(language, [message])` (message wins over UI language).
- Reply cleanup had no pattern for "without numeric amounts / default quantity" claims.
