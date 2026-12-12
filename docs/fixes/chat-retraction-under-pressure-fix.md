# Fix: deterministic challenge handling
1. `looksLikeDataChallenge` (en/zh/es/fr/de/ja) -> server re-reads the relevant data (`agent/challenge.ts`), appends real tool_use/tool_result messages (recorded in `_toolsRun`) plus a system instruction to start with "I just checked your …:".
2. Prompt: earlier replies are real lookups, never doubt/disown; never state what earlier replies did or did not check.
3. Wider `looksLikeSelfRetraction`; guard runs on challenge turns; retry -> sentence-level cleanup -> template from fresh data.
4. Streaming: on challenge turns live tokens are buffered; only the guarded final text is chunked out.
Regression: `src/agent/challenge-retraction.sqlite.test.ts` (3 pressure turns en+zh, guard fallback, stream path).
Rollback: revert commit.
