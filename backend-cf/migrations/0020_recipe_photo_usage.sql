-- Daily Workers AI recipe-photo generation counters (R2 cache hits never count).
-- scope = 'global' or 'user:<userId>'; day_utc = YYYY-MM-DD.
CREATE TABLE IF NOT EXISTS recipe_photo_usage (
  day_utc TEXT NOT NULL,
  scope TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_utc, scope)
);
