import { Hono } from "hono";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { csrf } from "hono/csrf";
import type { Db } from "./runtime";
import type { AppEnv } from "./view";
import { web } from "./routes/web";

export interface AppOptions {
  /**
   * Origin publik yang diizinkan untuk form POST (CSRF). Boleh lebih dari satu
   * dipisah koma — dipakai saat transisi domain (mis. workers.dev sementara
   * sembari custom domain disiapkan).
   */
  csrfOrigin: string;
  /**
   * Middleware penyajian aset statis/media — beda per runtime:
   * disk (`hono/bun` serveStatic) di server, R2 + assets binding di Workers.
   */
  assets?: (app: Hono<AppEnv>) => void;
}

/** Build the full Hono app from a DB instance — used by both runtimes & tests. */
export function createApp(db: Db, options: AppOptions) {
  const app = new Hono<AppEnv>();

  // --- middleware ---
  app.use("*", logger());
  // Plain secureHeaders(): it sets no CSP of its own, which is what we want —
  // `serveUpload()` sets a strict one for user-uploaded media, and pages would
  // need `unpkg.com` + `cdn.jsdelivr.net` (boxicons, three.js) to be worth a
  // policy. Keep CSP out of the defaults so it never gets clobbered here.
  app.use("*", secureHeaders());
  const allowedOrigins = options.csrfOrigin
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.use("*", csrf({ origin: allowedOrigins }));

  // --- health check ---
  app.get("/health", (c) => c.json({ ok: true, driver: db.kind }));

  // --- web routes (server-rendered, form POST) ---
  app.route("/", web(db));

  // --- static assets / media ---
  options.assets?.(app);

  return app;
}
