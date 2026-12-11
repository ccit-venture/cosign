import type { SqlDriver } from "./types";
import { SCHEMA_SQL } from "./schema";

/**
 * Migrasi idempoten untuk database SQLite yang sudah ada.
 *
 * Untuk D1, skema dibuat lewat `wrangler d1 migrations apply` (lihat
 * `migrations/d1/`), jadi fungsi ini tidak dipanggil di runtime Worker.
 * Semua langkah dijaga (PRAGMA / `IF NOT EXISTS`) sehingga aman dijalankan
 * berulang kali.
 */
export async function migrate(db: SqlDriver): Promise<void> {
  // Old databases live under the pre-rename schema (Indonesian table and
  // column names). Rename first: `SCHEMA_SQL` is all `IF NOT EXISTS`, so
  // without this step it would create empty English tables beside the old
  // ones and the data would look lost.
  await renameLegacySchema(db);

  await db.exec(SCHEMA_SQL);

  const tables = async (name: string) =>
    (await db.all<{ name: string }>(`PRAGMA table_info(${name})`)).map((c) => c.name);

  const addMissing = async (table: string, columns: [string, string][]) => {
    const existing = await tables(table);
    for (const [name, ddl] of columns) {
      if (!existing.includes(name)) await db.exec(ddl);
    }
  };

  // Kolom yang ditambahkan setelah rilis pertama (no-op di DB baru).
  await addMissing("works", [
    ["type", "ALTER TABLE works ADD COLUMN type TEXT NOT NULL DEFAULT '2d'"],
    ["status", "ALTER TABLE works ADD COLUMN status TEXT NOT NULL DEFAULT 'published'"],
    ["takedown_reason", "ALTER TABLE works ADD COLUMN takedown_reason TEXT"],
    ["takedown_by", "ALTER TABLE works ADD COLUMN takedown_by TEXT"],
    ["takedown_at", "ALTER TABLE works ADD COLUMN takedown_at TEXT"],
    ["view_box", "ALTER TABLE works ADD COLUMN view_box TEXT NOT NULL DEFAULT '0 0 900 1200'"],
    ["render_mode", "ALTER TABLE works ADD COLUMN render_mode TEXT NOT NULL DEFAULT 'canvas'"],
  ]);

  await addMissing("users", [
    ["role", "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'"],
    ["status", "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"],
    ["suspended_at", "ALTER TABLE users ADD COLUMN suspended_at TEXT"],
    ["suspended_reason", "ALTER TABLE users ADD COLUMN suspended_reason TEXT"],
  ]);

  await addMissing("work_slots", [
    ["size_ratio", "ALTER TABLE work_slots ADD COLUMN size_ratio REAL"],
  ]);

  await addMissing("work_parts", [
    ["slot_id", "ALTER TABLE work_parts ADD COLUMN slot_id TEXT"],
    ["anchor_x", "ALTER TABLE work_parts ADD COLUMN anchor_x REAL NOT NULL DEFAULT 0.5"],
    ["anchor_y", "ALTER TABLE work_parts ADD COLUMN anchor_y REAL NOT NULL DEFAULT 0.5"],
    ["width_ratio", "ALTER TABLE work_parts ADD COLUMN width_ratio REAL"],
    ["natural_w", "ALTER TABLE work_parts ADD COLUMN natural_w INTEGER"],
    ["natural_h", "ALTER TABLE work_parts ADD COLUMN natural_h INTEGER"],
    ["is_default", "ALTER TABLE work_parts ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0"],
    ["size_override", "ALTER TABLE work_parts ADD COLUMN size_override INTEGER NOT NULL DEFAULT 0"],
    ["svg_markup", "ALTER TABLE work_parts ADD COLUMN svg_markup TEXT"],
  ]);

  // Skema work lama menyimpan media di kolom work.media_path — pindahkan ke
  // work_parts SEBELUM drop kolom, kalau tidak gambarnya hilang.
  const workCols = await tables("works");
  if (workCols.includes("media_path")) {
    const hasMediaType = workCols.includes("media_type");
    await db.run(
      `INSERT INTO work_parts (id, work_id, category, media_path, media_type, created_at)
       SELECT lower(hex(randomblob(16))), id, 'background', media_path, ${
         hasMediaType ? "media_type" : "NULL"
       }, created_at
       FROM works
       WHERE media_path IS NOT NULL AND media_path != ''`
    );
    await db.exec("ALTER TABLE works DROP COLUMN media_path");
    if (hasMediaType) await db.exec("ALTER TABLE works DROP COLUMN media_type");
  }

  // Slug Indonesia lama → Inggris (idempoten: setelah rename tidak ada yang cocok).
  const CATEGORY_RENAMES: Record<string, string> = {
    desain: "design",
    ilustrasi: "illustration",
    fotografi: "photography",
    motion: "motion",
    lainnya: "other",
  };
  const PART_RENAMES: Record<string, string> = { kepala: "head", badan: "body" };

  await db.withTransaction(async () => {
    for (const [from, to] of Object.entries(CATEGORY_RENAMES)) {
      await db.run("UPDATE works SET category = ? WHERE category = ?", [to, from]);
    }
    for (const [from, to] of Object.entries(PART_RENAMES)) {
      await db.run("UPDATE work_parts SET category = ? WHERE category = ?", [to, from]);
    }
  });

  await backfillSlots(db);
}

/**
 * Tables and columns that were renamed from Indonesian to English.
 *
 * This list is a one-way door: keep it around even when no database in the
 * wild is old enough to need it, because `data/app.db` backups from before the
 * rename are still valid input for `bun run db:backup`/restore.
 */
const TABLE_RENAMES: [from: string, to: string][] = [
  ["karya", "works"],
  ["karya_parts", "work_parts"],
  ["karya_slots", "work_slots"],
  ["karya_assets", "work_assets"],
];

const COLUMN_RENAMES: { table: string; from: string; to: string }[] = [
  { table: "works", from: "judul", to: "title" },
  { table: "works", from: "deskripsi", to: "description" },
  { table: "works", from: "kategori", to: "category" },
  { table: "works", from: "tipe", to: "type" },
  { table: "work_parts", from: "karya_id", to: "work_id" },
  { table: "work_parts", from: "kategori", to: "category" },
  { table: "work_slots", from: "karya_id", to: "work_id" },
  { table: "work_assets", from: "karya_id", to: "work_id" },
  { table: "work_assets", from: "nama", to: "name" },
  { table: "likes", from: "karya_id", to: "work_id" },
  { table: "comments", from: "karya_id", to: "work_id" },
];

/** Index names carry the old table name; `SCHEMA_SQL` creates the new ones. */
const LEGACY_INDEXES = ["idx_karya_slots_key", "idx_karya_slots_z", "idx_comments_karya"];

async function tableExists(db: SqlDriver, name: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [name]
  );
  return row !== null;
}

/** Rename the pre-English schema in place. Every step is guarded, so it is a
 * no-op on new databases and safe to run on every boot. */
async function renameLegacySchema(db: SqlDriver): Promise<void> {
  for (const [from, to] of TABLE_RENAMES) {
    if (!(await tableExists(db, from))) continue;

    if (await tableExists(db, to)) {
      // An older build already created the English table but left the data
      // behind in the Indonesian one (this happened on dev machines that ran
      // both schemas). Drop the empty shell so the rename reconnects the rows.
      const row = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${to}`);
      if (Number(row?.n ?? 0) > 0) continue; // both have data: leave untouched
      await db.exec(`DROP TABLE ${to}`);
    }

    await db.exec(`ALTER TABLE ${from} RENAME TO ${to}`);
  }

  for (const { table, from, to } of COLUMN_RENAMES) {
    if (!(await tableExists(db, table))) continue;
    const existing = (
      await db.all<{ name: string }>(`PRAGMA table_info(${table})`)
    ).map((column) => column.name);
    if (existing.includes(from) && !existing.includes(to)) {
      await db.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
    }
  }

  for (const index of LEGACY_INDEXES) {
    await db.exec(`DROP INDEX IF EXISTS ${index}`);
  }
}

/**
 * Layout lama (sebelum anchor) memakai kotak hardcoded di view. Preset di bawah
 * mereproduksi tampilan lama persis saat part lama diberi slot + anchor.
 */
const LEGACY_PRESET: Record<
  string,
  { label: string; z: number; slotAnchor: [number, number]; partAnchor: [number, number]; widthRatio: number }
> = {
  background: { label: "Background", z: 0, slotAnchor: [0.5, 0.5], partAnchor: [0.5, 0.5], widthRatio: 1 },
  body: { label: "Body", z: 20, slotAnchor: [0.5, 1], partAnchor: [0.5, 1], widthRatio: 0.6 },
  head: { label: "Head", z: 30, slotAnchor: [0.5, 0], partAnchor: [0.5, 0], widthRatio: 0.4 },
};
const FALLBACK_PRESET = {
  label: "Layer",
  z: 10,
  slotAnchor: [0.5, 0.5] as [number, number],
  partAnchor: [0.5, 0.5] as [number, number],
  widthRatio: 0.5,
};

/** Beri slot + anchor ke part lama yang belum punya (hanya baris `slot_id IS NULL`). */
async function backfillSlots(db: SqlDriver): Promise<void> {
  const rows = await db.all<{ id: string; work_id: string; category: string }>(
    `SELECT id, work_id, category FROM work_parts
     WHERE slot_id IS NULL ORDER BY work_id, category, created_at DESC, rowid DESC`
  );
  if (rows.length === 0) return;

  await db.withTransaction(async () => {
    const seenSlot = new Map<string, string>();
    const seenDefault = new Set<string>();

    for (const row of rows) {
      const preset = LEGACY_PRESET[row.category] ?? FALLBACK_PRESET;
      const groupKey = `${row.work_id}|${row.category}`;

      let slotId = seenSlot.get(groupKey) ?? null;
      if (!slotId) {
        const found = await db.get<{ id: string }>(
          "SELECT id FROM work_slots WHERE work_id = ? AND slot_key = ?",
          [row.work_id, row.category]
        );
        slotId = found?.id ?? null;
      }
      if (!slotId) {
        slotId = crypto.randomUUID();
        await db.run(
          `INSERT INTO work_slots (id, work_id, slot_key, label, z_index, swappable, anchor_x, anchor_y)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
          [slotId, row.work_id, row.category, preset.label, preset.z, preset.slotAnchor[0], preset.slotAnchor[1]]
        );
      }
      seenSlot.set(groupKey, slotId);

      // Rows are newest-first, so the first row per slot becomes the default.
      const isDefault = seenDefault.has(groupKey) ? 0 : 1;
      seenDefault.add(groupKey);
      await db.run(
        "UPDATE work_parts SET slot_id = ?, anchor_x = ?, anchor_y = ?, width_ratio = ?, is_default = ? WHERE id = ?",
        [slotId, preset.partAnchor[0], preset.partAnchor[1], preset.widthRatio, isDefault, row.id]
      );
    }
  });
}
