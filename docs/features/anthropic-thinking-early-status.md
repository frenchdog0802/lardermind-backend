# Anthropic thinking control + early tool status

## Why
Staging smoke test (real Anthropic, claude-sonnet-5-5):
1. The model does adaptive extended thinking by default: first text takes 7-25 s. With `thinking: {type: "between_tools"}` first text is ~4.4 s with 0 thinking tokens. `disabled` is rejected by this model.
2. When the first action is a large HITL tool call (createRecipe/planMeals) no status is emitted until the whole tool input is generated (~20 s).

## Scope
- A. `thinking` request field from env `ANTHROPIC_THINKING` (default `between_tools`; `adaptive`; `none`/`omit` = send nothing). Optional `ANTHROPIC_EFFORT` (low|medium|high) -> `output_config: {effort}`. Both streaming and non-streaming.
- B. Parse `thinking` / `redacted_thinking` blocks (stream + non-stream). Never shown/streamed as tokens. Kept on `LlmMessage.anthropic_thinking` and replayed unchanged as the first blocks of that assistant message. Stripped on the OpenAI/DeepSeek gateway path.
- C. `onToolStart(name)` callback fired on `content_block_start` of type `tool_use`, threaded completeChat -> agent loop -> stream route status event; deduped against the later per-round status emission.

## Out of scope
Persisting thinking blocks across turns in chat history (may be dropped). Mid-turn HITL pending state keeps them so resume stays valid.

## Edge cases
- Unknown `ANTHROPIC_THINKING` value -> default `between_tools`. Unknown effort -> not sent.
- Anthropic failure after onToolStart -> status already shown; harmless.
