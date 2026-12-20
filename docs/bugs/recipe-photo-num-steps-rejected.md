# Bug: Recipe photo generation fails with AiError 5006 (`num_steps`)

**Status:** Resolved
**RCA:** `docs/rca/recipe-photo-num-steps-rejected-rca.md`
**Fix design:** `docs/fixes/recipe-photo-num-steps-rejected-fix.md`

## Current Behavior
Live `@cf/black-forest-labs/flux-1-schnell` rejects the request:
`AiError: 5006: Error: Additional or unevaluated properties '/num_steps' at '/' not allowed`. Photo generation returns 502.

## Expected Behavior
Photo is generated, cached in R2 and attached to the recipe.

## Reproduction
Call `POST /api/recipe/:id/photo` against live Workers AI (mocked AI in tests accepts any input, so tests did not catch it).

Related: `backend-cf/src/lib/recipe-photo.ts`. Severity: Major (feature unusable in prod/staging).

## Secondary issue
`API_ORIGIN` was not set in `wrangler.toml`, so agent-created recipes (no request origin) could not build the cached photo URL and did not auto-attach photos.
