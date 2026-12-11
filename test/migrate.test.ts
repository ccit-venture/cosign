import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { migrate } from "../src/data/migrate";

/** Driver baru di atas SQLite in-memory (skema legacy di-seed opsional). */
async function freshDriver(legacySql?: string): Promise<BunSqliteDriver> {
  const driver = new BunSqliteDriver(new Database(":memory:"));
  if (legacySql) await driver.exec(legacySql);
  return driver;
}

async function columns(driver: BunSqliteDriver, table: string): Promise<string[]> {
  const rows = await driver.all<{ name: string }>(`PRAGMA table_info(${table})`);
  return rows.map((c) => c.name);
}

describe("migrate: legacy karya media columns", () => {
  test("copies media into karya_parts before dropping columns", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        judul TEXT NOT NULL,
        deskripsi TEXT,
        kategori TEXT,
        media_path TEXT,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO karya (id, user_id, judul, media_path, media_type)
      VALUES ('k1', 'u1', 'Old work', 'uploads/old.png', 'image/png');
    `);

    await migrate(driver);

    const cols = await columns(driver, "karya");
    expect(cols.includes("media_path")).toBe(false);
    expect(cols.includes("media_type")).toBe(false);

    const parts = await driver.all<{
      karya_id: string;
      kategori: string;
      media_path: string;
      media_type: string;
    }>("SELECT karya_id, kategori, media_path, media_type FROM karya_parts");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      karya_id: "k1",
      kategori: "background",
      media_path: "uploads/old.png",
      media_type: "image/png",
    });
  });

  test("is idempotent (safe to run again)", async () => {
    const driver = await freshDriver();
    await migrate(driver);

    let error: unknown = null;
    try {
      await migrate(driver);
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeNull();
  });

  test("is idempotent on a legacy database too", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        judul TEXT NOT NULL,
        deskripsi TEXT,
        kategori TEXT,
        media_path TEXT,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO karya (id, user_id, judul, media_path, media_type)
      VALUES ('k1', 'u1', 'Old work', 'uploads/old.png', 'image/png');
    `);

    await migrate(driver);
    await migrate(driver);

    const parts = await driver.all("SELECT id FROM karya_parts");
    expect(parts).toHaveLength(1);
  });
});

describe("migrate: columns added after the first release", () => {
  test("backfills karya columns (tipe, status, takedown_*, view_box, render_mode)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        judul TEXT NOT NULL,
        deskripsi TEXT,
        kategori TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO karya (id, user_id, judul) VALUES ('k1', 'u1', 'Legacy work');
    `);

    await migrate(driver);

    const cols = await columns(driver, "karya");
    for (const name of [
      "tipe",
      "status",
      "takedown_reason",
      "takedown_by",
      "takedown_at",
      "view_box",
      "render_mode",
    ]) {
      expect(cols).toContain(name);
    }

    const row = await driver.get<{
      tipe: string;
      status: string;
      view_box: string;
      render_mode: string;
      takedown_reason: string | null;
    }>("SELECT tipe, status, view_box, render_mode, takedown_reason FROM karya WHERE id = 'k1'");
    expect(row).toMatchObject({
      tipe: "2d",
      status: "published",
      view_box: "0 0 900 1200",
      render_mode: "canvas",
      takedown_reason: null,
    });
  });

  test("backfills users moderation columns (role, status, suspended_*)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        full_name TEXT,
        bio TEXT,
        avatar_path TEXT,
        password_hash TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO users (id, username, password_hash) VALUES ('u1', 'lama', 'hash');
    `);

    await migrate(driver);

    const cols = await columns(driver, "users");
    for (const name of ["role", "status", "suspended_at", "suspended_reason"]) {
      expect(cols).toContain(name);
    }

    const row = await driver.get<{
      role: string;
      status: string;
      suspended_at: string | null;
      suspended_reason: string | null;
    }>("SELECT role, status, suspended_at, suspended_reason FROM users WHERE id = 'u1'");
    expect(row).toMatchObject({
      role: "member",
      status: "active",
      suspended_at: null,
      suspended_reason: null,
    });
  });

  test("adds karya_slots.size_ratio to an old slots table", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya_slots (
        id TEXT PRIMARY KEY,
        karya_id TEXT NOT NULL,
        slot_key TEXT NOT NULL,
        label TEXT NOT NULL,
        z_index INTEGER NOT NULL DEFAULT 0,
        swappable INTEGER NOT NULL DEFAULT 1,
        anchor_x REAL NOT NULL DEFAULT 0.5,
        anchor_y REAL NOT NULL DEFAULT 0.5,
        created_at TEXT DEFAULT (datetime('now'))
      );
    `);

    await migrate(driver);

    expect(await columns(driver, "karya_slots")).toContain("size_ratio");
  });
});

describe("migrate: legacy slugs and manual-part layout", () => {
  test("renames Indonesian slugs to English (desain→design, kepala→head, badan→body)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        judul TEXT NOT NULL,
        deskripsi TEXT,
        kategori TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE karya_parts (
        id TEXT PRIMARY KEY,
        karya_id TEXT NOT NULL,
        kategori TEXT NOT NULL,
        media_path TEXT NOT NULL,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO karya (id, user_id, judul, kategori) VALUES
        ('k1', 'u1', 'Satu', 'desain'),
        ('k2', 'u1', 'Dua', 'ilustrasi'),
        ('k3', 'u1', 'Tiga', 'fotografi'),
        ('k4', 'u1', 'Empat', 'lainnya'),
        ('k5', 'u1', 'Lima', 'motion');
      INSERT INTO karya_parts (id, karya_id, kategori, media_path) VALUES
        ('p1', 'k1', 'kepala', 'uploads/head.png'),
        ('p2', 'k1', 'badan', 'uploads/body.png');
    `);

    await migrate(driver);

    const karya = await driver.all<{ id: string; kategori: string }>(
      "SELECT id, kategori FROM karya ORDER BY id"
    );
    expect(karya.map((k) => k.kategori)).toEqual([
      "design",
      "illustration",
      "photography",
      "other",
      "motion",
    ]);

    const parts = await driver.all<{ id: string; kategori: string }>(
      "SELECT id, kategori FROM karya_parts ORDER BY id"
    );
    expect(parts.map((p) => p.kategori)).toEqual(["head", "body"]);
  });

  test("gives legacy parts a slot, anchors and a default (LEGACY_PRESET)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        judul TEXT NOT NULL,
        deskripsi TEXT,
        kategori TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE karya_parts (
        id TEXT PRIMARY KEY,
        karya_id TEXT NOT NULL,
        kategori TEXT NOT NULL,
        media_path TEXT NOT NULL,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO karya (id, user_id, judul, kategori) VALUES ('k1', 'u1', 'Satu', 'design');
      INSERT INTO karya_parts (id, karya_id, kategori, media_path, created_at) VALUES
        ('p-head-new', 'k1', 'head', 'uploads/head-new.png', datetime('now')),
        ('p-head-old', 'k1', 'head', 'uploads/head-old.png', datetime('now', '-1 day')),
        ('p-body', 'k1', 'body', 'uploads/body.png', datetime('now')),
        ('p-bg', 'k1', 'background', 'uploads/bg.png', datetime('now'));
    `);

    await migrate(driver);

    const slots = await driver.all<{
      slot_key: string;
      label: string;
      z_index: number;
      anchor_x: number;
      anchor_y: number;
    }>("SELECT slot_key, label, z_index, anchor_x, anchor_y FROM karya_slots ORDER BY slot_key");
    expect(slots).toHaveLength(3);
    expect(slots[0]).toMatchObject({ slot_key: "background", label: "Background", z_index: 0 });
    expect(slots[1]).toMatchObject({ slot_key: "body", label: "Body", z_index: 20, anchor_y: 1 });
    expect(slots[2]).toMatchObject({ slot_key: "head", label: "Head", z_index: 30, anchor_y: 0 });

    const parts = await driver.all<{
      id: string;
      slot_id: string | null;
      anchor_x: number;
      anchor_y: number;
      width_ratio: number | null;
      is_default: number;
    }>("SELECT id, slot_id, anchor_x, anchor_y, width_ratio, is_default FROM karya_parts");

    // Every legacy part is attached to a slot now.
    expect(parts.every((p) => p.slot_id !== null)).toBe(true);

    const headNew = parts.find((p) => p.id === "p-head-new");
    const headOld = parts.find((p) => p.id === "p-head-old");
    const body = parts.find((p) => p.id === "p-body");
    const bg = parts.find((p) => p.id === "p-bg");

    // Newest part per slot becomes the default.
    expect(headNew).toMatchObject({ anchor_x: 0.5, anchor_y: 0, width_ratio: 0.4, is_default: 1 });
    expect(headOld).toMatchObject({ is_default: 0 });
    expect(body).toMatchObject({ anchor_y: 1, width_ratio: 0.6, is_default: 1 });
    expect(bg).toMatchObject({ width_ratio: 1, is_default: 1 });
  });
});
