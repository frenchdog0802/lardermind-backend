# Bug: Vague amounts get an invented number on the shopping list

Status: Resolved (round 7, branch feat/slim-system-prompt)
Severity: Major

## Current behavior
Adding a recipe's missing ingredients (black pepper 少許, salt a pinch, soy sauce 適量) produced 'black pepper 1 g, salt 1 g, soy sauce 1 ml' and merged them into numeric lines (Salt 23 -> 24 g). The AI explained that the list 'needs a number'.

## Expected behavior
Vague items never get a number, never change a numeric line; an existing line is reported as already on the list; otherwise a row without a number ('to taste') is added.

## Reproduction
Ask the assistant to add the missing ingredients of a recipe that has vague amounts while the list already holds numeric salt/pepper/soy rows.
