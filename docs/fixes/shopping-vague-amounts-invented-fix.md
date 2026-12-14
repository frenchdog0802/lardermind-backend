# Fix design: Vague amounts get an invented number on the shopping list

## Approach
New nullable column shopping_list_items.amount_note (migration 0017). Vague input = amount_note, name suffix, vague unit/quantity word, or quantity 0 with empty unit. Stored as quantity 0, unit '', clean name. Add-on-existing is a no-op reported as already-on-list. Merge-on-read drops vague rows when a numeric row of the same key exists and collapses duplicate vague rows. Pantry sync/unsync skip the pantry for vague rows. Reply guard strips 'needs a number'/placeholder sentences; prompt forbids explaining storage.

## Alternatives considered
Prompt-only changes (insufficient: the server must enforce the invariant).

## Rollback
Revert the commit. Migration 0017 (shopping_list_items.amount_note) is additive and nullable; the previous Worker ignores it.

## Regression plan
Sqlite-backed tests in backend-cf (real migrations, real SQL); full `npm test` + `npm run typecheck`.
