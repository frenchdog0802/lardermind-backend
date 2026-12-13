# Fix: planMeals `mode: 'replace' | 'add'` (default replace)
- Replace: on approval delete existing PLANNED rows (never CONFIRMED/SKIPPED/other) in the same date+meal_type slots, then insert. Soft reserves are derived from active plan rows, so deleting releases them. Result reports `replacedCount`.
- Card summary (hitl, async context lookup) flags "Replaces N existing dinners on A–B" (localized).
- Shopping shortage step runs after replacement, from the final plan.
- Rollback: revert commit. Tests: en->zh plan = 7, add mode = 14, cooked untouched, card text en+zh.
