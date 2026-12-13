# RCA: round 9 vague / shortage bugs

- Suffix stacking: `splitVagueName` stripped only ONE trailing `（…）` and `vagueAmountNote` did not know 一小撮/少量/依個人喜好, so a model- or round-trip-supplied suffix was kept in the base and a new one appended by `nameWithAmountNote`.
- Shortage names: `allocateIngredientsAgainstPool` copied the stored `recipe_ingredients.name` (with suffix) and needed 0 into shortages.
- No shopping-list awareness in `computeWeekAvailability`; the web compared nothing.
- Counts: the backend counts per user (`COUNT(*) FROM recipes WHERE user_id`), and `/api/folder` returns no counts. The one backend cause found is a race: `GET /api/folder` (`ensureDefaultFolders`) and `GET /api/recipe` (`ensureUncategorizedFolder`) both create "Uncategorized" when fired in parallel on first load (no unique index), splitting recipes across two folders. Per-folder counts in the web then disagree with the total. Remaining mismatch (stale cache) is frontend-only.
- "That approval was handled.": not present in the backend; the only close server string was the English `No pending action to resume` (404), now localized as `approvalHandled`.
- Quota copy: no backend string says daily for free/pro; the guest limit really is per day.
