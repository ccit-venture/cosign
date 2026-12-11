import { env } from "bun";
import { mkdirSync, writeFileSync } from "fs";
import { deflateSync } from "node:zlib";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { migrate } from "../src/data/migrate";
import { KaryaModel } from "../src/models/karya.model";

/**
 * Anchor-composition demo seeder.
 *
 *   bun run seed:anchor <username>          → karya + slots + PNGs in demo-assets/
 *   bun run seed:anchor <username> --fill   → also insert the variants directly
 *
 * The generated PNGs are real files you can upload through the studio UI, so
 * the whole multipart/anchor path can be tested by hand.
 *
 * Character plan (canvas 400 × 500):
 *   background z0   full canvas
 *   legs       z10  image 80×150,  anchor top-centre   → mount (50%, 66%)
 *   body       z20  image 140×130, anchor top-centre   → mount (50%, 44%) locked
 *   head       z30  image 140×150, anchor bottom-centre→ mount (50%, 44%)
 *   hair       z40  image 160×90,  anchor bottom-centre→ mount (50%, 19%)
 */

const CANVAS_W = 400;
const CANVAS_H = 500;
const OUT_DIR = "demo-assets/makara";

const [username, ...flags] = process.argv.slice(2);
const fill = flags.includes("--fill");

if (!username) {
  console.error("Usage: bun run seed:anchor <username> [--fill]");
  process.exit(1);
}

// --- tiny raster + PNG encoder (no dependencies) -------------------------

type Rgba = [number, number, number, number];

class Bitmap {
  readonly pixels: Uint8Array;
  constructor(readonly width: number, readonly height: number) {
    this.pixels = new Uint8Array(width * height * 4); // fully transparent
  }

  private blend(x: number, y: number, color: Rgba) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    const [r, g, b, a] = color;
    if (a === 255) {
      this.pixels[i] = r;
      this.pixels[i + 1] = g;
      this.pixels[i + 2] = b;
      this.pixels[i + 3] = 255;
      return;
    }
    const sa = a / 255;
    const da = this.pixels[i + 3]! / 255;
    const oa = sa + da * (1 - sa);
    if (oa === 0) return;
    const mix = (src: number, dst: number) => Math.round((src * sa + dst * da * (1 - sa)) / oa);
    this.pixels[i] = mix(r, this.pixels[i]!);
    this.pixels[i + 1] = mix(g, this.pixels[i + 1]!);
    this.pixels[i + 2] = mix(b, this.pixels[i + 2]!);
    this.pixels[i + 3] = Math.round(oa * 255);
  }

  rect(x: number, y: number, w: number, h: number, color: Rgba, radius = 0) {
    for (let py = Math.floor(y); py < y + h; py++) {
      for (let px = Math.floor(x); px < x + w; px++) {
        if (radius > 0) {
          const dx = Math.min(px - x, x + w - 1 - px);
          const dy = Math.min(py - y, y + h - 1 - py);
          if (dx < radius && dy < radius) {
            const cx = dx - radius + 0.5;
            const cy = dy - radius + 0.5;
            if (cx * cx + cy * cy > radius * radius) continue;
          }
        }
        this.blend(px, py, color);
      }
    }
    return this;
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, color: Rgba) {
    for (let py = Math.floor(cy - ry); py <= cy + ry; py++) {
      for (let px = Math.floor(cx - rx); px <= cx + rx; px++) {
        const dx = (px + 0.5 - cx) / rx;
        const dy = (py + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.blend(px, py, color);
      }
    }
    return this;
  }

  /** PNG (RGBA, 8-bit, no interlace). */
  toPng(): Uint8Array {
    const raw = new Uint8Array((this.width * 4 + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      const rowStart = y * (this.width * 4 + 1);
      raw[rowStart] = 0; // filter: none
      raw.set(this.pixels.subarray(y * this.width * 4, (y + 1) * this.width * 4), rowStart + 1);
    }

    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, this.width);
    view.setUint32(4, this.height);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // truecolour + alpha
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = new Uint8Array(deflateSync(raw));
    return concat([
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", idat),
      chunk("IEND", new Uint8Array(0)),
    ]);
  }
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// --- the demo character --------------------------------------------------

const INK: Rgba = [31, 42, 68, 255];
const SKIN: Rgba = [255, 217, 179, 255];
const CREAM: Rgba = [253, 243, 215, 255];
const SKY: Rgba = [207, 227, 255, 255];
const NAVY: Rgba = [44, 58, 92, 255];
const GOLD: Rgba = [232, 161, 0, 255];
const WHITE: Rgba = [255, 255, 255, 255];

const VARIANTS: Array<{
  slot: string;
  file: string;
  image: () => Bitmap;
}> = [
  {
    slot: "background",
    file: "background-1.png",
    image: () => new Bitmap(CANVAS_W, CANVAS_H).rect(0, 0, CANVAS_W, CANVAS_H, CREAM),
  },
  {
    slot: "background",
    file: "background-2.png",
    image: () =>
      new Bitmap(CANVAS_W, CANVAS_H)
        .rect(0, 0, CANVAS_W, CANVAS_H, SKY)
        .ellipse(200, 180, 140, 140, [255, 255, 255, 160]),
  },
  {
    slot: "legs",
    file: "legs-1.png",
    image: () =>
      new Bitmap(80, 150)
        .rect(6, 0, 26, 130, INK, 10)
        .rect(48, 0, 26, 130, INK, 10)
        .rect(0, 126, 38, 18, INK, 8)
        .rect(42, 126, 38, 18, INK, 8),
  },
  {
    slot: "legs",
    file: "legs-2.png",
    image: () =>
      new Bitmap(80, 150)
        .rect(10, 0, 30, 120, GOLD, 10)
        .rect(44, 0, 30, 120, GOLD, 10)
        .rect(0, 116, 42, 20, NAVY, 8)
        .rect(42, 116, 38, 20, NAVY, 8),
  },
  {
    slot: "body",
    file: "body-1.png",
    image: () => new Bitmap(140, 130).rect(0, 0, 140, 130, NAVY, 20),
  },
  {
    slot: "head",
    file: "head-1.png",
    image: () =>
      new Bitmap(140, 150)
        .ellipse(70, 78, 62, 70, SKIN)
        .ellipse(50, 70, 7, 7, INK)
        .ellipse(90, 70, 7, 7, INK)
        .rect(56, 104, 28, 5, INK, 2),
  },
  {
    slot: "head",
    file: "head-2.png",
    image: () =>
      new Bitmap(140, 150)
        .ellipse(70, 78, 62, 70, GOLD)
        .ellipse(50, 70, 7, 7, INK)
        .ellipse(90, 70, 7, 7, INK),
  },
  {
    slot: "head",
    file: "head-3.png",
    image: () =>
      new Bitmap(140, 150)
        .rect(8, 20, 124, 124, [58, 74, 112, 255], 34)
        .ellipse(50, 82, 8, 8, WHITE)
        .ellipse(90, 82, 8, 8, WHITE),
  },
  {
    slot: "hair",
    file: "hair-1.png",
    image: () => new Bitmap(160, 90).ellipse(80, 62, 78, 58, INK),
  },
  {
    slot: "hair",
    file: "hair-2.png",
    image: () => new Bitmap(160, 90).ellipse(80, 62, 78, 58, GOLD),
  },
];

const SLOTS: Array<{
  key: string;
  label: string;
  z: number;
  swappable: number;
  mount: [number, number];
  anchor: [number, number];
  widthRatio: number;
}> = [
  { key: "background", label: "Background", z: 0, swappable: 1, mount: [0.5, 0.5], anchor: [0.5, 0.5], widthRatio: 1 },
  { key: "legs", label: "Legs", z: 10, swappable: 1, mount: [0.5, 0.66], anchor: [0.5, 0], widthRatio: 0.2 },
  { key: "body", label: "Body", z: 20, swappable: 0, mount: [0.5, 0.44], anchor: [0.5, 0], widthRatio: 0.35 },
  { key: "head", label: "Head", z: 30, swappable: 1, mount: [0.5, 0.44], anchor: [0.5, 1], widthRatio: 0.35 },
  { key: "hair", label: "Hair", z: 40, swappable: 1, mount: [0.5, 0.19], anchor: [0.5, 1], widthRatio: 0.4 },
];

// --- run ----------------------------------------------------------------

const driver = BunSqliteDriver.open(env.DB_FILE || "data/app.db");
await migrate(driver);

const user = await driver.get<{ id: string; username: string }>(
  "SELECT id, username FROM users WHERE username = ?",
  [username]
);
if (!user) {
  console.error(`✖ User "${username}" not found. Register the account first.`);
  process.exit(1);
}

const karya = new KaryaModel(driver);
const existing = await driver.get<{ id: string }>(
  "SELECT id FROM karya WHERE user_id = ? AND judul = ?",
  [user.id, "Makara Character"]
);
if (existing) {
  console.log(`• Work already exists: /studio/karya/${existing.id}/slots`);
  process.exit(0);
}

const karyaId = await karya.create({
  userId: user.id,
  judul: "Makara Character",
  deskripsi: "Demo seeded for the anchor/multipart spike — swap head, hair and legs.",
  kategori: "illustration",
});
await karya.setViewBox(karyaId, `0 0 ${CANVAS_W} ${CANVAS_H}`);

const slotIds = new Map<string, string>();
for (const slot of SLOTS) {
  slotIds.set(
    slot.key,
    await karya.addSlot({
      karyaId,
      slotKey: slot.key,
      label: slot.label,
      zIndex: slot.z,
      swappable: slot.swappable,
      anchorX: slot.mount[0],
      anchorY: slot.mount[1],
    })
  );
}

mkdirSync(OUT_DIR, { recursive: true });
const written: string[] = [];
for (const variant of VARIANTS) {
  const path = `${OUT_DIR}/${variant.file}`;
  const png = variant.image().toPng();
  writeFileSync(path, png);
  written.push(path);

  if (!fill) continue;
  const stored = `uploads/${crypto.randomUUID()}.png`;
  const bitmap = variant.image();
  writeFileSync(stored, png);
  const slot = SLOTS.find((s) => s.key === variant.slot)!;
  const alreadyDefault = (await karya.partsBySlot(slotIds.get(slot.key)!)).some(
    (p) => p.is_default === 1
  );
  await karya.addPart({
    karyaId,
    kategori: slot.key,
    mediaPath: stored,
    mediaType: "image/png",
    slotId: slotIds.get(slot.key)!,
    anchorX: slot.anchor[0],
    anchorY: slot.anchor[1],
    widthRatio: slot.widthRatio,
    naturalW: bitmap.width,
    naturalH: bitmap.height,
    isDefault: !alreadyDefault,
  });
}

console.log(`✔ Created "Makara Character" for @${user.username}`);
console.log(`  slot builder : http://localhost:3000/studio/karya/${karyaId}/slots`);
console.log(`  public page  : http://localhost:3000/karya/${karyaId}`);
console.log(`  PNGs to upload (${written.length}):`);
for (const path of written) console.log(`    ${path}`);
if (fill) console.log("  → variants inserted directly (--fill)");
else console.log("  → upload them through the slot builder to exercise the real path");
