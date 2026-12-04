# Fix: chat-toolcall-json-error

- `lib/llm-chat.ts`: explicit `max_tokens` (8192) for chat; parse body defensively; retry once on malformed body or `finish_reason=length` with cut-off tool args; friendly error if retry fails.
- `lib/safe-error.ts`: parser errors never reach users; SSE/JSON error carries `code: chat_reply_failed` so clients localize.
- `agent/system-prompt.ts`: "Assume, don't interrogate" rule.
- Tests: `llm-chat.test.ts`, `safe-error.test.ts`, `system-prompt.test.ts`.
- Rollback: revert commit; no schema/migration changes.
