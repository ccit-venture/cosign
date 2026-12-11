# Anchor composition — spike (bisa dites)

Status: **prototipe jalan di branch `feat/svg-multipart`**, belum di-commit.
Menggantikan asumsi §1 #4 di [`plan-svg-multipart.md`](./plan-svg-multipart.md)
("semua part wajib `viewBox` identik") dengan model **anchor**.

---

## 1. Kenapa anchor, bukan viewBox identik

Dengan aturan "semua part harus satu `viewBox`", posisi part ditentukan oleh
disiplin ekspor kreator. Begitu file di-crop atau artboard-nya beda 2px, upload
ditolak, dan informasi posisi hilang permanen (tidak bisa dipulihkan server).

Anchor memindahkan posisi menjadi **data**:

```
slot   → mount point di kanvas        (anchor_x, anchor_y)  ← fraksi 0..1
part   → titik tempel di gambarnya    (anchor_x, anchor_y)  ← fraksi 0..1
part   → lebar relatif ke kanvas      (width_ratio)         ← fraksi
```

Part diletakkan sehingga **titik tempelnya jatuh tepat di mount point slot**.
Karena semuanya fraksi, hasilnya sama di semua resolusi — kartu kecil, preview
studio, halaman publik, dan export canvas.

## 2. Model data

```sql
-- kanvas acuan per karya
ALTER TABLE karya ADD COLUMN view_box TEXT NOT NULL DEFAULT '0 0 900 1200';

CREATE TABLE karya_slots (
  id, karya_id, slot_key, label,
  z_index INTEGER,      -- urutan tumpukan
  swappable INTEGER,    -- 0 = pengunjung tidak boleh ganti
  anchor_x REAL, anchor_y REAL
);

ALTER TABLE karya_parts ADD COLUMN slot_id TEXT;
ALTER TABLE karya_parts ADD COLUMN anchor_x REAL, anchor_y REAL;
ALTER TABLE karya_parts ADD COLUMN width_ratio REAL;
ALTER TABLE karya_parts ADD COLUMN natural_w INTEGER, natural_h INTEGER;
ALTER TABLE karya_parts ADD COLUMN is_default INTEGER;
```

`karya_parts.kategori` **tetap** diisi (mirror `slot_key`) supaya kartu explore
dan profil yang lama tidak perlu diubah.

### Migrasi

`migrate()` menjalankan `backfillSlots()`:
- setiap part lama (`slot_id IS NULL`) dibuatkan slot sesuai `kategori`
  dengan preset layout lama (background = 100% cover, body = 60% bawah,
  head = 40% atas);
- baris terbaru per slot ditandai `is_default = 1`;
- hanya menyentuh baris `slot_id IS NULL` → idempoten, aman diulang.

## 3. Matematika layout

```
width_pct  = width_ratio × 100
height_pct = width_pct × (natural_h / natural_w) × (canvas_w / canvas_h)
left_pct   = slot.anchor_x × 100 − part.anchor_x × width_pct
top_pct    = slot.anchor_y × 100 − part.anchor_y × height_pct
```

Semua persen terhadap container, jadi view cukup menulis:

```html
<img src="/uploads/…" class="absolute object-contain"
     style="left: 32.5%; top: 14%; width: 35%; height: 30%; z-index: 30;">
```

Implementasi: `partLayout()` + `layersFor()` di `src/composition.ts`.

Contoh nyata dari demo (canvas 400×500):

| slot | mount | part | hasil |
|---|---|---|---|
| background | 50%,50% | 400×500 @100% | left 0%, top 0%, 100%×100% |
| legs | 50%,66% | 80×150 @20% | left 40%, top 66%, 20%×30% |
| body | 50%,44% | 140×130 @35% | left 32.5%, top 44%, 35%×26% |
| head | 50%,44% | 140×150 @35% | left 32.5%, top 14%, 35%×30% |
| hair | 50%,19% | 160×90 @40% | left 30%, top 1%, 40%×18% |

Perhatikan: `head.bottom = 14 + 30 = 44` = `body.top` = mount neck. Itulah
gunanya anchor — dua file dengan ukuran berbeda tetap nyambung.

## 4. Rute baru

Semua tetap form POST + PRG, owner-check dipertahankan.

| Route | Fungsi |
|---|---|
| `GET /studio/karya/:id/slots` | slot builder (preview + slot + varian) |
| `POST /studio/karya/:id/canvas` | set kanvas (`canvas_w`, `canvas_h`) |
| `POST /studio/karya/:id/slots` | tambah slot (label, z, mount, swappable) |
| `POST …/slots/:sid/edit` | ubah label / z / mount / swappable |
| `POST …/slots/:sid/delete` | hapus slot + semua file varian |
| `POST …/slots/:sid/parts` | **upload multi-file** + anchor + lebar |
| `POST …/slots/:sid/parts/:pid/default` | tandai varian default |
| `POST …/slots/:sid/parts/:pid/delete` | hapus satu varian (dulu **tidak ada**, UI menunjuk ke route kosong → 404) |
| `POST …/slots/:sid/parts/:pid/box` | re-anchor varian tanpa upload ulang |
| `POST /studio/karya/:id/layout` | simpan hasil drag/resize (satu form, banyak slot) |
| `POST /studio/karya/:id/slots/reorder` | urutan tumpukan (depan dulu), z dinormalkan |
| `POST /studio/karya/:id/layers/drop` | drag & drop: satu file = satu layer baru |

`…/toggle-lock` dan `…/parts/:pid/default` mengembalikan **fragmen kartu**
(200 + `HX-Trigger`) bila request membawa `HX-Request: true`, dan tetap 302 bila
tidak — jadi jalur tanpa JavaScript tidak berubah.
| `POST …/slots/:sid/toggle-lock` | lock/unlock tray pengunjung (satu klik) |

Route lama `POST /studio/karya/:id/parts` (satu file, `kategori`) **masih
jalan**: kategori dipetakan ke slot (dibuat otomatis) dengan preset lama.

## 4b. Editor kanvas (drag & resize)

Preview di slot builder sekarang bisa **diklik lalu digeser**, dengan **dua level**:

| Mode | Yang diedit | Efek |
|---|---|---|
| **This variant** (default) | `karya_parts.anchor_x/anchor_y` (+ `width_ratio` + `size_override`) | hanya varian yang sedang dipreview yang bergeser |
| **All variants** | `karya_slots.anchor_x/anchor_y` (+ `size_ratio`) | semua varian slot itu ikut bergeser |

Ini penting: `kaki-1` dan `kaki-2` boleh butuh posisi berbeda karena gambar &
crop-nya berbeda — dan posisi + skala badan di atasnya juga bisa berbeda.
Pisahkan: **mount point** (konsep level slot) vs **anchor varian** (level file).

Cara pakai:

- klik thumbnail varian dulu kalau mau menggeser varian tertentu, lalu pilih
  mode **This variant** dan drag
- pilih **All variants** lalu drag kalau yang salah adalah konsep slot-nya
  (misal semua kaki harus naik 3%)
- **drag titik emas** di sudut kanan-bawah → ubah lebar; di mode varian ini
  menulis `width_ratio` + `size_override = 1` (badge **custom** + tombol
  *Follow slot width again* untuk membatalkannya)
- **arrow keys** → geser 0.5% (Shift = 2%)
- **snap** (mode All variants): x didekatkan ke 50% atau ke mount point layer
  lain, muncul garis biru
- badge **unsaved** + tombol **Save layout**; menutup tab sebelum simpan
  memunculkan konfirmasi browser

### Presedensi lebar

```
part.size_override = 1  →  part.width_ratio
selain itu              →  slot.size_ratio ?? part.width_ratio ?? 1
```

Jadi resize level slot (`All variants`) diikuti semua varian yang belum
di-override, sementara varian yang sudah di-"custom" tetap sendiri.

### Tetap tanpa JSON API

Drag hanya menulis fraksi ke hidden input di `#layout-form`:

- `slot_<slotId>_x|y|size` (level slot)
- `part_<partId>_ax|ay|size` (level varian; `size` kosong = ikut slot lagi)

lalu **Save layout** mengirim satu form POST ke `POST /studio/karya/:id/layout`.
Controller mem-parse nama field, memverifikasi slot/part memang milik karya itu,
meng-clamp (`slot x,y` 0..1; `part ax,ay` −1..2 agar bagian yang ter-crop tetap
bisa ditempel; `size` 0.01..3), dan menyimpan. Tidak ada `fetch()`, tidak ada
route `/api/*`.

### Kenapa lebar pindah ke slot

Sebelumnya lebar hanya per-part (`karya_parts.width_ratio`). Kalau drag-resize
mengubah lebar per-part, tiap varian akan beda skala. Karena itu
`karya_slots.size_ratio` (nullable) sekarang menang; `part.width_ratio` tetap
dipakai sebagai fallback untuk data lama dan upload tanpa lebar eksplisit.
Resolusi: `slot.size_ratio ?? part.width_ratio ?? 1`.

Aspek per varian dibaca dari `naturalWidth/naturalHeight` di browser, sehingga
mengganti varian lewat thumbnail otomatis me-render ulang dengan rasio yang
benar (event `load` pada `<img>`).

## 4c. Urutan lapisan (layer order)

Panel **Layer order** di slot builder menampilkan tumpukan dari depan ke
belakang (baris paling atas = paling depan), seperti panel layer di Canva/Figma:

- **drag** baris untuk memindah urutan
- tombol **▲▼** untuk presisi (tanpa perlu drag)
- label `z` di tiap baris ikut diperbarui, dan preview kanvas langsung
  menampilkan urutan baru (sebelum disimpan)
- **Save order** mengirim satu form POST ke
  `POST /studio/karya/:id/slots/reorder` dengan `order=<id,id,…>` (depan dulu)

Controller memverifikasi bahwa semua id milik karya itu, mengabaikan id asing
dan duplikat, menambahkan slot yang tidak dikirim ke belakang, lalu menormalkan
ulang z-index menjadi `0, 10, 20, …` (jarak 10 supaya input z manual masih punya
ruang di antara tetangga).

Kalau ada perubahan posisi (drag) yang belum disimpan, menekan **Save order**
memunculkan konfirmasi karena submit hanya membawa urutan, bukan posisi.

Kalau hanya ada satu slot, panel ini tidak ditampilkan. Input z-index manual
tetap ada di "Slot settings" sebagai jalan tanpa JavaScript.

## 4d. Lock / unlock satu klik

"Lock" = `karya_slots.swappable = 0`: pengunjung hanya melihat varian default
dan tidak mendapat tray. Sebelumnya ini cuma checkbox di dalam "Slot settings".

Sekarang:

- tombol **Locked / Unlocked** di header tiap slot card (dengan ikon gembok,
  merah saat terkunci)
- ikon gembok kecil di setiap baris **Layer order** untuk aksi cepat
- keduanya `POST /studio/karya/:id/slots/:sid/toggle-lock` — tanpa JS, tanpa
  input tersembunyi, cukup satu klik
- flash mengonfirmasi: *"“Body” unlocked — visitors can swap this layer."*
- checkbox di "Slot settings" tetap ada untuk yang lebih suka form

Lock hanya membatasi pengunjung; pemilik tetap bisa drag, resize, mengganti
default, dan melihat semua varian di studio.

## 4e. Kenapa tidak ada perubahan yang hilang

Masalah nyata yang dilaporkan: drag layer, lalu klik **Unlock** → halaman reload
dan posisi hasil drag ikut hilang. Penyebabnya bukan PRG-nya, tapi karena form
lock hanya membawa field lock.

Perbaikan (tanpa library baru, tanpa JSON API, PRG tetap):

1. **Mirroring di klien.** `studio-canvas.js` mendenyutkan event `submit`
   (capture) di level dokumen. Untuk form apa pun di halaman builder selain
   `#layout-form`/`#order-form`, seluruh hidden input layout
   (`slot_*`, `part_*`) dan `order` disalin ke form yang sedang dikirim.
   Jadi satu klik Unlock mengirim **aksi + posisi + urutan** sekaligus.
2. **Satu request, dua hasil.** Controller memanggil `applyLayoutFields()` dan
   `applyOrderField()` lebih dulu di setiap route aksi (lock, upload, default,
   box, edit, delete, reorder), lalu menjalankan aksi aslinya. Satu POST, satu
   redirect.
3. **Tanpa JS pun tetap benar.** Kalau mirroring tidak jalan, route tetap
   berfungsi; yang hilang hanya posisi yang belum disimpan (perilaku lama).

Bug ikutan yang ketemu saat menguji: hidden input kosong (`value=""`, dipakai
untuk slot yang belum punya lebar level-slot) dulu di-parse sebagai `0`,
sehingga lebar layer jadi 1% dan komposisi rusak setelah menyimpan. Sekarang
field kosong = **tanpa perubahan** untuk level slot/anchor, sementara
`part_<id>_size` kosong tetap berarti "ikut lebar slot lagi". Ada tes regresi
khusus untuk ini.

### HTMX: seluruh builder jadi seamless

Awalnya hanya ★ default dan Lock. Setelah dipakai, semua aksi di builder
dibuat tanpa reload:

| Aksi | Respons | Efek |
|---|---|---|
| ★ set default | fragmen kartu | draft: kartu di-swap; kanvas ditambal via `cosign:variant` |
| Lock / Unlock | fragmen kartu | label tombol berubah |
| **Add layer** (nama saja) | kartu baru + hidden field OOB + event `cosign:layers` | kartu & chip muncul (chip dikloning klien), kanvas tidak berubah |
| **Add images** (upload ke layer) | kartu baru + hidden field OOB | varian muncul; jika jadi default, kanvas ditambal |
| **Drop images** ke kanvas | N kartu + hidden field OOB + event `cosign:layers` | kartu, chip, dan layer kanvas muncul, semuanya tanpa reload |
| **Delete image** | fragmen kartu + OOB hapus hidden field + event `cosign:part-removed` | varian hilang; kanvas ikut ganti (`cosign:variant`) atau dikosongkan (`cosign:layer-empty`) |
| **Delete layer** | OOB hapus kartu/chip/hidden field (`hx-swap="delete"`) | layer hilang dari kartu, strip, dan kanvas |
| **Save position** | `hx-post` + `hx-swap="none"` → `204` + toast | tidak reload, muncul toast "Position saved" |
| **Save order** | idem | toast "Layer order saved" |

Mekanismenya:

- **fragmen HTML**, bukan JSON (`renderFragment()`), template di
  `views/studio/partials/` (`slot-card`, `layer-chip`, `layout-inputs`);
- **kanvas tidak pernah di-swap** (state drag harus selamat). Layer baru
  dibuat di klien lewat `window.cosignCanvas.addLayer()` dari header
  `HX-Trigger`, memakai angka yang dikirim server;
- **OOB swap** (`hx-swap-oob="beforeend:#…"`) menambahkan chip strip dan hidden
  field layout untuk entitas baru, supaya "Save position"/"Save order" berikutnya
  tetap membawa state lengkap;
- **kasus kanvas kosong** (layer pertama) → `HX-Refresh: true`; tidak ada state
  untuk hilang, jadi reload penuh lebih sederhana;
- **jalur tanpa JavaScript tetap ada**: form yang sama punya
  `method="post" action="…"` dan controller membalas 302 bila tidak ada header
  `HX-Request`. Semua tes lama (PRG) tetap hijau.

## 4f. Builder versi "tanpa angka"

Umpan balik: audiensnya orang awam, jadi tidak boleh ada atribut persen yang
harus diisi, dan tidak boleh ada kontrol yang cuma "hiasan".

| Kebutuhan | Cara sekarang |
|---|---|
| tambah layer | **hanya nama** (default: paling depan, tengah, swappable) |
| isi gambar | **drag & drop file ke kanvas** → satu file = satu layer, nama dari nama file |
| tambah gambar ke layer | tombol **Add images** di kartu layer itu |
| posisi | drag di kanvas (menggeser gambar yang digenggam) |
| ukuran | tarik titik emas di sudut kanan-bawah |
| urutan depan/belakang | drag chip di strip atas kanvas |
| kunci | tombol **Swappable / Locked** |
| ganti nama | ikon pensil di kartu |
| simpan posisi | bar **Save position** yang muncul hanya setelah ada perubahan |

Yang **tidak ada** di UI (sengaja): input `anchor_x`, `anchor_y`, `z_index`,
`size_ratio`, `width_ratio`, checkbox swappable, panel "Advanced", badge anchor
`⚓ 50/100`, toggle "This image / All images", dan pill "Add images" di kanvas.
Semua angka itu hanya hidup sebagai hidden field.

Kenapa toggle mode dibuang: drag selalu menggeser gambar yang digenggam, jadi
tidak ada mode yang perlu dipilih. Kalau satu layer punya beberapa gambar,
masing-masing punya posisi sendiri — itu yang diharapkan orang awam.

### Hapus gambar & hapus layer

- **Hapus gambar**: `hx-post` → server balas fragmen kartu + `<span id="part-inputs-…" hx-swap-oob="delete">`
  untuk membuang hidden field-nya. Kalau gambar itu yang tampil di kanvas,
  `cosign:variant` mengirim default yang baru; kalau layer jadi kosong,
  `cosign:layer-removed` menghapus `<img>` dari kanvas.
- **Hapus layer**: `hx-swap="delete"` membuang kartunya, OOB menghapus chip strip
  dan hidden field slot, lalu event `cosign:layer-removed` membawa `partIds`.
- **Kegagalan OOB tidak boleh bikin UI basi.** Selain OOB, ada pembersihan di
  klien yang idempoten berdasarkan id: `part-inputs-<id>`, `slot-inputs-<id>`,
  `layer-chip-<id>`, lalu `window.cosignOrderSync()` menghitung ulang
  `order` dan tombol ◀ ▶. Ini yang membuat chip strip ikut hilang tanpa reload
  walau swap OOB tidak jalan di browser tertentu.
- Konfirmasi memakai **dialog standar proyek**, bukan `confirm()` bawaan browser:
  `views/partials/confirm-dialog.eta.html` (`<dialog>`) + `public/confirm-dialog.js`,
  dimuat di layout studio, homepage, dan admin. Cara pakai:
  - form HTMX: `hx-confirm="…"` (event `htmx:confirm` diintersep),
  - form biasa: `data-confirm="…"`,
  - ad-hoc: `window.cosignConfirm(message, label)` → `Promise<boolean>`.
  Tidak ada lagi `onsubmit="return confirm(...)"` / `onclick="confirm(...)"`.

### Posisi per varian, bukan per layer

Layer (`karya_slots`) hanya menyimpan *mount point*; **setiap varian
(`karya_parts`) punya anchor + lebar sendiri**, jadi kaki biru dan kaki kuning
boleh duduk di posisi berbeda. Itu sudah benar di DB, tapi di UI masih bocor di
dua tempat:

- **customizer publik**: `<img>` layer hanya berganti `src` saat pengunjung
  memilih varian lain, sehingga varian baru digambar di kotak varian lama.
  Sekarang tray membawa `data-left/top/width/height` per varian
  (`partLayout(part, slot, canvas)`) dan `customizer.js` menerapkannya.
- **builder**: sudah benar (drag mengubah anchor varian yang tampil) — sekarang
  dijaga oleh tes DOM `test/client.test.ts`.

Contoh nyata: dua varian `legs` punya kotak `left 30% / top 61%` dan
`left 50% / top 59.9%` — memilih yang kedua memindahkan gambarnya, bukan hanya
menukar gambar.

### Dua bug drag (ditemukan lewat tes DOM)

`test/client.test.ts` menjalankan `public/studio-canvas.js` di happy-dom
(potongan HTML asli + drag pointer tiruan), karena bug jenis ini tidak terlihat
dari tes HTTP:

1. **Klik thumbnail me-reset posisi.** Handler preview membaca `data-ax`/
   `data-ay` dari thumbnail — itu nilai render server terakhir, bukan hasil
   drag. Jadi urutan *drag varian A → klik B → klik A lagi* mengembalikan A ke
   tengah. Sekarang hidden field adalah sumber kebenaran, `data-*` hanya
   fallback.
2. **`data-part-id` di elemen kanvas tidak ikut berubah** saat preview diganti,
   sehingga DOM berbohong soal varian yang sedang tampil. Sekarang `apply()`
   ikut memperbarui `dataset.partId`.

### Varian yang sedang dipreview ikut tersimpan di URL

Drag mengubah **varian yang sedang tampil**, bukan default. Dulu setelah reload
kanvas menampilkan default lagi — jadi terlihat seperti "posisinya balik lagi"
padahal tersimpan (hanya pada varian lain). Sekarang:

- klik thumbnail → URL jadi `?preview=<partId>` (`history.replaceState`);
- server memakai part itu untuk layer di kanvas (`layersFor(..., previewId)`),
  jadi reload / pindah tab / Ctrl+S tetap menampilkan varian yang sama;
- border emas di kartu menandai varian yang **tampil**, bintang ★ tetap
  menandai **default**;
- kalau default diganti (event `cosign:variant`), parameter `preview` dibuang
  karena server sudah menentukan apa yang tampil;
- `?preview` divalidasi: part harus milik karya itu, kalau tidak → fallback ke
  default.

### Simpan tanpa reload + toast

`POST …/layout` dan `POST …/slots/reorder` menjawab **204** + header
`HX-Trigger: {"cosign:saved": {"scope": "layout"|"order", "message": "…"}}`
kalau request membawa `HX-Request`. Efeknya:

- halaman tidak reload; `public/toast.js` menampilkan toast di bottom-center
  (`views/partials/toast.eta.html`, dimuat di layout studio/homepage/admin);
- `public/studio-canvas.js` mendengar `cosign:saved-scope` → menghapus status
  *unsaved* dan menyembunyikan bar Save / tombol Save order;
- **Ctrl/Cmd + S** menyimpan susunan (atau toast "Nothing to save" kalau bersih),
  dan tidak lagi memicu dialog "Save page" browser;
- tanpa header `HX-Request` route tetap 302 (jalur no-JS).

Toast juga bisa dipanggil manual: `window.cosignToast("…")`.

### Tata letak

- strip **Front / back** di atas kanvas (chip bisa digeser horizontal bila
  banyak);
- kanvas `max-w-lg` di kolom kiri;
- hidden field layout + `#save-bar` supaya tidak memakan ruang saat belum
  ada perubahan;
- form drop tidak terlihat (hanya target drag & drop).

## 4g. Mode vector (ala blush.design) — prototipe

Dua mode sekarang hidup berdampingan per karya (`karya.render_mode`):

| | canvas | vector |
|---|---|---|
| Part | PNG/JPG | SVG |
| Posisi | anchor + mount (dihitung) | ditulis di dalam SVG (`transform` / artboard) |
| Ganti varian | ganti `src` + kotak | flip `<g display>` — nol request |
| Recolor | tidak mungkin | mungkin (presentation attributes) |
| Unduh | PNG | **SVG** |
| Kolom | `karya_parts.anchor_*`, `width_ratio` | `karya_parts.svg_markup` |

### Standar platform (yang diajarkan ke tim multimedia)

Empat langkah, tanpa menulis XML:

1. Satu artboard, canvas sama untuk semua layer (mis. 400×500).
2. Satu layer = satu file, ekspor `File → Save As → SVG`.
3. Nama file = nama layer: `head.svg`, `body.svg`, `legs.svg`.
4. Varian = akhiran angka: `head-2.svg`, `head3.svg` → masuk layer `head`.

Platform yang membungkus tiap file jadi `<g data-slot="head" data-part="head-2">`,
menggabungkan semuanya jadi **satu dokumen SVG**, dan menyimpan markup bersih di
`karya_parts.svg_markup`. Semua file harus satu viewBox; kalau beda, upload
ditolak dengan pesan yang menyebut viewBox yang diharapkan.

### Keamanan (gerbang wajib, sudah aktif)

`src/svg.ts` menolak: `<script>`, `<foreignObject>`, `<iframe>`, `<image>`,
`<style>`/`@import`, atribut `on*`, `javascript:`, DOCTYPE/ENTITY, dan referensi
`http(s)://`/`//`/`data:` — sebelum file disimpan. Atribut di luar allowlist
dibuang (termasuk namespace tool seperti `inkscape:`). Ada 15 tes payload jahat
+ tes bahwa ekspor asli tetap utuh.

### Halaman publik

`GET /karya/:id` untuk karya vector menyajikan **satu `<svg>` inline** (semua
layer + semua varian) sehingga:
- satu request menggambar seluruh komposisi;
- memilih varian = `display` flip di klien (`public/vector-customizer.js`);
- URL membawa pilihan: `?head=head2&legs=legs2` (bisa dibagikan);
- tombol **Download SVG** mengunduh dokumen gabungan (varian tersembunyi dibuang).

### Rute baru

| Route | Fungsi |
|---|---|
| `POST /studio/karya/:id/mode` | pindah `canvas` ⇄ `vector` (vector hanya jika semua part sudah SVG) |
| `POST /studio/karya/:id/layers/svg` | upload N file SVG, satu file = satu layer/varian |

## 5. File yang berubah

```
src/imagesize.ts          (baru) baca dimensi PNG/JPEG/GIF/WEBP/SVG tanpa dependency
src/db.ts                 skema karya_slots + kolom part + backfill idempoten
src/models/karya.model.ts slot CRUD, part per slot, default, re-box, viewBox
src/composition.ts        parseViewBox, partLayout, layersFor, slotGroups
src/controllers/karya.controller.ts  rute slot + upload multipart
views/studio/karya/slots.eta.html    (baru) slot builder
views/studio/karya/show.eta.html     preview anchored + link builder
views/homepage/karya.eta.html        layer loop + tray per slot
public/customizer.js      generik (tanpa nama slot), export via box DOM
public/studio-canvas.js   drag / resize / nudge + hidden inputs + klien HTMX
public/toast.js           toast standar (bottom-center)
public/confirm-dialog.js  dialog konfirmasi standar (<dialog>)
test/client.test.ts       tes DOM (happy-dom) untuk editor kanvas
scripts/seed-anchor-demo.ts          (baru) demo + PNG generator
test/anchor.test.ts       (baru) 17 tes: math, upload, owner guard, migrasi
```

## 6. Cara mengetes

```bash
bun run dev            # terminal 1
bun run dev:css        # terminal 2 (opsional, kalau mengubah class)

# buat akun lalu seed demo (10 PNG asli di demo-assets/makara/)
bun run seed:anchor <username>
```

Lalu buka `http://localhost:3000/studio/karya/<id>/slots`:

1. preview kanvas menampilkan background (belum ada varian lain)
2. upload `legs-1.png` + `legs-2.png` sekaligus ke slot **Legs** dengan
   anchor 50% / 0%, lebar 20%
3. upload `body-1.png` ke **Body** (swappable dimatikan)
4. upload 3 file head sekaligus ke **Head**, anchor 50% / 100%, lebar 35%
5. upload 2 hair ke **Hair**, anchor 50% / 100%, lebar 40%
6. klik salah satu thumbnail → layer berganti (preview studio)
7. geser layer di kanvas:
   - mode **This variant** → hanya varian yang tampil yang bergeser
     (klik thumbnail `legs-2` dulu, lalu drag)
   - mode **All variants** → seluruh slot bergeser
   - tarik titik emas untuk membesarkan; tekan **Save layout** → halaman publik
     ikut berubah
8. ubah tumpukan di panel **Layer order**: drag baris (misal `Legs` di atas
   `Body`) atau klik ▲▼, lalu **Save order** → urutan gambar di halaman publik
   ikut berubah
9. klik tombol **Locked** di header slot `Body` → langsung jadi **Unlocked** dan
   tray `Body` muncul di halaman publik; klik lagi untuk mengunci
10. buka `/karya/<id>`: tray hanya untuk slot swappable, **Body** menampilkan
   "Fixed by the creator", tombol *Download PNG* ikut memakai box yang sama
11. ★ pada thumbnail memindahkan default → halaman publik ikut berubah

`bun run seed:anchor <username> --fill` menyisipkan variannya langsung kalau
tidak mau upload manual.

## 7. Yang sudah diverifikasi

- `bun test` → 205 pass / 0 fail (25 tes SVG + vector) (4 tes DOM di `test/client.test.ts` + 62 tes
  anchor/editor,
  urutan layer, lock/unlock, "quick action tidak menghapus layout", alur tanpa
  angka, dan swap HTMX termasuk jalur no-JS + HX-Redirect).
- `bun run typecheck` bersih.
- Upload multipart sungguhan lewat HTTP (5 slot, 10 file, `curl -F`) →
  layer yang dihasilkan:
  `100%×100% z0`, `40%,66% 20%×30% z10`, `32.5%,44% 35%×26% z20`,
  `32.5%,14% 35%×30% z30`, `30%,1% 40%×18% z40`.
- Migrasi: karya lama (tanpa slot) tetap tampil dengan layout lama, dan
  `migrate()` dua kali tidak menduplikasi slot.

## 8. Yang belum dikerjakan (sengaja)

- **Kartu explore/profil** masih memakai `latestParts(kategori)` (1 layer per
  kategori), bukan seluruh stack anchor. Perlu ikut diubah kalau dianggap
  penting — datanya sudah ada (`slotGroups`).
- Editor kanvas belum punya **undo/redo**, **snap vertikal**, atau
  **rotasi/skew** (rotasi tidak perlu untuk komposisi part).
- Belum ada tombol "copy anchor ke semua varian slot ini" (berguna kalau satu
  varian sudah pas dan varian lain perlu disamakan).
- Kartu explore masih 1 layer per kategori (lihat di atas).
- **SVG belum diterima.** `saveImage()` masih whitelist raster, jadi tidak ada
  masalah sanitasi SVG — begitu SVG masuk, §5 di rencana lama wajib dikerjakan
  lebih dulu.
- **Recolor palet** belum ada (butuh inline SVG + sanitasi).
- **Export SVG gabungan** belum ada; baru PNG via canvas.
- **Thumbnail server-side** (resvg) belum perlu karena kartu masih 1 layer.
- Drag/reorder: urutan lapisan diatur lewat angka `z_index`.
