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

describe("migrate: Indonesian schema → English", () => {
  const INDONESIAN_SCHEMA = `
    CREATE TABLE karya (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      judul TEXT NOT NULL,
      deskripsi TEXT,
      kategori TEXT,
      tipe TEXT NOT NULL DEFAULT '2d',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE karya_parts (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      kategori TEXT NOT NULL,
      media_path TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE karya_slots (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      slot_key TEXT NOT NULL,
      label TEXT NOT NULL,
      z_index INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX idx_karya_slots_key ON karya_slots(karya_id, slot_key);
    CREATE TABLE karya_assets (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      nama TEXT,
      media_path TEXT NOT NULL
    );
    CREATE TABLE likes (karya_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (karya_id, user_id));
    CREATE TABLE comments (
      id TEXT PRIMARY KEY,
      karya_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    INSERT INTO karya (id, user_id, judul, deskripsi, kategori, tipe)
    VALUES ('k1', 'u1', 'Judul Lama', 'Deskripsi lama', 'design', '2d');
    INSERT INTO karya_parts (id, karya_id, kategori, media_path)
    VALUES ('p1', 'k1', 'head', 'uploads/head.png');
    INSERT INTO karya_slots (id, karya_id, slot_key, label) VALUES ('s1', 'k1', 'head', 'Head');
    INSERT INTO karya_assets (id, karya_id, nama, media_path) VALUES ('a1', 'k1', 'Model', 'uploads/m.glb');
    INSERT INTO likes (karya_id, user_id) VALUES ('k1', 'u1');
    INSERT INTO comments (id, karya_id, user_id, body) VALUES ('c1', 'k1', 'u1', 'Nice');
  `;

  test("renames every table and column, keeping the rows", async () => {
    const driver = await freshDriver(INDONESIAN_SCHEMA);
    await migrate(driver);

    const tableNames = (
      await driver.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
      )
    ).map((row) => row.name);
    expect(tableNames).toContain("works");
    expect(tableNames).toContain("work_parts");
    expect(tableNames).toContain("work_slots");
    expect(tableNames).toContain("work_assets");
    expect(tableNames).not.toContain("karya");
    expect(tableNames).not.toContain("karya_parts");

    const work = await driver.get<Record<string, unknown>>("SELECT * FROM works WHERE id = 'k1'");
    expect(work!.title).toBe("Judul Lama");
    expect(work!.description).toBe("Deskripsi lama");
    expect(work!.category).toBe("design");
    expect(work!.type).toBe("2d");

    const part = await driver.get<Record<string, unknown>>(
      "SELECT * FROM work_parts WHERE id = 'p1'"
    );
    expect(part!.work_id).toBe("k1");
    expect(part!.category).toBe("head");

    const asset = await driver.get<Record<string, unknown>>(
      "SELECT * FROM work_assets WHERE id = 'a1'"
    );
    expect(asset!.work_id).toBe("k1");
    expect(asset!.name).toBe("Model");

    const slot = await driver.get<Record<string, unknown>>("SELECT * FROM work_slots WHERE id = 's1'");
    expect(slot!.work_id).toBe("k1");

    expect(
      (await driver.all("SELECT work_id FROM likes WHERE user_id = 'u1'")).length
    ).toBe(1);
    expect(
      (await driver.all("SELECT work_id FROM comments WHERE id = 'c1'")).length
    ).toBe(1);
  });

  test("is idempotent — running migrate again changes nothing", async () => {
    const driver = await freshDriver(INDONESIAN_SCHEMA);
    await migrate(driver);
    await migrate(driver);

    const work = await driver.get<Record<string, unknown>>("SELECT * FROM works WHERE id = 'k1'");
    expect(work!.title).toBe("Judul Lama");
    expect((await driver.all("SELECT id FROM work_parts")).length).toBe(1);
  });

  test("drops the old index names so SCHEMA_SQL can own them", async () => {
    const driver = await freshDriver(INDONESIAN_SCHEMA);
    await migrate(driver);

    const indexes = (
      await driver.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name"
      )
    ).map((row) => row.name);
    expect(indexes).not.toContain("idx_karya_slots_key");
    expect(indexes).toContain("idx_work_slots_key");
  });

  test("recovers when both schemas exist and the English one is empty", async () => {
    // Dev machines got this state: an old build created `works` (empty) while
    // the real rows were still in `karya`.
    const driver = await freshDriver(`
      ${""}
      CREATE TABLE karya (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, judul TEXT NOT NULL,
        deskripsi TEXT, kategori TEXT, tipe TEXT NOT NULL DEFAULT '2d'
      );
      INSERT INTO karya (id, user_id, judul) VALUES ('k1', 'u1', 'Lama');
      CREATE TABLE works (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
        description TEXT, category TEXT, type TEXT NOT NULL DEFAULT '2d'
      );
    `);

    await migrate(driver);

    const work = await driver.get<Record<string, unknown>>("SELECT * FROM works WHERE id = 'k1'");
    expect(work!.title).toBe("Lama");
    expect(await driver.get("SELECT name FROM sqlite_master WHERE name = 'karya'")).toBe(null);
  });

  test("leaves both tables alone when the English one already has rows", async () => {
    const driver = await freshDriver(`
      CREATE TABLE karya (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, judul TEXT NOT NULL,
        deskripsi TEXT, kategori TEXT, tipe TEXT NOT NULL DEFAULT '2d'
      );
      INSERT INTO karya (id, user_id, judul) VALUES ('old', 'u1', 'Lama');
      CREATE TABLE works (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
        description TEXT, category TEXT, type TEXT NOT NULL DEFAULT '2d'
      );
      INSERT INTO works (id, user_id, title) VALUES ('new', 'u1', 'Baru');
    `);

    await migrate(driver);

    // Nothing is lost: the populated table is never dropped.
    expect(await driver.get("SELECT id FROM works WHERE id = 'new'")).not.toBe(null);
  });

  test("a new database never sees the rename path", async () => {
    const driver = await freshDriver();
    await migrate(driver);

    const tableNames = (
      await driver.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    ).map((row) => row.name);
    expect(tableNames).toContain("works");
    expect(tableNames).not.toContain("karya");
  });
});

describe("migrate: legacy work media columns", () => {
  test("copies media into work_parts before dropping columns", async () => {
    const driver = await freshDriver(`
      CREATE TABLE works (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        media_path TEXT,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO works (id, user_id, title, media_path, media_type)
      VALUES ('k1', 'u1', 'Old work', 'uploads/old.png', 'image/png');
    `);

    await migrate(driver);

    const cols = await columns(driver, "works");
    expect(cols.includes("media_path")).toBe(false);
    expect(cols.includes("media_type")).toBe(false);

    const parts = await driver.all<{
      work_id: string;
      category: string;
      media_path: string;
      media_type: string;
    }>("SELECT work_id, category, media_path, media_type FROM work_parts");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      work_id: "k1",
      category: "background",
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
      CREATE TABLE works (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        media_path TEXT,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO works (id, user_id, title, media_path, media_type)
      VALUES ('k1', 'u1', 'Old work', 'uploads/old.png', 'image/png');
    `);

    await migrate(driver);
    await migrate(driver);

    const parts = await driver.all("SELECT id FROM work_parts");
    expect(parts).toHaveLength(1);
  });
});

describe("migrate: columns added after the first release", () => {
  test("backfills work columns (type, status, takedown_*, view_box, render_mode)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE works (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO works (id, user_id, title) VALUES ('k1', 'u1', 'Legacy work');
    `);

    await migrate(driver);

    const cols = await columns(driver, "works");
    for (const name of [
      "type",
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
      type: string;
      status: string;
      view_box: string;
      render_mode: string;
      takedown_reason: string | null;
    }>("SELECT type, status, view_box, render_mode, takedown_reason FROM works WHERE id = 'k1'");
    expect(row).toMatchObject({
      type: "2d",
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

  test("adds work_slots.size_ratio to an old slots table", async () => {
    const driver = await freshDriver(`
      CREATE TABLE work_slots (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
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

    expect(await columns(driver, "work_slots")).toContain("size_ratio");
  });
});

describe("migrate: legacy slugs and manual-part layout", () => {
  test("renames Indonesian slugs to English (desain→design, kepala→head, badan→body)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE works (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE work_parts (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        category TEXT NOT NULL,
        media_path TEXT NOT NULL,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO works (id, user_id, title, category) VALUES
        ('k1', 'u1', 'Satu', 'desain'),
        ('k2', 'u1', 'Dua', 'ilustrasi'),
        ('k3', 'u1', 'Tiga', 'fotografi'),
        ('k4', 'u1', 'Empat', 'lainnya'),
        ('k5', 'u1', 'Lima', 'motion');
      INSERT INTO work_parts (id, work_id, category, media_path) VALUES
        ('p1', 'k1', 'kepala', 'uploads/head.png'),
        ('p2', 'k1', 'badan', 'uploads/body.png');
    `);

    await migrate(driver);

    const work = await driver.all<{ id: string; category: string }>(
      "SELECT id, category FROM works ORDER BY id"
    );
    expect(work.map((k) => k.category)).toEqual([
      "design",
      "illustration",
      "photography",
      "other",
      "motion",
    ]);

    const parts = await driver.all<{ id: string; category: string }>(
      "SELECT id, category FROM work_parts ORDER BY id"
    );
    expect(parts.map((p) => p.category)).toEqual(["head", "body"]);
  });

  test("gives legacy parts a slot, anchors and a default (LEGACY_PRESET)", async () => {
    const driver = await freshDriver(`
      CREATE TABLE works (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE work_parts (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        category TEXT NOT NULL,
        media_path TEXT NOT NULL,
        media_type TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO works (id, user_id, title, category) VALUES ('k1', 'u1', 'Satu', 'design');
      INSERT INTO work_parts (id, work_id, category, media_path, created_at) VALUES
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
    }>("SELECT slot_key, label, z_index, anchor_x, anchor_y FROM work_slots ORDER BY slot_key");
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
    }>("SELECT id, slot_id, anchor_x, anchor_y, width_ratio, is_default FROM work_parts");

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
