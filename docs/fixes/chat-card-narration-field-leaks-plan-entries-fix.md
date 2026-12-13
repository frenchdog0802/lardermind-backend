# Fix design

- Broaden narration patterns (zh/en/es/fr/de/ja) + stream holdback prefixes; card text falls back to the localized approval sentence when everything is narration.
- New `field-names.ts`: scrub known keys to localized words (unknown parenthetical key dumps dropped, snake_case humanized; code/links/URLs untouched), applied in `cleanModelText`, streaming (`FieldNameStreamFilter`) and the merged stream text.
- `foldPlanSlots` in normalize-args (runs before the approval card, idempotent in the executor): sides always folded; extra dishes folded in dinner-only plans spanning >=3 days. Result carries `mergedIntoMain`.
- `canonicalRiceName` applied in `mergeAddShoppingListItem` (also matches legacy alias rows).
- Prompt/tool description updated. Rollback: revert the commit.
- Regression tests: `src/agent/round5.test.ts`; updated two tests that encoded the old 10-entry behaviour.
