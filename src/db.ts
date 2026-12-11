import { Database } from "bun:sqlite";
import { env } from "bun";
import { mkdirSync } from "fs";

export type Driver = "sqlite" | "supabase";

export interface Db {
  driver: Driver;
  sqlite: Database | null;
  supabase: any; // dari @supabase/supabase-js (opsional, null di mode sqlite)
}

/**
 * Init database berdasarkan env DB_DRIVER:
 * - "sqlite" (default)  → bun:sqlite, file di DB_FILE
 * - "supabase"          → @supabase/supabase-js (jalankan `bun add @supabase/supabase-js`)
 */
export async function initDb(): Promise<Db> {
  const driver = (env.DB_DRIVER || "sqlite") as Driver;

  if (driver === "supabase") {
    // Optional dependency — install with `bun add @supabase/supabase-js` before using this driver.
    // @ts-expect-error optional module, absent in sqlite-only installs
    const { createClient } = await import("@supabase/supabase-js");
    const supabase = createClient(env.SUPABASE_URL!, env.SUPABASE_ANON_KEY!);
    return { driver, sqlite: null, supabase };
  }

  // default: SQLite
  mkdirSync("data", { recursive: true });
  mkdirSync("uploads", { recursive: true });
  const sqlite = new Database(env.DB_FILE || "data/app.db", { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL;");
  migrate(sqlite);
  return { driver, sqlite, supabase: null };
}

export function migrate(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT,
      bio TEXT,
      avatar_path TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',        -- 'member' | 'admin'
      status TEXT NOT NULL DEFAULT 'active',      -- 'active' | 'suspended'
      suspended_at TEXT,
      suspended_reason TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS karya (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      judul TEXT NOT NULL,
      deskripsi TEXT,
      kategori TEXT,
      tipe TEXT NOT NULL DEFAULT '2d',   -- '2d' | '3d'
      status TEXT NOT NULL DEFAULT 'published',  -- 'published' | 'taken_down'
      takedown_reason TEXT,
      takedown_by TEXT,
      takedown_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS karya_parts (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      kategori TEXT NOT NULL,      -- 'head' | 'body' | 'background'
      media_path TEXT NOT NULL,
      media_type TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Anchor composition: per-karya slots (layer + mount point).
    -- A part is placed so that its own anchor lands on the slot's anchor.
    CREATE TABLE IF NOT EXISTS karya_slots (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      slot_key TEXT NOT NULL,                  -- slug per karya, e.g. 'head', 'legs'
      label TEXT NOT NULL,
      z_index INTEGER NOT NULL DEFAULT 0,
      swappable INTEGER NOT NULL DEFAULT 1,    -- 0 = visitors cannot swap it
      anchor_x REAL NOT NULL DEFAULT 0.5,      -- mount point, fraction of canvas
      anchor_y REAL NOT NULL DEFAULT 0.5,
      size_ratio REAL,                         -- layer width / canvas width (NULL = part's own)
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_karya_slots_key ON karya_slots(karya_id, slot_key);
    CREATE INDEX IF NOT EXISTS idx_karya_slots_z ON karya_slots(karya_id, z_index);

    CREATE TABLE IF NOT EXISTS likes (
      karya_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (karya_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_comments_karya ON comments(karya_id, created_at);

    CREATE TABLE IF NOT EXISTS moderation_log (
      id TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL,
      action TEXT NOT NULL,          -- 'karya.takedown' | 'karya.restore' | 'user.suspend' | ...
      target_type TEXT NOT NULL,     -- 'karya' | 'user'
      target_id TEXT NOT NULL,
      reason TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_moderation_log_created ON moderation_log(created_at DESC);

    CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL,
      followee_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (follower_id, followee_id),
      CHECK (follower_id <> followee_id)
    );

    CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id);

    CREATE TABLE IF NOT EXISTS karya_assets (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      nama TEXT,
      media_path TEXT NOT NULL,
      media_type TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Add `tipe` to existing karya tables created before the 2D/3D split.
  const karyaCols = db.query("PRAGMA table_info(karya)").all() as { name: string }[];
  if (!karyaCols.some((c) => c.name === "tipe")) {
    db.exec("ALTER TABLE karya ADD COLUMN tipe TEXT NOT NULL DEFAULT '2d';");
  }

  // Moderation columns for databases created before the admin panel.
  const userCols = db.query("PRAGMA table_info(users)").all() as { name: string }[];
  if (!userCols.some((c) => c.name === "role")) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member';");
  }
  if (!userCols.some((c) => c.name === "status")) {
    db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';");
  }
  if (!userCols.some((c) => c.name === "suspended_at")) {
    db.exec("ALTER TABLE users ADD COLUMN suspended_at TEXT;");
  }
  if (!userCols.some((c) => c.name === "suspended_reason")) {
    db.exec("ALTER TABLE users ADD COLUMN suspended_reason TEXT;");
  }

  const karyaStatusCols = db.query("PRAGMA table_info(karya)").all() as { name: string }[];
  for (const [name, ddl] of [
    ["status", "ALTER TABLE karya ADD COLUMN status TEXT NOT NULL DEFAULT 'published';"],
    ["takedown_reason", "ALTER TABLE karya ADD COLUMN takedown_reason TEXT;"],
    ["takedown_by", "ALTER TABLE karya ADD COLUMN takedown_by TEXT;"],
    ["takedown_at", "ALTER TABLE karya ADD COLUMN takedown_at TEXT;"],
    ["view_box", "ALTER TABLE karya ADD COLUMN view_box TEXT NOT NULL DEFAULT '0 0 900 1200';"],
    [
      "render_mode",
      "ALTER TABLE karya ADD COLUMN render_mode TEXT NOT NULL DEFAULT 'canvas';",
    ],
  ] as const) {
    if (!karyaStatusCols.some((c) => c.name === name)) db.exec(ddl);
  }

  // --- anchor composition columns (idempotent) ---
  const slotCols = db.query("PRAGMA table_info(karya_slots)").all() as { name: string }[];
  if (!slotCols.some((c) => c.name === "size_ratio")) {
    // Layer width as a fraction of the canvas width (NULL = use the part's own).
    db.exec("ALTER TABLE karya_slots ADD COLUMN size_ratio REAL;");
  }

  const partCols = db.query("PRAGMA table_info(karya_parts)").all() as { name: string }[];
  for (const [name, ddl] of [
    ["slot_id", "ALTER TABLE karya_parts ADD COLUMN slot_id TEXT;"],
    ["anchor_x", "ALTER TABLE karya_parts ADD COLUMN anchor_x REAL NOT NULL DEFAULT 0.5;"],
    ["anchor_y", "ALTER TABLE karya_parts ADD COLUMN anchor_y REAL NOT NULL DEFAULT 0.5;"],
    ["width_ratio", "ALTER TABLE karya_parts ADD COLUMN width_ratio REAL;"],
    ["natural_w", "ALTER TABLE karya_parts ADD COLUMN natural_w INTEGER;"],
    ["natural_h", "ALTER TABLE karya_parts ADD COLUMN natural_h INTEGER;"],
    ["is_default", "ALTER TABLE karya_parts ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;"],
    // 1 = this variant fixes its own width instead of following the slot width.
    ["size_override", "ALTER TABLE karya_parts ADD COLUMN size_override INTEGER NOT NULL DEFAULT 0;"],
    // Vector mode: the sanitized <g data-slot data-part> markup lives in the DB,
    // so the public page can serve one master document in a single request.
    ["svg_markup", "ALTER TABLE karya_parts ADD COLUMN svg_markup TEXT;"],
  ] as const) {
    if (!partCols.some((c) => c.name === name)) db.exec(ddl);
  }

  // Migrate old karya schema (media_path/media_type columns on karya) → karya_parts.
  // Copy existing media into karya_parts FIRST, then drop the old columns —
  // dropping without copying would destroy legacy images. Wrapped in a
  // transaction so a failure leaves the old columns/data intact.
  const cols = db.query("PRAGMA table_info(karya)").all() as { name: string }[];
  if (cols.some((c) => c.name === "media_path")) {
    db.transaction(() => {
      const hasMediaType = cols.some((c) => c.name === "media_type");
      db.exec(`
        INSERT INTO karya_parts (id, karya_id, kategori, media_path, media_type, created_at)
        SELECT lower(hex(randomblob(16))), id, 'background', media_path,
               ${hasMediaType ? "media_type" : "NULL"}, created_at
        FROM karya
        WHERE media_path IS NOT NULL AND media_path != ''
      `);
      db.exec("ALTER TABLE karya DROP COLUMN media_path;");
      if (hasMediaType) db.exec("ALTER TABLE karya DROP COLUMN media_type;");
    })();
  }

  // Rename Indonesian enum slugs to English (categories + part categories).
  // Idempotent: old keys are gone after the first run, so re-running is a no-op.
  const KATEGORI_RENAMES: Record<string, string> = {
    desain: "design",
    ilustrasi: "illustration",
    fotografi: "photography",
    motion: "motion",
    lainnya: "other",
  };
  const PART_RENAMES: Record<string, string> = { kepala: "head", badan: "body" };
  db.transaction(() => {
    const setKarya = db.query("UPDATE karya SET kategori = ? WHERE kategori = ?");
    for (const [from, to] of Object.entries(KATEGORI_RENAMES)) setKarya.run(to, from);
    const setPart = db.query("UPDATE karya_parts SET kategori = ? WHERE kategori = ?");
    for (const [from, to] of Object.entries(PART_RENAMES)) setPart.run(to, from);
  })();

  // Slugs may have just been renamed — repair any legacy-derived slots.
  backfillSlots(db);
}

/**
 * Legacy layout presets. Before anchors, the views hardcoded these boxes:
 *   background → cover the canvas
 *   body       → w-3/5, bottom centred
 *   head       → w-2/5, top centred
 * Keeping them here makes the migration reproduce the old look exactly.
 */
const LEGACY_PRESET: Record<
  string,
  {
    label: string;
    z: number;
    slotAnchor: [number, number];
    partAnchor: [number, number];
    widthRatio: number;
  }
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

/**
 * Give every legacy part a slot + anchor box, without touching rows that
 * already have one. Safe to run repeatedly (only `slot_id IS NULL` rows move).
 */
function backfillSlots(db: Database) {
  const rows = db
    .query(
      `SELECT id, karya_id, kategori FROM karya_parts
       WHERE slot_id IS NULL ORDER BY karya_id, kategori, created_at DESC, rowid DESC`
    )
    .all() as { id: string; karya_id: string; kategori: string }[];
  if (rows.length === 0) return;

  const findSlot = db.query("SELECT id FROM karya_slots WHERE karya_id = ? AND slot_key = ?");
  const insertSlot = db.query(
    `INSERT INTO karya_slots (id, karya_id, slot_key, label, z_index, swappable, anchor_x, anchor_y)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
  );
  const assignPart = db.query(
    "UPDATE karya_parts SET slot_id = ?, anchor_x = ?, anchor_y = ?, width_ratio = ?, is_default = ? WHERE id = ?"
  );

  db.transaction(() => {
    const seenSlot = new Map<string, string>();
    const seenDefault = new Set<string>();
    for (const row of rows) {
      const preset = LEGACY_PRESET[row.kategori] ?? FALLBACK_PRESET;
      const slotKey = `${row.karya_id}|${row.kategori}`;
      let slotId =
        seenSlot.get(slotKey) ??
        ((findSlot.get(row.karya_id, row.kategori) as { id: string } | null)?.id ?? null);
      if (!slotId) {
        slotId = crypto.randomUUID();
        insertSlot.run(
          slotId,
          row.karya_id,
          row.kategori,
          preset.label,
          preset.z,
          preset.slotAnchor[0],
          preset.slotAnchor[1]
        );
      }
      seenSlot.set(slotKey, slotId);

      // Rows are newest-first, so the first row per slot becomes the default.
      const isDefault = seenDefault.has(slotKey) ? 0 : 1;
      seenDefault.add(slotKey);
      assignPart.run(
        slotId,
        preset.partAnchor[0],
        preset.partAnchor[1],
        preset.widthRatio,
        isDefault,
        row.id
      );
    }
  })();
}
