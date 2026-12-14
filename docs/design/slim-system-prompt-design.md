# Design: Slim system prompt

## Changes
1. `system-prompt.ts`: new static prompt (Opus text) with sections 1 Language, 2 Truth and data, 3 Acting, 4 Planning, 5 Pantry/recipes/units. Tail stays as section 6.
2. Prompt additions over Opus text: explicit "approval card IS the confirmation, never ask again in text"; "plan my meals & shopping list" flow (7 days, createRecipe/planMeals/shopping list in one turn, no pre-ask); plan day-by-day shown in reply text before/with the cards.
3. `tools/definitions.ts` descriptions: planMeals (28 cap -> say you cap; existingInSlot -> tell user duplicates kept, not overwritten), unit rule (no invented conversions; app converts dry-good spoons/cups), pantry add/update/remove semantics, suggestMealsFromPantry define_unit card + re-run. Unit fields already use a schema `enum` (APP_UNITS).

## Risks
Per Opus checklist (card count, dropped dishes, recipe linking, vague asks, guests, language). Mitigation: eval run before deploy; fallback = save plan first, shortages after approval.

## Rollback
Revert the PR.
