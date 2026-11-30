# Design: OpenAI chat provider

- `resolveChatProvider(env)` in `src/lib/llm-chat.ts`: returns `{provider, apiKey}`; implements the missing-key fallback + warn.
- URL: `aiGatewayChatCompletionsUrl(gateway, provider)` (gateway already authenticated for both providers). Requires gateway config as before.
- Body: common `{model, messages, stream:false, max_tokens?, tools?, tool_choice?}`. DeepSeek adds `thinking` (+ `reasoning_effort` for planner). OpenAI never sends them; messages always stripped of `reasoning_content`.
- Planner under OpenAI: same request on planner model; on failure retry once on chat model (existing behavior), so no behavior change for callers.
- Log: `console.warn` on fallback only (provider name, no secrets).
- Risk: prod Worker may lack `OPENAI_API_KEY` -> falls back to deepseek (currently 402) or "not configured". Rollback: set `LLM_PROVIDER=deepseek` / revert PR.
