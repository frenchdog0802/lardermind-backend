# RCA: Saved recipe appears to change without a user edit

## Confirmed root cause
Audit of every writer of recipes/recipe_ingredients: only createRecipe, updateRecipe and deleteRecipe (db/recipe.ts), reached from the recipe routes and the approved createRecipe/updateRecipe/planMeals(create) tools. planMeals reuse/linking, folded-name link, dish-key link, shopping merge/reconcile, pantry sync and every read path are read-only for recipes (proved by the new byte-identical snapshot test). The server cannot produce the observed change on its own, so the remaining explanation is an approved updateRecipe/createRecipe issued by the model. No code path was found that mutates silently.

## Contributing factors
See bug report `docs/bugs/recipe-silent-mutation.md`.
