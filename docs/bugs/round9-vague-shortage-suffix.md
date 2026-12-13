# Round 9: vague names with stacked suffixes, shortage banner mismatches

Severity: high (visible in chat card, recipe detail/edit, calendar banner).

## Current vs expected
- Calendar banner / month view show `black pepper（少許） (0)`, `鹽（一小撮）（一小撮）（一小撮） (0)`. Expected: clean name + amount_note, no `(0)`.
- Saving a Chinese recipe with 鹽 一小撮 yields `鹽（一小撮）（一小撮）` after each save/round-trip. Expected: idempotent.
- createRecipe/updateRecipe approval card shows only the title. Expected: concise ingredient list.
- Banner "還缺：番茄 (300g)…" while the shopping list already holds Tomato 3 pcs. Expected: server says `onShoppingList`.
- Vague shopping row replaced by a number (garlic 少許 -> 7 clove) without the reply saying so.
- Recipe counts "All 10 / Uncategorized 9" vs 8 cards.
- Server string "That approval was handled." not localized.
