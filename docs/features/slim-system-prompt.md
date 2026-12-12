# Feature: Slim system prompt

Classification: **new feature** (changes the AI behaviour contract). Approved by Bert. Source analysis: Opus diagnosis (kept untracked locally).

## What / why
The static system prompt contains contradictory rules (propose → ask to add to Calendar vs. act in the same turn), so the model asks a second spoken confirmation even though every mutating tool already shows an approval card. Replace it with a ~35% shorter prompt, and move tool facts into tool descriptions.

## Scope
- Replace `COOKING_ASSISTANT_SYSTEM_PROMPT` in `backend-cf/src/agent/system-prompt.ts` (sections 1-5). Dynamic tail (section 6) unchanged.
- State explicitly: the approval card IS the user's confirmation; do not ask again in text.
- Empty pantry + "plan my meals & shopping list" → full 7-day plan + shopping list in one flow, minimal approval cards.
- Move tool facts (unit list/no invented units, planMeals 28 cap, existingInSlot, define_unit, pantry add/update/remove semantics) into tool descriptions / schema enums.
- Keep: truthfulness, no invented data, getPreferences + allergies/dislikes/diet, language rules.

## Out of scope
Tool executors, DB, deploys, model/provider changes.

## Edge cases / acceptance
- Language tail, glossary (zh 行事曆) and "Reply language" line unchanged; static prefix stays date/language independent (cache).
- Tests assert kept rules. Typecheck + full suite pass.
- Risks (too many cards, dropped dishes, unlinked recipes, etc.) need an eval run after merge; not covered by unit tests.
