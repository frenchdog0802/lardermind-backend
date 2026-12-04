# Feature: Update user display name (`PATCH /api/user`)

**Status:** Implemented
**Scope:** `backend-cf` — new authenticated endpoint; mobile Settings > Profile calls it.
**Out of scope:** email / password / avatar changes, first_name / last_name changes, guest-specific rules.

## Why
Mobile Profile "Save" only changed local state, so the greeting and Settings kept showing the login name.

## Contract
`PATCH /api/user` — `Authorization: Bearer <jwt>`, body `{ "name": string }`.
- `name` is trimmed, must be non-empty and at most 60 characters (code points, CJK counted as 1). Any other type → 400 `validation_error`.
- Updates only the caller's `users.name` and `users.updated_at`.
- 200: `{ success: true, message: "OK", data: { id, email, first_name, last_name, name } }` (same DTO as login: `toAuthUserDto`).
- 401 for missing/invalid token or soft-deleted account.

## Edge cases
Spoofed `id`/`email` fields in the body are ignored; other users are never touched.
