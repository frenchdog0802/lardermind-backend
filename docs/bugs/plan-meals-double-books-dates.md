# Bug: planMeals double-books dates already planned (P1-1)
Current: planning Dec 12-18 in EN, then again in ZH, leaves 14 entries (2 dinners/day); old behaviour kept duplicates ("existingInSlot").
Expected: re-planning the same dates REPLACES existing PLANNED dinners (default); the approval card says so; "add" only on explicit request. Severity: Major.
