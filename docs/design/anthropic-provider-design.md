# Design: Anthropic provider

- `src/lib/anthropic-chat.ts`: `toAnthropicMessages`, `toAnthropicTools`, `parseAnthropicResponse`,
  `completeAnthropic` (fetch + AbortController 45 s + one retry on 429/5xx/529/bad body). Throws `AnthropicError(reason)`.
- `src/lib/ai-gateway.ts`: `DEFAULT_ANTHROPIC_MODEL`, `resolveAnthropicModel`, `resolveAnthropicPlannerModel`.
- `src/lib/llm-chat.ts`: `resolveChatProvider` (default anthropic) + `resolveGatewayProvider` (explicit openai/deepseek unchanged; with anthropic primary uses `LLM_FALLBACK_PROVIDER`, default openai if key exists else deepseek);
  `completeChat` tries Anthropic then falls back to unchanged gateway code (`completeViaGateway`).
- Logging: `llm: provider=… model=… latencyMs=… inTokens=… outTokens=…`; warnings carry only a reason code.
- Risks: wrangler.toml now sets `LLM_PROVIDER = "anthropic"` + `LLM_FALLBACK_PROVIDER = "openai"` (pinned by a test); deploy needs the `ANTHROPIC_API_KEY` secret in each env or all traffic silently uses the openai fallback. Rollback: set `LLM_PROVIDER = "openai"`.
