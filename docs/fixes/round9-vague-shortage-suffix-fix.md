# Fix design: round 9

- `db/units.ts`: `splitVagueName` strips ALL trailing vague suffixes (full/half-width, repeated); new vague words; `cleanVagueName`; `nameWithAmountNote` never stacks. Non-vague parentheticals (`Tofu (firm)`) are kept. All consumers (recipe create/update/DTO, shopping, tools, hitl) already go through these. DTO repair only; GET never writes.
- `db/meal-plan.ts`: shortages carry clean name + `amount_note`; `computeWeekAvailability` annotates every per-meal and week shortage with `onShoppingList`, `shoppingListQuantity/Unit`, `stillNeeded` using canonical keys and count<->mass conversion against UNCHECKED shopping rows (one extra query, only when something is short). Vague lines still never enter `weekShortages`.
- `hitl.ts`: `createRecipeSummary` (<= 6 ingredients, ~160 chars, never prints 0).
- `mergeAddShoppingListItem` returns `replacedVague`; add paths return `vagueReplaced:[{name,note,quantity,unit}]` + a note for the model.
- `db/folder.ts`: creation-race dedupe for default folders (oldest wins). No migration.
- `approvalHandled` string in 6 languages. Prompt: dish names follow reply language (word budget held at <1300).
- Regression tests: `agent/tools/round9.sqlite.test.ts`.
- Rollback: revert the commit; no schema change.
