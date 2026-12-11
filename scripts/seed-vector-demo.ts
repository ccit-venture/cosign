import { env } from "bun";
import { mkdirSync, writeFileSync } from "fs";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { migrate } from "../src/data/migrate";
import { KaryaModel } from "../src/models/karya.model";
import { buildMasterSvg, sanitizeSvg, wrapAsComponent } from "../src/svg";
import { PACK, PACK_HEIGHT, PACK_WIDTH } from "../src/vector-sample-pack";

/**
 * Vector (Blush-style) sample pack for the multimedia design team.
 *
 *   bun run seed:vector <username>          → writes the SVG pack only
 *   bun run seed:vector <username> --fill   → also creates the demo work
 *
 * The pack is the reference implementation of our export standard: one
 * artboard, one file per layer, drawing already at its final position, file
 * name = layer + variant, numeric prefix = stacking order.
 */

const W = PACK_WIDTH;
const H = PACK_HEIGHT;
const OUT_DIR = "demo-assets/vector";

const [username, ...flags] = process.argv.slice(2);
const fill = flags.includes("--fill");

if (!username && fill) {
  console.error("Usage: bun run seed:vector <username> [--fill]");
  process.exit(1);
}

// --- always write the pack (the team can upload it by hand) ---------------

mkdirSync(OUT_DIR, { recursive: true });
for (const [name, content] of Object.entries(PACK)) {
  writeFileSync(`${OUT_DIR}/${name}`, content);
}
console.log(`✔ ${Object.keys(PACK).length} file SVG ditulis ke ${OUT_DIR}/`);
console.log("  Standar: artboard 400×500, satu file per layer, prefix angka = urutan.");

if (!fill) {
  console.log("\nUpload manual: Studio → karya baru → Switch to vector mode → Add SVG layers.");
  process.exit(0);
}

// --- optional: create the demo work and insert the parts -----------------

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
  [user.id, "Vector Sample"]
);
if (existing) {
  console.log(`• Work already exists: /studio/karya/${existing.id}/slots`);
  process.exit(0);
}

const karyaId = await karya.create({
  userId: user.id,
  judul: "Vector Sample",
  deskripsi: "Contoh standar layer vector untuk tim multimedia (artboard 400×500).",
  kategori: "illustration",
});
await karya.setViewBox(karyaId, `0 0 ${W} ${H}`);
await karya.setRenderMode(karyaId, "vector");

/** "04-head.gold.svg" → layer "head", variant "gold", z from "04" */
function parseName(file: string) {
  const base = file.replace(/\.svg$/, "");
  const prefixed = base.match(/^(\d{1,3})[-_](.+)$/);
  const order = prefixed ? Number(prefixed[1]) : 0;
  const rest = prefixed ? prefixed[2]! : base;
  const dot = rest.indexOf(".");
  const slotKey = dot > 0 ? rest.slice(0, dot) : rest;
  const label = slotKey.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { slotKey, label, order, part: rest };
}

const slotIds = new Map<string, string>();
let inserted = 0;
for (const [file, raw] of Object.entries(PACK)) {
  const clean = sanitizeSvg(raw);
  if (!clean.ok) {
    console.error(`✖ ${file}: ${clean.error}`);
    continue;
  }
  const { slotKey, label, order, part } = parseName(file);
  let slotId = slotIds.get(slotKey);
  if (!slotId) {
    slotId = await karya.addSlot({
      karyaId,
      slotKey,
      label,
      zIndex: order * 10,
      swappable: slotKey === "body" ? 0 : 1,
      anchorX: 0.5,
      anchorY: 0.5,
    });
    slotIds.set(slotKey, slotId);
  }
  const hasDefault = (await karya.partsBySlot(slotId)).some((p) => p.is_default === 1);
  await karya.addPart({
    karyaId,
    kategori: slotKey,
    mediaPath: `${OUT_DIR}/${file}`,
    mediaType: "image/svg+xml",
    slotId,
    anchorX: 0.5,
    anchorY: 0.5,
    widthRatio: 1,
    isDefault: !hasDefault,
    svgMarkup: wrapAsComponent(clean.svg, slotKey, part),
  });
  inserted++;
}

console.log(`\n✔ Karya "Vector Sample" dibuat untuk @${user.username}`);
console.log(`  ${inserted} layer/varian · ${slotIds.size} layer`);
console.log(`  builder : http://localhost:3000/studio/karya/${karyaId}/slots`);
console.log(`  publik  : http://localhost:3000/karya/${karyaId}`);

// master document sanity check (what the public page will render)
const parts = (await karya.parts(karyaId)).filter((p) => p.svg_markup);
const slots = await karya.slots(karyaId);
const master = buildMasterSvg(
  await karya.viewBox(karyaId),
  parts.map((p) => ({
    slot: slots.find((s) => s.id === p.slot_id)!.slot_key,
    part: p.media_path.split("/").pop()!.replace(/\.svg$/, ""),
    markup: p.svg_markup!,
  }))
);
console.log(`  master  : ${master.length} bytes, ${(master.match(/<g /g) ?? []).length} grup`);
