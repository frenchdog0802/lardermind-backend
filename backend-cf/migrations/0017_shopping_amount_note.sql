-- Vague shopping items ("salt to taste", "少許") are stored without a number:
-- quantity 0, unit '', and the note here. Additive + nullable; the previous Worker ignores it.
-- Apply BEFORE deploying the Worker that reads/writes shopping_list_items.amount_note.
ALTER TABLE shopping_list_items ADD COLUMN amount_note TEXT;
