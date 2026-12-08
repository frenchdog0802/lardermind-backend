# Chat token streaming (`POST /api/chat/stream`)

**What:** Text appears as Claude writes it. The Anthropic Messages API is called with `"stream": true`
(`completeAnthropicStream` in `backend-cf/src/lib/anthropic-chat.ts`); text deltas are forwarded as SSE `token` events.

**Out of scope:** `/api/chat/send`, `/api/chat/resume`, auto-title and the OpenAI/gateway fallback stay non-streaming
(the fallback's final text is emitted as a single delta).

## SSE contract (backward compatible)

| Event | Payload | Notes |
|-------|---------|-------|
| `session` | `{sessionId}` | unchanged |
| `status` | `{tool?, message}` | now also sent per tool call, localized (`toolStatusMessage`) |
| `token` | JSON string | now real model deltas (was: final text chunked after the turn) |
| `reset` | `{}` | **new, optional.** Text streamed so far is not part of the final message; clear it |
| `session_title` | `{sessionId,title}` | unchanged (still sent before `done`) |
| `interrupt` | `{type,message,data}` | unchanged, terminal |
| `done` | `{type,message,data}` | unchanged, authoritative final message |
| `error` | `{message,code?}` | unchanged |

Rules: `done`/`interrupt` always carry the final content and replace any streamed text, so clients that
ignore `reset`/`status` still end correctly. Text a model call emits before tool calls (and a discarded
mutation-nudge draft) is cleared with `reset` before the `status`. If the Anthropic stream dies after text
was sent, `reset` is emitted and the call falls back to the gateway. If nothing streamed live (non-streaming
path) the final text is chunked into `token` events as before.

## Failure rules
Failure before the first delta: retry Anthropic once, then gateway. After a delta: `reset`, then gateway (no retry).

## Model
`ANTHROPIC_MODEL` defaults to `claude-sonnet-5-5` and is pinned in `wrangler.toml` (prod + staging).
`ANTHROPIC_PLANNER_MODEL` defaults to `ANTHROPIC_MODEL`.
