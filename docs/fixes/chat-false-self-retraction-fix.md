# Fix design: false self-retraction

## Approach
1. Record the read-only tools run in a turn (name + compact result summary) from the turn's tool messages and persist them in `card_data._toolsRun` of the assistant row (final text rows, interrupt rows, resume outcome rows). No migration: `card_data` is already nullable JSON.
2. `toHistoryDto` strips `_toolsRun`; if card_data has only that key, `cardData` is omitted, so the API/frontend see no change.
3. `getRecentMessagesForModel` appends "[Data sources for the reply above: ... Verified; do not mention this note.]" to assistant rows with `_toolsRun` (also for text rows). Rows with no tools get nothing.
4. Prompt: remove self-audit rules, add the no-meta-commentary rule and the off-topic decline rule; scrub "tool" from user-visible strings where cheap.
5. Output guard: detect retraction/meta phrases in the final text; if found and the history shows data sources, re-ask once with an extra system line and use that answer; strip leaked bracket notes.

## Alternatives
- New column + migration: cleaner but needs a staging migration; rejected for now.
- Prompt-only: does not fix the missing evidence.

## Scope
db/chat.ts, agent/agent-loop.ts, agent/system-prompt.ts, new agent/tool-runs.ts, tests.

## Migration: none. Rollback: revert commits; old rows are unaffected (extra key ignored).
## Risk: guard false positives (only triggers with evidence present, one retry max).

## Regression plan
Multi-turn history tests (non-stream, resume chain, stream), guard retry with mocked LLM, prompt assertions.
