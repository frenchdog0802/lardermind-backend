# RCA: Calendar missing-ingredients text disagrees with the shopping list

## Confirmed root cause
See docs/fixes: banner text lives in the web frontend (see /workspace/r7-frontend-note.md); the backend only returns per-meal availability shortages (GET /api/meal-plan/availability) which are not merged shopping rows.

## Contributing factors
See bug report `docs/bugs/calendar-banner-quantity.md`.
