# Bug: streamed AI chat text vanishes

- **Severity:** high (visible on every tool-using turn)
- **Current:** In AI chat the reply streams in as typed, then after a moment the text disappears.
- **Expected:** Text the user watched stream never disappears; it is kept or replaced only by an equal-or-longer text that contains it. Tool status lines may come and go.
- **Repro (prod SSE, guest, plan request):** session -> status -> token x9 ("I'll check your preferences, pantry, and saved recipes first...") -> status (3 tools) -> reset -> ~5.5s gap -> token x122 -> session_title -> done (message = post-reset text only).
- **Simple question:** session -> status -> token x74 -> session_title -> done (message == streamed text) - unaffected.
