import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { createWorkerTestApp, formHeaders, formPostHeaders, registerUser } from "./helpers";

const PNG_BODY = "fakepng";
const PNG = new File([PNG_BODY], "part.png", { type: "image/png" });

async function uploadPart(
  app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
  cookie: string,
  karyaId: string,
  kategori: string
) {
  const form = new FormData();
  form.append("kategori", kategori);
  form.append("media", PNG);
  return app.request(`/studio/karya/${karyaId}/parts`, {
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

  test("karya + part tersimpan di R2 dan disajikan lewat /uploads/*", async () => {
    const { app, bucket } = await createWorkerTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        judul: "Cloud Work",
        deskripsi: "Dibuat di jalur Worker",
        kategori: "design",
      }).toString(),
    });
    expect(create.status).toBe(302);
    const karyaId = create.headers.get("location")!.split("/").pop()!;

    for (const kategori of ["head", "body", "background"]) {
      const res = await uploadPart(app, cookie, karyaId, kategori);
      expect(res.status).toBe(302);
    }

    // Media masuk ke R2, bukan ke disk.
    const keys = bucket.keys();
    expect(keys.length).toBe(3);
    expect(keys.every((key) => key.startsWith("uploads/") && key.endsWith(".png"))).toBe(true);

    const home = await (await app.request("/")).text();
    expect(home).toContain("Cloud Work");
    expect(home).toContain("by admin");

    // File R2 bisa diambil lewat route worker.
    const media = await app.request(`/${keys[0]}`);
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("image/png");
    expect(await media.text()).toBe(PNG_BODY);
  });

  test("like + takedown admin tetap jalan di D1", async () => {
    const { app, driver } = await createWorkerTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        judul: "Moderated Work",
        deskripsi: "Akan di-takedown",
        kategori: "design",
      }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;

    const like = await app.request(`/karya/${karyaId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(like.status).toBe(302);
    const detail = await (await app.request(`/karya/${karyaId}`, { headers: { cookie } })).text();
    expect(detail).toContain('<span id="like-count">1</span>');

    // Jadikan admin (di server lewat CLI; di test langsung ke model).
    const users = new UserModel(driver);
    const adminId = (await users.idByUsername("admin"))!;
    await users.setRole(adminId, "admin");

    const takedown = await app.request(`/admin/works/${karyaId}/takedown`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ reason: "Inappropriate imagery" }).toString(),
    });
    expect(takedown.status).toBe(302);

    // Publik (tanpa cookie) tidak melihat karyanya lagi.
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
      "/studio/karya/slots",
      "/admin/dashboard",
    ]) {
      expect(names).toContain(expected);
    }
  });
});
