# RCA: Vague amounts get an invented number on the shopping list

## Confirmed root cause
Round 6d stored vague shopping items as a '1 pcs' placeholder (name suffix) and the merge paths (mergeAddShoppingListItem, merge-on-read, tool-arg normalization, sync) still treated them as quantities; the schema had no place for the note.

## Contributing factors
See bug report `docs/bugs/shopping-vague-amounts-invented.md`.
