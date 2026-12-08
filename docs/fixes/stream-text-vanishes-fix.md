# Fix: never discard streamed text

**Approach (streaming route only, i.e. when stream hooks are present):**
- Stop sending `reset` (event type stays defined for compatibility).
- Keep every streamed segment; a new model round that streams after earlier text first emits a `"\n\n"` token. Mid-stream Anthropic failure keeps the partial text and appends fallback text after a separator.
- `mergeStreamedText(streamed, final)`: done / interrupt / persisted message = streamed text (trimmed) + `"\n\n"` + final, unless final already starts with the streamed text. Persisted history equals the done message.
- `/api/chat/send` and `/resume` have no hooks and are unchanged.

**Alternatives rejected:** client-only fix (leaves persisted history missing the pre-tool text).
**Rollback:** revert commit; old clients still handle `done` as authoritative.
**Regression tests:** `src/routes/chat-stream.sse.test.ts` (captured-sequence replay, interrupt, simple turn), `src/agent/stream-merge.test.ts`.
