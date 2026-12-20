export type Env = {
  DB: D1Database;
  AI: Ai;
  R2: R2Bucket;
  JWT_SECRET: string;
  CORS_ALLOWED_ORIGINS: string;
  /** @deprecated Workers AI model; chat now uses DeepSeek via AI Gateway. */
  AI_MODEL?: string;
  JWT_EXPIRES_IN_SECONDS: string;
  /** Web OAuth Client ID — ID token audience (same as VITE_GOOGLE_CLIENT_ID). */
  GOOGLE_CLIENT_ID: string;
  /** iOS OAuth Client ID (comma list ok) — also accepted as Google ID token audience. */
  GOOGLE_IOS_CLIENT_ID?: string;
  /** SPA origin for Google redirect callback (no trailing slash). */
  FRONTEND_URL: string;
  /** Cloudflare account id for AI Gateway URLs. */
  CF_ACCOUNT_ID: string;
  /** AI Gateway id (default gateway is usually `default`). */
  AI_GATEWAY_ID: string;
  /**
   * Cloudflare AI Gateway auth token for Authenticated Gateway
   * (`cf-aig-authorization` header). Required when auth is enabled on the gateway.
   */
  CF_AIG_TOKEN?: string;
  /** DeepSeek API key (Bearer to AI Gateway deepseek provider). */
  DEEPSEEK_API_KEY?: string;
  /** Anthropic API key (secret). Empty => chat falls back to the DeepSeek/OpenAI gateway path. */
  ANTHROPIC_API_KEY?: string;
  /** Anthropic chat model (default claude-sonnet-5-5). */
  ANTHROPIC_MODEL?: string;
  /** Anthropic planner model (default = ANTHROPIC_MODEL). */
  ANTHROPIC_PLANNER_MODEL?: string;
  /** between_tools (default) | adaptive | none/omit (send no thinking field). */
  ANTHROPIC_THINKING?: string;
  /** Optional low|medium|high -> output_config.effort. */
  ANTHROPIC_EFFORT?: string;
  /** Chat provider: "anthropic" | "deepseek" | "openai" (default anthropic). */
  LLM_PROVIDER?: string;
  /** Gateway fallback when primary is anthropic: "openai" | "deepseek" (default openai if OPENAI_API_KEY set, else deepseek). */
  LLM_FALLBACK_PROVIDER?: string;
  /** Chat model id (non-thinking) for the deepseek/openai path only; never sent to Anthropic. */
  LLM_MODEL?: string;
  /** DeepSeek planner model id for meal-plan turns (thinking enabled). */
  LLM_PLANNER_MODEL?: string;
  /** Max agent tool rounds per turn (default 8). */
  CHAT_RECURSION_LIMIT?: string;
  /** OpenAI API key for pantry vision. */
  OPENAI_API_KEY?: string;
  OPENAI_VISION_MODEL?: string;
  OPENAI_VISION_TIMEOUT_MS?: string;
  /** Stripe secret key (`sk_test_…` / `sk_live_…`). */
  STRIPE_SECRET_KEY?: string;
  /** Stripe webhook signing secret (`whsec_…`). */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Stripe Price ID for Pro monthly. */
  STRIPE_PRICE_MONTHLY?: string;
  /** Stripe Price ID for Pro yearly. */
  STRIPE_PRICE_YEARLY?: string;
  /** iOS bundle id accepted in Apple signed transactions (default com.lardermind.app). */
  APPLE_BUNDLE_ID?: string;
  /** Comma list of accepted App Store environments (default "Production,Sandbox"). */
  APPLE_ALLOWED_ENVIRONMENTS?: string;
  /** Resend API key (secret). Mail no-ops (logged) when unset. */
  RESEND_API_KEY?: string;
  /** Verified sender, e.g. `LarderMind <no-reply@lardermind.com>`. Mail no-ops when unset. */
  MAIL_FROM?: string;
  /** Global daily cap on Workers AI recipe-photo generations (default 150). */
  RECIPE_PHOTO_DAILY_LIMIT?: string;
  /** Public API origin (no trailing slash) used for recipe-photo URLs outside a request (agent tools). */
  API_ORIGIN?: string;
};
