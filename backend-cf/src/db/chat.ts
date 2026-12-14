import { t, CHAT_LANGUAGES, type ChatLanguage } from '../agent/language';
import { nowUnixSeconds } from '../lib/time';
import { TOOLS_RUN_KEY, dataSourcesNote, parseToolsRun, wrapInternalNotes } from '../agent/tool-runs';

/** Stored default session title; also the auto-title sentinel. */
export const DEFAULT_CHAT_TITLE = 'New chat';

/**
 * Title for display in the reply language. The stored sentinel ('New chat') stays stable in the
 * DB (auto-title keys off it); only the API output is localized.
 */
export function localizeSessionTitle<T extends { title: string }>(session: T, language?: ChatLanguage): T {
  if (!language || session.title !== DEFAULT_CHAT_TITLE) return session;
  return { ...session, title: t('newChat', language) };
}

const SESSION_TITLE_MAX = 40;

/** Titles that are placeholders (default / approval outcomes), in every reply language. */
const PLACEHOLDER_TITLES: ReadonlySet<string> = new Set(
  [DEFAULT_CHAT_TITLE, ...CHAT_LANGUAGES.flatMap((l) => [t('newChat', l), t('approvedUpdates', l), t('rejectedUpdates', l)])].map((x) =>
    x.trim().toLowerCase(),
  ),
);

export function isPlaceholderTitle(title: string | null | undefined): boolean {
  return PLACEHOLDER_TITLES.has((title ?? '').trim().toLowerCase());
}

/** Session title from the first user message: one line, ~40 chars. */
export function titleFromUserMessage(message: string): string | null {
  const one = message.replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return one.length <= SESSION_TITLE_MAX ? one : `${one.slice(0, SESSION_TITLE_MAX - 1).trim()}…`;
}

/**
 * Sessions whose title is still a placeholder ('New chat', 'Approved kitchen updates', ... in any
 * locale) get a title from their first user message when one exists. Persisted without touching
 * updated_at (ordering of Recents does not change). Never replaces a real title.
 */
export async function repairPlaceholderTitles<T extends { id: string; title: string }>(
  db: D1Database,
  userId: string,
  sessions: T[],
): Promise<T[]> {
  for (const s of sessions) {
    if (!isPlaceholderTitle(s.title)) continue;
    const first = await db
      .prepare(
        `SELECT content FROM ai_messages WHERE user_id = ? AND session_id = ? AND role = 'user'
         ORDER BY created_at ASC, rowid ASC LIMIT 1`,
      )
      .bind(userId, s.id)
      .first<{ content: string }>();
    const title = first ? titleFromUserMessage(first.content) : null;
    if (!title || isPlaceholderTitle(title)) continue;
    await db
      .prepare(`UPDATE chat_sessions SET title = ? WHERE id = ? AND user_id = ?`)
      .bind(title, s.id, userId)
      .run();
    s.title = title;
  }
  return sessions;
}

export type ChatSessionRow = {
  id: string;
  user_id: string;
  title: string;
  is_default: number;
  created_at: number | null;
  updated_at: number | null;
  locked_at?: number | null;
  pending_interrupt_json?: string | null;
  pending_claim_token?: string | null;
  hitl_checkpoint_json?: string | null;
};

/** Stale lock older than this is treated as free (seconds). */
export const CHAT_LOCK_STALE_SECONDS = 300;

export type PendingToolSummary = {
  name: string;
  argsSummary: string;
  id?: string;
};

export type PendingToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type PendingInterrupt = {
  createdAt: number;
  /** Stable id for this approval. Missing on rows created before the claim fix. */
  interruptId?: string;
  /** Unix seconds. Missing rows expire `createdAt + HITL_PENDING_TTL_SECONDS`. */
  expiresAt?: number;
  pendingTools: PendingToolSummary[];
  toolCalls: PendingToolCall[];
  messages: Array<Record<string, unknown>>;
  /** Reply language of the turn that created it ('zh' | 'en'). Missing on older rows. */
  language?: ChatLanguage;
  /** LLM profile of the originating turn; 'planner' keeps thinking mode on resume. */
  profile?: 'chat' | 'planner';
};

/** Pending approvals older than this are treated as rejected. */
export const HITL_PENDING_TTL_SECONDS = 20 * 60;

/** A claim older than this can be closed without re-running tools. */
export const HITL_CLAIM_STALE_SECONDS = 90;

export type HitlToolResult = {
  id: string;
  name: string;
  content: string;
  cardType?: string;
  cardData?: Record<string, unknown>;
};

export type HitlCheckpoint = {
  interruptId: string;
  phase: 'results_saved' | 'complete';
  decision: 'approve' | 'reject' | 'expire';
  toolResults: HitlToolResult[];
  httpStatus: number;
  errorCode?: string;
  response?: {
    type: string;
    message: string;
    data: Record<string, unknown>;
  };
};

export function interruptIdOf(pending: PendingInterrupt): string {
  if (typeof pending.interruptId === 'string' && pending.interruptId.trim()) {
    return pending.interruptId.trim();
  }
  const tool = pending.toolCalls[0]?.id ?? 'none';
  return `legacy:${pending.createdAt}:${tool}`;
}

export function expiresAtOf(pending: PendingInterrupt): number {
  if (typeof pending.expiresAt === 'number' && Number.isFinite(pending.expiresAt)) {
    return pending.expiresAt;
  }
  return pending.createdAt + HITL_PENDING_TTL_SECONDS;
}

export function isPendingExpired(
  pending: PendingInterrupt,
  now = nowUnixSeconds(),
): boolean {
  return now >= expiresAtOf(pending);
}

export type AiMessageRow = {
  id: string;
  user_id: string;
  session_id: string;
  role: string;
  content: string;
  response_type: string | null;
  card_data: string | null;
  created_at: number;
};

export type ChatSessionDto = {
  id: string;
  title: string;
  isDefault: boolean;
  updatedAt: number | null;
  createdAt: number | null;
};

export type HistoryMessageDto = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  responseType?: string;
  cardData?: Record<string, unknown>;
};

function toSessionDto(row: ChatSessionRow): ChatSessionDto {
  return {
    id: row.id,
    title: row.title,
    isDefault: row.is_default === 1,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}

export async function listSessions(
  db: D1Database,
  userId: string,
): Promise<ChatSessionDto[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC`,
    )
    .bind(userId)
    .all<ChatSessionRow>();
  return (results ?? []).map(toSessionDto);
}

export type CursorPage = { limit: number; before?: string };

/**
 * Optional paging for the session list: newest first, `before` = id of the last session of the
 * previous page. Absent => callers use listSessions (everything, unchanged).
 */
export async function listSessionsPage(
  db: D1Database,
  userId: string,
  page: CursorPage,
): Promise<{ sessions: ChatSessionDto[]; hasMore: boolean; nextBefore: string | null }> {
  const binds: unknown[] = [userId];
  let cursor = '';
  if (page.before) {
    cursor = `AND (updated_at, rowid) < (SELECT updated_at, rowid FROM chat_sessions WHERE id = ? AND user_id = ?)`;
    binds.push(page.before, userId);
  }
  binds.push(page.limit + 1);
  const { results } = await db
    .prepare(
      `SELECT * FROM chat_sessions WHERE user_id = ? ${cursor}
       ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(...binds)
    .all<ChatSessionRow>();
  const rows = results ?? [];
  const hasMore = rows.length > page.limit;
  const pageRows = hasMore ? rows.slice(0, page.limit) : rows;
  return {
    sessions: pageRows.map(toSessionDto),
    hasMore,
    nextBefore: hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null,
  };
}

export async function createSession(
  db: D1Database,
  userId: string,
  title?: string,
): Promise<ChatSessionDto> {
  const id = crypto.randomUUID();
  const now = nowUnixSeconds();
  const sessionTitle = title?.trim() || DEFAULT_CHAT_TITLE;
  await db
    .prepare(
      `INSERT INTO chat_sessions (id, user_id, title, is_default, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    .bind(id, userId, sessionTitle, now, now)
    .run();
  const row = await db
    .prepare('SELECT * FROM chat_sessions WHERE id = ?')
    .bind(id)
    .first<ChatSessionRow>();
  if (!row) throw new Error('Failed to create session');
  return toSessionDto(row);
}

export async function getSessionForUser(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<ChatSessionRow | null> {
  return db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
    .bind(sessionId, userId)
    .first<ChatSessionRow>();
}

export async function updateSessionTitle(
  db: D1Database,
  userId: string,
  sessionId: string,
  title: string,
): Promise<ChatSessionDto | null> {
  const now = nowUnixSeconds();
  await db
    .prepare(
      `UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
    )
    .bind(title.trim(), now, sessionId, userId)
    .run();
  const row = await getSessionForUser(db, userId, sessionId);
  return row ? toSessionDto(row) : null;
}

/** Update title only while it is still the default sentinel (`New chat`). */
export async function updateSessionTitleIfDefault(
  db: D1Database,
  userId: string,
  sessionId: string,
  title: string,
): Promise<ChatSessionDto | null> {
  const now = nowUnixSeconds();
  const result = await db
    .prepare(
      `UPDATE chat_sessions SET title = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND title = ?`,
    )
    .bind(title.trim(), now, sessionId, userId, DEFAULT_CHAT_TITLE)
    .run();
  if (!result.meta.changes) return null;
  const row = await getSessionForUser(db, userId, sessionId);
  return row ? toSessionDto(row) : null;
}

export async function deleteSession(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM chat_sessions WHERE id = ? AND user_id = ?')
    .bind(sessionId, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** card_data for API clients: the reserved bookkeeping key is removed; empty means omitted. */
function publicCardData(raw: string | null): { cardData?: Record<string, unknown> } {
  if (!raw) return {};
  const { [TOOLS_RUN_KEY]: _omit, ...rest } = JSON.parse(raw) as Record<string, unknown>;
  return Object.keys(rest).length > 0 ? { cardData: rest } : {};
}

function toHistoryDto(row: AiMessageRow): HistoryMessageDto {
  return {
    id: row.id,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    createdAt: row.created_at,
    ...(row.response_type ? { responseType: row.response_type } : {}),
    ...publicCardData(row.card_data),
  };
}

export async function listHistory(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<HistoryMessageDto[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM ai_messages WHERE user_id = ? AND session_id = ? ORDER BY created_at ASC`,
    )
    .bind(userId, sessionId)
    .all<AiMessageRow>();

  return (results ?? []).map(toHistoryDto);
}

/**
 * Optional paging for history: the newest `limit` messages (returned oldest-first, like the
 * unpaged call). `before` = id of the oldest message already loaded, to fetch the page before it.
 */
export async function listHistoryPage(
  db: D1Database,
  userId: string,
  sessionId: string,
  page: CursorPage,
): Promise<{ messages: HistoryMessageDto[]; hasMore: boolean; nextBefore: string | null }> {
  const binds: unknown[] = [userId, sessionId];
  let cursor = '';
  if (page.before) {
    cursor = `AND (created_at, rowid) < (SELECT created_at, rowid FROM ai_messages WHERE id = ? AND user_id = ? AND session_id = ?)`;
    binds.push(page.before, userId, sessionId);
  }
  binds.push(page.limit + 1);
  const { results } = await db
    .prepare(
      `SELECT * FROM ai_messages WHERE user_id = ? AND session_id = ? ${cursor}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(...binds)
    .all<AiMessageRow>();
  const rows = results ?? [];
  const hasMore = rows.length > page.limit;
  const newestFirst = hasMore ? rows.slice(0, page.limit) : rows;
  const ascending = newestFirst.slice().reverse();
  return {
    messages: ascending.map(toHistoryDto),
    hasMore,
    nextBefore: hasMore ? (ascending[0]?.id ?? null) : null,
  };
}

export async function insertMessage(
  db: D1Database,
  input: {
    userId: string;
    sessionId: string;
    role: 'user' | 'assistant';
    content: string;
    responseType?: string;
    cardData?: Record<string, unknown>;
  },
): Promise<void> {
  const now = nowUnixSeconds();
  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_messages (id, user_id, session_id, role, content, response_type, card_data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.userId,
        input.sessionId,
        input.role,
        input.content,
        input.responseType ?? null,
        input.cardData ? JSON.stringify(input.cardData) : null,
        now,
      ),
    db
      .prepare(`UPDATE chat_sessions SET updated_at = ? WHERE id = ? AND user_id = ?`)
      .bind(now, input.sessionId, input.userId),
  ]);
}

export async function clearHistory(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const session = await getSessionForUser(db, userId, sessionId);
  if (!session) return false;

  await db
    .prepare(
      `DELETE FROM ai_messages WHERE user_id = ? AND session_id = ?`,
    )
    .bind(userId, sessionId)
    .run();
  return true;
}

const EVIDENCE_MAX_CHARS = 600;
const EVIDENCE_PREFIX = '[Tool results from this turn (ground truth): ';

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function itemsLabel(items: unknown): string {
  if (!Array.isArray(items)) return '';
  return items
    .map((raw) => {
      const i = rec(raw);
      const name = typeof i.name === 'string' ? i.name : '';
      if (!name) return '';
      const q = typeof i.quantity === 'number' ? ` ${i.quantity}${typeof i.unit === 'string' && i.unit ? ` ${i.unit}` : ''}` : '';
      return `${name}${q}`;
    })
    .filter(Boolean)
    .join(', ');
}

function evidenceParts(
  type: string,
  data: Record<string, unknown>,
  laterRowExists = false,
): string[] {
  switch (type) {
    case 'recipe_created':
    case 'recipe_updated': {
      const name = typeof data.recipeName === 'string' ? data.recipeName : '?';
      const id = typeof data.recipeId === 'string' ? ` id=${data.recipeId}` : '';
      return [`${type} '${name}'${id}, ingredientCount=${data.ingredientCount ?? '?'}`];
    }
    case 'shopping_list_updated': {
      const n = Array.isArray(data.items) ? data.items.length : (data.itemsAdded ?? '?');
      const total = typeof data.totalCount === 'number' ? `, totalCount=${data.totalCount}` : '';
      return [`shopping_list_updated itemsAdded=${n}${total}: ${itemsLabel(data.items)}`];
    }
    case 'pantry_updated': {
      const n = Array.isArray(data.items) ? data.items.length : '?';
      return [`pantry_updated items=${n}: ${itemsLabel(data.items)}`];
    }
    case 'meal_plan_updated': {
      const n = typeof data.mealsScheduled === 'number' ? data.mealsScheduled : 1;
      const r =
        typeof data.recipesCreated === 'number' || typeof data.recipesLinked === 'number'
          ? `, recipesCreated=${data.recipesCreated ?? 0}, recipesLinked=${data.recipesLinked ?? 0}`
          : '';
      const ap = typeof data.alreadyPlanned === 'number' && data.alreadyPlanned > 0 ? `, alreadyPlanned=${data.alreadyPlanned}` : '';
      const sr = data.shoppingReconciled as { removedRows?: number; reducedRows?: number } | undefined;
      const rec = sr && (sr.removedRows || sr.reducedRows) ? `, shoppingReconciled=${sr.removedRows ?? 0} removed/${sr.reducedRows ?? 0} reduced` : '';
      return [`meal_plan_updated mealsScheduled=${n}${r}${ap}${rec}`];
    }
    case 'preferences_updated':
      return ['preferences_updated'];
    case 'multi_action': {
      const actions = Array.isArray(data.actions) ? data.actions : [];
      return actions.flatMap((a) => {
        const act = rec(a);
        return evidenceParts(typeof act.type === 'string' ? act.type : '', rec(act.data));
      });
    }
    case 'interrupt': {
      const tools = Array.isArray(data.pendingTools) ? data.pendingTools : [];
      const names = tools
        .map((t) => {
          const o = rec(t);
          return typeof o.name === 'string' ? o.name : '';
        })
        .filter(Boolean);
      // Steps already applied earlier in the same turn (approved before this next card).
      const prior = rec(data.priorCard);
      const priorParts =
        typeof prior.type === 'string'
          ? evidenceParts(prior.type, rec(prior.data)).map((p) => `EXECUTED (ground truth): ${p}`)
          : [];
      const label = names.join(', ') || 'tools';
      const resolved = typeof data.resolved === 'string' ? data.resolved : '';
      if (resolved === 'rejected' || resolved === 'expired') {
        return [...priorParts, `Approval card: ${label} — user ${resolved.toUpperCase()}; NOT executed`];
      }
      if (resolved === 'approved' || laterRowExists) {
        return [
          ...priorParts,
          `Approval card: ${label} — user APPROVED; EXECUTED (results in the later messages)`,
        ];
      }
      return [...priorParts, `pending approval, NOT yet executed: ${label}`];
    }
    default:
      return [];
  }
}

/**
 * Compact, machine-written note of what an assistant message's tools actually did, derived
 * from its stored response_type + card_data. Empty string when there is nothing to report.
 */
export function toolEvidenceNote(
  responseType: string | null | undefined,
  cardDataJson: string | null | undefined,
  laterAssistantRowExists = false,
): string {
  if (!responseType || responseType === 'text' || !cardDataJson) return '';
  let data: Record<string, unknown>;
  try {
    data = rec(JSON.parse(cardDataJson));
  } catch {
    return '';
  }
  const parts = evidenceParts(responseType, data, laterAssistantRowExists).filter(Boolean);
  if (parts.length === 0) return '';
  let body = parts.join('; ');
  const max = EVIDENCE_MAX_CHARS - EVIDENCE_PREFIX.length - 1;
  if (body.length > max) body = `${body.slice(0, max - 1)}…`;
  return `${EVIDENCE_PREFIX}${body}]`;
}

function toolRunsOf(cardDataJson: string | null | undefined) {
  if (!cardDataJson) return [];
  try {
    return parseToolsRun(rec(JSON.parse(cardDataJson))[TOOLS_RUN_KEY]);
  } catch {
    return [];
  }
}

export async function getRecentMessagesForModel(
  db: D1Database,
  userId: string,
  sessionId: string,
  limit = 12,
): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
  const { results } = await db
    .prepare(
      `SELECT role, content, response_type, card_data FROM ai_messages WHERE user_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(userId, sessionId, limit)
    .all<{
      role: string;
      content: string;
      response_type?: string | null;
      card_data?: string | null;
    }>();

  const rows = (results ?? []).reverse();
  // An interrupt row followed by a later assistant row was already resolved by the user.
  let laterAssistant = false;
  const laterFlags = new Array<boolean>(rows.length).fill(false);
  for (let i = rows.length - 1; i >= 0; i--) {
    laterFlags[i] = laterAssistant;
    if (rows[i]!.role === 'assistant') laterAssistant = true;
  }
  return rows.map((row, i) => {
      let note = '';
      if (row.role === 'assistant') {
        note = wrapInternalNotes(
          [
            toolEvidenceNote(row.response_type, row.card_data, laterFlags[i]),
            dataSourcesNote(toolRunsOf(row.card_data)),
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }
      return {
        role: row.role as 'user' | 'assistant',
        content: note ? `${row.content}\n\n${note}` : row.content,
      };
    });
}

export async function tryAcquireSessionLock(
  db: D1Database,
  userId: string,
  sessionId: string,
  now = nowUnixSeconds(),
  staleSeconds = CHAT_LOCK_STALE_SECONDS,
): Promise<boolean> {
  const staleBefore = now - staleSeconds;
  const result = await db
    .prepare(
      `UPDATE chat_sessions
       SET locked_at = ?
       WHERE id = ? AND user_id = ?
         AND (locked_at IS NULL OR locked_at < ?)`,
    )
    .bind(now, sessionId, userId, staleBefore)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function releaseSessionLock(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE chat_sessions SET locked_at = NULL WHERE id = ? AND user_id = ?`,
    )
    .bind(sessionId, userId)
    .run();
}

export async function setPendingInterrupt(
  db: D1Database,
  userId: string,
  sessionId: string,
  pending: PendingInterrupt,
): Promise<void> {
  const now = nowUnixSeconds();
  await db
    .prepare(
      `UPDATE chat_sessions
       SET pending_interrupt_json = ?, locked_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(JSON.stringify(pending), now, now, sessionId, userId)
    .run();
}

/** Pending interrupt from an already-loaded session row (no extra query). */
export function pendingInterruptFromSession(
  row: Pick<ChatSessionRow, 'pending_interrupt_json'> | null | undefined,
): PendingInterrupt | null {
  if (!row?.pending_interrupt_json) return null;
  try {
    return JSON.parse(row.pending_interrupt_json) as PendingInterrupt;
  } catch {
    return null;
  }
}

export async function getPendingInterrupt(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<PendingInterrupt | null> {
  return pendingInterruptFromSession(await getSessionForUser(db, userId, sessionId));
}

/** History-safe pending payload (tool summaries + ids; no toolCalls / LLM messages). */
export function pendingInterruptForHistory(
  pending: PendingInterrupt | null,
): {
  interruptId: string;
  expiresAt: number;
  pendingTools: PendingToolSummary[];
} | null {
  if (!pending) return null;
  return {
    interruptId: interruptIdOf(pending),
    expiresAt: expiresAtOf(pending),
    pendingTools: pending.pendingTools,
  };
}

export function parseHitlCheckpoint(raw: string | null | undefined): HitlCheckpoint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as HitlCheckpoint;
    if (!parsed || (parsed.phase !== 'results_saved' && parsed.phase !== 'complete')) {
      return null;
    }
    if (typeof parsed.interruptId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function claimPendingInterrupt(
  db: D1Database,
  userId: string,
  sessionId: string,
  token: string,
  now = nowUnixSeconds(),
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE chat_sessions
       SET pending_claim_token = ?, locked_at = ?
       WHERE id = ? AND user_id = ?
         AND pending_interrupt_json IS NOT NULL
         AND pending_claim_token IS NULL`,
    )
    .bind(token, now, sessionId, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function reclaimStaleHitlClaim(
  db: D1Database,
  userId: string,
  sessionId: string,
  token: string,
  now = nowUnixSeconds(),
  staleSeconds = HITL_CLAIM_STALE_SECONDS,
): Promise<boolean> {
  const staleBefore = now - staleSeconds;
  const result = await db
    .prepare(
      `UPDATE chat_sessions
       SET pending_claim_token = ?, locked_at = ?
       WHERE id = ? AND user_id = ?
         AND pending_claim_token IS NOT NULL
         AND locked_at IS NOT NULL
         AND locked_at < ?`,
    )
    .bind(token, now, sessionId, userId, staleBefore)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function saveHitlResultsAndClearPending(
  db: D1Database,
  userId: string,
  sessionId: string,
  claimToken: string,
  checkpoint: HitlCheckpoint,
  now = nowUnixSeconds(),
): Promise<void> {
  await db
    .prepare(
      `UPDATE chat_sessions
       SET pending_interrupt_json = NULL,
           hitl_checkpoint_json = ?,
           locked_at = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ? AND pending_claim_token = ?`,
    )
    .bind(JSON.stringify(checkpoint), now, now, sessionId, userId, claimToken)
    .run();
}

export async function finishHitlCheckpoint(
  db: D1Database,
  userId: string,
  sessionId: string,
  claimToken: string,
  checkpoint: HitlCheckpoint,
): Promise<void> {
  const now = nowUnixSeconds();
  await db
    .prepare(
      `UPDATE chat_sessions
       SET hitl_checkpoint_json = ?,
           pending_claim_token = NULL,
           locked_at = NULL,
           updated_at = ?
       WHERE id = ? AND user_id = ? AND pending_claim_token = ?`,
    )
    .bind(JSON.stringify(checkpoint), now, sessionId, userId, claimToken)
    .run();
}

/** Assistant row for a finished resume. Deterministic id so a replay does not duplicate it. */
export async function insertHitlOutcomeMessage(
  db: D1Database,
  input: {
    interruptId: string;
    userId: string;
    sessionId: string;
    content: string;
    responseType?: string;
    cardData?: Record<string, unknown>;
    decision?: 'approve' | 'reject' | 'expire';
  },
): Promise<void> {
  const now = nowUnixSeconds();
  if (input.decision) {
    // Record the user's decision on the newest unresolved approval card of this session.
    const resolved =
      input.decision === 'approve' ? 'approved' : input.decision === 'reject' ? 'rejected' : 'expired';
    await db
      .prepare(
        `UPDATE ai_messages SET card_data = json_set(card_data, '$.resolved', ?)
         WHERE id = (
           SELECT id FROM ai_messages
           WHERE user_id = ? AND session_id = ? AND role = 'assistant' AND response_type = 'interrupt'
             AND card_data IS NOT NULL AND json_extract(card_data, '$.resolved') IS NULL
             AND id != ?
           ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
      )
      .bind(resolved, input.userId, input.sessionId, `hitl-${input.interruptId}`.slice(0, 200))
      .run();
  }
  await db
    .prepare(
      `INSERT OR IGNORE INTO ai_messages
        (id, user_id, session_id, role, content, response_type, card_data, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?)`,
    )
    .bind(
      `hitl-${input.interruptId}`.slice(0, 200),
      input.userId,
      input.sessionId,
      input.content,
      input.responseType ?? null,
      input.cardData ? JSON.stringify(input.cardData) : null,
      now,
    )
    .run();
}

export async function clearPendingInterrupt(
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<void> {
  const now = nowUnixSeconds();
  await db
    .prepare(
      `UPDATE chat_sessions
       SET pending_interrupt_json = NULL, locked_at = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(now, sessionId, userId)
    .run();
}
