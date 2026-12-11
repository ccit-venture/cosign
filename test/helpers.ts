import path from "path";
import { Eta } from "eta";
import { Eta as EtaCore } from "eta/core";
import { serveStatic } from "hono/bun";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { D1Driver } from "../src/data/d1";
import { migrate } from "../src/data/migrate";
import { createApp } from "../src/app";
import { DiskStorage } from "../src/platform/storage-disk";
import { BunPasswords } from "../src/platform/passwords-bun";
import { WebCryptoPasswords } from "../src/platform/passwords-webcrypto";
import { R2Storage } from "../src/platform/storage-r2";
import { configureRuntime, type Db } from "../src/runtime";
import { configureViews } from "../src/view";
import { VIEW_TEMPLATES } from "../src/views.generated";
import { sqliteD1 } from "./support/d1-sqlite";
import { MemoryR2 } from "./support/r2-memory";

export const CSRF_ORIGIN = "http://localhost:3000";

const VIEWS_DIR = path.join(import.meta.dir, "..", "views");

/** Engine Eta dari filesystem (jalur server). */
function configureFsViews(): void {
  configureViews(
    new Eta({
      views: VIEWS_DIR,
      defaultExtension: ".eta.html",
      autoEscape: true,
    })
  );
}

/** Engine Eta dari template yang sudah dikompilasi (jalur Worker). */
function configureInlineViews(): void {
  const eta = new EtaCore({ autoEscape: true });
  for (const [name, template] of Object.entries(VIEW_TEMPLATES)) {
    eta.loadTemplate(name, template as never);
  }
  configureViews(eta as unknown as Parameters<typeof configureViews>[0]);
}

/** In-memory SQLite driver — never touches data/app.db. */
export async function createTestDb(): Promise<BunSqliteDriver> {
  const driver = BunSqliteDriver.memory();
  await migrate(driver);
  return driver;
}

/** Full Hono app with in-memory DB (jalur server/Bun). */
export async function createTestApp() {
  const driver = await createTestDb();
  configureRuntime({ storage: new DiskStorage("uploads"), passwords: new BunPasswords() });
  configureFsViews();

  const db: Db = { driver, kind: "sqlite" };
  const app = createApp(db, {
    csrfOrigin: CSRF_ORIGIN,
    assets: (hono) => {
      hono.use(
        "/uploads/*",
        serveStatic({
          root: "./",
          rewriteRequestPath: (p) => p.replace(/^\/uploads/, "uploads"),
        })
      );
      hono.use("*", serveStatic({ root: "./public" }));
    },
  });
  return app;
}

/**
 * App dengan wiring jalur Cloudflare Workers: D1 (tiruan di atas bun:sqlite),
 * R2 di memori, PBKDF2, dan template hasil inline. Dipakai untuk membuktikan
 * jalur Worker tanpa Wrangler.
 */
export async function createWorkerTestApp(options: { migrateSchema?: boolean } = {}) {
  const { d1, raw } = sqliteD1();
  const driver = new D1Driver(d1);
  if (options.migrateSchema !== false) await migrate(driver);

  const bucket = new MemoryR2();
  configureRuntime({
    storage: new R2Storage(bucket),
    // Iterasi rendah supaya test cepat; perilakunya sama.
    passwords: new WebCryptoPasswords(1_000),
  });
  configureInlineViews();

  const db: Db = { driver, kind: "d1" };
  const app = createApp(db, {
    csrfOrigin: CSRF_ORIGIN,
    assets: (hono) => {
      hono.get("/uploads/*", async (c) => {
        const key = new URL(c.req.url).pathname.replace(/^\//, "");
        const file = await bucket.get(key);
        if (!file) return c.notFound();
        return c.body((await file.arrayBuffer()) as ArrayBuffer, 200, {
          "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
        });
      });
    },
  });

  return { app, raw, bucket, driver };
}

/** Join all cookies from a response ("sid=...; flash=..."). Skips empty (delete) cookies. */
export function cookieFrom(res: Response): string {
  const cookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
  return cookies
    .map((c) => c.split(";")[0])
    .filter((c) => {
      const value = c.slice(c.indexOf("=") + 1);
      return value.length > 0;
    })
    .join("; ");
}

/** Base headers for form POSTs (origin required for csrf). */
export const formHeaders = {
  origin: CSRF_ORIGIN,
};

/** Full form POST headers (urlencoded). */
export const formPostHeaders = {
  ...formHeaders,
  "content-type": "application/x-www-form-urlencoded",
};

/** Register a user + return session cookie. */
export async function registerUser(
  app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
  username = "admin",
  password = "rahasia123"
): Promise<string> {
  const res = await app.request("/studio/register", {
    method: "POST",
    headers: formPostHeaders,
    body: new URLSearchParams({ username, password }).toString(),
  });
  return cookieFrom(res);
}
