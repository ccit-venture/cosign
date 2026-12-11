import { env } from "bun";
import path from "path";
import { serveStatic } from "hono/bun";
import { serveUpload } from "./media-route";
import { Eta } from "eta";
import { createApp } from "./app";
import { BunSqliteDriver } from "./data/bun-sqlite";
import { migrate } from "./data/migrate";
import { DiskStorage } from "./platform/storage-disk";
import { BunPasswords } from "./platform/passwords-bun";
import { configureRuntime, type Db } from "./runtime";
import { configureViews } from "./view";

/**
 * Entry server (Bun) — dipakai lokal, Docker, dan systemd.
 * Jalur Cloudflare Workers ada di `src/worker.ts`.
 */
if ((env.DB_DRIVER || "sqlite") !== "sqlite") {
  throw new Error(
    `DB_DRIVER="${env.DB_DRIVER}" tidak didukung. Pakai "sqlite" (server) atau deploy ke Cloudflare Workers (D1) — lihat docs/DEPLOY.md.`
  );
}

const driver = BunSqliteDriver.open(env.DB_FILE || "data/app.db");
await migrate(driver);

const uploadDir = env.UPLOAD_DIR || "uploads";

configureRuntime({
  storage: new DiskStorage(uploadDir),
  passwords: new BunPasswords(),
});

configureViews(
  new Eta({
    views: path.join(import.meta.dir, "..", "views"),
    defaultExtension: ".eta.html",
    // Cache compiled templates in production only; dev keeps hot-reload behaviour.
    cache: env.NODE_ENV === "production",
    autoEscape: true,
  })
);

const db: Db = { driver, kind: "sqlite" };

const app = createApp(db, {
  csrfOrigin: env.CSRF_ORIGIN || "http://localhost:3000",
  assets: (hono) => {
    // Media upload disajikan lewat storage (sama seperti jalur Worker).
    hono.get("/uploads/*", serveUpload);
    hono.use("*", serveStatic({ root: "./public" }));
  },
});

export default {
  port: Number(env.PORT || 3000),
  fetch: app.fetch,
};
