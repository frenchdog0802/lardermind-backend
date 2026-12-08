import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const wranglerToml = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../wrangler.toml'),
  'utf8',
);

describe('Workers AI chat deprecation guard', () => {
  it('does not configure a Workers AI model id for chat', () => {
    expect(wranglerToml).not.toMatch(
      /AI_MODEL\s*=\s*"@cf\/meta\/llama-3\.1-8b-instruct/,
    );
    expect(wranglerToml).not.toMatch(/deepseek-chat/);
    expect(wranglerToml.match(/LLM_MODEL\s*=\s*"gpt-4.1-mini"/g)).toHaveLength(2);
    expect(
      wranglerToml.match(/LLM_PLANNER_MODEL\s*=\s*"gpt-4.1-mini"/g),
    ).toHaveLength(2);
    // anthropic is primary; the gpt-4.1-mini vars above now apply to the openai fallback only.
    expect(wranglerToml.match(/^LLM_PROVIDER\s*=\s*"anthropic"/gm)).toHaveLength(2);
    expect(wranglerToml.match(/^LLM_FALLBACK_PROVIDER\s*=\s*"openai"/gm)).toHaveLength(2);
    expect(wranglerToml.match(/OPENAI_VISION_MODEL\s*=\s*"gpt-4o"/g)).toHaveLength(2);
    // Anthropic model is pinned explicitly in production and staging.
    expect(wranglerToml.match(/^ANTHROPIC_MODEL\s*=\s*"claude-sonnet-5-5"/gm)).toHaveLength(2);
    expect(wranglerToml).toMatch(/CF_ACCOUNT_ID\s*=/);
    expect(wranglerToml).toMatch(/AI_GATEWAY_ID\s*=\s*"default"/);
  });
});
