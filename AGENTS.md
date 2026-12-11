# AGENTS.md — Panduan untuk AI & Developer

Panduan kerja pada repositori **CoSign**. Baca ini sebelum mengubah kode agar
tidak merusak struktur, path import, atau konvensi yang sudah ada.

## Ringkasan Proyek

Platform portofolio anak **Creative Media (CM)** — share work, explore work
teman, like, dan punya halaman profile publik. Konsep work ala **blush.design**:
setiap work disusun dari **bagian-bagian gambar** (`head`, `body`,
`background`) yang di-upload dan bisa di-custom (pilih part per category +
toggle visibilitas).

Stack: **Bun + Hono + Eta (template engine) + SQLite + Tailwind + vanilla JS** —
server-rendered MVC (gaya Laravel).

Arsitektur alur:
**Browser (form POST)** → **Routes** (`src/routes/web.ts`) → **Controller**
(`src/controllers/`) → **Model** (`src/models/`) → SQLite, lalu Controller
mengembalikan **View Eta** (`views/`) → HTML. Gambar part di `uploads/`
di-serve statis.

**TIDAK ada JSON API** — semua submit via form POST + redirect (PRG).
Jangan menambahkan route `/api/*` atau `fetch()` ke endpoint JSON.
**UI web berbahasa Inggris.**

## Standar Kontribusi & Open Source

Repositori ini publik (open source) di `ccit-venture/cosign`. Perhatikan:

- **Template issue/PR** ada di `.github/` — saat membuat PR wajib melengkapi
  checklist yang ada di `PULL_REQUEST_TEMPLATE.md`.
- **CONTRIBUTING.md** berisi panduan fork, clone, sinkron upstream, dan gaya
  commit. AJAK kontributor baru membaca file ini dan `AGENTS.md`.
- **Kode Etik** di `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1 — Bahasa
  Indonesia). Kontak penegakan: mhudyaramadhana@gmail.com (Hudya).
- **Keamanan**: laporkan via SECURITY.md (jangan buka issue publik).
- **CI (`.github/workflows/ci.yml`)**: `bun install` + `bun run typecheck` +
  `bun run test` + `bun run build:css` di setiap push/PR ke `master`. Pastikan
  semua hijau sebelum merge. **Selalu `bun run test`, bukan `bun test`** —
  skrip itu membangun `src/views.generated.ts` (di-gitignore) lebih dulu.
- **Deploy**: `bun run worker:deploy` (CSS + template + `deploy:check` +
  `wrangler deploy`). `deploy:check` menolak placeholder `database_id` /
  `CSRF_ORIGIN` di `wrangler.jsonc`.

## Struktur Penting

```
src/
├── index.ts                # entry server Bun (3000). JANGAN taruh logika bisnis di sini
├── worker.ts               # entry Cloudflare Workers (D1 + R2 + assets binding)
├── app.ts                  # createApp(db, {csrfOrigin, assets}) — netral platform
├── runtime.ts              # type Db {driver, kind} + storage/password active
├── data/                   # DATA LAYER — semua async
│   ├── types.ts            #   kontrak SqlDriver (all/get/run/exec/withTransaction)
│   ├── bun-sqlite.ts       #   driver bun:sqlite (server/Docker/test)
│   ├── d1.ts               #   driver Cloudflare D1
│   ├── schema.ts           #   SCHEMA_SQL (sumber tunggal, juga untuk D1)
│   └── migrate.ts          #   migrasi idempoten (PRAGMA-guarded, backfill slot)
├── platform/               # adapter runtime
│   ├── storage.ts/-disk.ts/-r2.ts   # media: disk vs R2
│   └── passwords.ts/-bun.ts/-webcrypto.ts  # argon2id vs PBKDF2
├── view.ts                 # renderer Eta di-inject + view()/redirect()/flash*. Analog Laravel
├── composition.ts          # latestParts / partsByCategory / withComposition (layered cards)
├── models/                 # MODEL — query SQL. Satu class per tabel/domain
│   ├── user.model.ts       #   users (auth)
│   ├── session.model.ts    #   sessions
│   ├── work.model.ts       #   works + work_parts + work_slots + likes
│   └── follow.model.ts     #   follows (toggle, counts, feed personal)
├── controllers/            # CONTROLLER — parse form → model → view/redirect
│   ├── auth.controller.ts  #   /studio/login, /studio/register, /studio/logout
│   ├── settings.controller.ts # /studio/settings — profile, bio, avatar
│   ├── admin.controller.ts #   /admin/* — moderasi (admin only)
│   ├── page.controller.ts  #   GET / (explore), /profile/:username, /feed + follow
│   └── work.controller.ts  #   workAdminController (mounted /studio) +
│                           #   workPublicController (mounted /) — detail/customizer + like
├── middleware/
│   ├── auth.middleware.ts  # getUserId / createSession / destroySession / requireAuth / redirectIfAuthenticated
│   └── locals.middleware.ts # inject user + flash ke context untuk semua halaman
└── routes/
    ├── web.ts              # pasang controller + injectLocals(db)
    └── legacy.ts           # 301 URL Indonesia lama → English (jangan dihapus)
views/                      # VIEW — template Eta
├── layouts/                # admin.eta.html & homepage.eta.html (pakai it.body)
├── partials/               # navbar, errors, work-card (komposisi ter-layer)
├── admin/                  # dashboard, works/, users/, logs
├── studio/                 # dashboard, works, settings, auth/, works/
└── homepage/               # index (explore), work (customizer), profile
public/                     # aset statis: style.css (Tailwind), customizer.js
uploads/                    # gambar part hasil upload (di-gitignore)
test/                       # unit test
```

## Konvensi Penting

### View Eta (kritis!)

- File template bernama `*.eta.html` — jangan ubah ekstensi (konfigurasi
  `defaultExtension` di `src/view.ts`).
- Setiap halaman diawali `<% layout("/layouts/studio") %>` (atau homepage).
  **Path layout/include WAJIB diawali `/`** agar relatif ke root `views/`
  (misal `include("/partials/errors", {...})`) — tanpa `/`, Eta resolve relatif
  ke folder template dan gagal.
- **Konten halaman masuk ke layout via `it.body`** (bukan `it.content`).
- Escape otomatis default (`<%=`). Gunakan `<%~` HANYA untuk HTML mentah
  (contoh: flash/navbar via include).
- Title halaman: `<% it.title = "..." %>` di baris atas halaman.
- **UI web wajib Bahasa Inggris** (label, flash, placeholder, dll).
- Render di controller via `view(c, "homepage/work", { work, byCategory })`
  dari `src/view.ts`.

### Work & Parts (blush.design)

- `work`: title, description, category (`CATEGORY_LIST` di
  `src/controllers/page.controller.ts`), dibuat tanpa media.
- `work_parts`: part gambar per category — **hanya** `head`, `body`,
  `background` (`PART_CATEGORY` di `src/controllers/work.controller.ts`).
  JANGAN menambah category lain tanpa mengubah konstanta ini.- Upload part: multipart → validasi `saveImage()` (whitelist
  jpeg/png/gif/webp, maks **20MB**) → `uploads/<uuid>.<ext>` → `addPart()`.
- **Owner check wajib**: semua route admin work memeriksa
  `isOwner(item, userId)` — jangan hapus guard ini.
- Komposisi ter-layer: `latestParts()` (part terbaru per category) untuk
  kartu explore/profile & preview customizer; `partsByCategory()` untuk
  picker part. Lihat `src/composition.ts`.
- Hapus work = hapus baris DB **dan semua file part**
  (`unlinkSync(media_path)`).
- Customizer (`public/customizer.js`): klik thumbnail part → swap layer
  (`data-category`/`data-src`), checkbox `.layer-toggle` → show/hide layer.

### Penamaan: English-only di permukaan publik (kritis!)

Sejak rename pra-beta, **URL, nama field form, query param, identifier
controller/model, dan nama tabel/kolom DB semuanya English**. Label Indonesia
di UI boleh, tapi tidak ada nama teknis berbahasa Indonesia.

- Path: `/works`, `/works/:id`, `/works/:id/slots`, `/profile/:username`,
  `/admin/logs`, `/studio/works/*`. Query param: `?category=`, `?q=`, `?sort=`.
- Field form: `title`, `description`, `category`, `type`, `name`, `media`,
  `reason`, `label`, `order`, `anchor_x/y`, `width_ratio`, `z_index`.
- Tabel/kolom: `works`(title, description, category, type), `work_parts`,
  `work_slots`, `work_assets`, `likes(work_id, user_id)`, `comments`.
- Nilai `category`/part tetap slug English (`design`, `head`, …); alias
  Indonesia lama (`desain`, `kepala`, `badan`) **hanya** hidup di
  `CATEGORY_ALIASES`/`PART_ALIASES` dan `migrate.ts` — jangan dihapus, itu
  jalur data lama.
- **URL lama wajib tetap hidup**: `src/routes/legacy.ts` memberi 301 dari
  `/karya*` → `/works*`, `/profil*` → `/profile*`, `/studio/publications*` →
  `/studio/works*`, `/admin/log` → `/admin/logs`, dan `?kategori=` →
  `?category=`. Tambah entri di situ kalau ada URL publik yang pindah lagi.
- `migrate.ts` punya `renameLegacySchema()`: DB lama (tabel/kolom Indonesia)
  di-rename di tempat **sebelum** `SCHEMA_SQL` dijalankan. Jangan hapus —
  tanpa itu DB lama akan mendapat tabel English kosong dan datanya seperti
  hilang. Untuk D1 yang sudah terlanjur dibuat, `migrations/d1/0001_init.sql`
  berubah: buat ulang database D1-nya (pre-beta belum ada data produksi).

### Query & batas D1 (kritis!)

D1 (SQLite serverless) punya batas keras yang tidak muncul di `bun:sqlite`:
**100 bound parameter per query**, 50 query per invocation (Free), dan tidak
ada transaksi interaktif.

- **Semua list publik wajib paginasi** (`PER_PAGE` di `work.model.ts` + `meta`
  dari `src/pagination.ts`, render `/partials/pagination`). Daftar tanpa
  `LIMIT` bikin `IN (?,…)` tumbuh melebihi 100 parameter → D1 melempar
  `too many SQL variables` → halaman 500 (pernah terjadi di explore).
- **Query batch (`partsForMany`, `likeCountsForMany`, `firstAssetsForMany`,
  `assetCountsForMany`) memotong id per 90.** Jangan menghapus `chunks()`.
- `test/support/d1-sqlite.ts` meniru batas 100 parameter itu, jadi test akan
  gagal kalau chunking/paginasi dihapus.
- `withTransaction()` di D1 = satu `batch()` atomik: tulisan ditampung dulu.
  Di dalam blok itu **jangan** membaca data yang baru ditulis (belum ada) dan
  jangan mengandalkan `run().changes`.
- Semua tulisan yang menghapus entitas harus menghapus baris turunannya
  (`WorkModel.delete()`); skema ini tidak memakai foreign key.

### Upload & media (kritis!)

- Ekstensi file **dari MIME type**, bukan nama file (`saveImage()`), supaya
  upload bernama `evil.html` tidak pernah tersimpan sebagai `.html`.
- `/uploads/*` disajikan `src/media-route.ts` dengan `Cache-Control: immutable`,
  `X-Content-Type-Options: nosniff`, dan `CSP: default-src 'none'; …; sandbox`
  (SVG adalah dokumen yang bisa membawa script).
- `parseBody()` menahan seluruh body di memori Worker (128 MB):
  `MAX_MULTI_BODY` sengaja kecil dan `MAX_ASSET_BODY` dibatasi limit request
  Cloudflare (100 MB). Jangan menaikkannya tanpa mengukur memori.

### Routing (kritis!)

- `workAdminController` di-mount di `/studio` → internal path **relatif**
  (`""` → `/studio`, `"works"`, `"works/:id"`, dst) → `/studio/*`.
- `workPublicController` di-mount di `/` → internal `"works/:id"` → `/works/:id`.
- **JANGAN mount controller yang sama di dua prefix** jika hasil path-nya
  tumpang tindih — route pertama yang menang dan menyebabkan bug (pernah
  terjadi: `/studio/works/:id` ketimpa handler customizer).
- Hapus work/part: gunakan route POST khusus (`/delete`), bukan method DELETE.

### Form & Request

- Semua mutasi pakai `<form method="post">` → controller → `redirect(c, ...)`
  (PRG). Jangan buat JSON API / fetch.
- **Pengecualian: HTMX untuk aksi kecil.** Form boleh diberi `hx-post` +
  `hx-target` + `hx-swap` supaya tidak reload halaman. Aturannya tetap:
  - respons **HTML fragmen**, bukan JSON (`renderFragment()` di `src/view.ts`,
    template di `views/studio/partials/` tanpa layout);
  - route yang sama melayani dua jalur: ada header `HX-Request` → fragmen 200;
    tidak ada → `redirect` 302 (jalur no-JS, dipakai semua tes lama);
  - error pada jalur HTMX pakai `HX-Redirect` (lihat `failRedirect()`), jangan
    balas halaman penuh — fragmen tidak boleh berisi `<html>`;
  - **jangan pernah swap elemen kanvas** (`#compose`) karena state drag hilang;
    kirim data lewat header `HX-Trigger` (event `cosign:variant` untuk mengganti
    gambar, `cosign:layers` untuk menambah layer baru);
  - untuk menambah elemen di bagian halaman lain pakai **OOB**
    (`hx-swap-oob="beforeend:#target"`), contoh: hidden field layout untuk
    layer baru;
  - **batasan htmx**: swap OOB non-inline (`beforeend`, `afterbegin`, …) hanya
    memakai *children* elemen OOB — elemen pembungkusnya hilang. Jadi jangan
    mengandalkan OOB untuk menyisipkan elemen ber-style (chip strip dikloning
    di klien dari `<template>`); OOB aman untuk konten yang memang mau
    ditempel apa adanya (mis. `<span><input hidden></span>`);
  - aksi yang menambah entitas memakai `hx-target` + `hx-swap="beforeend"` ke
    container-nya (`#layer-cards`), bukan mengganti seluruh halaman;
  - listener di `public/studio-canvas.js` harus **delegated** (document-level),
    karena swap mengganti node di dalam kartu.
- `c.req.parseBody()` untuk baca form (urlencoded/multipart; field file
  kembali sebagai `File`).
- Flash message: `flashSuccess` / `flashError` sebelum redirect; tampilkan di
  layout via `it.flash`.

### Auth & Middleware

- `requireAuth(db)` redirect ke `/studio/login` (bukan 401 JSON).
- `redirectIfAuthenticated(db)` untuk halaman guest (login/register) —
  redirect ke `/studio` (dashboard).
- `injectLocals(db)` dipasang sekali di `web.ts` — resolve `it.user` + `it.flash`.
- Session cookie `sid` (httpOnly, 7 hari; `secure` otomatis bila request HTTPS).
  Password lewat facade `src/passwords.ts` (argon2id di server, PBKDF2 di
  Workers) — JANGAN panggil `Bun.password` langsung di luar adapter.
- **Dua runtime**: server (`DB_DRIVER=sqlite`, `src/index.ts`) dan Cloudflare
  Workers (D1, `src/worker.ts`). Driver Supabase sudah **dihapus** — jangan
  menambahkan guard `if (!db.sqlite)` model lama.
- **Admin**: `/admin/*` dijaga `requireAdmin(db)` — guest → `302 /studio/login`,
  member → `403`. Aksi moderasi: `work.takedown` (soft delete, ada alasan),
  `user.suspend` (sesi dihapus, work ikut disembunyikan). Semua aksi dicatat di
  `moderation_log`. Admin pertama dibuat via CLI: `bun run admin:grant <username>`.
- CSRF: `hono/csrf` origin-check via `CSRF_ORIGIN` env (default
  `http://localhost:3000`). Form POST dari origin lain → 403.
- **`.env`** TIDAK pernah di-commit (sudah di `.gitignore`). Cukup ikuti
  `.env.example`.

## Cara Menjalankan

```bash
bun install
bun run dev        # terminal 1: server http://localhost:3000 (hot reload)
bun run dev:css    # terminal 2: compile Tailwind (watch)
```

Cloudflare Workers (D1 + R2):

```bash
cp .dev.vars.example .dev.vars   # CSRF_ORIGIN=http://localhost:8787
bun run d1:migrate:local
bun run worker:dev               # http://localhost:8787
```

## Menjalankan Test

```bash
bun test          # sudah termasuk `bun run views:build` lebih dulu
```

DB test memakai SQLite **in-memory** (`:memory:` di `test/helpers.ts`) — tidak
menyentuh `data/app.db`. `createWorkerTestApp()` di helpers yang sama menjalankan
alur yang sama lewat jalur Worker (D1 tiruan + R2 memori + PBKDF2) untuk menjaga
kedua runtime tetap kompatibel. Request test form POST wajib menyertakan header
`origin: http://localhost:3000` (csrf) — lihat `formHeaders` di
`test/helpers.ts`. Upload test memakai `FormData` + `File`; file hasil test
dibersihkan (hapus work/part = file ikut terhapus).

## Hal yang Sering Salah

- **Mode vector (layer SVG)** — panduan untuk tim desain ada di
  `/studio/works/vector-guide` (`views/studio/vector-guide.eta.html`).
  Standarnya: satu artboard, tiap layer digambar di posisi final, satu file per
  layer, name `layer.varian.svg`, prefix angka = urutan tumpukan. Sanitasi
  `src/svg.ts` (allowlist) wajib dilalui sebelum file disimpan — jangan menulis
  SVG mentah ke `uploads/`. Sampel acuan hidup di `src/vector-sample-pack.ts`
  dan disajikan sebagai unduhan (`/studio/works/vector-guide/pack.zip`,
  `src/zip.ts`) — jangan menambah dependency hanya untuk membuat zip.

- **Menambahkan JSON API / fetch ke endpoint JSON** — project ini form POST
  (PRG). HTMX boleh, tapi responsnya HTML fragmen (lihat "Form & Request").
- **`layout`/`include` tanpa prefix `/`** — template gagal ditemukan.
- **Pakai `it.content` di layout** — Eta v4 mengirim body sebagai `it.body`.
- **Mount controller sama di dua prefix dengan path tumpang tindih** — route
  pertama menang, halaman salah. Pisahkan admin & publik controller.
- **Mengubah `CATEGORY_LIST` / `PART_CATEGORY`** tanpa sinkron di form/view.
  Nilainya **slug Inggris** (`design`, `illustration`, `photography`,
  `motion`, `other`; part: `head`, `body`, `background`) — URL filter
  memakai `?category=`. Alias Indonesia lama dinormalisasi lewat
  `CATEGORY_ALIASES` / `PART_ALIASES`, dan `migrate()` ikut merapikan
  baris lama di DB.
- **Menambah nama baru berbahasa Indonesia** (URL, field form, kolom DB,
  identifier) — permukaan publik sudah English; lihat "Penamaan: English-only".
- **Menghapus `src/routes/legacy.ts` atau `renameLegacySchema()`** — bookmark
  lama jadi 404 dan DB lama kehilangan datanya. Keduanya murah, biarkan.
- **Upload tanpa validasi type/ukuran** — wajib lewat `saveImage()`
  (gambar saja, ≤ 20MB).
- **Menghapus owner check** — user lain bisa menghapus work/part orang lain.
- **Menambah part category baru** — wajib sinkron: konstanta controller,
  label view (`labels` di `studio/works/show` & `homepage/work`), dan
  `work-card` layer.
- **Mengedit `public/style.css` langsung** — itu hasil compile Tailwind. Ubah
  `src/styles/input.css` lalu `bun run build:css`.
- **Memanggil method model tanpa `await`** — semua method model async
  (`SqlDriver`). Handler yang memanggilnya juga harus `async`; lupa `await`
  membuat Promise bocor ke view/`if`.
- **Memakai `bun:sqlite`, `fs`, `path`, `Bun.write`, atau `Bun.password` di
  kode bersama** (`src/models`, `src/controllers`, `src/middleware`,
  `src/app.ts`, `src/view.ts`, `src/composition.ts`) — modul itu ikut dibundel
  ke Worker. Gunakan `db.driver`, `putUploadFile/removeUpload/uploadExists`,
  dan `hashPassword/verifyPassword`.
- **Mengedit `src/views.generated.ts` atau `migrations/d1/*.sql`** — keduanya
  hasil generate (`bun run views:build`, `bun run d1:migration:build`). Ubah
  `views/` atau `src/data/schema.ts` lalu regenerate.
- **Menambah kolom tanpa memperbarui `src/data/schema.ts`** — server memakai
  migrasi idempoten, tapi D1 hanya dapat perubahan lewat migration file.
- **POST tanpa Origin header di test** — kena 403 csrf.
- **Commit file `.env` / `data/` / `uploads/`** — sudah di-ignore, jangan
  di-add paksa (`git add -f`).
- **Menambah route tanpa tes** — setiap halaman/aksi baru sebaiknya punya
  coverage di `test/web.test.ts`.