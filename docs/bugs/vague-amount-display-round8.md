# Bug: Vague amounts shown as "black pepper（少許）0"; numeric add left "0 pcs"; status text in message language

**Status:** Resolved (round 8, backend-cf)  
**RCA:** `docs/rca/vague-amount-display-round8-rca.md`  
**Fix design:** `docs/fixes/vague-amount-display-round8-fix.md`

## Current Behavior
- Saved recipe API returns ingredient name `black pepper（少許）` with quantity 0, unit '' -> UI shows "black pepper（少許）0".
- Approval card preview shows "black pepper 0" for vague items.
- A vague shopping row ("Black Pepper", 0, amount_note) can stay "0 pcs" after a numeric amount is added.
- The AI reply may claim it "added them without numeric amounts, as written in the recipe".
- Streaming status ("Thinking about your meal…") follows the message language, not the UI language.

## Expected Behavior
- Recipe DTOs (list/detail/chat cards/getRecipeDetails) expose a clean name + `amount_note`, quantity 0, unit ''.
- Approval cards print "black pepper 少許", never 0.
- A numeric add replaces a vague-only row cleanly (note cleared).
- Replies never claim numbers/placeholders were added.
- Server-generated UI strings follow the client UI language (`language`), falling back to the message language.

## Reproduction
Save a recipe with black pepper 少許, salt a pinch, soy sauce 適量 with an empty shopping list; open the recipe and approval cards.
