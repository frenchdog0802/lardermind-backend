# Fix: canonical ingredient keys
- `canonicalIngredientKey` in db/units.ts: bilingual alias map (150+ ingredients, zh-Hant/Hans), strips parentheticals and cut words; `ingredientNameKey` delegates so pantry/availability matching is cross-language.
- Tools accept optional `canonical_en` per item; used when present.
- mergeAddShoppingListItem merges by key (unit conversion where possible); GET /api/shopping-list and getShoppingList collapse existing duplicates (idempotent, persisted).
- Rollback: revert. Tests: exact examples, idempotency, pantry matching.
