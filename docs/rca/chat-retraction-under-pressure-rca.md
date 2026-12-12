# RCA: retraction under pressure
- Confirmed: the notes ARE in the model's history (`<internal_notes>` on each assistant row, tests assert it on turn 3). The model still caved (sycophancy).
- Contributing: prompt told the model the notes were "not by you" (invites disowning); retraction regex missed many phrasings; guard only ran when a regex matched; streamed tokens were shown live before any guard ran.
