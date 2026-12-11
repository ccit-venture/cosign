import { describe, expect, test } from "bun:test";
import { SessionModel } from "../src/models/session.model";
import { createTestDb } from "./helpers";

describe("SessionModel", () => {
  test("create lalu findBySid mengembalikan userId", async () => {
    const db = await createTestDb();
    const sessions = new SessionModel(db);

    const sid = await sessions.create("user-1");
    expect(await sessions.findBySid(sid)).toBe("user-1");
  });

  test("findBySid mengembalikan null untuk sid tidak dikenal", async () => {
    const db = await createTestDb();
    const sessions = new SessionModel(db);

    expect(await sessions.findBySid("sid-ngasal")).toBeNull();
  });

  test("delete menghapus session", async () => {
    const db = await createTestDb();
    const sessions = new SessionModel(db);

    const sid = await sessions.create("user-1");
    await sessions.delete(sid);
    expect(await sessions.findBySid(sid)).toBeNull();
  });

  test("session kedaluwarsa tidak ditemukan", async () => {
    const db = await createTestDb();
    const sessions = new SessionModel(db);

    const sid = await sessions.create("user-1");
    // Backdate past the TTL
    await db.run("UPDATE sessions SET created_at = datetime('now', '-8 days') WHERE id = ?", [sid]);
    expect(await sessions.findBySid(sid)).toBeNull();
  });

  test("create membuang session kedaluwarsa", async () => {
    const db = await createTestDb();
    const sessions = new SessionModel(db);

    const old = await sessions.create("user-1");
    await db.run("UPDATE sessions SET created_at = datetime('now', '-8 days') WHERE id = ?", [old]);

    await sessions.create("user-2");
    const count = (await db.get("SELECT COUNT(*) AS n FROM sessions")) as { n: number };
    expect(count.n).toBe(1);
    expect(await sessions.findBySid(old)).toBeNull();
  });
});
