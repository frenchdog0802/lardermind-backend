# Bug: replacing a plan duplicates recipes and leaves stale shopping items (round 6e)

**Severity:** medium. **Status:** resolved.

## Current
- EN 7-dinner plan, then a ZH 7-dinner plan for the same dates: 7 NEW recipes (14 total) even for the same dishes (番茄炒蛋配白飯 / "Tomato Egg Stir-Fry with Rice", 馬鈴薯燉牛肉 / "Beef and Potato Stew", 麻婆豆腐 / "Mapo Tofu").
- Shopping rows added for the replaced meals stay on the list.
- Stored shopping quantities show noise ("cornstarch 25.9 g", "soy sauce 136.25 ml").
- Vague placeholders read "black pepper 1 pcs" with no explanation.
- Test `merge-on-read collapses already-duplicated rows` failed intermittently.

## Expected
Same dish reuses the saved recipe (never modified); replaced meals' ingredients come off unchecked list rows; sensible stored precision; vague rows say "(to taste)" / "（少許）"; deterministic tests.
