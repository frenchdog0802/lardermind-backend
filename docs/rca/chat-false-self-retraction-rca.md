# RCA: false self-retraction

## Root cause (confirmed in code)
- `runAgentTurn` / `resumeAgentTurn` persist only the final assistant text (`insertMessage`, `insertHitlOutcomeMessage`). Read-only tool calls (listMyRecipes, getRecipeDetails, getPreferences, listPantry, getShoppingList, ...) leave no trace in `ai_messages`.
- `toolEvidenceNote` (db/chat.ts) returns '' for `response_type = 'text'`, and the note exists only for card rows. On the next turn `getRecentMessagesForModel` therefore shows a reply full of specifics with no evidence of lookups.
- The system prompt's "never invent / only say if a tool result shows it / never claim you never called tools" rules make the model audit that history and conclude "no tool was called", then retract.

## Contributing factors
- Prompt text about tools invites meta-commentary; user-visible fallback strings say "tool".
- No output guard.

## Why not caught earlier
Tests covered card-row evidence only, never multi-turn read-only history.

## Timeline
Introduced with the slim system prompt (43c257e) plus evidence notes (9f7493f/4a38cbb).
