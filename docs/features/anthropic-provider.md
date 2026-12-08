# Feature: Anthropic Claude chat provider (default) with DeepSeek/OpenAI fallback

## What / why
Chat quality: route all chat LLM calls (`completeChat`) to Anthropic Claude by default
(`ANTHROPIC_MODEL`, default `claude-sonnet-5-5`; optional `ANTHROPIC_PLANNER_MODEL`).
The existing AI Gateway OpenAI/DeepSeek path remains as an automatic fallback.

## Scope
- `LLM_PROVIDER`: `anthropic` (default when unset/unknown) | `deepseek` | `openai`.
- `LLM_FALLBACK_PROVIDER` (optional): `openai` | `deepseek`. Gateway fallback used when the primary is anthropic;
  default `openai` if `OPENAI_API_KEY` exists, else `deepseek`. Ignored when `LLM_PROVIDER` is explicitly openai/deepseek.
  If openai is chosen but its key is missing, degrades to deepseek (if keyed).
- Direct call to `https://api.anthropic.com/v1/messages` (not via AI Gateway).
- Internal message format stays OpenAI-style; conversion lives in `src/lib/anthropic-chat.ts`.
- Fallback to the gateway path when `ANTHROPIC_API_KEY` is empty, or Anthropic throws / times out (45 s) /
  returns non-2xx / returns an unparseable or truncated body. One retry on 429/5xx/529 first.
- `completeChat` result gains optional `provider` and `model`; one `console.log` line per call.
- `LLM_MODEL` / `LLM_PLANNER_MODEL` apply only to the deepseek/openai (fallback) path, never to Anthropic.
- wrangler.toml (prod + staging): `LLM_PROVIDER=anthropic`, `LLM_FALLBACK_PROVIDER=openai`, `LLM_MODEL`/`LLM_PLANNER_MODEL=gpt-4.1-mini`
  (now the fallback models; previously the live primary). Requires `ANTHROPIC_API_KEY` secret per env, otherwise every call falls back to openai.

## Out of scope
Streaming, system prompt changes, vision (stays OpenAI). Deploying the wrangler change is a separate decision.

## Edge cases
Consecutive tool results merged into one user message; strict user/assistant alternation; every `tool_use`
has a `tool_result`; `max_tokens` stop with a `tool_use` is a failure (retry then fallback); `reasoning_content` dropped.
