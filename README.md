# CoSign

> Platform portofolio anak Creative Media (CM) — share karya, explore karya
> teman, dan bangun identitas angkatan. Terinspirasi dari
> [blush.design](https://blush.design/).

![Status](https://img.shields.io/badge/status-active-brightgreen)
![Stack](https://img.shields.io/badge/stack-Bun%20%7C%20Hono%20%7C%20Eta%20%7C%20SQLite-blue)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

---

## Latar Belakang

Anak Creative Media butuh tempat untuk memamerkan karya dan membangun identitas
angkatan. CoSign menjawabnya dengan cara ala **blush.design**: setiap karya bisa
disusun dari **bagian-bagian gambar** (head, body, background) yang di-upload
dan bisa digabung/di-custom menjadi satu komposisi — lalu di-explore dan
di-like oleh teman.

## Arsitektur

Server-rendered MVC (gaya Laravel): Hono controller mengembalikan **view Eta**
(HTML), semua submit via **form POST** + redirect (PRG). Tidak ada JSON API
terpisah. Gambar part disimpan di `uploads/` dan di-serve statis.

```mermaid
flowchart LR
    Browser["Browser<br/>form POST · Tailwind + vanilla JS"]
    Web["Hono Web Routes<br/>/ · /studio/* · /karya/:id"]
    Ctrl["Controllers<br/>auth · page · karya"]
    Model["Models<br/>user · session · karya"]
    View["Eta Views<br/>views/ · layouts + partials"]
    DB[("SQLite<br/>data/app.db")]
    UP[("uploads/*.png")]

    Browser -->|POST form| Web
    Web --> Ctrl
    Ctrl --> Model
    Model --> DB
    Ctrl --> View
    View --> Browser
    Browser --> UP
```

**Keamanan terpasang:** cookie session `httpOnly` + `sameSite=Lax`, password
di-hash argon2 (`Bun.password`), `hono/csrf` (origin) di semua request,
escape default Eta (`<%=`), validasi upload (hanya gambar, maks 20MB).

---

## Struktur Repository (MVC)

```
cosign/
├── src/
│   ├── index.ts                # entry: server Bun (port 3000, hot reload)
│   ├── app.ts                  # build Hono app + middleware global + static
│   ├── db.ts                   # koneksi DB (sqlite | supabase) + migrasi
│   ├── view.ts                 # setup Eta + helper view()/redirect()/flash
│   ├── composition.ts          # helper parts per kategori + like count
│   ├── uploads.ts              # validasi & simpan gambar upload (part/avatar)
│   ├── models/                 # MODEL — akses data / query SQL
│   │   ├── user.model.ts       #   users: register, verifyPassword, profil/avatar
│   │   ├── session.model.ts    #   sessions: create/find/delete session cookie
│   │   ├── karya.model.ts      #   karya + karya_parts + likes
│   │   ├── comment.model.ts    #   comments: komentar per karya
│   │   └── follow.model.ts     #   follows: graph follow + query feed personal
│   ├── controllers/            # CONTROLLER — form POST → model → view/redirect
│   │   ├── auth.controller.ts  #   /studio/login, /studio/register, /studio/logout
│   │   ├── settings.controller.ts # /studio/settings — profil, bio, avatar, akun
│   │   ├── page.controller.ts  #   GET / (explore), GET /profil/:username
│   │   └── karya.controller.ts #   admin CRUD + parts, publik detail/customizer + like + komentar
│   ├── middleware/
│   │   ├── auth.middleware.ts  # session helpers + requireAuth + guest
│   │   └── locals.middleware.ts # inject user login + flash ke context
│   └── routes/
│       └── web.ts              # router web: pasang controller + injectLocals
├── views/                      # VIEW — template Eta (Blade/EJS-like)
│   ├── layouts/                #   layout admin & homepage
│   ├── partials/               #   navbar, error list, kartu karya ter-layer
│   ├── studio/                 #   tampilan studio (auth + kelola karya/parts)
│   └── homepage/               #   tampilan depan (explore, customizer, profil)
├── public/                     # aset statis (style.css Tailwind, customizer.js)
├── uploads/                    # gambar part hasil upload (di-gitignore)
├── supabase/migrations/        # skema SQL versi Supabase (opsional)
├── test/                       # unit test (`bun test`, SQLite in-memory)
└── .github/                    # template issue/PR + CI
```

---

## Quickstart

```bash
bun install
bun run dev        # terminal 1: server di http://localhost:3000 (hot reload)
bun run dev:css    # terminal 2: compile Tailwind (watch)
```

Build CSS produksi: `bun run build:css` — hasilnya `public/style.css`.

---

## Rute

| Method | Path | View / Aksi | Auth |
|--------|------|-------------|------|
| GET | `/` | `homepage/index` — explore (filter kategori) | - |
| GET | `/health` | health check | - |
| GET | `/karya/:id` | `homepage/karya` — detail + customizer + komentar | - |
| POST | `/karya/:id/like` | toggle like | ✓ |
| POST | `/karya/:id/comments` | tambah komentar | ✓ |
| POST | `/karya/:id/comments/:cid/delete` | hapus komentar (penulis / pemilik karya) | ✓ |
| GET | `/profil/:username` | `homepage/profil` — profil publik | - |
| POST | `/profil/:username/follow` | toggle follow (tidak bisa follow diri sendiri) | ✓ |
| GET | `/feed` | `homepage/feed` — feed personal (karya dari user yang di-follow) | ✓ |
| GET | `/studio/login` | `studio/auth/login` | guest |
| POST | `/studio/login` | login → `/studio` | guest |
| GET | `/studio/register` | `studio/auth/register` | guest |
| POST | `/studio/register` | buat user → `/studio` | guest |
| POST | `/studio/logout` | logout → `/` | ✓ |
| GET | `/studio/settings` | `studio/settings` — profil, halaman publik & akun | ✓ |
| GET | `/studio/profil` | 301 → `/studio/settings` (path lama) | — |
| POST | `/studio/settings` | update full name & bio | ✓ |
| POST | `/studio/settings/avatar` | upload / ganti avatar | ✓ |
| POST | `/studio/settings/avatar/delete` | hapus avatar | ✓ |
| GET | `/studio` | `studio/dashboard` — sapaan + statistik + karya belum lengkap | ✓ |
| GET | `/studio/karya` | 301 → `/studio/publications` (path lama) | — |
| GET | `/studio/publications` | `studio/publications` — semua karya + form buat | ✓ |
| POST | `/studio/publications` | buat karya (judul, deskripsi, kategori, tipe) | ✓ |
| GET | `/studio/publications/new` | `studio/karya/new` — form buat karya (halaman sendiri) | ✓ |
| GET | `/studio/publications/vector-guide` | `studio/vector-guide` — standar ekspor layer SVG | ✓ |
| GET | `/studio/publications/vector-guide/pack.zip` | sampel 13 file SVG (unduhan) | ✓ |
| GET | `/studio/karya/:id` | `studio/karya/show` — kelola parts (2D) | ✓ (owner) |
| GET | `/studio/karya/:id/slots` | `studio/karya/slots` — layer builder (drag & drop) | ✓ (owner) |
| POST | `/studio/karya/:id/mode` | pindah mode `canvas` ⇄ `vector` | ✓ (owner) |
| POST | `/studio/karya/:id/layers/svg` | upload SVG (satu file = satu layer/varian) | ✓ (owner) |
| POST | `/studio/karya/:id/layers/drop` | drop gambar → satu file jadi satu layer | ✓ (owner) |
| POST | `/studio/karya/:id/layout` | simpan posisi/ukuran layer (HTMX: 204 + toast) | ✓ (owner) |
| POST | `/studio/karya/:id/slots/reorder` | urutan tumpukan layer | ✓ (owner) |
| POST | `/studio/karya/:id/parts` | upload part gambar (head/body/background) | ✓ (owner) |
| POST | `/studio/karya/:id/parts/:pid/delete` | hapus part | ✓ (owner) |
| GET | `/studio/karya/:id/3d` | `studio/karya/show3d` — kelola asset 3D | ✓ (owner) |
| POST | `/studio/karya/:id/3d` | upload asset 3D (GLB/GLTF/OBJ/FBX/STL/USDZ) | ✓ (owner) |
| POST | `/studio/karya/:id/3d/:aid/delete` | hapus asset 3D | ✓ (owner) |
| POST | `/studio/karya/:id/delete` | hapus karya + semua file part/asset | ✓ (owner) |
| GET | `/admin` | `admin/dashboard` — ringkasan moderasi | ✓ (admin) |
| GET | `/admin/works` | `admin/works/index` — semua karya + filter status | ✓ (admin) |
| GET | `/admin/works/:id` | `admin/works/show` — preview + panel moderasi | ✓ (admin) |
| POST | `/admin/works/:id/takedown` | sembunyikan karya + alasan (soft delete) | ✓ (admin) |
| POST | `/admin/works/:id/restore` | tampilkan lagi | ✓ (admin) |
| GET | `/admin/users` | `admin/users/index` — semua akun + filter status | ✓ (admin) |
| GET | `/admin/users/:id` | `admin/users/show` — detail akun + aksi | ✓ (admin) |
| POST | `/admin/users/:id/suspend` | nonaktifkan akun + alasan (sesi dihapus) | ✓ (admin) |
| POST | `/admin/users/:id/reactivate` | aktifkan lagi | ✓ (admin) |
| POST | `/admin/users/:id/role` | ubah role member ⇄ admin | ✓ (admin) |
| GET | `/admin/log` | `admin/log` — audit trail aksi admin | ✓ (admin) |

Panduan ekspor layer SVG untuk tim desain ada di `/studio/publications/vector-guide`
(6 aturan: satu artboard, gambar di posisi final, satu file per layer, nama
`layer.varian.svg`, prefix angka = urutan tumpukan, upload sekaligus).
**Sampel 13 file bisa diunduh langsung dari halaman itu** (tombol "Download the
sample pack") — tim desain tidak perlu terminal. Perintah CLI untuk maintainer
ada di bagian [Maintainer (CLI)](#maintainer-cli).

Karya punya dua **mode render**: `canvas` (part PNG dengan anchor — drag &
resize di builder) dan `vector` (satu file SVG per layer, digabung jadi satu
dokumen SVG; ganti varian = flip `<g display>` tanpa request, bisa diunduh
sebagai SVG). Standar vector: satu artboard, satu file per layer, nama file =
nama layer, akhiran angka = varian (`head.svg`, `head-2.svg`).

Aksi kecil di builder memakai HTMX (respons **fragmen HTML**, bukan JSON), dan
menyimpan posisi memakai `204 No Content` + toast. Tanpa JavaScript semua form
tetap bekerja (302 + redirect).

Semua mutasi via form POST (PRG). Karya punya `tipe` **2d** (part gambar) atau
**3d** (asset 3D). Upload gambar (part & avatar) divalidasi: hanya
`image/jpeg|png|gif|webp`, maksimal **20MB**. Upload asset 3D divalidasi lewat
ekstensi `glb|gltf|obj|fbx|stl|usdz`, maksimal **50MB**. Semua file disimpan sebagai
`uploads/<uuid>.<ext>`. Kategori part: `head`, `body`, `background`.
Kategori karya: `design`, `illustration`, `photography`, `motion`, `other`.
Komentar maks 1000 karakter; hanya penulis komentar atau pemilik karya yang
bisa menghapusnya. Follow antar user lewat tombol di halaman profil (form POST);
`/feed` hanya menampilkan karya terbaru dari kreator yang di-follow.

---

## Testing

```bash
bun test
```

Unit test pakai `bun test` (folder `test/`). DB test memakai SQLite **in-memory** —
tidak menyentuh `data/app.db`. Cakupan saat ini:

| File | Menguji |
|---|---|
| `test/session.model.test.ts` | create/find/delete session |
| `test/user.model.test.ts` | register, verifyPassword, tanpa bocor hash |
| `test/karya.model.test.ts` | CRUD karya, parts (add/list/find/delete), toggleLike, likeCount |
| `test/follow.model.test.ts` | toggle follow, follower/following count, feed personal |
| `test/web.test.ts` | render view, auth flow, buat karya, upload parts (valid/invalid), owner guard, customizer, like, profil, edit profil/avatar, komentar, filter kategori, cleanup file |

CI otomatis menjalankan `bun test` + `bun run build:css` di setiap push/PR ke
`master`.

---

## Maintainer (CLI)

Perintah di bawah **tidak dibutuhkan tim desain** — mereka mengunduh sampel
lewat tombol di `/studio/publications/vector-guide`. Bagian ini untuk
maintainer yang mengerjakan repo secara lokal.

```bash
bun run seed:vector                     # tulis 13 file sampel ke demo-assets/vector/
bun run seed:vector <username> --fill   # sekaligus buat karya "Vector Sample" untuk <username>
bun run seed:anchor <username>          # padanan raster (canvas) dari sampel yang sama
```

Sumber tunggal sampel adalah `src/vector-sample-pack.ts`. Baik seeder maupun
tombol unduh (`/studio/publications/vector-guide/pack.zip`, dibuat oleh
`src/zip.ts`) membaca dari file itu, jadi keduanya tidak mungkin berbeda isi.
Menambah varian sampel = cukup edit satu file tersebut.

`demo-assets/` **tidak di-commit** (ada di `.gitignore`) — isinya berkas
referensi, bukan konten produksi.

---

## Ganti ke Supabase

1. `bun add @supabase/supabase-js`
2. Apply `supabase/migrations/001_init.sql` di Supabase (SQL Editor / `supabase db push`)
3. Copy `.env.example` → `.env`, set:
   ```
   DB_DRIVER=supabase
   SUPABASE_URL=...
   SUPABASE_ANON_KEY=...
   ```

Catatan: route saat ini **sqlite-first**. Saat pindah Supabase, tambahkan branch
`db.supabase` di tiap controller (pola `if (db.sqlite) { ... } else { ... }`).

---

## Roadmap

- **Customizer lanjutan** — posisi/ukuran part tersimpan per karya.
- **Supabase driver** — implementasikan branch `db.supabase` di controller.

Lihat [issue-issue](https://github.com/ccit-venture/cosign/issues) untuk daftar
pekerjaan yang sedang/akan dikerjakan.

---

## Kontribusi

Project ini **open source** — kontribusi sangat terbuka! Cara paling cepat:

1. **Fork** repository
2. Buat branch fitur: `git checkout -b feat/nama-fitur`
3. Jalankan test: `bun test`
4. Buat **Pull Request** dengan mengisi template yang sudah disediakan

Panduan lengkap (fork, sinkron upstream, gaya commit) →
[CONTRIBUTING.md](CONTRIBUTING.md). Sebelum mengubah kode, baca juga
[AGENTS.md](AGENTS.md) untuk konvensi struktur & hal yang sering salah.

Komunitas berpegang pada [Kode Etik](CODE_OF_CONDUCT.md). Untuk masalah
keamanan, jangan buka issue publik — lihat [SECURITY.md](SECURITY.md).

---

## Kontributor

| Kontributor | Peran | Kontribusi |
|-------------|-------|------------|
| [@perogeremmer](https://github.com/perogeremmer) | Maintainer · backend & API | Inisialisasi proyek, refactor server-rendered MVC, karya multi-part ([#7](https://github.com/ccit-venture/cosign/pull/7)) |
| [@afaizulh](https://github.com/afaizulh) | Keamanan, performa & fitur karya | [#8](https://github.com/ccit-venture/cosign/pull/8) tutup timing attack login, migrasi media aman, validasi kategori, N+1, rate limit · [#10](https://github.com/ccit-venture/cosign/pull/10) edit karya + pencarian & sort · [#11](https://github.com/ccit-venture/cosign/pull/11) state like per user + export komposisi PNG · [#12](https://github.com/ccit-venture/cosign/pull/12) tipe karya 2D/3D + upload asset 3D · [#13](https://github.com/ccit-venture/cosign/pull/13) edit profil (bio & avatar) + komentar karya |
| [@nabilalefqi-hash](https://github.com/nabilalefqi-hash) | Hardening & type safety | [#9](https://github.com/ccit-venture/cosign/pull/9) session TTL, body limit upload, validasi username, cache Eta, `bun run typecheck` + CI |

**Institusi:** CEP CCIT-FTUI

---

## Lisensi

MIT License — bebas digunakan dengan menyertakan atribusi.

---

<p align="center">
  <sub>CoSign · Venture Studio CCIT-FTUI</sub>
</p>