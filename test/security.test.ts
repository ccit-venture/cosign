import { describe, expect, test } from "bun:test";
import { serveStatic } from "hono/bun";
import { CSRF_ORIGIN, createTestApp, registerUser, formPostHeaders } from "./helpers";

describe("Rate limit — login/register", () => {
  test("11th login attempt from same IP → 429", async () => {
    const app = await createTestApp();
    const attempt = () =>
      app.request("/studio/login", {
        method: "POST",
        headers: formPostHeaders,
        body: new URLSearchParams({ username: "nobody", password: "wrong" }).toString(),
      });

    for (let i = 0; i < 10; i++) {
      const res = await attempt();
      expect(res.status).toBe(200); // invalid creds re-render form
    }
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
  });

  test("register is also rate limited", async () => {
    const app = await createTestApp();
    const attempt = (username: string) =>
      app.request("/studio/register", {
        method: "POST",
        headers: formPostHeaders,
        body: new URLSearchParams({ username, password: "rahasia123" }).toString(),
      });

    for (let i = 0; i < 10; i++) {
      const res = await attempt(`user${i}`);
      expect(res.status).toBe(302);
    }
    expect((await attempt("userX")).status).toBe(429);
  });
});

describe("injectLocals — static assets skip DB", () => {
  // /style.css is a build artifact (gitignored, produced by `bun run build:css`),
  // so a clean CI checkout does not have it. Use a committed asset instead.
  test("serves a static asset even when DB would throw", async () => {
    const { createApp } = await import("../src/app");
    // Driver yang meledak kalau tersentuh — static asset tidak boleh query DB.
    const explode = () => {
      throw new Error("DB should not be touched for static assets");
    };
    const throwingDb = {
      driver: {
        kind: "sqlite" as const,
        all: explode,
        get: explode,
        run: explode,
        exec: explode,
        withTransaction: explode,
      } as never,
      kind: "sqlite" as const,
    };
    const app = createApp(throwingDb, {
      csrfOrigin: CSRF_ORIGIN,
      assets: (hono) => {
        hono.use("*", serveStatic({ root: "./public" }));
      },
    });

    const res = await app.request("/customizer.js", {
      headers: { cookie: "sid=whatever" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
  });
});
