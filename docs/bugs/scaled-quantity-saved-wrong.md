# Bug: scaled quantity saved wrong (2->4 servings sent Salt 12 g, saved 10 g)
P1. Expected: saved value equals what was sent for small amounts.
RCA (confirmed): `roundKitchenQuantity` used step 5 for g/ml from 10 up (12 -> 10), applied in `ingredientInputsFromArgs` (createRecipe, updateRecipe, planMeals).
Fix: g/ml are whole numbers up to 50, step 5 up to 200, step 10 above; 'up' mode uses the same steps. Tests: round2b.sqlite.test.ts, scaled-quantity.sqlite.test.ts. Rollback: revert commit.
