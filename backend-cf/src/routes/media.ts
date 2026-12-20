import { Hono } from 'hono';
import type { Env } from '../env';
import {
  isValidMediaPath,
  isValidRecipePhotoName,
  MEDIA_CACHE_CONTROL,
} from '../lib/media';

export const mediaRoutes = new Hono<{ Bindings: Env }>();

async function serveObject(c: { env: Env }, key: string): Promise<Response> {
  const object = await c.env.R2.get(key);
  if (!object) {
    return new Response(null, { status: 404 });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('Cache-Control', MEDIA_CACHE_CONTROL);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/octet-stream');
  }

  return new Response(object.body, { status: 200, headers });
}

// Shared (cross-user) AI recipe photos. Registered before the `:userId/:objectName` route.
mediaRoutes.get('/api/media/recipe-photos/:objectName', async (c) => {
  const objectName = c.req.param('objectName');
  if (!isValidRecipePhotoName(objectName)) return c.body(null, 404);
  return serveObject(c, `recipe-photos/${objectName}`);
});

mediaRoutes.get('/api/media/:userId/:objectName', async (c) => {
  const userId = c.req.param('userId');
  const objectName = c.req.param('objectName');

  if (!isValidMediaPath(userId, objectName)) {
    return c.body(null, 404);
  }

  return serveObject(c, `${userId}/${objectName}`);
});
