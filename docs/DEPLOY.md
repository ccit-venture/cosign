# Deploy CoSign

Panduan menjalankan CoSign di server. Ringkas: **Docker Compose + SQLite sudah
siap dipakai**. **Cloudflare Workers + D1 belum** — alasannya di
[§6](#6-cloudflare-workers--d1-belum-didukung).

## 0. Pilihan platform

| Target | Status | Catatan |
|---|---|---|
| Docker Compose (VPS) | ✅ siap | jalur utama, dokumen ini |
| Bun + systemd (tanpa Docker) | ✅ siap | [§5](#5-alternatif-tanpa-docker-systemd) |
| Cloudflare Workers + D1 | ❌ belum | data layer masih sinkron, butuh refactor ([§6](#6-cloudflare-workers--d1-belum-didukung)) |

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

Catatan: folder upload **hardcoded** `uploads/` relatif ke working directory
(`src/uploads.ts`), jadi jangan pindahkan mount-nya tanpa mengubah kode. Semua
path juga relatif terhadap CWD — container sudah berjalan di `/app`.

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

## 6. Cloudflare Workers + D1 (belum didukung)

Runtime Workers **tidak punya** `bun:sqlite`, filesystem, dan argon2 — sementara
aplikasi ini bergantung pada ketiganya. Jadi target Workers + D1 bukan sekadar
ganti koneksi DB: perlu refactor.

**Yang sudah portabel:** routing Hono, template Eta (`eta.render` murni JS),
`hono/csrf`, `secureHeaders`, seluruh view/partial.

**Blocker dan perbaikannya:**

| Blocker | Lokasi | Kenapa gagal di Workers | Perbaikan |
|---|---|---|---|
| Data layer sinkron | `src/db.ts`, 7 file `src/models/*.ts` (±157 query `.query/.run/.get/.all`) | D1 hanya punya API **async**; ±170 call-site di controller/middleware memanggil model secara sinkron | jadikan semua method model `async` + adapter D1; `await` di seluruh call-site |
| Upload ke disk | `src/uploads.ts`, `Bun.write` ×6 & `unlinkSync`/`existsSync` di `karya.controller.ts` & `settings.controller.ts` | Workers tidak punya filesystem | abstraksi `Storage` (disk ⇄ R2), URL `/uploads/*` dilayani dari R2 |
| Hash password argon2 | `src/models/user.model.ts:103,254` (`Bun.password`) | argon2 tidak tersedia di Workers | PBKDF2 (Web Crypto) + rehash saat login sukses; akun lama tetap jalan |
| Static & entrypoint | `src/app.ts` (`hono/bun` `serveStatic`), `src/index.ts` (bentuk `Bun.serve`), `src/view.ts` (`env` dari `bun`) | API khusus Bun | `assets` binding / `hono/cloudflare-workers` + `export default { fetch }` |
| Rate limit | `src/middleware/rate-limit.middleware.ts` | memori per-isolate, tidak konsisten | Durable Object / KV / Cloudflare Rate Limiting |
| Migrasi skema | `supabase/migrations/001_init.sql` | dialek Supabase | migrasi versi D1 (`wrangler d1 migrations`) |

**Urutan refactor yang disarankan** (satu PR per langkah, test tetap hijau):

1. `src/models/*` jadi `async` + interface `SqlDriver`; implementasi SQLite
   membungkus API sinkron, jadi `bun test` dan deploy Docker tidak berubah.
2. Tambah `D1Driver` + jalankan di `wrangler dev` (D1 lokal) sampai test web
   lulus.
3. Abstraksi storage: disk (sekarang) vs R2.
4. Provider password + entrypoint Workers (`src/worker.ts`) + migrasi D1.

Target konfigurasi **setelah** refactor di atas (belum bisa dipakai sekarang):

```toml
# wrangler.toml — ilustrasi target, belum fungsional
name = "cosign"
main = "src/worker.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "DB"
database_name = "cosign"
database_id = "<id>"

[[r2_buckets]]
binding = "UPLOADS"
bucket_name = "cosign-uploads"
```

**Alternatif yang jalan hari ini di Cloudflare:** jalankan image Docker yang
sama lewat Cloudflare Containers (butuh volume persisten untuk `/app/data` dan
`/app/uploads`) — verifikasi dulu batasan volume & biayanya. Untuk traffic
kecil–menengah, VM murah + Compose (§3) jauh lebih sederhana.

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
- [ ] Upload 1 karya + 1 part berhasil (volume `cosign-uploads` terisi)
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
