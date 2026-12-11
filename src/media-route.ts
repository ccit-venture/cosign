import type { Context } from "hono";
import { runtime } from "./runtime";

/**
 * Sajikan media hasil upload lewat abstraksi storage.
 *
 * Dipakai `/uploads/*` di kedua runtime (disk di server, R2 di Workers) supaya
 * perilakunya identik — termasuk header cache dan MIME type.
 */
export async function serveUpload(c: Context): Promise<Response> {
  const key = new URL(c.req.url).pathname.replace(/^\//, "");
  const file = await runtime().storage.get(key);
  if (!file) return c.notFound();
  return c.body(file.data as unknown as ArrayBuffer, 200, {
    "content-type": file.contentType,
    "cache-control": "public, max-age=31536000, immutable",
  });
}
