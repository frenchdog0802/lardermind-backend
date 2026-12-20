import type { Env } from '../env';
import { getRecipeDto, type RecipeDto } from '../db/recipe';
import { resolveEntitlement } from '../db/subscriptions';
import { findUserById } from '../db/users';
import { ErrorCodes } from './error-codes';
import { mediaUrl } from './media';
import { nowUnixSeconds } from './time';

export const RECIPE_PHOTO_MODEL = '@cf/black-forest-labs/flux-1-schnell';
export const RECIPE_PHOTO_PREFIX = 'recipe-photos';
export const DEFAULT_GLOBAL_DAILY_LIMIT = 150;
export const FREE_USER_DAILY_LIMIT = 10;
export const PRO_USER_DAILY_LIMIT = 30;

/** Lowercase, trim, collapse whitespace, strip punctuation (letters/digits of any script are kept). */
export function normalizeDishName(mealName: string): string {
  return mealName
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type DishKey = { hash: string; objectName: string; key: string };

/** SHA-256 (first 24 hex chars) of the normalized dish name -> R2 key `recipe-photos/<hash>.jpg`. */
export async function normalizeDishKey(mealName: string): Promise<DishKey> {
  const data = new TextEncoder().encode(normalizeDishName(mealName));
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const hash = hex.slice(0, 24);
  const objectName = `${hash}.jpg`;
  return { hash, objectName, key: `${RECIPE_PHOTO_PREFIX}/${objectName}` };
}

export const DISH_TRANSLATE_MODEL = '@cf/meta/llama-3.2-1b-instruct';

const NON_ASCII = /[^\x00-\x7F]/;

function topIngredients(ingredients: string[]): string[] {
  return ingredients
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, 4);
}

function extractLlmText(result: unknown): string {
  if (typeof result === 'string') return result.trim();
  if (!result || typeof result !== 'object') return '';
  const r = result as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
  const text = typeof r.response === 'string' ? r.response : r.choices?.[0]?.message?.content;
  return typeof text === 'string' ? text.trim().replace(/^["'`]+|["'`]+$/g, '').trim() : '';
}

/**
 * flux-1-schnell only understands English well. For non-ASCII dish names/ingredients, ask a small
 * LLM for a short English visual description. Returns null when no translation is needed or when
 * anything fails/is empty, so callers fall back to the original name + ingredients (never throws).
 */
export async function translateDishForImagePrompt(
  env: Pick<Env, 'AI'>,
  mealName: string,
  ingredients: string[] = [],
): Promise<string | null> {
  const names = topIngredients(ingredients);
  if (!NON_ASCII.test(mealName) && !names.some((n) => NON_ASCII.test(n))) return null;
  try {
    const result = await (env.AI as unknown as {
      run: (model: string, input: unknown) => Promise<unknown>;
    }).run(DISH_TRANSLATE_MODEL as any, {
      messages: [
        {
          role: 'system',
          content:
            'Translate the dish name and ingredients into a short, vivid English food-photography description (max 25 words) describing the exact colors, textures, and visible ingredients of the finished cooked dish. Output ONLY the English description, no quotes or extra text.',
        },
        {
          role: 'user',
          content: `Dish: ${mealName.trim()}${names.length ? `\nIngredients: ${names.join(', ')}` : ''}`,
        },
      ],
      max_tokens: 60,
    });
    return extractLlmText(result) || null;
  } catch (error) {
    console.error('dish translation for image prompt failed', error);
    return null;
  }
}

/** `visualDescription` (English, from translateDishForImagePrompt) replaces the raw name/ingredients. */
export function buildFoodPhotoPrompt(
  mealName: string,
  ingredients: string[] = [],
  visualDescription?: string | null,
): string {
  const names = topIngredients(ingredients);
  const withIngredients = names.length ? `, made with ${names.join(', ')}` : '';
  const subject = visualDescription?.trim()
    ? visualDescription.trim().replace(/[.\s]+$/, '')
    : `"${mealName.trim()}"${withIngredients}`;
  return (
    `Appetizing editorial food photography of ${subject}. ` +
    'Homemade freshly cooked dish served on a ceramic plate on a warm wooden table, ' +
    'natural daylight, shallow depth of field, realistic textures, steam rising, ' +
    'top-down three-quarter angle, crisp focus. ' +
    'No text, no watermark, no logos, no hands, no people.'
  );
}

// ---------------------------------------------------------------------------
// Daily quota (D1)
// ---------------------------------------------------------------------------

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function globalDailyLimit(env: Pick<Env, 'RECIPE_PHOTO_DAILY_LIMIT'>): number {
  const n = Number(env.RECIPE_PHOTO_DAILY_LIMIT);
  return Number.isFinite(n) && n >= 0 && env.RECIPE_PHOTO_DAILY_LIMIT !== undefined
    ? Math.floor(n)
    : DEFAULT_GLOBAL_DAILY_LIMIT;
}

/** Atomic check-and-increment: true when a slot was reserved, false when the cap is reached. */
async function reserve(db: D1Database, day: string, scope: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const res = await db
    .prepare(
      `INSERT INTO recipe_photo_usage (day_utc, scope, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(day_utc, scope) DO UPDATE
         SET count = count + 1, updated_at = excluded.updated_at
         WHERE recipe_photo_usage.count < ?`,
    )
    .bind(day, scope, nowUnixSeconds(), limit)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

async function release(db: D1Database, day: string, scope: string): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE recipe_photo_usage SET count = MAX(count - 1, 0), updated_at = ?
         WHERE day_utc = ? AND scope = ?`,
      )
      .bind(nowUnixSeconds(), day, scope)
      .run();
  } catch (error) {
    console.error('recipe photo quota release failed', error);
  }
}

type Reservation = { day: string; scopes: string[] };

async function reserveQuota(
  env: Env,
  db: D1Database,
  userId: string,
  isPro: boolean,
): Promise<Reservation | null> {
  const day = todayUtc();
  const userLimit = isPro ? PRO_USER_DAILY_LIMIT : FREE_USER_DAILY_LIMIT;
  if (!(await reserve(db, day, 'global', globalDailyLimit(env)))) return null;
  if (!(await reserve(db, day, `user:${userId}`, userLimit))) {
    await release(db, day, 'global');
    return null;
  }
  return { day, scopes: ['global', `user:${userId}`] };
}

async function releaseQuota(db: D1Database, r: Reservation): Promise<void> {
  for (const scope of r.scopes) await release(db, r.day, scope);
}

// ---------------------------------------------------------------------------
// Workers AI output handling
// ---------------------------------------------------------------------------

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(',') && b64.startsWith('data:') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function streamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Normalizes the supported Workers AI response shapes to raw image bytes. */
export async function extractImageBytes(result: unknown): Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  if (result instanceof Uint8Array) bytes = result;
  else if (result instanceof ArrayBuffer) bytes = new Uint8Array(result);
  else if (typeof ReadableStream !== 'undefined' && result instanceof ReadableStream) {
    bytes = await streamToBytes(result as ReadableStream<Uint8Array>);
  } else if (typeof Response !== 'undefined' && result instanceof Response) {
    bytes = new Uint8Array(await result.arrayBuffer());
  } else if (result && typeof result === 'object') {
    const img = (result as { image?: unknown }).image;
    if (typeof img === 'string' && img) bytes = base64ToBytes(img);
    else if (img instanceof Uint8Array) bytes = img;
  }
  if (!bytes || bytes.length < 16) throw new Error('Workers AI returned no image data');
  return bytes;
}

export function detectImageType(bytes: Uint8Array): { contentType: string; ext: string } {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { contentType: 'image/png', ext: 'png' };
  }
  return { contentType: 'image/jpeg', ext: 'jpg' };
}

// ---------------------------------------------------------------------------
// Public service
// ---------------------------------------------------------------------------

export type RecipePhotoOk = {
  ok: true;
  recipe: RecipeDto;
  image: { url: string; public_id: string };
  cached: boolean;
  generated: boolean;
};
export type RecipePhotoError = {
  ok: false;
  status: 404 | 429 | 502;
  code: string;
  message: string;
};
export type RecipePhotoResult = RecipePhotoOk | RecipePhotoError;

type GenerateArgs = {
  env: Env;
  db: D1Database;
  userId: string;
  recipe: RecipeDto;
  isPro: boolean;
  force?: boolean;
  /** Request origin used to build the media URL (same convention as /api/upload/image). */
  requestOrigin: string;
};

async function attachImage(
  db: D1Database,
  userId: string,
  recipeId: string,
  url: string,
  publicId: string,
): Promise<RecipeDto | null> {
  await db
    .prepare(
      `UPDATE recipes SET image_url = ?, image_public_id = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(url, publicId, nowUnixSeconds(), recipeId, userId)
    .run();
  return getRecipeDto(db, userId, recipeId);
}

export async function generateOrGetRecipePhoto(args: GenerateArgs): Promise<RecipePhotoResult> {
  const { env, db, userId, recipe, isPro, requestOrigin } = args;
  const force = args.force === true;

  if (!force && recipe.image?.url) {
    return { ok: true, recipe, image: recipe.image, cached: true, generated: false };
  }

  const dish = await normalizeDishKey(recipe.meal_name);

  if (!force && (await env.R2.head(dish.key))) {
    const image = { url: mediaUrl(requestOrigin, dish.key), public_id: dish.key };
    const updated = await attachImage(db, userId, recipe.id, image.url, image.public_id);
    if (!updated) return { ok: false, status: 404, code: ErrorCodes.NOT_FOUND, message: 'Not found' };
    return { ok: true, recipe: updated, image, cached: true, generated: false };
  }

  const reservation = await reserveQuota(env, db, userId, isPro);
  if (!reservation) {
    return {
      ok: false,
      status: 429,
      code: ErrorCodes.RECIPE_PHOTO_QUOTA_EXCEEDED,
      message: 'Daily recipe photo limit reached. Try again tomorrow.',
    };
  }

  let key = dish.key;
  try {
    const ingredientNames = recipe.ingredients.map((i) => i.name);
    const visual = await translateDishForImagePrompt(env, recipe.meal_name, ingredientNames);
    const prompt = buildFoodPhotoPrompt(recipe.meal_name, ingredientNames, visual);
    const result = await (env.AI as unknown as {
      run: (model: string, input: unknown) => Promise<unknown>;
    }).run(RECIPE_PHOTO_MODEL, { prompt, steps: 4 });
    const bytes = await extractImageBytes(result);
    const { contentType, ext } = detectImageType(bytes);
    // Force = recipe-specific key so shared dish cache (and immutable browser caches) stay valid.
    const name = force
      ? `${dish.hash}-${crypto.randomUUID().slice(0, 8)}.${ext}`
      : `${dish.hash}.${ext}`;
    key = `${RECIPE_PHOTO_PREFIX}/${name}`;
    await env.R2.put(key, bytes, { httpMetadata: { contentType } });
  } catch (error) {
    console.error('recipe photo generation failed', error);
    await releaseQuota(db, reservation);
    return {
      ok: false,
      status: 502,
      code: ErrorCodes.RECIPE_PHOTO_FAILED,
      message: 'Could not generate a recipe photo right now. Try again.',
    };
  }

  const image = { url: mediaUrl(requestOrigin, key), public_id: key };
  const updated = await attachImage(db, userId, recipe.id, image.url, image.public_id);
  if (!updated) return { ok: false, status: 404, code: ErrorCodes.NOT_FOUND, message: 'Not found' };
  return { ok: true, recipe: updated, image, cached: false, generated: true };
}

async function userIsPro(db: D1Database, userId: string): Promise<boolean> {
  const user = await findUserById(db, userId);
  if (!user) return false;
  return (await resolveEntitlement(db, userId, user.role)).isPro;
}

/**
 * Best-effort photo for a just-created recipe without an image. Cache hit -> attached now
 * (awaited, cheap). Miss -> background generation via `waitUntil` when available. Never throws.
 */
export async function autoAttachRecipePhoto(args: {
  env: Env;
  db: D1Database;
  userId: string;
  recipe: RecipeDto;
  requestOrigin?: string;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<RecipeDto> {
  const { env, db, userId, recipe } = args;
  const origin = args.requestOrigin ?? env.API_ORIGIN;
  if (recipe.image?.url || !origin || !env.R2) return recipe;
  try {
    const dish = await normalizeDishKey(recipe.meal_name);
    if (await env.R2.head(dish.key)) {
      const image = { url: mediaUrl(origin, dish.key), public_id: dish.key };
      return (await attachImage(db, userId, recipe.id, image.url, image.public_id)) ?? recipe;
    }
    if (args.waitUntil && env.AI) {
      args.waitUntil(
        (async () => {
          const isPro = await userIsPro(db, userId);
          await generateOrGetRecipePhoto({ env, db, userId, recipe, isPro, requestOrigin: origin });
        })().catch((e) => console.error('background recipe photo failed', e)),
      );
    }
  } catch (error) {
    console.error('auto-attach recipe photo failed', error);
  }
  return recipe;
}

export { userIsPro };
