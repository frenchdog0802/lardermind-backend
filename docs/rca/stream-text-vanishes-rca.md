# RCA: streamed AI chat text vanishes

**Root cause:** `/api/chat/stream` emitted a `reset` event after pre-tool text (also for the mutation-nudge discard and mid-stream provider fallback), and `done` / `interrupt` carried only the final-round text. Newer web/mobile clients clear the bubble on `reset` and replace it with `done.message`, so text the user already saw is dropped.

**Contributing:** the final/persisted message did not contain the pre-tool text, so even clients ignoring `reset` replaced the bubble with a shorter message; history reload would differ from what was shown.
