# RCA: chat round 2B
- Guest: createRecipe/addPantryItems were in GUEST_TOOL_ALLOWLIST and mutating tools always went to HITL.
- Weekdays: the model computed weekdays itself; the prompt had only today's date.
- Quantities: unit conversion/shortage math was stored unrounded.
- Servings: recipes have no servings column and the prompt defaulted to 1.
- Note echo: the bookkeeping note was plain bracketed text the model could imitate; nothing stripped it from streamed tokens.
