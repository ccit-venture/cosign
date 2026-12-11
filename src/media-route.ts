import type { Context } from "hono";
import { runtime } from "./runtime";

/**
 * Serve uploaded media through the storage abstraction.
 *
 * Used by `/uploads/*` on both runtimes (disk on the server, R2 on Workers) so
 * behaviour is identical — cache headers, MIME type, and the hardening below.
 *
 * Hardening matters here because uploads are user-controlled and served from
 * our own origin: an SVG is a document that can carry scripts, so it is served
 * with a policy that forbids everything (`sandbox` also blocks scripts even if
 * the sanitizer is ever bypassed). Keys are UUIDs and never change, hence the
 * one-year immutable cache.
 */
const UPLOAD_HEADERS = {
  "cache-control": "public, max-age=31536000, immutable",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "x-content-type-options": "nosniff",
} as const;

export async function serveUpload(c: Context): Promise<Response> {
  // Keys are stored relative ("uploads/<uuid>.png"), so drop the leading slash.
  const key = new URL(c.req.url).pathname.replace(/^\//, "");
  const storage = runtime().storage;

  // Prefer streaming (R2): buffering a 20 MB image costs ~40 MB inside a
  // 128 MB Worker, and uploads are usually fetched many times.
  if (storage.getStream) {
    const streamed = await storage.getStream(key);
    if (streamed) {
      return c.body(streamed.body, 200, {
        "content-type": streamed.contentType,
        ...UPLOAD_HEADERS,
      });
    }
  }

  const file = await storage.get(key);
  if (!file) return c.notFound();
  return c.body(file.data as unknown as ArrayBuffer, 200, {
    "content-type": file.contentType,
    ...UPLOAD_HEADERS,
  });
}
