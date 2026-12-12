# Fix: chat round 2B
- Guest: read-only allowlist; guest turns skip HITL and the mutation nudge; prompt tail has a guest line.
- Weekdays: server-computed 14-day table (Date.UTC/getUTCDay) in the dynamic prompt tail, localized.
- Quantities: `roundKitchenQuantity` (nearest for recipes, up for shopping) in `db/units.ts`.
- Servings: planMeals recipes start with "Serves N." (household size from notes, else 2).
- One approval: planMeals `addShortagesToShoppingList` (default true) adds shortages in the same execution; result is a multi_action card.
- Notes: wrapped in `<internal_notes>`; `stripLeakedNotes` + `LeakedNoteStreamFilter` clean final and streamed text; results_saved replay keeps the lookup note.
Rollback: revert the commit. Tests: src/agent/round2b.sqlite.test.ts.
