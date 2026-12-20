# RCA: recipe photo wrong for non-English dish names

## Root cause
`buildFoodPhotoPrompt` embeds the raw dish name and ingredient names in the prompt. flux-1-schnell's text encoder understands English well and CJK poorly, so the dish is misinterpreted.

## Contributing factors
- Prompt is built from user-language strings with no normalization to English.
- Results are cached by dish-name hash, so a bad render persists.

## Affected components
`recipe-photo.ts` prompt construction only. Cache keys, quota and storage are unaffected.

## Data / state impact
Already-cached wrong photos stay in R2 (users can use `force` regeneration). No migration.

## Timeline
Introduced with the original feature (commit abc7cc2, migration 0020).

## Why not caught
Tests used English names and a mocked model; no live non-English check.
