# CoSign

> Platform portofolio anak **Creative Media (CM)** — share work, explore work
> teman, dan bangun identitas angkatan. Terinspirasi dari
> [blush.design](https://blush.design/).

![Status](https://img.shields.io/badge/status-active-brightgreen)
![Stack](https://img.shields.io/badge/stack-Bun%20%7C%20Hono%20%7C%20Eta%20%7C%20SQLite-blue)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

---

## Fitur

- **Work multi-layer** — work disusun dari slot layer (`head`, `body`,
  `background`); tiap slot bisa menyimpan banyak varian. Customizer publik:
  ganti varian per slot + toggle visibilitas layer.
- **Dua mode render** — `canvas` (part PNG dengan posisi/ukuran tersimpan) dan
  `vector` (satu file SVG per layer, digabung jadi satu dokumen, bisa diunduh).
- **Work 3D** — upload asset `glb|gltf|obj|fbx|stl|usdz` + viewer 3D interactive.
- **Sosial** — like, komentar, follow antar user, feed personal, profile publik.
- **Studio** — dashboard, works, settings (bio & avatar).
- **Panel admin** — moderasi work (takedown + alasan) dan akun (suspend),
  audit log, role `member` / `admin` / `superadmin`.

## Stack

**Bun** · **Hono** · **Eta** (template) · **SQLite / D1** · **Tailwind CSS v4** ·
vanilla JS + **HTMX**

Arsitektur: server-rendered MVC gaya Laravel (routes → controller → model →
view Eta). Semua mutasi lewat **form POST + redirect (PRG)** — tidak ada JSON
API. UI web berbahasa Inggris.

Dua runtime, satu basis kode:

| | Server (Bun/Docker) | Cloudflare Workers |
|---|---|---|
| DB | SQLite (`bun:sqlite`) | **D1** |
| Media upload | disk `uploads/` | **R2** |
| Password | argon2id | PBKDF2 (Web Crypto) |
| Entry | `src/index.ts` | `src/worker.ts` |

## Quickstart

```bash
bun install
cp .env.example .env      # default sqlite
bun run dev               # → http://localhost:3000
bun run dev:css           # terminal kedua: watch Tailwind
```

## Perintah

| Perintah | Fungsi |
|---|---|
| `bun run dev` | server dengan hot reload |
| `bun run dev:css` | compile Tailwind (watch) |
| `bun run build:css` | build CSS produksi → `public/style.css` |
| `bun run start` | jalankan server tanpa hot reload |
| `bun test` | semua unit test (SQLite in-memory) |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run db:backup [tujuan]` | snapshot SQLite (aman saat server hidup) |
| `bun run admin:grant <username>` | jadikan `admin` |
| `bun run superadmin:grant <username>` | jadikan `superadmin` |
| `bun run admin:revoke <username>` | kembalikan ke `member` |
| `bun run seed:vector [username] [--fill]` | tulis sampel vector ke `demo-assets/` (opsional buat work demo) |
| `bun run seed:anchor <username>` | padanan raster (`canvas`) dari sampel yang sama |
| `bun run vendor:htmx` | salin `htmx.min.js` ke `public/vendor/` |
| `bun run views:build` | kompilasi template untuk Worker → `src/views.generated.ts` |
| `bun run worker:dev` | `wrangler dev` (D1 + R2 lokal, port 8787) |
| `bun run worker:deploy` | build CSS + kompilasi template + `wrangler deploy` |
| `bun run d1:migrate:local` / `:remote` | terapkan migrasi ke D1 lokal / produksi |
| `bun run d1:migration:build` | regenerate `migrations/d1/0001_init.sql` dari skema |

Akun admin **tidak bisa** dibuat dari UI — daftar user dulu, lalu jalankan
perintah CLI di atas. `superadmin` hanya bisa diubah lewat CLI.

## Environment

Salin `.env.example` → `.env` (jangan di-commit).

| Variabel | Default | Keterangan |
|---|---|---|
| `DB_DRIVER` | `sqlite` | hanya `sqlite`; D1 dikonfigurasi lewat `wrangler.jsonc` |
| `DB_FILE` | `data/app.db` | path SQLite |
| `UPLOAD_DIR` | `uploads` | folder media di server (Workers memakai R2) |
| `NODE_ENV` | `development` | `production` → cache template Eta |
| `CSRF_ORIGIN` | `http://localhost:3000` | origin yang diizinkan untuk CSRF |
| `APP_URL` | `http://localhost:3000` | base URL publik (dipakai pesan & redirect) |

> Driver Supabase sudah dihapus. Untuk Cloudflare Workers, variabel diset di
> `wrangler.jsonc` (`vars`) dan `.dev.vars` (lokal); lihat `docs/DEPLOY.md` §6.

## Struktur

```
src/
├── index.ts              # entry server Bun (Docker/systemd)
├── worker.ts             # entry Cloudflare Workers (D1 + R2 + assets)
├── app.ts                # Hono app + middleware global (netral platform)
├── view.ts               # renderer Eta (di-inject per runtime) + flash helper
├── runtime.ts            # Db (driver) + storage/password active
├── composition.ts        # komposisi layer (latest parts, like count)
├── svg.ts, zip.ts, uploads.ts, imagesize.ts, passwords.ts
├── data/                 # SqlDriver: bun-sqlite.ts, d1.ts, schema.ts, migrate.ts
├── platform/             # storage disk/R2, password argon2/PBKDF2
├── models/               # query SQL async: user, session, work, comment, follow, moderation
├── controllers/          # auth, settings, page, work, admin
├── middleware/           # auth, admin, locals, rate-limit
└── routes/web.ts         # semua route web
views/                    # template Eta (layouts, partials, studio, homepage, admin)
public/                   # style.css (hasil build), customizer.js, dst. — aset statis
migrations/d1/            # migrasi D1 (digenerate dari src/data/schema.ts)
uploads/                  # media di server (gitignored)
test/                     # unit test
wrangler.jsonc            # konfigurasi Cloudflare Workers (D1, R2, assets)
```

Halaman utama: `/` (explore), `/feed`, `/profile/:username`, `/works/:id`,
`/studio/*` (auth, works, layer builder, settings), `/admin/*`
(moderasi).

Panduan ekspor layer SVG untuk tim desain ada di
`/studio/works/vector-guide` — termasuk unduhan 13 file sampel, tanpa
perlu terminal.

## Aturan data & upload

- Category work: `design`, `illustration`, `photography`, `motion`, `other`.
- Category part: `head`, `body`, `background`.
- Batas: gambar **20MB** (`jpeg/png/gif/webp`), SVG **2MB**, asset 3D **50MB**,
  maks **12 layer**, **20 varian** per layer, komentar **1000** karakter.
- File disimpan sebagai `uploads/<uuid>.<ext>` — ekstensi dari **MIME**, bukan
  nama file; hapus work = hapus baris turunannya + semua filenya.
- Semua list publik dipaginasi (**24** per halaman). Jangan dihapus: D1 menolak
  query dengan lebih dari 100 parameter, dan daftar tanpa batas langsung
  melewatinya begitu galeri membesar.
- Owner check wajib di semua route studio (`/studio/works/:id`), admin dijaga
  `requireAdmin`.

## Maintainer (CLI)

Seeder sampel vector/raster — **tidak dibutuhkan tim desain**: mereka cukup
mengunduh 13 file sampel lewat tombol di `/studio/works/vector-guide`.

```bash
bun run seed:vector                     # 13 file SVG ke demo-assets/vector/
bun run seed:vector <username> --fill   # sekaligus buat work "Vector Sample"
bun run seed:anchor <username>          # padanan raster (canvas) dari sampel sama
```

Sumber tunggal isi sampel adalah `src/vector-sample-pack.ts`, dipakai oleh
seeder CLI maupun tombol unduh (`src/zip.ts`) — jadi isinya tidak mungkin
berbeda. `demo-assets/` di-gitignore (berkas referensi, bukan konten produksi).

### Isi konten contoh ke instance yang berjalan (termasuk production)

Seeder di atas menulis ke SQLite/disk lokal. Untuk **D1 + R2** pakai seeder
HTTP — jalurnya sama dengan pengguna, jadi sanitasi SVG dan penyimpanan R2
ikut teruji:

```bash
SEED_BASE_URL=https://cosign.ccitventure.my.id \
  bun run seed:remote --user=demo01 --password=... --preset=makara

# banyak akun sekaligus: [{ "username", "password", "preset", "title"? }]
bun run seed:remote --accounts=akun.json --base=https://cosign.ccitventure.my.id
```

Preset: `makara` (6 layer / 13 varian), `warm`, `pastel`, `night`, `gold`
(vector) dan `canvas` (raster, beberapa varian per layer). Bisa dijalankan
ulang: karya dengan judul yang sama dihapus dulu, lalu dibuat lagi. Setelah
upload, jumlah varian diverifikasi — jadi seeding yang setengah jalan gagal
dengan pesan jelas, bukan diam-diam.

## Testing

```bash
bun test && bun run typecheck
```

DB test memakai SQLite **in-memory** (`test/helpers.ts`) — `data/app.db` tidak
tersentuh. Cakupan: model (`user`, `session`, `work`, `follow`), migrasi,
alur web (auth, CRUD work, upload, owner guard, like, komentar, profile,
filter), panel admin, layer builder/anchor, sanitasi SVG, dan client JS
(`happy-dom`).

CI (`.github/workflows/ci.yml`) menjalankan `bun install`, `bun run typecheck`,
`bun test`, dan `bun run build:css` di setiap push/PR ke `master`.

## Deploy

Jalur yang **siap**: Docker Compose dengan SQLite + volume persisten.

```bash
cp deploy/env.production.example .env     # isi APP_URL & CSRF_ORIGIN

docker compose up -d --build

docker compose exec app bun run admin:grant <username>
```

Panduan lengkap (volume, backup/restore, TLS Caddy, systemd, rollback,
troubleshooting) ada di **[docs/DEPLOY.md](docs/DEPLOY.md)**.

### Cloudflare Workers (D1 + R2)

```bash
wrangler login
wrangler d1 create cosign        # → salin database_id ke wrangler.jsonc
wrangler r2 bucket create cosign-uploads
bun run d1:migrate:remote             # apply skema
bun run worker:deploy                 # build CSS + kompilasi template + deploy
```

Lokal: `cp .dev.vars.example .dev.vars` → `bun run d1:migrate:local` →
`bun run worker:dev` (http://localhost:8787). Detail, batasan (hash password,
transaksi D1, rate limit) ada di
[docs/DEPLOY.md §6](docs/DEPLOY.md#6-cloudflare-workers--d1).

### Catatan produksi

- `CSRF_ORIGIN` wajib sama dengan origin publik — kalau tidak, semua form POST 403.
- `public/style.css` di-gitignore → pipeline deploy **wajib** jalankan `bun run build:css`.
- `data/` dan `uploads/` harus persisten di server (Workers memakai D1 + R2, jadi tidak perlu volume).
- Jalankan hanya **satu** instance (SQLite + rate limiter in-memory).
- URL lama berbahasa Indonesia tetap dilayani **301** ke versi English
  (`/karya/*` → `/works/*`, `/profil/*` → `/profile/*`, `/admin/log` →
  `/admin/logs`, `?kategori=` → `?category=`), lihat `src/routes/legacy.ts`.

## Kontribusi

Project ini **open source** — kontribusi terbuka untuk siapa saja.

1. **Fork** repository, lalu `git checkout -b feat/name-fitur`
2. Jalankan `bun test` sebelum push
3. Buka **Pull Request** dan isi template yang tersedia

- [CONTRIBUTING.md](CONTRIBUTING.md) — fork, sinkron upstream, gaya commit
- [AGENTS.md](AGENTS.md) — konvensi struktur & hal yang sering salah
- [Kode Etik](CODE_OF_CONDUCT.md) — Contributor Covenant v2.1
- [SECURITY.md](SECURITY.md) — laporkan kerentanan, **jangan** buka issue publik

## Kontributor

| Kontributor | Kontribusi |
|---|---|
| [@perogeremmer](https://github.com/perogeremmer) | Inisialisasi proyek, refactor MVC server-rendered, work multi-part ([#7](https://github.com/ccit-venture/cosign/pull/7)) |
| [@afaizulh](https://github.com/afaizulh) | [#8](https://github.com/ccit-venture/cosign/pull/8) hardening login & upload · [#10](https://github.com/ccit-venture/cosign/pull/10) edit + search/sort · [#11](https://github.com/ccit-venture/cosign/pull/11) like state & export PNG · [#12](https://github.com/ccit-venture/cosign/pull/12) work 2D/3D · [#13](https://github.com/ccit-venture/cosign/pull/13) bio & avatar + komentar |
| [@nabilalefqi-hash](https://github.com/nabilalefqi-hash) | [#9](https://github.com/ccit-venture/cosign/pull/9) session TTL, body limit, validasi username, cache Eta, typecheck + CI |

**Institusi:** CEP CCIT-FTUI

## Lisensi

[MIT](LICENSE) — bebas digunakan dengan menyertakan atribusi.

---

<p align="center">
  <sub>CoSign · Venture Studio CCIT-FTUI</sub>
</p>
