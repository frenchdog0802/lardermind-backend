import { nowUnixSeconds } from '../lib/time';

export type FolderRow = {
  id: string;
  user_id: string;
  name: string;
  icon: string;
  created_at: number | null;
  updated_at: number | null;
  /** Stable key of a seeded default folder ('uncategorized', 'favorites', ...); null for user folders. */
  system_key?: string | null;
};

export type FolderDto = {
  id: string;
  name: string;
  icon: string;
  /** Clients localise default folders by this key; user-created folders have null. */
  system_key: string | null;
};

export type FolderInput = {
  name: string;
  icon?: string;
};

export type FolderPatch = Partial<FolderInput>;

/** Seeded on GET /api/folder so chat-created recipes (null folder_id) are browsable. */
export const DEFAULT_FOLDER_NAMES = [
  'Uncategorized',
  'Favorites',
  'Breakfast',
  'Lunch',
  'Dinner',
] as const;

/** system_key of a default folder name ('Favorites' -> 'favorites'); null for other names. */
export function systemKeyForName(name: string): string | null {
  const n = name.trim().toLowerCase();
  return DEFAULT_FOLDER_NAMES.some((d) => d.toLowerCase() === n) ? n : null;
}

export function toFolderDto(row: FolderRow): FolderDto {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon ?? '',
    system_key: row.system_key ?? null,
  };
}

export async function listFolders(
  db: D1Database,
  userId: string,
  query?: string,
): Promise<FolderRow[]> {
  const sql = query?.trim()
    ? `SELECT * FROM folders
       WHERE user_id = ? AND INSTR(LOWER(name), LOWER(?)) > 0
       ORDER BY created_at ASC, id ASC`
    : `SELECT * FROM folders WHERE user_id = ? ORDER BY created_at ASC, id ASC`;
  const stmt = db.prepare(sql);
  const result = query?.trim()
    ? await stmt.bind(userId, query.trim()).all<FolderRow>()
    : await stmt.bind(userId).all<FolderRow>();
  return result.results ?? [];
}

export async function getFolder(
  db: D1Database,
  userId: string,
  id: string,
): Promise<FolderRow | null> {
  return db
    .prepare(`SELECT * FROM folders WHERE id = ? AND user_id = ? LIMIT 1`)
    .bind(id, userId)
    .first<FolderRow>();
}

export async function createFolder(
  db: D1Database,
  userId: string,
  input: FolderInput,
  systemKey: string | null = null,
): Promise<FolderRow> {
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  await db
    .prepare(
      `INSERT INTO folders (id, user_id, name, icon, created_at, updated_at, system_key)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, input.name, input.icon ?? '', now, now, systemKey)
    .run();

  const row = await getFolder(db, userId, id);
  if (!row) throw new Error('Failed to load created folder');
  return row;
}

/**
 * Idempotently create default category folders for a user (case-insensitive name match).
 * Inserts only the missing defaults, in one batch, and returns the merged folder list
 * (created_at order) without re-reading it.
 */
export async function ensureDefaultFolders(
  db: D1Database,
  userId: string,
): Promise<FolderRow[]> {
  const existing = await listFolders(db, userId);
  const present = new Set(existing.map((f) => f.name.toLowerCase()));
  const now = nowUnixSeconds();
  const created: FolderRow[] = [];
  for (const name of DEFAULT_FOLDER_NAMES) {
    if (present.has(name.toLowerCase())) continue;
    present.add(name.toLowerCase());
    created.push({
      id: crypto.randomUUID(),
      user_id: userId,
      name,
      icon: '',
      created_at: now,
      updated_at: now,
      system_key: systemKeyForName(name),
    });
  }
  // Older default folders (seeded before system_key existed) are stamped once.
  const stamp: D1PreparedStatement[] = [];
  const stamped = existing.map((f) => {
    const key = f.system_key ? null : systemKeyForName(f.name);
    if (!key) return f;
    stamp.push(
      db
        .prepare(`UPDATE folders SET system_key = ? WHERE id = ? AND user_id = ? AND system_key IS NULL`)
        .bind(key, f.id, userId),
    );
    return { ...f, system_key: key };
  });
  if (created.length === 0 && stamp.length === 0) return existing;
  if (created.length === 0) {
    await db.batch(stamp);
    return stamped;
  }
  await db.batch([
    ...stamp,
    ...created.map((f) =>
      db
        .prepare(
          `INSERT INTO folders (id, user_id, name, icon, created_at, updated_at, system_key)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(f.id, f.user_id, f.name, f.icon, f.created_at, f.updated_at, f.system_key ?? null),
    ),
  ]);
  const merged = [...stamped, ...created];
  // Lost a creation race (parallel first loads)? One re-read; the oldest same-named folder
  // (created_at, id) survives and our losing duplicates are deleted.
  const all = await listFolders(db, userId);
  const seen = new Set<string>();
  const losers = new Set<string>();
  const createdIds = new Set(created.map((f) => f.id));
  for (const f of all) {
    const k = f.name.trim().toLowerCase();
    if (seen.has(k) && createdIds.has(f.id)) losers.add(f.id);
    seen.add(k);
  }
  if (losers.size === 0) return merged;
  await db.batch(
    [...losers].map((id) => db.prepare(`DELETE FROM folders WHERE id = ? AND user_id = ?`).bind(id, userId)),
  );
  return merged.filter((f) => !losers.has(f.id));
}

export const UNCATEGORIZED_FOLDER_NAME = 'Uncategorized';

/** The user's "Uncategorized" folder id (case-insensitive name match); created when missing. */
export async function ensureUncategorizedFolder(
  db: D1Database,
  userId: string,
): Promise<string> {
  const row = await db
    .prepare(
      `SELECT id FROM folders WHERE user_id = ? AND LOWER(TRIM(name)) = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .bind(userId, UNCATEGORIZED_FOLDER_NAME.toLowerCase())
    .first<{ id: string }>();
  if (row?.id) return row.id;
  const created = await createFolder(db, userId, { name: UNCATEGORIZED_FOLDER_NAME }, 'uncategorized');
  return (await dropIfDuplicateFolder(db, userId, created)) ?? created.id;
}

/**
 * Parallel first loads (GET /api/folder + GET /api/recipe) can each create the same default
 * folder (no unique index). After inserting, keep the oldest same-named folder (created_at,
 * id) and delete ours when it lost; returns the surviving id when ours was removed.
 */
async function dropIfDuplicateFolder(
  db: D1Database,
  userId: string,
  mine: FolderRow,
): Promise<string | null> {
  const oldest = await db
    .prepare(
      `SELECT id FROM folders WHERE user_id = ? AND LOWER(TRIM(name)) = ?
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .bind(userId, mine.name.trim().toLowerCase())
    .first<{ id: string }>();
  if (!oldest?.id || oldest.id === mine.id) return null;
  await db.prepare(`DELETE FROM folders WHERE id = ? AND user_id = ?`).bind(mine.id, userId).run();
  return oldest.id;
}

export async function updateFolder(
  db: D1Database,
  userId: string,
  id: string,
  patch: FolderPatch,
): Promise<FolderRow | null> {
  const existing = await getFolder(db, userId, id);
  if (!existing) return null;

  const name = patch.name ?? existing.name;
  const icon = patch.icon !== undefined ? patch.icon : existing.icon;
  const now = nowUnixSeconds();

  await db
    .prepare(
      `UPDATE folders SET name = ?, icon = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
    )
    .bind(name, icon, now, id, userId)
    .run();

  return getFolder(db, userId, id);
}

export async function deleteFolder(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare(`DELETE FROM folders WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
