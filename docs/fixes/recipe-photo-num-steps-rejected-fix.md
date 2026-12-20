# Fix: recipe photo `num_steps` -> `steps`

## Fix Approach
Rename the parameter to `steps: 4` in `recipe-photo.ts`. Add `API_ORIGIN` to `[vars]` (prod) and `[env.staging.vars]`.

## Alternatives Considered
Omit the parameter (model default); rejected to keep fast 4-step output explicit.

## Scope of Change
`recipe-photo.ts`, `wrangler.toml`, one test.

## Data Migration / Backfill
None.

## Rollback Plan
Revert the commit.

## Risk Assessment
Low.

## Regression Test Plan
Mock AI records input; assert `steps: 4` and no `num_steps`.
