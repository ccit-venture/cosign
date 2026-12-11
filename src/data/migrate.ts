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
  await addMissing("karya", [
    ["tipe", "ALTER TABLE karya ADD COLUMN tipe TEXT NOT NULL DEFAULT '2d'"],
    ["status", "ALTER TABLE karya ADD COLUMN status TEXT NOT NULL DEFAULT 'published'"],
    ["takedown_reason", "ALTER TABLE karya ADD COLUMN takedown_reason TEXT"],
    ["takedown_by", "ALTER TABLE karya ADD COLUMN takedown_by TEXT"],
    ["takedown_at", "ALTER TABLE karya ADD COLUMN takedown_at TEXT"],
    ["view_box", "ALTER TABLE karya ADD COLUMN view_box TEXT NOT NULL DEFAULT '0 0 900 1200'"],
    ["render_mode", "ALTER TABLE karya ADD COLUMN render_mode TEXT NOT NULL DEFAULT 'canvas'"],
  ]);

  await addMissing("users", [
    ["role", "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'"],
    ["status", "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"],
    ["suspended_at", "ALTER TABLE users ADD COLUMN suspended_at TEXT"],
    ["suspended_reason", "ALTER TABLE users ADD COLUMN suspended_reason TEXT"],
  ]);

  await addMissing("karya_slots", [
    ["size_ratio", "ALTER TABLE karya_slots ADD COLUMN size_ratio REAL"],
  ]);

  await addMissing("karya_parts", [
    ["slot_id", "ALTER TABLE karya_parts ADD COLUMN slot_id TEXT"],
    ["anchor_x", "ALTER TABLE karya_parts ADD COLUMN anchor_x REAL NOT NULL DEFAULT 0.5"],
    ["anchor_y", "ALTER TABLE karya_parts ADD COLUMN anchor_y REAL NOT NULL DEFAULT 0.5"],
    ["width_ratio", "ALTER TABLE karya_parts ADD COLUMN width_ratio REAL"],
    ["natural_w", "ALTER TABLE karya_parts ADD COLUMN natural_w INTEGER"],
    ["natural_h", "ALTER TABLE karya_parts ADD COLUMN natural_h INTEGER"],
    ["is_default", "ALTER TABLE karya_parts ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0"],
    ["size_override", "ALTER TABLE karya_parts ADD COLUMN size_override INTEGER NOT NULL DEFAULT 0"],
    ["svg_markup", "ALTER TABLE karya_parts ADD COLUMN svg_markup TEXT"],
  ]);

  // Skema karya lama menyimpan media di kolom karya.media_path — pindahkan ke
  // karya_parts SEBELUM drop kolom, kalau tidak gambarnya hilang.
  const karyaCols = await tables("karya");
  if (karyaCols.includes("media_path")) {
    const hasMediaType = karyaCols.includes("media_type");
    await db.run(
      `INSERT INTO karya_parts (id, karya_id, kategori, media_path, media_type, created_at)
       SELECT lower(hex(randomblob(16))), id, 'background', media_path, ${
         hasMediaType ? "media_type" : "NULL"
       }, created_at
       FROM karya
       WHERE media_path IS NOT NULL AND media_path != ''`
    );
    await db.exec("ALTER TABLE karya DROP COLUMN media_path");
    if (hasMediaType) await db.exec("ALTER TABLE karya DROP COLUMN media_type");
  }

  // Slug Indonesia lama → Inggris (idempoten: setelah rename tidak ada yang cocok).
  const KATEGORI_RENAMES: Record<string, string> = {
    desain: "design",
    ilustrasi: "illustration",
    fotografi: "photography",
    motion: "motion",
    lainnya: "other",
  };
  const PART_RENAMES: Record<string, string> = { kepala: "head", badan: "body" };

  await db.withTransaction(async () => {
    for (const [from, to] of Object.entries(KATEGORI_RENAMES)) {
      await db.run("UPDATE karya SET kategori = ? WHERE kategori = ?", [to, from]);
    }
    for (const [from, to] of Object.entries(PART_RENAMES)) {
      await db.run("UPDATE karya_parts SET kategori = ? WHERE kategori = ?", [to, from]);
    }
  });

  await backfillSlots(db);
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
  const rows = await db.all<{ id: string; karya_id: string; kategori: string }>(
    `SELECT id, karya_id, kategori FROM karya_parts
     WHERE slot_id IS NULL ORDER BY karya_id, kategori, created_at DESC, rowid DESC`
  );
  if (rows.length === 0) return;

  await db.withTransaction(async () => {
    const seenSlot = new Map<string, string>();
    const seenDefault = new Set<string>();

    for (const row of rows) {
      const preset = LEGACY_PRESET[row.kategori] ?? FALLBACK_PRESET;
      const groupKey = `${row.karya_id}|${row.kategori}`;

      let slotId = seenSlot.get(groupKey) ?? null;
      if (!slotId) {
        const found = await db.get<{ id: string }>(
          "SELECT id FROM karya_slots WHERE karya_id = ? AND slot_key = ?",
          [row.karya_id, row.kategori]
        );
        slotId = found?.id ?? null;
      }
      if (!slotId) {
        slotId = crypto.randomUUID();
        await db.run(
          `INSERT INTO karya_slots (id, karya_id, slot_key, label, z_index, swappable, anchor_x, anchor_y)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
          [slotId, row.karya_id, row.kategori, preset.label, preset.z, preset.slotAnchor[0], preset.slotAnchor[1]]
        );
      }
      seenSlot.set(groupKey, slotId);

      // Rows are newest-first, so the first row per slot becomes the default.
      const isDefault = seenDefault.has(groupKey) ? 0 : 1;
      seenDefault.add(groupKey);
      await db.run(
        "UPDATE karya_parts SET slot_id = ?, anchor_x = ?, anchor_y = ?, width_ratio = ?, is_default = ? WHERE id = ?",
        [slotId, preset.partAnchor[0], preset.partAnchor[1], preset.widthRatio, isDefault, row.id]
      );
    }
  });
}
