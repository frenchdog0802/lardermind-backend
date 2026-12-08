# Design: Anthropic thinking control + early tool status

- `anthropic-chat.ts`: `thinkingConfig(env)` / `effortConfig(env)` used in `buildRequest` (shared by both paths). Block union gains `ThinkingBlock` (opaque `unknown` blocks) placed first in the assistant message in `toAnthropicMessages`.
- Parsing: `parseAnthropicResponse` collects `thinking`/`redacted_thinking` blocks into `rawAssistantMessage.anthropic_thinking`. Stream accumulator builds thinking blocks from `thinking_delta` + `signature_delta` (redacted: from content_block_start).
- `LlmMessage.anthropic_thinking?: unknown[]`; `stripReasoning` in llm-chat also drops it for the gateway path (incl. planner/deepseek path).
- `onToolStart?(name)` on `completeAnthropicStream` input and `completeChat`; fires on tool_use content_block_start. Agent loop passes a hook that emits `toolStatusMessage` via `hooks.onStatus` and records emitted messages in a per-round set; the later status loop skips those already emitted. Pending-interrupt serialization (`messagesToPending`/`pendingToMessages`) carries `anthropic_thinking`.
- Risk: replaying modified thinking blocks is rejected by API -> stored verbatim, never edited.
