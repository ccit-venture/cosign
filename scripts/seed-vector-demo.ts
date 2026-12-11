import { env } from "bun";
import { mkdirSync, writeFileSync } from "fs";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { migrate } from "../src/data/migrate";
import { WorkModel } from "../src/models/work.model";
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
  console.log("\nUpload manual: Studio → work baru → Switch to vector mode → Add SVG layers.");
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

const work = new WorkModel(driver);
const existing = await driver.get<{ id: string }>(
  "SELECT id FROM works WHERE user_id = ? AND title = ?",
  [user.id, "Vector Sample"]
);
if (existing) {
  console.log(`• Work already exists: /studio/works/${existing.id}/slots`);
  process.exit(0);
}

const workId = await work.create({
  userId: user.id,
  title: "Vector Sample",
  description: "Contoh standar layer vector untuk tim multimedia (artboard 400×500).",
  category: "illustration",
});
await work.setViewBox(workId, `0 0 ${W} ${H}`);
await work.setRenderMode(workId, "vector");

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
    slotId = await work.addSlot({
      workId,
      slotKey,
      label,
      zIndex: order * 10,
      swappable: slotKey === "body" ? 0 : 1,
      anchorX: 0.5,
      anchorY: 0.5,
    });
    slotIds.set(slotKey, slotId);
  }
  const hasDefault = (await work.partsBySlot(slotId)).some((p) => p.is_default === 1);
  await work.addPart({
    workId,
    category: slotKey,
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

console.log(`\n✔ Work "Vector Sample" dibuat untuk @${user.username}`);
console.log(`  ${inserted} layer/varian · ${slotIds.size} layer`);
console.log(`  builder : http://localhost:3000/studio/works/${workId}/slots`);
console.log(`  publik  : http://localhost:3000/works/${workId}`);

// master document sanity check (what the public page will render)
const parts = (await work.parts(workId)).filter((p) => p.svg_markup);
const slots = await work.slots(workId);
const master = buildMasterSvg(
  await work.viewBox(workId),
  parts.map((p) => ({
    slot: slots.find((s) => s.id === p.slot_id)!.slot_key,
    part: p.media_path.split("/").pop()!.replace(/\.svg$/, ""),
    markup: p.svg_markup!,
  }))
);
console.log(`  master  : ${master.length} bytes, ${(master.match(/<g /g) ?? []).length} grup`);
