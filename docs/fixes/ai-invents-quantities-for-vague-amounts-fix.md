# Fix
Ingredient `quantity` may be null/absent with `amount_note` ("to taste"/"少許"). Stored as recipe_ingredients quantity '' (TEXT) + unit = note, if UI-safe (verified in code); normalization skips vague items; shopping skips to-taste needs; conversion notes stripped from replies; prompt rule. Tests added.
