# Design: Anthropic provider

- `src/lib/anthropic-chat.ts`: `toAnthropicMessages`, `toAnthropicTools`, `parseAnthropicResponse`,
  `completeAnthropic` (fetch + AbortController 45 s + one retry on 429/5xx/529/bad body). Throws `AnthropicError(reason)`.
- `src/lib/ai-gateway.ts`: `DEFAULT_ANTHROPIC_MODEL`, `resolveAnthropicModel`, `resolveAnthropicPlannerModel`.
- `src/lib/llm-chat.ts`: `resolveChatProvider` (default anthropic) + `resolveGatewayProvider` (legacy deepseek/openai logic);
  `completeChat` tries Anthropic then falls back to unchanged gateway code (`completeViaGateway`).
- Logging: `llm: provider=… model=… latencyMs=… inTokens=… outTokens=…`; warnings carry only a reason code.
- Risks: wrangler.toml still sets `LLM_PROVIDER = "openai"` (pinned by a test) so deployed envs stay on openai until changed.
