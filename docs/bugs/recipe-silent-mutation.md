# Bug: Saved recipe appears to change without a user edit

Status: Resolved (round 7, branch feat/slim-system-prompt)
Severity: Major

## Current behavior
Recipe 'Tomato Egg Stir-Fry' showed 'Eggs 6 pcs', later 'Egg 4 pcs' with no edit by the user.

## Expected behavior
A saved recipe changes only through explicit createRecipe/updateRecipe/approved scaling or the recipe edit endpoints.

## Reproduction
EN plan, then ZH replace-plan reusing recipes, reconcile shopping, then read recipe detail again.
