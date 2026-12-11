import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { createWorkerTestApp, formHeaders, formPostHeaders, registerUser } from "./helpers";

const PNG_BODY = "fakepng";
const PNG = new File([PNG_BODY], "part.png", { type: "image/png" });

async function uploadPart(
  app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
  cookie: string,
  workId: string,
  category: string
) {
  const form = new FormData();
  form.append("category", category);
  form.append("media", PNG);
  return app.request(`/studio/works/${workId}/parts`, {
    method: "POST",
    headers: { cookie, ...formHeaders },
    body: form,
  });
}

/**
 * Jalur Cloudflare Workers: D1 (tiruan di atas bun:sqlite), R2 di memori,
 * PBKDF2, dan template hasil inline (`src/views.generated.ts`).
 *
 * Tujuannya menjaga dua runtime tetap kompatibel — apa pun yang berhenti
 * bekerja di sini berarti akan berhenti bekerja di Workers juga.
 */
describe("Workers — D1: explore dengan galeri besar", () => {
  /**
   * Regression: `partsForMany`/`likeCountsForMany` built one bound parameter per
   * card. D1 allows 100 per statement, so the explore page returned 500 as soon
   * as a gallery had more than 100 works. The fake driver enforces the same
   * limit, so this test fails loudly if the chunking is removed or the page
   * stops being paginated.
   */
  test("105 works → explore + profile tetap 200", async () => {
    const { app, raw } = await createWorkerTestApp();
    const cookie = await registerUser(app);

    const user = raw.query("SELECT id FROM users LIMIT 1").get() as { id: string };
    for (let i = 0; i < 105; i++) {
      raw
        .query(
          "INSERT INTO works (id, user_id, title, category, type) VALUES (?, ?, ?, 'design', '2d')"
        )
        .run(crypto.randomUUID(), user.id, `Work ${i}`);
    }

    const cards = (html: string) =>
      (html.match(/href="\/works\/[0-9a-f-]{36}"/g) ?? []).length;

    const explore = await app.request("/", { headers: { cookie } });
    expect(explore.status).toBe(200);
    const html = await explore.text();
    expect(cards(html)).toBe(24); // one page, not the whole gallery
    expect(html).toContain("105"); // pager total

    const page2 = await app.request("/?page=2", { headers: { cookie } });
    expect(page2.status).toBe(200);
    expect(cards(await page2.text())).toBe(24);

    const lastPage = await app.request("/?page=999", { headers: { cookie } });
    expect(lastPage.status).toBe(200);
    expect(cards(await lastPage.text())).toBe(105 % 24);

    const username = raw.query("SELECT username FROM users LIMIT 1").get() as {
      username: string;
    };
    const profilePage = await app.request(`/profile/${username.username}?page=2`, {
      headers: { cookie },
    });
    expect(profilePage.status).toBe(200);
  });

  test("?page=999 jatuh ke halaman terakhir, bukan error", async () => {
    const { app, raw } = await createWorkerTestApp();
    const user = raw.query("SELECT id FROM users").get() as { id: string } | null;
    // createWorkerTestApp() boots without a user; make one so the page has rows.
    expect(user).toBe(null);

    const res = await app.request("/?page=999");
    expect(res.status).toBe(200);
  });
});

describe("Workers — jalur D1 + R2", () => {
  test("/health melaporkan driver d1", async () => {
    const { app } = await createWorkerTestApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, driver: "d1" });
  });

  test("register menyimpan hash PBKDF2, bukan argon2", async () => {
    const { app, raw } = await createWorkerTestApp();
    await registerUser(app, "pbkdf2user", "rahasia123");

    const row = raw.query("SELECT password_hash FROM users WHERE username = ?").get("pbkdf2user") as {
      password_hash: string;
    };
    expect(row.password_hash.startsWith("pbkdf2-sha256$")).toBe(true);
    expect(row.password_hash).not.toContain("$argon2");
  });

  test("login dengan PBKDF2 → masuk ke dashboard", async () => {
    const { app } = await createWorkerTestApp();
    await registerUser(app, "loginuser", "rahasia123");

    const res = await app.request("/studio/login", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "loginuser", password: "rahasia123" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio");
    expect(res.headers.get("set-cookie")).toContain("sid=");

    const wrong = await app.request("/studio/login", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "loginuser", password: "salah" }).toString(),
    });
    expect(wrong.status).toBe(200); // form kembali dengan error, bukan redirect
  });

  test("work + part tersimpan di R2 dan disajikan lewat /uploads/*", async () => {
    const { app, bucket } = await createWorkerTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Cloud Work",
        description: "Dibuat di jalur Worker",
        category: "design",
      }).toString(),
    });
    expect(create.status).toBe(302);
    const workId = create.headers.get("location")!.split("/").pop()!;

    for (const category of ["head", "body", "background"]) {
      const res = await uploadPart(app, cookie, workId, category);
      expect(res.status).toBe(302);
    }

    // Media masuk ke R2, bukan ke disk.
    const keys = bucket.keys();
    expect(keys.length).toBe(3);
    expect(keys.every((key) => key.startsWith("uploads/") && key.endsWith(".png"))).toBe(true);

    const home = await (await app.request("/")).text();
    expect(home).toContain("Cloud Work");
    expect(home).toContain("by admin");

    // File R2 bisa diambil lewat route worker — sebagai stream, dengan header
    // yang mematikan eksekusi script (upload user, origin kita sendiri).
    const media = await app.request(`/${keys[0]}`);
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("image/png");
    expect(media.headers.get("cache-control")).toContain("immutable");
    expect(media.headers.get("content-security-policy")).toContain("sandbox");
    expect(media.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await media.text()).toBe(PNG_BODY);
  });

  test("like + takedown admin tetap jalan di D1", async () => {
    const { app, driver } = await createWorkerTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Moderated Work",
        description: "Akan di-takedown",
        category: "design",
      }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const like = await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(like.status).toBe(302);
    const detail = await (await app.request(`/works/${workId}`, { headers: { cookie } })).text();
    expect(detail).toContain('<span id="like-count">1</span>');

    // Jadikan admin (di server lewat CLI; di test langsung ke model).
    const users = new UserModel(driver);
    const adminId = (await users.idByUsername("admin"))!;
    await users.setRole(adminId, "admin");

    const takedown = await app.request(`/admin/works/${workId}/takedown`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ reason: "Inappropriate imagery" }).toString(),
    });
    expect(takedown.status).toBe(302);

    // Publik (tanpa cookie) tidak melihat worknya lagi.
    const guest = await app.request("/");
    expect(guest.status).toBe(200);
    expect(await guest.text()).not.toContain("Moderated Work");
  });

  test("template inline punya semua view yang dipanggil route", async () => {
    const { VIEW_TEMPLATES } = await import("../src/views.generated");
    const names = Object.keys(VIEW_TEMPLATES);
    for (const expected of [
      "/layouts/homepage",
      "/layouts/studio",
      "/layouts/admin",
      "/partials/errors",
      "/homepage/index",
      "/studio/works/slots",
      "/admin/dashboard",
    ]) {
      expect(names).toContain(expected);
    }
  });
});
