# Chat round 2B (guest cards, weekday labels, odd quantities, note echo)

Current vs expected:
- Guests get "Save recipe" approval cards that break the demo; expected: guests never see mutating cards, plan is shown as text.
- Chinese plan tables label weekdays off by one (2026-12-12 shown as 五, is Saturday/六); expected: correct weekdays.
- Quantities like 52.5 ml, 4.3 g, 0.5 pcs in shopping lists and recipes; expected kitchen-friendly amounts.
- Planned recipes carry no serving size; expected "Serves N."
- Plan needs two approvals (planMeals, then shopping shortages); expected one.
- Model echoes the internal data-sources note and narrates lookups; expected neither.
Severity: P1 (guest, weekdays, note echo), P2 (rest).
