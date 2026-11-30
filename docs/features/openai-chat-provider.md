# Feature: OpenAI chat provider (LLM_PROVIDER)

## What / why
Production chat is down (DeepSeek 402, billing). Add an OpenAI chat-completions path selectable by `LLM_PROVIDER` ("openai" | "deepseek"; default deepseek).

## Scope
- `completeChat` routes by `LLM_PROVIDER`. OpenAI: `OPENAI_API_KEY`, AI Gateway `openai` route, standard params only (no `thinking`/`reasoning_effort`, no `reasoning_content` in messages).
- If provider is openai but `OPENAI_API_KEY` is missing and `DEEPSEEK_API_KEY` exists: fall back to deepseek and `console.warn` (no key values).
- wrangler vars (prod + staging): `LLM_PROVIDER=openai`, `LLM_MODEL=gpt-4.1-mini`, `LLM_PLANNER_MODEL=gpt-4.1-mini`.
- Tool calling / response shape unchanged for callers.

## Out of scope
Vision, streaming to upstream, secrets management, quota changes.

## Edge cases
- Missing both keys -> "Chat is not configured".
- Model vars still deepseek-* while provider=openai (misconfig) -> request fails with provider error; not auto-corrected.
- Fallback to deepseek uses the configured model names (operator must keep them consistent; fallback is best-effort).
