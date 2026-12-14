# Fix design: vague amounts, round 8

- `db/recipe.ts`: `toIngredientDto` strips the suffix -> clean name, `amount_note`, quantity 0, unit ''. `buildIngredientRows` accepts clean name + `amount_note` or an old suffixed name (stored internally with suffix; no migration). `routes/recipe.ts` accepts `amount_note` with no quantity/unit. `createRecipe`/`updateRecipe` tools pass `amount_note`; recipe card data carries it.
- `hitl.ts`: vague items print "name note"; updateRecipe diff prints notes.
- `db/shopping-list.ts`: `rowVagueNote` ignores a stored note when quantity > 0; `updateShoppingListItem` clears a leftover note on a numeric update.
- `agent-loop.ts` / `stream-chat.ts`: new `uiLanguage` (from request `language`, else reply language) drives status lines, approval sentence + card summaries, resume/fallback messages. Reply language logic unchanged.
- `tool-runs.ts` + prompt: strip claims of numeric amounts/placeholders.
- Rollback: revert the commit; no migration.
- Regression tests: `src/agent/tools/round8.sqlite.test.ts`.
