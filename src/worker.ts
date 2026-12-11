import { Eta } from "eta/core";
import { createApp } from "./app";
import { D1Driver, type D1Database } from "./data/d1";
import { migrate } from "./data/migrate";
import { WebCryptoPasswords } from "./platform/passwords-webcrypto";
import { R2Storage, type R2BucketLike } from "./platform/storage-r2";
import { configureRuntime, type Db } from "./runtime";
import { configureViews, type TemplateEngine } from "./view";
import { serveUpload } from "./media-route";
import { VIEW_TEMPLATES } from "./views.generated";

/**
 * Entry Cloudflare Workers.
 *
 * Binding yang dibutuhkan (lihat wrangler.jsonc):
 *   DB      → D1 database
 *   UPLOADS → R2 bucket (media hasil upload)
 *   ASSETS  → aset statis `public/` (ditangani Wrangler, tidak lewat worker)
 */
/** Subset `ExecutionContext` Cloudflare — tanpa dependency workers-types. */
export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface Env {
  DB: D1Database;
  UPLOADS: R2BucketLike;
  CSRF_ORIGIN?: string;
  PBKDF2_ITERATIONS?: string;
  /** "1" = jalankan migrasi idempoten saat isolate pertama hidup (dev). */
  MIGRATE_ON_BOOT?: string;
}

let appPromise: Promise<ReturnType<typeof createApp>> | null = null;

async function boot(env: Env) {
  const driver = new D1Driver(env.DB);
  if (env.MIGRATE_ON_BOOT === "1") await migrate(driver);

  configureRuntime({
    storage: new R2Storage(env.UPLOADS),
    passwords: new WebCryptoPasswords(
      env.PBKDF2_ITERATIONS ? Number(env.PBKDF2_ITERATIONS) : undefined
    ),
  });

  // Template sudah dikompilasi saat build (`bun run views:build`): Workers
  // melarang eval/new Function dan tidak punya filesystem, jadi Eta core hanya
  // mendaftarkan fungsi hasil kompilasi.
  const eta = new Eta({ autoEscape: true, cache: true });
  for (const [name, template] of Object.entries(VIEW_TEMPLATES)) {
    eta.loadTemplate(name, template as never);
  }
  configureViews(eta as unknown as TemplateEngine);

  const db: Db = { driver, kind: "d1" };

  return createApp(db, {
    csrfOrigin: env.CSRF_ORIGIN || "http://localhost:8787",
    assets: (hono) => {
      // Media upload tidak ikut `assets` (folder public), jadi dilayani dari R2.
      hono.get("/uploads/*", serveUpload);
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    appPromise ??= boot(env);
    const app = await appPromise;
    return app.fetch(request, env as never, ctx as never);
  },
};
