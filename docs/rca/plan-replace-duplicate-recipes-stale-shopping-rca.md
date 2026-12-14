# RCA: plan replace duplicates recipes / stale shopping (round 6e)

- Recipe duplication: planMeals linked saved recipes only by exact normalized name (plus the folded main dish), so a translated or reworded dish name never matched.
- Stale shopping: replace deleted the old PLANNED meals but nothing reversed the shortages they had added to the list.
- Rounding: merge sums stored 4-decimal floats instead of kitchen-rounded quantities.
- Vague rows: the note was stripped from the name when a vague item was added.
- Flaky test: `created_at` has 1 s resolution, so rows created in one test tie; the tie-break was the random UUID `id` (or none), so the "oldest" survivor of a merge (and its display name) was random. Fixed by tie-breaking on `rowid` (insertion order).
