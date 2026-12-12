/**
 * Seed konten contoh ke instance yang SUDAH berjalan (production/local).
 *
 * Kenapa lewat HTTP, bukan `wrangler d1 execute` + `r2 object put`? Karena
 * seeding ini harus melewati jalur yang sama dengan pengguna: sanitasi SVG,
 * penyimpanan ke R2, dan baris `works`/`work_parts` yang konsisten. Insert
 * manual akan melewati validasi itu dan cepat atau lambat drift dari app.
 *
 * Contoh:
 *   SEED_BASE_URL=https://cosign.ccitventure.my.id \
 *   bun run seed:remote --user demo01 --password=… --preset=makara
 *
 *   # banyak akun sekaligus (JSON: [{ username, password, preset, title? }])
 *   bun run seed:remote --accounts=/tmp/accounts.json
 *
 * Preset yang tersedia: lihat PRESETS di bawah.
 */
import { PACK } from "../src/vector-sample-pack";

type Preset = "makara" | "warm" | "pastel" | "night" | "gold" | "canvas";

const PRESETS: Record<Preset, { title: string; description: string; category: string; layers: string[]; canvas?: { w: number; h: number } }> = {
  // Vector: satu file per layer, semua digambar di artboard 400×500 yang sama.
  // Tiap slot sengaja diberi >1 varian supaya customizer benar-benar bisa
  // dicoba (klik layer → ganti gambar).
  makara: {
    title: "Makara — Vector",
    description: "Contoh vector lengkap: 6 layer, 13 varian. Klik layer untuk ganti varian.",
    category: "illustration",
    layers: [
      "01-background.svg",
      "01-background.blue.svg",
      "02-legs.svg",
      "02-legs.orange.svg",
      "03-body.svg",
      "04-head.svg",
      "04-head.gold.svg",
      "04-head.square.svg",
      "05-hair.svg",
      "05-hair.gold.svg",
      "05-hair.long.svg",
      "06-glasses.svg",
      "06-glasses.round.svg",
    ],
    canvas: { w: 400, h: 500 },
  },
  warm: {
    title: "Poster — Warm",
    description: "Karya contoh untuk dicoba: klik layer di kanan untuk ganti varian.",
    category: "design",
    layers: [
      "01-background.svg",
      "01-background.blue.svg",
      "02-legs.svg",
      "03-body.svg",
      "04-head.svg",
      "04-head.square.svg",
      "05-hair.svg",
    ],
    canvas: { w: 400, h: 500 },
  },
  pastel: {
    title: "Poster — Pastel",
    description: "Karya contoh untuk dicoba: klik layer di kanan untuk ganti varian.",
    category: "design",
    layers: [
      "01-background.blue.svg",
      "02-legs.svg",
      "02-legs.orange.svg",
      "03-body.svg",
      "04-head.square.svg",
      "04-head.gold.svg",
      "05-hair.long.svg",
    ],
    canvas: { w: 400, h: 500 },
  },
  night: {
    title: "Poster — Night",
    description: "Karya contoh untuk dicoba: klik layer di kanan untuk ganti varian.",
    category: "illustration",
    layers: [
      "01-background.blue.svg",
      "02-legs.orange.svg",
      "03-body.svg",
      "04-head.svg",
      "04-head.gold.svg",
      "06-glasses.svg",
      "06-glasses.round.svg",
    ],
    canvas: { w: 400, h: 500 },
  },
  gold: {
    title: "Poster — Gold",
    description: "Karya contoh untuk dicoba: klik layer di kanan untuk ganti varian.",
    category: "other",
    layers: [
      "01-background.svg",
      "02-legs.svg",
      "03-body.svg",
      "04-head.gold.svg",
      "05-hair.gold.svg",
      "05-hair.long.svg",
    ],
    canvas: { w: 400, h: 500 },
  },
  // Raster (mode canvas): beberapa varian per layer untuk mencoba customizer.
  canvas: {
    title: "Makara — Canvas",
    description: "Contoh mode canvas: beberapa varian gambar per layer (head/body/background).",
    category: "illustration",
    layers: [],
  },
};

const RASTER_FILES: Record<string, string[]> = {
  head: ["head-1.png", "head-2.png", "head-3.png"],
  body: ["body-1.png"],
  background: ["background-1.png", "background-2.png"],
};

type Account = { username: string; password: string; preset?: Preset; title?: string };

// --- argumen ------------------------------------------------------------

const args = new Map<string, string>();
for (const raw of process.argv.slice(2)) {
  const match = raw.match(/^--([^=]+)=(.*)$/) ?? raw.match(/^--(.+)$/);
  if (match) args.set(match[1]!, match[2] ?? "true");
}

const base = (args.get("base") ?? process.env.SEED_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const presetName = (args.get("preset") ?? "makara") as Preset;
if (!PRESETS[presetName]) {
  console.error(`Preset tidak dikenal: ${presetName}. Pilihan: ${Object.keys(PRESETS).join(", ")}`);
  process.exit(1);
}

// --- HTTP helper --------------------------------------------------------

/** Cookie jar minimal: cukup untuk satu sesi seeding. */
const jar = new Map<string, string>();

function cookieHeader(): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function absorb(response: Response): void {
  const raw = response.headers.getSetCookie?.() ?? [];
  for (const cookie of raw) {
    const [pair] = cookie.split(";");
    const index = pair!.indexOf("=");
    const name = pair!.slice(0, index);
    const value = pair!.slice(index + 1);
    if (!value) jar.delete(name);
    else jar.set(name, value);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Form POST ditolak 403 tanpa Origin yang cocok dengan CSRF_ORIGIN.
  headers.set("origin", base);
  const cookie = cookieHeader();
  if (cookie) headers.set("cookie", cookie);

  const response = await fetch(`${base}${path}`, { ...init, headers, redirect: "manual" });
  absorb(response);
  return response;
}

function form(fields: Record<string, string>): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return body;
}

async function login(username: string, password: string): Promise<void> {
  // Buang sesi sebelumnya dulu: aplikasi me-redirect akun yang sudah login
  // alih-alih membuat sesi baru, sehingga akun berikutnya akan "menumpang"
  // sesi lama (dan karya baru tercatat atas nama akun sebelumnya).
  jar.clear();

  const response = await request("/studio/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ username, password }).toString(),
  });
  if (response.status !== 302) {
    throw new Error(`login ${username} gagal (status ${response.status}) — cek username/password`);
  }
  if (!jar.has("sid")) throw new Error(`login ${username}: cookie sesi tidak diterima`);

  // Guard: pastikan sesi benar-benar milik akun ini sebelum menulis apa pun.
  const studio = await (await request("/studio")).text();
  if (!studio.includes(`@${username}`)) {
    throw new Error(`login ${username}: sesi tidak sesuai (masih akun lain?)`);
  }
}

async function deleteByTitle(title: string): Promise<number> {
  const list = await request("/studio/works");
  const html = await list.text();
  // Form hapus memuat id karya tepat sebelum judulnya; cari pasangan id+judul.
  const ids = [...html.matchAll(/action="\/studio\/works\/([0-9a-f-]{36})\/delete"/g)].map((m) => m[1]!);
  let removed = 0;
  for (const id of ids) {
    const page = await (await request(`/studio/works/${id}`)).text();
    if (!page.includes(`>${title}<`)) continue;
    await request(`/studio/works/${id}/delete`, { method: "POST", body: form({}) });
    removed += 1;
  }
  return removed;
}

async function createWork(data: { title: string; description: string; category: string }): Promise<string> {
  const response = await request("/studio/works", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ ...data, type: "2d" }).toString(),
  });
  const location = response.headers.get("location") ?? "";
  const id = location.split("/").pop() ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    throw new Error(`gagal membuat karya "${data.title}" (status ${response.status}, location "${location}")`);
  }
  return id;
}

async function setCanvas(id: string, w: number, h: number): Promise<void> {
  const response = await request(`/studio/works/${id}/canvas`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ canvas_w: String(w), canvas_h: String(h) }).toString(),
  });
  if (response.status !== 302) throw new Error(`set canvas gagal (status ${response.status})`);
}

async function uploadSvgLayers(id: string, files: string[]): Promise<void> {
  const body = new FormData();
  for (const name of files) {
    const source = PACK[name];
    if (!source) throw new Error(`layer tidak ada di sample pack: ${name}`);
    body.append("media", new File([source], name, { type: "image/svg+xml" }));
  }
  const response = await request(`/studio/works/${id}/layers/svg`, { method: "POST", body });
  if (response.status !== 302) throw new Error(`upload SVG gagal (status ${response.status})`);
}

/**
 * Pastikan jumlah varian yang tersimpan sama dengan yang dikirim.
 *
 * Dua halaman memakai penanda berbeda: slot builder (`/slots`) menaruh
 * `data-part-id` di tiap varian, sedangkan halaman bagian kanvas menautkan
 * tombol hapus `/parts/<id>/delete` per varian.
 */
async function expectVariants(id: string, expected: number, where: "slots" | "work"): Promise<void> {
  const path = where === "slots" ? `/studio/works/${id}/slots` : `/studio/works/${id}`;
  const html = await (await request(path)).text();
  const marker = where === "slots" ? /data-part-id="([0-9a-f-]{36})"/g : /\/parts\/([0-9a-f-]{36})\/delete/g;
  const found = new Set([...html.matchAll(marker)].map((m) => m[1])).size;
  if (found !== expected) {
    throw new Error(`hanya ${found}/${expected} varian tersimpan — lihat ${base}${path} untuk pesan errornya`);
  }
}

async function uploadRasterParts(id: string): Promise<void> {
  const { readFileSync } = await import("fs");
  const path = await import("path");
  // Satu file per request: route `/parts` menerima satu `media` sekaligus
  // (varian tambahan ditambahkan sebagai request berikutnya, bukan satu batch).
  for (const [category, names] of Object.entries(RASTER_FILES)) {
    for (const name of names) {
      const body = new FormData();
      body.append("category", category);
      body.append(
        "media",
        new File([readFileSync(path.join("demo-assets", "makara", name))], name, {
          type: "image/png",
        })
      );
      const response = await request(`/studio/works/${id}/parts`, { method: "POST", body });
      if (response.status !== 302) {
        throw new Error(`upload part ${category}/${name} gagal (status ${response.status})`);
      }
    }
  }
}

// --- jalankan -----------------------------------------------------------

async function seedAccount(account: Account): Promise<void> {
  const preset = PRESETS[account.preset ?? presetName]!;
  const title = account.title ?? preset.title;

  await login(account.username, account.password);
  const removed = await deleteByTitle(title);
  const id = await createWork({ title, description: preset.description, category: preset.category });

  if (preset.layers.length > 0) {
    if (preset.canvas) await setCanvas(id, preset.canvas.w, preset.canvas.h);
    await uploadSvgLayers(id, preset.layers);
    // Upload bisa berhenti di tengah (mis. satu file ditolak) dan tetap
    // membalas 302 — jadi hasilnya diverifikasi, bukan diasumsikan.
    await expectVariants(id, preset.layers.length, "slots");
  } else {
    await uploadRasterParts(id);
    const expected = Object.values(RASTER_FILES).reduce((sum, files) => sum + files.length, 0);
    await expectVariants(id, expected, "work");
  }

  console.log(
    `✔ ${account.username}: "${title}" (${preset.layers.length > 0 ? `${preset.layers.length} layer SVG` : "raster, varian per layer"})` +
      (removed > 0 ? ` — ${removed} karya lama dengan judul sama diganti` : "")
  );
}

const accountsArg = args.get("accounts");
const accounts: Account[] = accountsArg
  ? (JSON.parse((await import("fs")).readFileSync(accountsArg, "utf8")) as Account[])
  : [
      {
        username: args.get("user") ?? "",
        password: args.get("password") ?? "",
        preset: presetName,
        title: args.get("title"),
      },
    ];

if (accounts.some((account) => !account.username || !account.password)) {
  console.error("Butuh --user=… --password=… atau --accounts=<file.json>");
  process.exit(1);
}

console.log(`Seeding ${accounts.length} akun ke ${base}`);
for (const account of accounts) await seedAccount(account);
console.log("Selesai. Buka / untuk melihat hasilnya.");
