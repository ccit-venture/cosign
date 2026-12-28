# Analisis Flow Upload Asset 2D — CoSign vs blush.design

Branch: `feat/analyze-2d-asset-upload`
Status: analisis + perbaikan upload multi-varian & wiring kanvas (lihat diff branch).
Referensi library dicek via Context7: Hono (`parseBody`, `bodyLimit`) dan htmx
(`hx-encoding`, `hx-swap`, `HX-Trigger`, upload progress).

---

## 1. Flow saat ini (end-to-end)

### 1.1 Buat work

- `GET /studio/works/new` → form title, category, description, type `2d|3d`
  (`views/studio/works/new.eta.html`).
- `POST /studio/works` (`src/controllers/work.controller.ts:344`) →
  `WorkModel.create()` → redirect `302 /studio/works/:id`.
- Work 2D langsung dibuat dengan `status = 'published'`, `view_box = '0 0 900 1200'`,
  `render_mode = 'canvas'` (`src/data/schema.ts`).

### 1.2 Upload aset 2D — ada 4 jalur

| Jalur | Endpoint | UI | Perilaku |
|---|---|---|---|
| A. Legacy per-category | `POST /studio/works/:id/parts` (`work.controller.ts:1534`) | `views/studio/works/show.eta.html` | 1 file per submit, category tetap `head|body|background`. Slot dibuat otomatis dari preset `CATEGORY_PRESETS` bila belum ada. |
| B. Drop ke kanvas | `POST /studio/works/:id/layers/drop` (`work.controller.ts:989`) | `views/studio/works/slots.eta.html` + `public/studio-canvas.js` | Multi-file HANYA lewat drag & drop (input hidden). **1 file = 1 layer/slot baru**, nama layer dari nama file. |
| C. Variasi per-slot | `POST /studio/works/:id/slots/:sid/parts` (`work.controller.ts:1326`) | `views/studio/partials/slot-card.eta.html` | Multi-file (`multiple`), maks 10 file/request, 20 varian/slot. File pertama jadi `is_default` bila slot belum punya default. |
| D. Vector (2D SVG) | `POST /studio/works/:id/layers/svg` (`work.controller.ts:888`) | form terpisah saat `render_mode = vector` | Multi-SVG, `sanitizeSvg()` allowlist, wajib `viewBox` sama, nama `layer.varian.svg`, prefix angka = urutan z. Sukses → `render_mode = vector`. |

Urutan internal semua jalur raster (A/B/C):

1. `bodyLimit` (A: 21 MB; B/C: `MAX_MULTI_BODY` ≈ 31.5 MB) sebelum `parseBody()`.
2. Owner check `isOwner(item, userId)`.
3. `parseBody({ all: true })` untuk field file berulang (sesuai docs Hono:
   tanpa `all: true` file berulang tidak jadi array).
4. Filter `File` dengan `size > 0`.
5. `saveImage()` (`src/uploads.ts:21`): whitelist MIME
   `image/jpeg|png|gif|webp` (ekstensi dari MIME, bukan nama file), maks 20 MB,
   path `uploads/<uuid>.<ext>`.
6. `readImageSize()` → `natural_w/natural_h` (`src/imagesize.ts`).
7. `putUploadFile()` → storage aktif (disk/R2) → `uploadExists()` verifikasi.
8. Tulis DB: `work.addSlot()` (bila perlu) + `work.addPart()`; default dihitung
   dari `partsBySlot()`.
9. Respons:
   - Non-HTMX: flash + `302` redirect (PRG).
   - HTMX: fragmen `slot-card` + OOB `layout-inputs` (`#layout-form`), header
     `HX-Trigger` `cosign:layers` / `cosign:variant`; `studio-canvas.js`
     menambal elemen kanvas tanpa swap `#compose` (state drag aman).

### 1.3 Atur posisi, ukuran, urutan, canvas

- `GET /studio/works/:id/slots` merender layer via `slotGroups()` / `layersFor()` /
  `partLayout()` (`src/composition.ts`). Posisi = persen relatif terhadap
  container (`width`, `height`, `left`, `top` dari anchor slot + anchor part).
- Drag / resize (`public/studio-canvas.js`): hanya menulis angka ke hidden input
  `slot_<id>_x|y|size`, `part_<id>_ax|ay|size|override` di `#layout-form`.
- `POST /studio/works/:id/layout` (`work.controller.ts:751`) →
  `applyLayoutFields()` (clamp), HTMX → `204` + `HX-Trigger cosign:saved`.
  Semua form lain di halaman builder ikut "mirror" hidden input ini saat submit
  (`studio-canvas.js` bagian capture submit) supaya drag yang belum disimpan tidak hilang.
- Urutan tumpukan: strip depan/belakang → `POST /slots/reorder` →
  `reorderSlots()` (`z_index = (n-1-index) * 10`).
- Ukuran kanvas: `POST /studio/works/:id/canvas` (`work.controller.ts:789`)
  menerima `canvas_w/h` (1..10000) → `setViewBox()`. **Route ini tidak punya UI
  di template mana pun** (tidak ada form `canvas_w` di `views/`).

### 1.4 Kurasi

- `POST .../parts/:pid/default` → `setDefaultPart()` (transaksi: clear default
  sibling lalu set satu default).
- `POST .../slots/:sid/toggle-lock` → `swappable` 0/1.
- Hapus part/slot/work → hapus baris DB + `removeUpload()` file fisik
  (`WorkModel.delete()` transaksi untuk semua tabel turunan).
- Guard batas: `MAX_SLOTS = 12`, `MAX_VARIANTS = 20`, `MAX_MULTI_FILES = 10`.

### 1.5 Publik & selesai

- `GET /works/:id` (`workPublicController`, `work.controller.ts:1697`):
  - `render_mode = vector` → `masterDocument()` + `buildMasterSvg()` +
    `selectVariants()` + thumbnail per varian (`src/svg.ts`).
  - canvas → `latestParts()` untuk kartu, `layersFor()` untuk komposisi,
    `tray = slotGroups()` berisi box per varian.
- View `views/homepage/work.eta.html` + `public/customizer.js`:
  - klik `.part-thumb` → ganti `src` + box (`left/top/width/height`),
  - checkbox `.layer-toggle` → show/hide,
  - slot `swappable = 0` → hanya default yang tampil,
  - tombol `Download PNG` → render ulang ke `<canvas>` sisi klien lalu unduh.
- Kartu explore/profile memakai `latestParts()` (gambar terbaru per kategori) —
  bukan default part slot, berbeda dari halaman publik.

---

## 2. Catatan Context7 (kesesuaian dengan docs)

| Topik | Docs | Kondisi kode |
|---|---|---|
| Hono `parseBody({ all: true })` untuk field file berulang | Sesuai; default `all: false` | Sudah benar di `/layers/svg`, `/layers/drop`, `/slots/:sid/parts`, `/3d`; jalur single `parseBody()` aman. |
| Hono `bodyLimit` harus sebelum `parseBody()` | Middleware cek `Content-Length`, fallback baca stream sampai batas | Sudah dipasang sebelum handler memanggil `parseBody()`. |
| bodyLimit `onError` | Bebas mengembalikan response apa pun | **Masih `redirect(302)` untuk semua jalur, termasuk request HTMX.** htmx akan mengikuti 302 lewat XHR; seharusnya `HX-Redirect` (sudah ada helper `failRedirect`). |
| htmx file upload | Wajib `hx-encoding="multipart/form-data"` | Ada di `#drop-form` dan form `Add images` slot-card. `#svg-form` sengaja form POST biasa. |
| htmx swap + OOB + `HX-Trigger` | Didukung; `beforeend` / `outerHTML` / `none` | Dipakai benar; `#compose` tidak pernah di-swap. |
| htmx upload progress | Event `htmx:xhr:progress` | Belum dipakai (tidak ada progress bar / disabled state selama upload besar). |

---

## 3. Temuan / risiko (dinilai dari kode)

### P0 — fungsional & konsistensi

1. **Dua UI upload yang saling tumpang tindih.**
   `show.eta.html` (kategori tetap, reload penuh) dan `slots.eta.html`
   (layer dinamis, HTMX). Work yang dibuat lewat jalur lama bisa punya slot
   `head/body/background`; upload lewat builder bisa menambah slot baru dengan
   key sama/berbeda. Ini menjauh dari konsep blush.design yang satu koleksi =
   satu artboard dengan layer bebas.
2. **Drop selalu membuat layer baru per file.**
   Drop `head-blonde.png` + `head-brown.png` → dua layer terpisah, bukan satu
   slot `head` dengan dua varian (padahal mode vector sudah mem-parsing nama
   `head.gold.svg`). Untuk mencapai blush-like "satu part banyak varian", drop
   perlu aturan penamaan atau target slot.
3. **Error hilang di jalur HTMX.**
   `flashError()` di `/layers/drop` dan `/slots/:sid/parts` lalu respons 200
   fragmen; flash baru muncul di navigasi berikutnya. `bodyLimit.onError` juga
   302, bukan `HX-Redirect`. Akibatnya upload gagal bisa terlihat seperti sukses.
4. **Tidak ada UI ukuran kanvas.**
   `POST /canvas` ada tapi orphan. Semua work mulai dari 900×1200; gambar
   berbeda rasio diletakkan `anchor 0.5/0.5` dengan lebar natural width / 900.
   blush.design: artboard mengikuti artwork.
5. **Work 2D langsung `published`.**
   Belum ada draft/publish gate; work tanpa part tetap bisa muncul di explore
   (list publik hanya filter `status='published'` dan user aktif).

### P1 — parity blush.design

6. **Drop tidak dibatasi jumlah file/varian.** `MAX_MULTI_FILES` dan
   `MAX_VARIANTS` hanya dicek di `/slots/:sid/parts`; `/layers/drop` hanya
   berhenti saat slot mencapai 12 (file berlebih diabaikan tanpa pesan jelas
   pada jalur HTMX).
7. **Tidak ada progress upload / state uploading** (htmx:`xhr:progress`).
8. **Kartu publik memakai `latestParts()`** (part terbaru per `category`),
   sedangkan halaman detail memakai default slot. Kartu dan detail bisa
   menampilkan varian berbeda; seharusnya default slot.
9. **Tidak ada optimasi gambar / batas dimensi.** 20 MB hanya batas byte;
   PNG decompression bomb tetap lolos. `saveImage()` percaya MIME deklarasi
   klien; sebaiknya sniff magic bytes (`src/imagesize.ts` sudah bisa baca
   header) + batas `natural_w/h`. Tidak ada thumbnail/WebP turunan untuk tray.
10. **Preview tray publik statis** — varian hanya di-swap via JS tanpa update
    URL/state; vector mode sudah mendukung `?slot=varian`, canvas mode belum.
    Export PNG hanya sisi klien (tidak ada export SVG untuk mode canvas).

### P2 — ketahanan

11. **Memori Worker:** `parseBody()` menahan seluruh body multipart (cap 31.5 MB
    untuk multi). Aman untuk file kecil, tapi upload pack besar akan OOM /
    ditolak. Stream ke R2 atau upload per-file dari klien adalah jalur upgrade.
12. **Orphan file:** urutan `putUploadFile()` lalu `addPart()`; jika insert DB
    gagal di tengah loop, file yang sudah tersimpan tidak dibersihkan (cleanup
    hanya saat `added === 0`).
13. **Dua runtime** sudah konsisten lewat abstraksi storage; tidak ada `fs`/`Bun`
    di kode bersama.

---

## 4. Perbandingan dengan blush.design (hasil yang diinginkan)

Catatan: `https://blush.design/` mengembalikan HTTP 429 saat dianalisis, jadi
pembanding memakai konsep produk blush + dokumen internal
`docs/plan-svg-multipart.md`.

| Aspek | blush.design | CoSign sekarang |
|---|---|---|
| Model konten | Satu collection/artboard, layer bebas, tiap layer banyak varian | Sudah ada `work_slots` + `work_parts` + varian; tetapi masih ada jalur legacy 3 kategori |
| Upload | Kreator mengunggah pack; sistem mengelompokkan layer/varian | Drop 1 file = 1 layer; varian harus lewat kartu slot satu per satu / multi lalu pilih default |
| Kanvas | Mengikuti artboard artwork | Default 900×1200, route ubah ukuran tanpa UI |
| Customizer | Tray per layer, swap varian, toggle visibilitas, export | Sudah ada (`customizer.js`), tray & swap & toggle & PNG |
| Publish | Draft → publish, karya lengkap | Langsung published walau kosong |
| Umpan balik | Loading/progress jelas, error di tempat | Error HTMX bisa hilang, tanpa progress |
| Kartu galeri | Konsisten dengan komposisi default | Kartu pakai `latestParts()`, detail pakai default |

---

## 5. Rekomendasi prioritas

1. **Satukan UI:** jadikan `slots` sebagai satu-satunya builder 2D; arahkan
   `show.eta.html` ke builder atau sisakan sebagai ringkasan read-only. Hapus
   ketergantungan `PART_CATEGORY` untuk upload baru (tetap pertahankan alias legacy).
2. **Perbaiki jalur HTMX:** error upload → `HX-Redirect` atau fragmen error +
   `cosign:toast`; bungkus `bodyLimit.onError` dengan `failRedirect`; jangan
   set flash tanpa jalur tampil.
3. **Artboard otomatis + UI kanvas:** isi `view_box` dari gambar pertama yang
   diunggah (atau tampilkan input `canvas_w/h` di builder).
4. **Grouping upload ala blush:** parse nama file (`slot.varian.png` atau
   `slot-varian.png`) saat drop, atau sediakan pilihan slot target sebelum drop;
   buat satu slot + banyak varian.
5. **Publish gate:** tambah status draft/published (atau syarat minimal 1 layer
   berisi) sebelum muncul di explore/profile.
6. **Konsistensi kartu:** ganti `latestParts()` dengan default part per slot di
   `withComposition()` / kartu.
7. **Hardening upload:** batas `MAX_MULTI_FILES`/`MAX_VARIANTS` di semua jalur,
   validasi magic bytes + batas dimensi, progress bar htmx, cleanup file saat
   insert DB gagal.

---

## 6. Verifikasi

`bun run test` dijalankan di branch ini: **266 pass, 2 fail, 1 error**.
Kegagalan tidak terkait flow upload:
- `test/client.test.ts`: package `happy-dom` tidak terpasang di environment.
- `test/generated.test.ts`: `migrations/d1/0001_init.sql` tidak sinkron dengan
  `src/data/schema.ts` (belum di-regenerate).
