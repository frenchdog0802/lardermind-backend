# Fix design: Calendar missing-ingredients text disagrees with the shopping list

## Approach
Backend unchanged for the banner; frontend note written for the web repo.

## Alternatives considered
Prompt-only changes (insufficient: the server must enforce the invariant).

## Rollback
Revert the commit. Migration 0017 (shopping_list_items.amount_note) is additive and nullable; the previous Worker ignores it.

## Regression plan
Sqlite-backed tests in backend-cf (real migrations, real SQL); full `npm test` + `npm run typecheck`.
