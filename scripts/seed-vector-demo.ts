import { env } from "bun";
import { mkdirSync, writeFileSync } from "fs";
import { Database } from "bun:sqlite";
import { migrate } from "../src/db";
import { KaryaModel } from "../src/models/karya.model";
import { buildMasterSvg, sanitizeSvg, wrapAsComponent } from "../src/svg";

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

const W = 400;
const H = 500;
const OUT_DIR = "demo-assets/vector";

const [username, ...flags] = process.argv.slice(2);
const fill = flags.includes("--fill");

if (!username && fill) {
  console.error("Usage: bun run seed:vector <username> [--fill]");
  process.exit(1);
}

const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${inner}</svg>`;

/**
 * 6 layers × 13 variants, all drawn on the same 400×500 artboard.
 * The coordinates are the final ones — no anchor math, no transforms.
 */
const PACK: Record<string, string> = {
  "01-background.svg": svg('<rect width="400" height="500" fill="#FDF3D7"/>'),
  "01-background.blue.svg": svg(
    '<rect width="400" height="500" fill="#CFE3FF"/>' +
      '<circle cx="200" cy="180" r="150" fill="#FFFFFF" opacity="0.5"/>'
  ),

  "02-legs.svg": svg(
    '<rect x="168" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>' +
      '<rect x="206" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>'
  ),
  "02-legs.orange.svg": svg(
    '<rect x="162" y="360" width="30" height="110" rx="12" fill="#E8A100"/>' +
      '<rect x="208" y="360" width="30" height="110" rx="12" fill="#E8A100"/>'
  ),

  "03-body.svg": svg(
    '<rect x="150" y="240" width="100" height="130" rx="26" fill="#2C3A5C"/>' +
      '<rect x="168" y="228" width="64" height="20" rx="10" fill="#2C3A5C"/>'
  ),

  "04-head.svg": svg(
    '<circle cx="200" cy="150" r="62" fill="#FFD9B3"/>' +
      '<circle cx="180" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="220" cy="142" r="7" fill="#1F2A44"/>' +
      '<path d="M182 172 q18 12 36 0" stroke="#1F2A44" stroke-width="5" fill="none" stroke-linecap="round"/>'
  ),
  "04-head.gold.svg": svg(
    '<circle cx="200" cy="150" r="62" fill="#E8A100"/>' +
      '<circle cx="180" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="220" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="182" cy="170" r="9" fill="#C98A00"/>' +
      '<circle cx="218" cy="170" r="9" fill="#C98A00"/>'
  ),
  "04-head.square.svg": svg(
    '<rect x="140" y="90" width="120" height="120" rx="34" fill="#3A4A70"/>' +
      '<rect x="172" y="140" width="18" height="10" rx="4" fill="#FFFFFF"/>' +
      '<rect x="210" y="140" width="18" height="10" rx="4" fill="#FFFFFF"/>'
  ),

  "05-hair.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q-16 -34 -62 -34 q-46 0 -62 34z" fill="#1F2A44"/>'
  ),
  "05-hair.long.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q4 40 -6 60 q-10 -40 -56 -40 q-46 0 -56 40 q-10 -20 -6 -60z" fill="#1F2A44"/>'
  ),
  "05-hair.gold.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q-16 -34 -62 -34 q-46 0 -62 34z" fill="#C98A00"/>'
  ),

  "06-glasses.svg": svg('<g/>'),
  "06-glasses.round.svg": svg(
    '<circle cx="180" cy="142" r="17" fill="none" stroke="#1F2A44" stroke-width="3"/>' +
      '<circle cx="220" cy="142" r="17" fill="none" stroke="#1F2A44" stroke-width="3"/>' +
      '<path d="M197 142 h6" stroke="#1F2A44" stroke-width="3"/>'
  ),
};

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

const db = new Database(env.DB_FILE || "data/app.db", { create: true });
migrate(db);

const user = db.query("SELECT id, username FROM users WHERE username = ?").get(username) as
  | { id: string; username: string }
  | null;
if (!user) {
  console.error(`✖ User "${username}" not found. Register the account first.`);
  process.exit(1);
}

const karya = new KaryaModel(db);
const existing = db
  .query("SELECT id FROM karya WHERE user_id = ? AND judul = ?")
  .get(user.id, "Vector Sample") as { id: string } | null;
if (existing) {
  console.log(`• Work already exists: /studio/karya/${existing.id}/slots`);
  process.exit(0);
}

const karyaId = karya.create({
  userId: user.id,
  judul: "Vector Sample",
  deskripsi: "Contoh standar layer vector untuk tim multimedia (artboard 400×500).",
  kategori: "illustration",
});
karya.setViewBox(karyaId, `0 0 ${W} ${H}`);
karya.setRenderMode(karyaId, "vector");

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
    slotId = karya.addSlot({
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
  const hasDefault = karya.partsBySlot(slotId).some((p) => p.is_default === 1);
  karya.addPart({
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
const parts = karya.parts(karyaId).filter((p) => p.svg_markup);
const slots = karya.slots(karyaId);
const master = buildMasterSvg(
  karya.viewBox(karyaId),
  parts.map((p) => ({
    slot: slots.find((s) => s.id === p.slot_id)!.slot_key,
    part: p.media_path.split("/").pop()!.replace(/\.svg$/, ""),
    markup: p.svg_markup!,
  }))
);
console.log(`  master  : ${master.length} bytes, ${(master.match(/<g /g) ?? []).length} grup`);
