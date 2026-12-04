# Design: `PATCH /api/user`

- Route: `authRoutes.patch('/api/user', requireAuth, …)` in `backend-cf/src/routes/auth.ts`.
- Validation: `updateUserBodySchema` (zod) in `src/schemas/auth.ts` via `parseJsonBody`; length counted with `[...value].length`.
- DB: `updateUserName(db, userId, name)` in `src/db/users.ts` — `UPDATE users SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`, then re-read.
- Response: `ok(toAuthUserDto(row))`. OpenAPI entry `updateUser` in `src/openapi/spec.ts`.
- Tests: `src/routes/user-update.sqlite.test.ts` (real SQLite): auth, trim, DTO, own-user-only, 60/61 CJK, type errors, deleted account.
- Risk: none to schema (no migration). Rollback: remove route.
