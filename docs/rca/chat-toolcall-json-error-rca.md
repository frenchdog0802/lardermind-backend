# RCA: chat-toolcall-json-error

1. `completeChat` called `response.json()` on the provider reply with no `max_tokens`; a truncated/malformed body (or tool-call arguments cut off by the provider's default output limit) threw a raw `SyntaxError`.
2. `runAgentTurn`/`streamChat` forwarded `error.message` verbatim to the client, which rendered it.
3. The system prompt's "propose first" / ambiguous-ask rules made the model ask questions instead of acting on defaults.
