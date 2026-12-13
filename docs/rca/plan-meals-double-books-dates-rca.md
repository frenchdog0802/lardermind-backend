# RCA: planMeals double-books
`executePlanMeals` only skipped identical (date, type, normalized name) entries and otherwise inserted; different-language names never matched. No replace concept existed, and the card never read the calendar.
