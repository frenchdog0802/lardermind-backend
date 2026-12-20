# RCA: recipe photo `num_steps` rejected

## Root Cause
The flux-1-schnell input schema names the parameter `steps`; `num_steps` belongs to other models and is rejected by strict schema validation. `recipe-photo.ts` sent `num_steps: 4`.

## Contributing Factors
- The test AI mock accepted any input and never asserted the payload.
- `API_ORIGIN` was unset in wrangler vars (agent flow has no request origin).

## Affected Components
`src/lib/recipe-photo.ts`, `wrangler.toml`.

## Data / State Impact
None; failed generations release quota (502 path).

## Timeline
Introduced with 0020 (abc7cc2). Found on first live call.

## Why not caught
Mocked AI binding, no schema validation.
