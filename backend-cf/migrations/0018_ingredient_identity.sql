-- Round 11: single-source ingredient identity.
--  * recipe_ingredients.amount_note: vague amounts ("少許", "a pinch") live here, NOT in the name.
--  * canonical_key: cross-language ingredient identity ("egg" for Egg / 雞蛋), stored on write.
--  * folders.system_key: stable key of seeded default folders so clients can localise them.
-- All columns are additive + nullable: the previous Worker keeps working against this schema.
-- Apply BEFORE deploying the Worker that reads/writes them (staging AND production), then run
-- scripts/backfill-ingredient-identity.mjs to clean legacy rows.
ALTER TABLE recipe_ingredients ADD COLUMN amount_note TEXT;
ALTER TABLE recipe_ingredients ADD COLUMN canonical_key TEXT;
ALTER TABLE shopping_list_items ADD COLUMN canonical_key TEXT;
ALTER TABLE pantry_items ADD COLUMN canonical_key TEXT;
ALTER TABLE folders ADD COLUMN system_key TEXT;
