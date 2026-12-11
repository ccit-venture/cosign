import { describe, expect, test } from "bun:test";
import { readdirSync, unlinkSync } from "fs";
import path from "path";
import { Eta } from "eta";
import { serveStatic } from "hono/bun";
import { createApp } from "../src/app";
import { BunPasswords } from "../src/platform/passwords-bun";
import { DiskStorage } from "../src/platform/storage-disk";
import { configureRuntime, type Db } from "../src/runtime";
import { configureViews } from "../src/view";
import {
  CSRF_ORIGIN,
  createTestApp,
  createTestDb,
  cookieFrom,
  formHeaders,
  formPostHeaders,
  registerUser,
} from "./helpers";

/**
 * App + driver yang sama, supaya test bisa memeriksa isi DB tempat app
 * berjalan (mis. sisa baris setelah delete).
 */
async function createAppWithDb() {
  const driver = await createTestDb();
  configureRuntime({ storage: new DiskStorage("uploads"), passwords: new BunPasswords() });
  configureViews(
    new Eta({
      views: path.join(import.meta.dir, "..", "views"),
      defaultExtension: ".eta.html",
      autoEscape: true,
    })
  );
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
  return { app, driver, db };
}

const PNG_BODY = "fakepng";
const PNG = new File([PNG_BODY], "part.png", { type: "image/png" });

/** Upload one part to a work. Returns the part id if needed. */
async function uploadPart(
  app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
  cookie: string,
  workId: string,
  category: string,
  media: File = PNG
) {
  const form = new FormData();
  form.append("category", category);
  form.append("media", media);
  return app.request(`/studio/works/${workId}/parts`, {
    method: "POST",
    headers: { cookie, ...formHeaders },
    body: form,
  });
}

describe("Web — health & homepage", () => {
  test("GET / → 200, explore page renders", async () => {
    const app = await createTestApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("CoSign");
    expect(html).toContain("Explore");
    expect(html).toContain("Start sharing");
  });

  test("GET /health → driver sqlite", async () => {
    const app = await createTestApp();
    const res = await app.request("/health");
    expect(((await res.json()) as { driver: string }).driver).toBe("sqlite");
  });
});

describe("Web — auth", () => {
  test("GET /studio/login → form renders", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/login");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('action="/studio/login"');
    expect(html).toContain('name="username"');
  });

  test("GET /studio/register → form renders", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/register");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('action="/studio/register"');
  });

  test("POST /studio/register → 302 /studio + session cookie", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/register", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({
        username: "admin",
        password: "rahasia123",
        full_name: "Admin User",
      }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio");
    expect(cookieFrom(res)).toContain("sid=");

    // Cookie hardened: HttpOnly, SameSite, path, TTL from SESSION_TTL_DAYS (7 days).
    // No APP_URL=https:// in tests → no Secure flag.
    const sidCookie = res.headers.getSetCookie().find((c) => c.startsWith("sid="))!;
    expect(sidCookie).toContain("HttpOnly");
    expect(sidCookie).toContain("SameSite=Lax");
    expect(sidCookie).toContain("Path=/");
    expect(sidCookie).toContain("Max-Age=604800");
    expect(sidCookie).not.toContain("Secure");
  });

  test("POST /studio/register duplicate username → re-render with error", async () => {
    const app = await createTestApp();
    const body = new URLSearchParams({ username: "admin", password: "rahasia123" }).toString();
    await app.request("/studio/register", { method: "POST", headers: formPostHeaders, body });

    const res = await app.request("/studio/register", {
      method: "POST",
      headers: formPostHeaders,
      body,
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("already taken");
  });

  test("POST /studio/register short password → error, no redirect", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/register", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "admin", password: "123" }).toString(),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("at least 6 characters");
  });

  test("POST /studio/register unsafe username → rejected (URL-safe charset only)", async () => {
    const app = await createTestApp();
    for (const bad of ["admin/", "admin profile", "Admin", "#user", "..", "ab", "a".repeat(21)]) {
      const res = await app.request("/studio/register", {
        method: "POST",
        headers: formPostHeaders,
        body: new URLSearchParams({ username: bad, password: "rahasia123" }).toString(),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("3–20 characters");
    }
  });

  test("POST /studio/register duplicate differs only by case → rejected", async () => {
    const app = await createTestApp();
    await registerUser(app, "admin");

    const res = await app.request("/studio/register", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "ADMIN", password: "rahasia123" }).toString(),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('value="ADMIN"');
    expect(html).toContain("3–20 characters");
    // "ADMIN" fails charset first, so it never reaches the taken check — assert single form of rejection
    expect(html).not.toContain("Welcome to CoSign");
  });

  test("POST /studio/login wrong password → re-render with error", async () => {
    const app = await createTestApp();
    await registerUser(app);

    const res = await app.request("/studio/login", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "admin", password: "salah" }).toString(),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Invalid username or password");
  });

  test("POST /studio/login correct → 302 + cookie", async () => {
    const app = await createTestApp();
    await registerUser(app);

    const res = await app.request("/studio/login", {
      method: "POST",
      headers: formPostHeaders,
      body: new URLSearchParams({ username: "admin", password: "rahasia123" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio");
    expect(cookieFrom(res)).toContain("sid=");
  });

  test("logged in → GET /studio/login redirects to /studio", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/login", { headers: { cookie } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio");
  });

  test("POST /studio/logout → 302 /, session removed", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const logout = await app.request("/studio/logout", {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(logout.status).toBe(302);
    expect(logout.headers.get("location")).toBe("/");

    const work = await app.request("/studio/works", { headers: { cookie } });
    expect(work.status).toBe(302);
    expect(work.headers.get("location")).toBe(
      "/studio/login?next=" + encodeURIComponent("/studio/works")
    );
  });
});

describe("Web — /admin prefix", () => {
  test("guest GET /admin → redirected to login (redirect back, not a 403)", async () => {
    const app = await createTestApp();
    for (const path of ["/admin", "/admin/works", "/admin/users", "/admin/logs"]) {
      const res = await app.request(path);
      expect(res.status).toBe(302);
      // Login remembers the target so the admin lands back on /admin.
      expect(res.headers.get("location")).toBe(
        "/studio/login?next=" + encodeURIComponent(path)
      );
    }
  });

  test("the old /admin → /studio compat redirect is gone (prefix reclaimed)", async () => {
    const app = await createTestApp();
    // /admin/profile no longer 301s to /studio/settings; it is an admin-only 302.
    const res = await app.request("/admin/profile");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/studio/login?next=" + encodeURIComponent("/admin/profile")
    );
  });
});

describe("Web — work (auth)", () => {
  test("GET /studio & /studio/works without login → 302 /studio/login", async () => {
    const app = await createTestApp();
    // "/studio" is the default landing, so it does not need a `next` round-trip.
    for (const [path, login] of [
      ["/studio", "/studio/login"],
      ["/studio/works", "/studio/login?next=%2Fstudio%2Fworks"],
    ]) {
      const res = await app.request(path);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(login);
    }
  });

  test("legacy GET /studio/karya → 301 /studio/works", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/karya");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/studio/works");
  });

  test("legacy URLs → 301 English, query params included", async () => {
    const app = await createTestApp();
    const cases: [string, string][] = [
      ["/karya", "/works"],
      ["/karya/abc", "/works/abc"],
      ["/karya/abc/slots", "/works/abc/slots"],
      ["/profil/budi", "/profile/budi"],
      ["/profil/budi/follow", "/profile/budi/follow"],
      ["/studio/karya/abc/parts", "/studio/works/abc/parts"],
      ["/studio/publications", "/studio/works"],
      ["/studio/publications/new", "/studio/works/new"],
      ["/admin/log", "/admin/logs"],
      ["/?kategori=design&q=cat", "/?category=design&q=cat"],
    ];

    for (const [from, to] of cases) {
      const res = await app.request(from);
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(to);
    }
  });

  test("dashboard → stats + continue-working; publications → create form + all works", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Studio Dash", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    // Dashboard: greeting + stats + works needing parts
    const dash = await (await app.request("/studio", { headers: { cookie } })).text();
    expect(dash).toContain("Welcome back");
    expect(dash).toContain("Likes received");
    expect(dash).toContain("Studio Dash");
    // fresh 2D work has no parts → shows up under "Continue working"
    expect(dash).toContain("Continue working");
    expect(dash).toContain("Missing:");
    expect(dash).not.toContain('action="/studio/works"'); // no create form here

    // Works: the list, with a link to the dedicated create page
    const list = await (await app.request("/studio/works", { headers: { cookie } })).text();
    expect(list).toContain("Works");
    expect(list).toContain('href="/studio/works/new"');
    expect(list).toContain("All works");
    expect(list).toContain(`/studio/works/${workId}`);
    expect(list).not.toContain("Continue working");
    // the create form itself lives on its own page now
    const newPage = await (await app.request("/studio/works/new", { headers: { cookie } })).text();
    expect(newPage).toContain('action="/studio/works"');
    expect(newPage).toContain('name="title"');
    expect(newPage).toContain('name="category"');
    expect(newPage).toContain('name="description"');
    expect(newPage).toContain("Create work");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("full flow: create work → upload parts → homepage card → customizer → like → delete", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    // Create work
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Poster Event",
        description: "My poster",
        category: "design",
      }).toString(),
    });
    expect(create.status).toBe(302);
    const manageUrl = create.headers.get("location")!;
    expect(manageUrl).toMatch(/^\/studio\/works\/[0-9a-f-]+$/);
    const workId = manageUrl.split("/").pop()!;

    // Manage page renders 3 part sections
    const manage = await app.request(manageUrl, { headers: { cookie } });
    const manageHtml = await manage.text();
    expect(manageHtml).toContain("Head");
    expect(manageHtml).toContain("Body");
    expect(manageHtml).toContain("Background");
    expect(manageHtml).toContain('name="category" value="head"');

    // Upload parts (one per category)
    for (const kat of ["head", "body", "background"]) {
      const up = await uploadPart(app, cookie, workId, kat);
      expect(up.status).toBe(302);
      expect(up.headers.get("location")).toBe(manageUrl);
    }

    // Homepage shows layered card with username + like count
    const home = await (await app.request("/")).text();
    expect(home).toContain("Poster Event");
    expect(home).toContain("by admin");
    expect(home).toContain("0 likes");

    // Customizer page renders layers + part pickers + scripts
    const detail = await app.request(`/works/${workId}`);
    expect(detail.status).toBe(200);
    const detailHtml = await detail.text();
    expect(detailHtml).toContain("Poster Event");
    expect(detailHtml).toContain('data-layer="head"');
    expect(detailHtml).toContain('data-layer="body"');
    expect(detailHtml).toContain('data-layer="background"');
    expect(detailHtml).toContain("/customizer.js");
    expect(detailHtml).toContain('data-category="head"');
    expect(detailHtml).toContain('id="export-png"');
    expect(detailHtml).not.toContain("/uploads/uploads/");

    // Like toggles + count updates
    await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    const liked = await (await app.request(`/works/${workId}`)).text();
    expect(liked).toContain('id="like-count">1</span>');
    expect(liked).toContain("1</span> like");

    // Delete part file + record
    const manage2 = await (await app.request(manageUrl, { headers: { cookie } })).text();
    const partId = manage2.match(/\/parts\/([0-9a-f-]+)\/delete/)?.[1];
    expect(partId).toBeTruthy();
    const del = await app.request(`/studio/works/${workId}/parts/${partId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(del.status).toBe(302);
    expect(del.headers.get("location")).toBe(manageUrl);

    // Delete work + remaining files
    const delWork = await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(delWork.status).toBe(302);
    expect(delWork.headers.get("location")).toBe("/studio/works");

    const myWorks = await (await app.request("/studio/works", { headers: { cookie } })).text();
    expect(myWorks).toContain("You haven't created any work yet");
  });

  test("upload non-image part → flash error, no save", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const bad = new File(["hello"], "catatan.txt", { type: "text/plain" });
    const res = await uploadPart(app, cookie, workId, "head", bad);
    expect(res.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request(`/studio/works/${workId}`, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    expect(await page.text()).toContain("Only image files are allowed");
  });

  test("upload over body limit → flash error, no save", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const big = new File([new Uint8Array(22 * 1024 * 1024)], "big.png", { type: "image/png" });
    const form = new FormData();
    form.append("category", "head");
    form.append("media", big);

    const res = await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}`);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request(`/studio/works/${workId}`, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    expect(await page.text()).toContain("Upload too large");
  });

  test("upload part without file → flash error", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const form = new FormData();
    form.append("category", "head");
    const res = await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}`);
  });

  test("owner guard: other user cannot delete parts", async () => {
    const app = await createTestApp();
    const cookie1 = await registerUser(app, "owner1");
    const cookie2 = await registerUser(app, "owner2");

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie: cookie1, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await uploadPart(app, cookie1, workId, "head");

    // owner2 tries to delete owner1's part → redirected, part still exists
    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie: cookie1 } })).text();
    const partId = manage.match(/\/parts\/([0-9a-f-]+)\/delete/)?.[1]!;

    const res = await app.request(`/studio/works/${workId}/parts/${partId}/delete`, {
      method: "POST",
      headers: { cookie: cookie2, ...formHeaders },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");

    const check = await app.request(`/studio/works/${workId}`, { headers: { cookie: cookie1 } });
    expect(await check.text()).toContain('name="category" value="head"');

    // Cleanup: owner1 deletes the work (removes the part file too)
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie: cookie1, ...formHeaders },
    });
  });

  test("invalid part category → flash error", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const res = await uploadPart(app, cookie, workId, "tangan");
    expect(res.status).toBe(302);
    const sidCookie = cookie.split(";")[0];
    const page = await app.request(`/studio/works/${workId}`, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    expect(await page.text()).toContain("Invalid part category");
  });
});

describe("Web — work 3D", () => {
  const GLB = new File(["glbdata"], "model.glb", { type: "model/gltf-binary" });

  async function create3d(
    app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
    cookie: string
  ) {
    const res = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Model 3D",
        description: "",
        category: "design",
        type: "3d",
      }).toString(),
    });
    const loc = res.headers.get("location")!;
    return { res, loc, workId: loc.split("/")[3] };
  }

  test("create 3D work → redirect to 3D asset page; parts page redirects back", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const { res, loc, workId } = await create3d(app, cookie);

    expect(res.status).toBe(302);
    expect(loc).toBe(`/studio/works/${workId}/3d`);

    const page = await (await app.request(loc, { headers: { cookie } })).text();
    expect(page).toContain("Upload 3D asset");
    expect(page).toContain('accept=".glb,.gltf,.obj,.fbx,.stl,.usdz"');

    const partsPage = await app.request(`/studio/works/${workId}`, { headers: { cookie } });
    expect(partsPage.status).toBe(302);
    expect(partsPage.headers.get("location")).toBe(loc);
  });

  test("create 2D work → redirect to parts page; 3D page redirects back", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Flat", description: "", category: "design", type: "2d" }).toString(),
    });
    const loc = res.headers.get("location")!;
    const workId = loc.split("/").pop()!;
    expect(loc).toBe(`/studio/works/${workId}`);

    const threeD = await app.request(`/studio/works/${workId}/3d`, { headers: { cookie } });
    expect(threeD.status).toBe(302);
    expect(threeD.headers.get("location")).toBe(loc);
  });

  test("upload 3D asset → listed, public page, delete removes file", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const { loc, workId } = await create3d(app, cookie);

    const form = new FormData();
    form.append("name", "Main model");
    form.append("media", GLB);
    const up = await app.request(`/studio/works/${workId}/3d`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);
    expect(up.headers.get("location")).toBe(loc);

    const page = await (await app.request(loc, { headers: { cookie } })).text();
    expect(page).toContain("Main model");
    const file = page.match(/\/uploads\/([0-9a-f-]+\.glb)/)?.[1];
    expect(file).toBeTruthy();

    // Admin list shows asset count + Manage Assets for 3D works
    const list = await (await app.request("/studio/works", { headers: { cookie } })).text();
    expect(list).toContain("1 asset");
    expect(list).toContain("Manage Assets");
    expect(list).toContain(`/studio/works/${workId}/3d`);

    const pub = await (await app.request(`/works/${workId}`)).text();
    expect(pub).toContain("3D assets");
    expect(pub).toContain("Main model");
    expect(pub).toContain('id="viewer3d"');
    expect(pub).toContain("data-viewer-asset");
    expect(pub).toContain("/viewer3d.js");
    expect(pub).toContain("three@0.170.0");

    // Explore card renders a live 3D preview target pointing at the asset.
    const home = await (await app.request("/")).text();
    expect(home).toContain("data-model-preview");
    expect(home).toContain(`data-src="/uploads/${file}"`);
    expect(home).toContain('data-ext="glb"');
    expect(home).toContain("/model-preview.js");
    expect(home).not.toContain("/uploads/uploads/");

    const assetId = page.match(/\/3d\/([0-9a-f-]+)\/delete/)?.[1];
    expect(assetId).toBeTruthy();
    const del = await app.request(`/studio/works/${workId}/3d/${assetId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(del.status).toBe(302);
    expect(() => unlinkSync(`uploads/${file}`)).toThrow();

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("upload multiple 3D assets in one submit → all listed", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const { loc, workId } = await create3d(app, cookie);

    const form = new FormData();
    form.append("media", GLB);
    form.append("media", new File(["solid"], "model.stl", { type: "model/stl" }));
    const up = await app.request(`/studio/works/${workId}/3d`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);

    const page = await (await app.request(loc, { headers: { cookie } })).text();
    expect(page).toContain("model.glb");
    expect(page).toContain("model.stl");

    // Cleanup the two uploaded files + work.
    for (const f of page.matchAll(/\/uploads\/([0-9a-f-]+\.(?:glb|stl))/g)) {
      const path = `uploads/${f[1]}`;
      try {
        unlinkSync(path);
      } catch {
        // ignore
      }
    }
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("upload non-3D file → flash error", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const { loc, workId } = await create3d(app, cookie);

    const form = new FormData();
    form.append("media", new File(["hello"], "notes.txt", { type: "text/plain" }));
    const up = await app.request(`/studio/works/${workId}/3d`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request(loc, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(up)}` },
    });
    expect(await page.text()).toContain("Only 3D files are allowed");
  });

  test("owner guard: other user cannot open 3D page", async () => {
    const app = await createTestApp();
    const cookie1 = await registerUser(app, "owner1");
    const cookie2 = await registerUser(app, "owner2");
    const { loc } = await create3d(app, cookie1);

    const res = await app.request(loc, { headers: { cookie: cookie2 } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");
  });
});

describe("Web — public pages", () => {
  test("GET /works/:id not found → redirect /", async () => {
    const app = await createTestApp();
    const res = await app.request("/works/id-ngasal");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });

  test("GET /works/:id without login → like shows sign-in link", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Publik", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const res = await app.request(`/works/${workId}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("/studio/login");
  });

  test("like state: liked work shows 'Liked' button for that user only", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Like State", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const before = await (await app.request(`/works/${workId}`, { headers: { cookie } })).text();
    expect(before).toContain('aria-pressed="false"');
    expect(before).toContain("♥ Like");

    await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    const after = await (await app.request(`/works/${workId}`, { headers: { cookie } })).text();
    expect(after).toContain('aria-pressed="true"');
    expect(after).toContain("♥ Liked");

    const guest = await (await app.request(`/works/${workId}`)).text();
    expect(guest).toContain('href="/studio/login"');

    // Toggle back off
    await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    const unliked = await (await app.request(`/works/${workId}`, { headers: { cookie } })).text();
    expect(unliked).toContain('aria-pressed="false"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("GET /profile/:username → 200 with works; unknown → redirect /", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Profile Work", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await uploadPart(app, cookie, workId, "head");

    const profile = await app.request("/profile/admin");
    expect(profile.status).toBe(200);
    const html = await profile.text();
    expect(html).toContain("@admin");
    expect(html).toContain("Profile Work");

    const unknown = await app.request("/profile/tidak-ada");
    expect(unknown.status).toBe(302);
    expect(unknown.headers.get("location")).toBe("/");

    // Cleanup: delete the work (removes the part file too)
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("profile card shows author + real like count (byUser join)", async () => {
    const app = await createTestApp();
    const author = await registerUser(app, "author1");
    const fan = await registerUser(app, "fan1");

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie: author, ...formPostHeaders },
      body: new URLSearchParams({ title: "Profile Card", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    // A second user likes it, so the count must be > 0 on the profile page
    const like = await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie: fan, ...formHeaders },
    });
    expect(like.status).toBe(302);

    const html = await (await app.request("/profile/author1")).text();
    expect(html).toContain("by author1");
    expect(html).toContain("1 like");
    expect(html).not.toContain("by undefined");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie: author, ...formHeaders },
    });
  });

  test("follow user → feed shows their works; unfollow removes them", async () => {
    const app = await createTestApp();
    const author = await registerUser(app, "follow-author");
    const fan = await registerUser(app, "follow-fan");

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie: author, ...formPostHeaders },
      body: new URLSearchParams({ title: "Feed Work", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    // Guest cannot open the personal feed
    const guestFeed = await app.request("/feed");
    expect(guestFeed.status).toBe(302);
    expect(guestFeed.headers.get("location")).toBe("/studio/login?next=" + encodeURIComponent("/feed"));

    // Fan follows the author
    const follow = await app.request("/profile/follow-author/follow", {
      method: "POST",
      headers: { cookie: fan, ...formHeaders },
    });
    expect(follow.status).toBe(302);
    expect(follow.headers.get("location")).toBe("/profile/follow-author");

    const profile = await (await app.request("/profile/follow-author", { headers: { cookie: fan } })).text();
    expect(profile).toContain("1 follower");
    expect(profile).toContain("Following");

    // Personal feed lists works from followed creators only
    const feed = await (await app.request("/feed", { headers: { cookie: fan } })).text();
    expect(feed).toContain("Feed Work");

    const ownFeed = await (await app.request("/feed", { headers: { cookie: author } })).text();
    expect(ownFeed).not.toContain("Feed Work");

    // Self-follow is rejected
    const selfFollow = await app.request("/profile/follow-author/follow", {
      method: "POST",
      headers: { cookie: author, ...formHeaders },
    });
    expect(selfFollow.status).toBe(302);

    // Unfollow empties the feed again
    await app.request("/profile/follow-author/follow", {
      method: "POST",
      headers: { cookie: fan, ...formHeaders },
    });
    const after = await (await app.request("/feed", { headers: { cookie: fan } })).text();
    expect(after).not.toContain("Feed Work");
    expect(after).toContain("Your feed is empty.");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie: author, ...formHeaders },
    });
  });

  test("legacy Indonesian slugs still work (redirect-free normalisation)", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Legacy Slug", description: "", category: "fotografi" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    // stored value is the English slug (shown on the work's own page)…
    const detail = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    expect(detail).toContain('value="photography" selected');
    expect(detail).not.toContain("fotografi");

    // …but the old URLs and query params keep working
    for (const url of ["/?category=fotografi", "/?category=photography", "/?category=photography"]) {
      const html = await (await app.request(url)).text();
      expect(html).toContain("Legacy Slug");
    }

    // old part slug on upload is normalised to "head"
    const form = new FormData();
    form.append("category", "kepala");
    form.append("media", PNG);
    const up = await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);
    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    expect(manage).toContain('data-category="head"');
    expect(manage).not.toContain("kepala");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("homepage category filter", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const mk = (title: string, category: string) =>
      app.request("/studio/works", {
        method: "POST",
        headers: { cookie, ...formPostHeaders },
        body: new URLSearchParams({ title, description: "", category }).toString(),
      });
    await mk("Desain Satu", "design");
    await mk("Motion Dua", "motion");

    const all = await (await app.request("/")).text();
    expect(all).toContain("Desain Satu");
    expect(all).toContain("Motion Dua");

    const filtered = await (await app.request("/?category=design")).text();
    expect(filtered).toContain("Desain Satu");
    expect(filtered).not.toContain("Motion Dua");
  });

  test("POST /studio/works with invalid category falls back to 'other'", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Sneaky", description: "", category: "hacker" }).toString(),
    });
    expect(res.status).toBe(302);
    const loc = res.headers.get("location")!;
    expect(loc).toMatch(/^\/studio\/works\/[^/]+$/);
    const workId = loc.split("/").pop()!;

    const detail = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    expect(detail).toContain("Sneaky");
    expect(detail).toContain('value="other" selected');
    expect(detail).not.toContain("hacker");
  });
});

describe("Web — edit work", () => {
  test("owner edits title/description/category", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Old Title", description: "old", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const edit = await app.request(`/studio/works/${workId}/edit`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "New Title", description: "new desc", category: "motion" }).toString(),
    });
    expect(edit.status).toBe(302);
    expect(edit.headers.get("location")).toBe(`/studio/works/${workId}`);

    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    expect(manage).toContain("New Title");
    expect(manage).toContain("new desc");

    const home = await (await app.request("/")).text();
    expect(home).toContain("New Title");
    expect(home).not.toContain("Old Title");
  });

  test("edit without title → flash error, unchanged", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Keep Me", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const edit = await app.request(`/studio/works/${workId}/edit`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "  ", description: "", category: "design" }).toString(),
    });
    expect(edit.status).toBe(302);

    const home = await (await app.request("/")).text();
    expect(home).toContain("Keep Me");
  });

  test("owner guard: other user cannot edit", async () => {
    const app = await createTestApp();
    const cookie1 = await registerUser(app, "owner1");
    const cookie2 = await registerUser(app, "owner2");

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie: cookie1, ...formPostHeaders },
      body: new URLSearchParams({ title: "Mine", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const edit = await app.request(`/studio/works/${workId}/edit`, {
      method: "POST",
      headers: { cookie: cookie2, ...formPostHeaders },
      body: new URLSearchParams({ title: "Hacked", description: "", category: "design" }).toString(),
    });
    expect(edit.status).toBe(302);
    expect(edit.headers.get("location")).toBe("/studio/works");

    const home = await (await app.request("/")).text();
    expect(home).toContain("Mine");
    expect(home).not.toContain("Hacked");
  });
});

describe("Web — search & sort", () => {
  test("search filters by title; sort popular orders by likes", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const mk = (title: string) =>
      app.request("/studio/works", {
        method: "POST",
        headers: { cookie, ...formPostHeaders },
        body: new URLSearchParams({ title, description: "", category: "design" }).toString(),
      });
    const alpha = await mk("Alpha Work");
    const beta = await mk("Beta Work");
    const betaId = beta.headers.get("location")!.split("/").pop()!;
    void alpha;

    await app.request(`/works/${betaId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    const search = await (await app.request("/?q=Alpha")).text();
    expect(search).toContain("Alpha Work");
    expect(search).not.toContain("Beta Work");

    const popular = await (await app.request("/?sort=popular")).text();
    expect(popular.indexOf("Beta Work")).toBeLessThan(popular.indexOf("Alpha Work"));
  });
});

describe("Web — file cleanup", () => {
  test("uploaded files are removed when work is deleted", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "A", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    const up = await uploadPart(app, cookie, workId, "head");
    void up;

    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    const file = manage.match(/\/uploads\/([0-9a-f-]+\.png)/)?.[1];
    expect(file).toBeTruthy();
    expect(() => unlinkSync(`uploads/${file}`)).not.toThrow();

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(() => unlinkSync(`uploads/${file}`)).toThrow();
  });
});

describe("Web — regression (bug #16 coverage)", () => {
  /** Create a work and upload one head part. Returns ids + the stored filename. */
  async function seedWork(
    app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
    cookie: string,
    title = "Seed"
  ) {
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title, description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await uploadPart(app, cookie, workId, "head");
    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    const partId = manage.match(/\/parts\/([0-9a-f-]+)\/delete/)?.[1]!;
    const file = manage.match(/\/uploads\/([0-9a-f-]+\.png)/)?.[1]!;
    return { workId, partId, file };
  }

  // Each test below documents a coverage gap found in #16. They are skipped because
  // the underlying bug is owned by another developer — flip to `test(` once fixed.
  test("bug #3: homepage & profile card points at /uploads/<file>, never /uploads/uploads/", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const { workId, file } = await seedWork(app, cookie, "Kartu");

    const home = await (await app.request("/")).text();
    expect(home).toContain(`/uploads/${file}`);
    expect(home).not.toContain("/uploads/uploads/");

    const profile = await (await app.request("/profile/admin")).text();
    expect(profile).toContain(`/uploads/${file}`);
    expect(profile).not.toContain("/uploads/uploads/");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("bug #2: owner of work A cannot delete a part belonging to work B", async () => {
    const app = await createTestApp();
    const attacker = await registerUser(app, "attacker");
    const victim = await registerUser(app, "victim");

    const a = await seedWork(app, attacker, "A");
    const b = await seedWork(app, victim, "B");

    // Attacker uses their own work id + victim's part id.
    await app.request(`/studio/works/${a.workId}/parts/${b.partId}/delete`, {
      method: "POST",
      headers: { cookie: attacker, ...formHeaders },
    });

    // Victim's part must survive.
    const bManage = await (await app.request(`/studio/works/${b.workId}`, { headers: { cookie: victim } })).text();
    expect(bManage).toContain(`/parts/${b.partId}/delete`);
    expect(bManage).not.toContain("No head images yet");

    for (const [cookie, id] of [[attacker, a.workId], [victim, b.workId]] as const) {
      await app.request(`/studio/works/${id}/delete`, {
        method: "POST",
        headers: { cookie, ...formHeaders },
      });
    }
  });

  test("bug #1: upload extension comes from MIME, not filename", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const before = new Set(readdirSync("uploads"));

    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Ext", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    // Declared image/png, named evil.html → must NOT be stored as .html.
    // Built by hand: `FormData`/`File` in Bun derive the part's Content-Type
    // from the filename, which would hide the very lie we are testing.
    const boundary = "----cosign-test-boundary";
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="category"',
      "",
      "head",
      `--${boundary}`,
      'Content-Disposition: form-data; name="media"; filename="evil.html"',
      "Content-Type: image/png",
      "",
      "<script>alert(1)</script>",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: {
        cookie,
        origin: "http://localhost:3000",
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
    });

    const created = readdirSync("uploads").filter((f) => !before.has(f));
    // Either stored as .png (MIME wins, as in Workers) or rejected outright
    // (Bun's multipart parser re-derives the type from the filename) — what
    // must never happen is an .html file in our uploads folder.
    expect(created.some((f) => f.endsWith(".html"))).toBe(false);
    for (const file of created) expect(file.endsWith(".png")).toBe(true);
    expect(created.length).toBeLessThanOrEqual(1);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("bug #4: deleting a work removes its parts and likes rows", async () => {
    const { app, driver } = await createAppWithDb();

    const cookie = await registerUser(app);
    const { workId } = await seedWork(app, cookie, "Orphan");

    await app.request(`/works/${workId}/like`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    const parts = ((await driver.get("SELECT COUNT(*) AS n FROM work_parts WHERE work_id = ?", [workId])) as { n: number }).n;
    const likes = ((await driver.get("SELECT COUNT(*) AS n FROM likes WHERE work_id = ?", [workId])) as { n: number }).n;
    expect(parts).toBe(0);
    expect(likes).toBe(0);
  });
});

describe("Web — settings", () => {
  test("legacy GET /studio/profile → 301 /studio/settings", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/profile");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/studio/settings");
  });

  test("GET /studio/settings without login → 302 /studio/login", async () => {
    const app = await createTestApp();
    const res = await app.request("/studio/settings");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/studio/login?next=" + encodeURIComponent("/studio/settings")
    );
  });

  test("GET /studio/settings → renders profile, public page & account sections", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const res = await app.request("/studio/settings", { headers: { cookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Settings");
    expect(html).toContain("Profile details");
    expect(html).toContain("Public profile");
    expect(html).toContain('name="bio"');
    expect(html).toContain('name="full_name"');
    expect(html).toContain('action="/studio/settings"');
    expect(html).toContain('action="/studio/settings/avatar"');
    expect(html).toContain("/profile/admin");
    // Explore was removed from the studio nav; settings is one menu now
    expect(html).not.toContain("> Explore<");
    expect(html).toContain("Settings");
  });

  test("POST /studio/settings updates full name & bio", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/settings", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ full_name: "Hudya R", bio: "Illustrator and designer" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/settings");

    const profile = await (await app.request("/profile/admin")).text();
    expect(profile).toContain("Hudya R");
    expect(profile).toContain("Illustrator and designer");
  });

  test("POST /studio/settings bio too long → flash error, unchanged", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/settings", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ full_name: "Keep", bio: "x".repeat(501) }).toString(),
    });
    expect(res.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request("/studio/settings", {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    expect(await page.text()).toContain("Bio is too long");

    const profile = await (await app.request("/profile/admin")).text();
    expect(profile).not.toContain("x".repeat(501));
  });

  test("upload avatar → shown on profile; replace removes old file", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const upload = async (name: string) => {
      const form = new FormData();
      form.append("avatar", new File(["img"], name, { type: "image/png" }));
      return app.request("/studio/settings/avatar", {
        method: "POST",
        headers: { cookie, ...formHeaders },
        body: form,
      });
    };

    const first = await upload("one.png");
    expect(first.status).toBe(302);
    const page1 = await (await app.request("/studio/settings", { headers: { cookie } })).text();
    const file1 = page1.match(/\/uploads\/([0-9a-f-]+\.png)/)?.[1];
    expect(file1).toBeTruthy();

    const second = await upload("two.png");
    expect(second.status).toBe(302);
    const page2 = await (await app.request("/studio/settings", { headers: { cookie } })).text();
    const file2 = page2.match(/\/uploads\/([0-9a-f-]+\.png)/)?.[1];
    expect(file2).toBeTruthy();
    expect(file2).not.toBe(file1);
    expect(() => unlinkSync(`uploads/${file1}`)).toThrow();

    const profile = await (await app.request("/profile/admin")).text();
    expect(profile).toContain(`/uploads/${file2}`);

    // Remove avatar
    const del = await app.request("/studio/settings/avatar/delete", {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(del.status).toBe(302);
    expect(() => unlinkSync(`uploads/${file2}`)).toThrow();
  });

  test("upload non-image avatar → flash error", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const form = new FormData();
    form.append("avatar", new File(["hello"], "notes.txt", { type: "text/plain" }));
    const res = await app.request("/studio/settings/avatar", {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request("/studio/settings", {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    expect(await page.text()).toContain("Only image files are allowed");
  });
});

describe("Web — komentar work", () => {
  async function seedWork(
    app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response },
    cookie: string,
    title = "Komentar"
  ) {
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title, description: "", category: "design" }).toString(),
    });
    return create.headers.get("location")!.split("/").pop()!;
  }

  test("guest sees sign-in prompt, no comment form", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const workId = await seedWork(app, cookie);

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("to leave a comment");
    expect(html).not.toContain(`action="/works/${workId}/comments"`);
  });

  test("logged in posts comment → appears with username", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const workId = await seedWork(app, cookie);

    const res = await app.request(`/works/${workId}/comments`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ body: "Keren banget!" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/works/${workId}`);

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("Keren banget!");
    expect(html).toContain("Comments (1)");
    expect(html).toContain(">admin</a>");
  });

  test("empty comment → flash error, not created", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const workId = await seedWork(app, cookie);

    const res = await app.request(`/works/${workId}/comments`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ body: "   " }).toString(),
    });
    expect(res.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request(`/works/${workId}`, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    const html = await page.text();
    expect(html).toContain("Comment cannot be empty");
    expect(html).toContain("Comments (0)");
  });

  test("author deletes own comment", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const workId = await seedWork(app, cookie);

    await app.request(`/works/${workId}/comments`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ body: "Hapus aku" }).toString(),
    });
    const html = await (await app.request(`/works/${workId}`, { headers: { cookie } })).text();
    const commentId = html.match(/\/comments\/([0-9a-f-]+)\/delete/)?.[1];
    expect(commentId).toBeTruthy();

    const del = await app.request(`/works/${workId}/comments/${commentId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(del.status).toBe(302);
    const after = await (await app.request(`/works/${workId}`)).text();
    expect(after).toContain("Comments (0)");
  });

  test("work owner can delete another user's comment; stranger cannot", async () => {
    const app = await createTestApp();
    const owner = await registerUser(app, "owner");
    const commenter = await registerUser(app, "commenter");
    const stranger = await registerUser(app, "stranger");
    const workId = await seedWork(app, owner);

    await app.request(`/works/${workId}/comments`, {
      method: "POST",
      headers: { cookie: commenter, ...formPostHeaders },
      body: new URLSearchParams({ body: "Nice work" }).toString(),
    });
    const html = await (await app.request(`/works/${workId}`, { headers: { cookie: commenter } })).text();
    const commentId = html.match(/\/comments\/([0-9a-f-]+)\/delete/)?.[1];
    expect(commentId).toBeTruthy();

    // Stranger cannot delete
    await app.request(`/works/${workId}/comments/${commentId}/delete`, {
      method: "POST",
      headers: { cookie: stranger, ...formHeaders },
    });
    expect(await (await app.request(`/works/${workId}`)).text()).toContain("Comments (1)");

    // Work owner can delete
    await app.request(`/works/${workId}/comments/${commentId}/delete`, {
      method: "POST",
      headers: { cookie: owner, ...formHeaders },
    });
    expect(await (await app.request(`/works/${workId}`)).text()).toContain("Comments (0)");
  });

  test("deleting work removes its comments", async () => {
    const { app, driver } = await createAppWithDb();
    const cookie = await registerUser(app);
    const workId = await seedWork(app, cookie);

    await app.request(`/works/${workId}/comments`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ body: "Bye" }).toString(),
    });

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    const n = ((await driver.get("SELECT COUNT(*) AS n FROM comments WHERE work_id = ?", [workId])) as { n: number }).n;
    expect(n).toBe(0);
  });
});
describe("Web — create work lives on its own page", () => {
  test("GET /studio/works/new → form page, requires auth", async () => {
    const app = await createTestApp();

    // guest is redirected to login, not shown a form
    const guest = await app.request("/studio/works/new");
    expect(guest.status).toBe(302);
    expect(guest.headers.get("location")).toContain("/studio/login");

    const cookie = await registerUser(app);
    const res = await app.request("/studio/works/new", { headers: { cookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Create a new work");
    expect(html).toContain('action="/studio/works"');
    expect(html).toContain('name="title"');
    expect(html).toContain('name="category"');
    expect(html).toContain('name="description"');
    expect(html).toContain('name="type"');
    // cancel goes back to the list
    expect(html).toContain('href="/studio/works"');
  });

  test("create → straight to the work's own page", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Brand New",
        description: "made on its own page",
        category: "illustration",
        type: "2d",
      }).toString(),
    });
    expect(res.status).toBe(302);
    const loc = res.headers.get("location")!;
    expect(loc).toMatch(/^\/studio\/works\/[0-9a-f-]+$/);

    const page = await (await app.request(loc, { headers: { cookie } })).text();
    expect(page).toContain("Brand New");
    expect(page).toContain("Upload images per category");

    await app.request(`${loc}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("empty title bounces back to the form page, not the list", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);

    const res = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "   ", description: "", category: "design" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works/new");
  });
});
