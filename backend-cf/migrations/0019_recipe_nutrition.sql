-- Per-serving nutrition estimate on recipes.
--  * recipes.servings: how many servings the stored quantities make (NULL = unknown; the API falls
--    back to a legacy leading "Serves N." step line).
--  * recipes.nutrition_json: per-serving estimate {kcal, protein_g, carbs_g, fat_g, fiber_g?, sugar_g?, sodium_mg?}.
--  * recipes.nutrition_source: 'llm' (model estimate) | 'user' (typed by the user).
--  * recipes.nutrition_updated_at: unix seconds of the last write of nutrition_json.
-- All columns are additive + nullable: the previous Worker keeps working against this schema.
-- Apply BEFORE deploying the Worker that reads/writes them (staging AND production), then
-- optionally run scripts/backfill-recipe-nutrition.mjs (dry run by default) to fill old recipes.
ALTER TABLE recipes ADD COLUMN servings INTEGER;
ALTER TABLE recipes ADD COLUMN nutrition_json TEXT;
ALTER TABLE recipes ADD COLUMN nutrition_source TEXT;
ALTER TABLE recipes ADD COLUMN nutrition_updated_at INTEGER;
