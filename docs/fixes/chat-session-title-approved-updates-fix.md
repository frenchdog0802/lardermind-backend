# Fix design: Chat sessions titled 'Approved kitchen updates'

## Approach
Title on interrupt turns too; resume derives the title from the first user message (never the approval text); GET /api/chat/sessions repairs placeholder titles ('New chat', 'Approved/Rejected kitchen updates' in any locale) from the first user message.

## Alternatives considered
Prompt-only changes (insufficient: the server must enforce the invariant).

## Rollback
Revert the commit. Migration 0017 (shopping_list_items.amount_note) is additive and nullable; the previous Worker ignores it.

## Regression plan
Sqlite-backed tests in backend-cf (real migrations, real SQL); full `npm test` + `npm run typecheck`.
