# Deploy CoSign

Panduan menjalankan CoSign di server. Ringkas: **Docker Compose + SQLite sudah
siap dipakai**. **Cloudflare Workers + D1 belum** — alasannya di
[§6](#6-cloudflare-workers--d1-belum-didukung).

## 0. Pilihan platform

| Target | Status | Catatan |
|---|---|---|
| Docker Compose (VPS) | ✅ siap | jalur utama, dokumen ini |
| Bun + systemd (tanpa Docker) | ✅ siap | [§5](#5-alternatif-tanpa-docker-systemd) |
| Cloudflare Workers + D1 | ✅ siap | D1 + R2 + assets binding ([§6](#6-cloudflare-workers--d1)) |

## 1. Kebutuhan

- Host Linux dengan Docker + Compose plugin (`docker compose version`)
- RAM ±512MB, disk sesuai volume upload
- Domain + DNS bila memakai TLS (opsional tapi disarankan)

## 2. Environment produksi

```bash
cp deploy/env.production.example .env
```

| Variabel | Nilai produksi | Kenapa penting |
|---|---|---|
| `APP_URL` | `https://domain-kamu` | cookie `sid` otomatis `secure` hanya bila diawali `https://` |
| `CSRF_ORIGIN` | **harus sama** dengan origin publik | kalau salah/kosong, **semua form POST dibalas 403** |
| `SITE_ADDRESS` | domain (untuk Caddy) | Let's Encrypt |
| `APP_PORT` | `127.0.0.1:3000` bila di belakang proxy | app tidak terekspos langsung |
| `NODE_ENV` | `production` | template Eta di-cache (restart container setelah ubah view) |
| `DB_DRIVER` | `sqlite` | driver `supabase` masih balas `501` |

`.env` dipakai Compose untuk substitusi dan **tidak** ikut ke dalam image
(`.dockerignore`). Jangan commit.

## 3. Deploy (Docker Compose)

```bash
git clone git@github.com:ccit-venture/cosign.git
cd cosign
cp deploy/env.production.example .env    # lalu edit APP_URL & CSRF_ORIGIN
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:3000/health   # {"ok":true,"driver":"sqlite"}
```

Migrasi DB berjalan otomatis saat container start (`migrate()` idempoten) —
tidak ada langkah migrasi manual.

**Akun admin pertama** (belum ada jalur UI):

```bash
# daftar dulu satu akun lewat /studio/register, lalu:
docker compose exec app bun run admin:grant <username>       # role admin
docker compose exec app bun run superadmin:grant <username>  # role superadmin
```

### TLS otomatis (Caddy)

```bash
# .env: SITE_ADDRESS=cosign.example.com  APP_PORT=127.0.0.1:3000
docker compose --profile tls up -d --build
```

Port 80 & 443 harus terbuka dan DNS domain sudah mengarah ke host. Caddy
mengurus sertifikat sendiri; konfigurasinya di `deploy/Caddyfile`.

## 4. Data, backup, restore

Dua **named volume** — keduanya wajib persisten:

| Volume | Mount | Isi |
|---|---|---|
| `cosign-data` | `/app/data` | `app.db` + `app.db-wal` + `app.db-shm` |
| `cosign-uploads` | `/app/uploads` | gambar part, avatar, SVG, asset 3D |

Folder upload bisa dipindah lewat `UPLOAD_DIR` (default `uploads`, relatif ke
working directory) — kalau diubah di Compose, sesuaikan juga volume mount-nya.
Path di DB selalu berbentuk `uploads/<uuid>.<ext>`, jadi mengganti lokasi tidak
merusak data lama selama isi foldernya ikut dipindah.

`docker compose down` tidak menghapus volume; `down -v` **menghapus semuanya**.

### Backup

Snapshot SQLite aman dilakukan saat server hidup (`VACUUM INTO`, WAL-safe):

```bash
docker compose exec -T app bun run db:backup /app/data/snapshot.db
docker compose cp app:/app/data/snapshot.db ./backup/cosign-$(date +%F).db
docker compose exec -T app rm -f /app/data/snapshot.db
docker compose cp app:/app/uploads "./backup/uploads-$(date +%F)"
```

Contoh cron harian (02:30) di host:

```cron
30 2 * * * cd /srv/cosign && ./scripts/backup.sh >> /var/log/cosign-backup.log 2>&1
```

Buat `scripts/backup.sh` berisi tiga perintah pertama di atas (tanpa `rm` bila
ingin menyimpan snapshot beberapa hari), lalu tambahkan rotasi file lama.

### Restore

```bash
docker compose stop app
docker compose run --rm --entrypoint sh app -c \
  'rm -f /app/data/app.db /app/data/app.db-wal /app/data/app.db-shm'
docker compose cp ./backup/cosign-2026-01-01.db app:/app/data/app.db
docker compose cp ./backup/uploads-2026-01-01/. app:/app/uploads/
docker compose start app
```

Pastikan file DB hasil restore tidak menyisakan `-wal`/`-shm` lama.

## 5. Alternatif tanpa Docker (systemd)

```ini
# /etc/systemd/system/cosign.service
[Unit]
Description=CoSign
After=network.target

[Service]
Type=simple
User=cosign
WorkingDirectory=/srv/cosign
EnvironmentFile=/srv/cosign/.env
ExecStart=/usr/local/bin/bun run src/index.ts
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Sebelum start: `bun install --frozen-lockfile --production && bun run build:css`
(`public/style.css` tidak di-commit, jadi **wajib** dibangun), lalu
`systemctl enable --now cosign`. Reverse proxy (nginx/Caddy) tetap disarankan.

## 6. Cloudflare Workers + D1

Didukung: aplikasi berjalan di runtime Workers, dengan **D1** untuk database,
**R2** untuk media upload, dan **assets binding** untuk `public/`.

| Aspek | Server (Docker/Bun) | Cloudflare Workers |
|---|---|---|
| Database | `bun:sqlite` (`src/data/bun-sqlite.ts`) | D1 (`src/data/d1.ts`) |
| Media upload | disk `uploads/` | R2 (`src/platform/storage-r2.ts`) |
| Password | argon2id (`Bun.password`) | PBKDF2-SHA256 Web Crypto |
| Template | Eta baca file `views/` | template **dikompilasi saat build** (`eta/core`) |
| Aset statis | `hono/bun` serveStatic | assets binding (`public/`) |
| Entry | `src/index.ts` | `src/worker.ts` |

Kode aplikasi (controller, model, view, middleware) **sama** untuk keduanya —
perbedaan hanya di titik masuk dan adapter platform.

### Persiapan (sekali)

```bash
bun install
bunx wrangler login

# 1. Database
bunx wrangler d1 create cosign
#    → salin database_id ke "d1_databases[0].database_id" di wrangler.jsonc

# 2. Bucket media
bunx wrangler r2 bucket create cosign-uploads

# 3. Buat bucket R2 development (opsional, untuk wrangler dev)
bunx wrangler r2 bucket create cosign-uploads-dev
```

`wrangler.jsonc` memuat name binding yang dipakai kode: `DB` (D1),
`UPLOADS` (R2), `ASSETS` (aset statis), dan `vars.CSRF_ORIGIN`.

### Migrasi skema

Skema D1 di-`generate` dari `src/data/schema.ts` (sumber yang sama dengan
server), jadi tidak ada dua definisi:

```bash
bun run d1:migration:build          # tulis ulang migrations/d1/0001_init.sql
bun run d1:migrate:local            # apply ke D1 lokal (wrangler dev)
bun run d1:migrate:remote           # apply ke D1 production
```

> **Catatan rename pra-beta (Indonesian → English):** `0001_init.sql` sekarang
> membuat tabel/kolom English (`works`, `work_parts`, `title`, `category`, …).
> D1 yang dibuat **sebelum** rename tidak punya migrasi tambahan, jadi buat
> ulang database-nya selagi belum ada data produksi:
>
> ```bash
> bunx wrangler d1 delete cosign && bunx wrangler d1 create cosign   # salin database_id baru
> bun run d1:migrate:remote
> ```
>
> Untuk SQLite (`data/app.db`), rename ditangani otomatis oleh
> `renameLegacySchema()` di `src/data/migrate.ts` saat boot — datanya pindah,
> bukan hilang.

### Develop lokal

```bash
cp .dev.vars.example .dev.vars      # CSRF_ORIGIN=http://localhost:8787
bun run d1:migrate:local
bun run worker:dev                  # http://localhost:8787
```

`bun run worker:dev` menjalankan `views:build` lebih dulu: Workers tidak
mengizinkan evaluasi kode dari string (`eval`/`new Function`), jadi Eta
mengompilasi template saat **build** ke `src/views.generated.ts` (tidak
di-commit) lalu Worker hanya mendaftarkan fungsinya.

### Deploy

```bash
# 1. Set origin publik di wrangler.jsonc → vars.CSRF_ORIGIN
# 2. Terapkan migrasi
bun run d1:migrate:remote

# 3. Build & deploy (CSS + inline template + wrangler deploy)
bun run worker:deploy
```

Akun admin pertama: daftar lewat `/studio/register`, lalu jalankan SQL di D1
(tidak ada CLI yang bisa menyentuh D1 dari lokal):

```bash
bunx wrangler d1 execute cosign --remote \
  --command "UPDATE users SET role='admin' WHERE username='username-kamu'"
```

### Batasan yang perlu diketahui

- **Hash password**: server memakai argon2id, Workers memakai PBKDF2. Hash
  argon2 yang dimigrasikan ke D1 **tidak bisa** diverifikasi di Workers — user
  terkait perlu reset password. Atur biaya PBKDF2 lewat `PBKDF2_ITERATIONS`
  (default `100000`); plan Free (10ms CPU) mungkin perlu nilai lebih rendah.
- **Transaksi**: D1 tidak punya `BEGIN`/`COMMIT` antar statement.
  `withTransaction()` di D1 hanya menjalankan operasi berurutan (tidak atomik);
  operasi yang memakainya idempoten sehingga aman diulang.
- **Rate limit** masih in-memory per isolate, jadi lemah di Workers. Untuk
  produksi serius pakai Cloudflare Rate Limiting Rules / Turnstile.
- **Ukuran**: template di-inline (~36 file) + view + kode masih jauh di bawah
  limit bundle Worker.
- `MIGRATE_ON_BOOT=1` bisa dipakai di `.dev.vars` untuk migrasi otomatis saat
  development; di production tetap pakai `d1:migrate:remote`.

## 7. Update & rollback

```bash
# tandai image yang sedang jalan sebelum update
docker image tag cosign:latest cosign:previous

git pull
docker compose up -d --build
docker compose ps && docker compose logs --tail=50 app
```

Rollback: `docker image tag cosign:previous cosign:latest && docker compose up -d --force-recreate app`.

## 8. Checklist go-live

- [ ] `.env` berisi `APP_URL` & `CSRF_ORIGIN` sesuai domain (https)
- [ ] `docker compose ps` → app `healthy`
- [ ] `curl https://domain/health` → `{"ok":true,"driver":"sqlite"}`
- [ ] Buka `/` (CSS tampil), `/studio/register`, daftar 1 akun, jadi admin via CLI
- [ ] Login berhasil dan cookie `sid` muncul di browser
- [ ] Upload 1 work + 1 part berhasil (volume `cosign-uploads` terisi)
- [ ] Job backup harian jalan & hasil restore pernah dicoba
- [ ] Hanya **satu** replica app (SQLite + rate limit in-memory)
- [ ] Log dibatasi (`logging` di compose sudah `max-size: 10m`)

## 9. Troubleshooting

| Gejala | Penyebab umum |
|---|---|
| Semua form POST → 403 | `CSRF_ORIGIN` tidak sama dengan origin publik |
| Situs tampil tanpa CSS | image dibangun tanpa stage `css`; cek `docker compose exec app ls -l public/style.css` |
| Data hilang setelah redeploy | volume tidak terpasang, atau sempat `docker compose down -v` |
| `permission denied` di uploads | pakai named volume (default), jangan bind-mount folder milik uid lain |
| Login berhasil tapi balik ke halaman login | `APP_URL` masih `http://` padahal diakses via HTTPS (cookie `secure`) |
| Container restart terus | `docker compose logs app` — biasanya `.env` kurang atau `DB_FILE` tidak writable |

Khusus Cloudflare Workers:

| Gejala | Penyebab umum |
|---|---|
| Semua form POST 403 | `vars.CSRF_ORIGIN` (atau `.dev.vars`) belum sama dengan origin |
| `D1_ERROR: no such table` | migrasi belum dijalankan (`d1:migrate:remote` / `d1:migrate:local`) |
| Login selalu gagal setelah pindah dari server | hash argon2 tidak bisa diverifikasi di Workers — reset password |
| Upload 500 / file hilang | binding `UPLOADS` salah atau bucket belum dibuat |
| Template "Failed to get template" | `bun run views:build` belum dijalankan sebelum deploy |
| 1102 Worker exceeded CPU limit | turunkan `PBKDF2_ITERATIONS`, atau pindah ke plan berbayar |
