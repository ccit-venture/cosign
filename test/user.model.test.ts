import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { createTestDb } from "./helpers";
import { BunPasswords } from "../src/platform/passwords-bun";
import { DiskStorage } from "../src/platform/storage-disk";
import { configureRuntime } from "../src/runtime";

// Model memakai facade password/storage — konfigurasikan runtime seperti di server.
configureRuntime({ storage: new DiskStorage("uploads"), passwords: new BunPasswords() });


describe("UserModel", () => {
  test("create + verifyPassword benar → return userId", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);

    const id = await users.create("fajar", "rahasia123", "Fajar Ramadhan");
    expect(await users.verifyPassword("fajar", "rahasia123")).toBe(id);
  });

  test("verifyPassword salah → null", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    await users.create("fajar", "rahasia123");

    expect(await users.verifyPassword("fajar", "salah")).toBeNull();
    expect(await users.verifyPassword("siapa", "rahasia123")).toBeNull();
  });

  test("verifyPassword tetap jalankan hash untuk user tak ada (anti timing leak)", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    await users.create("fajar", "rahasia123");

    const t0 = performance.now();
    await users.verifyPassword("fajar", "salah");
    const known = performance.now() - t0;

    const t1 = performance.now();
    await users.verifyPassword("tidak-ada-user", "salah");
    const unknown = performance.now() - t1;

    expect(await users.verifyPassword("tidak-ada-user", "salah")).toBeNull();
    // unknown-user path must also pay the argon2 cost (not an instant return).
    // generous bound to avoid flakiness on slow CI.
    expect(unknown).toBeGreaterThan(known * 0.2);
  });

  test("findByUsername mendeteksi username duplikat", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    await users.create("fajar", "rahasia123");

    expect(await users.findByUsername("fajar")).not.toBeNull();
    expect(await users.findByUsername("orang-lain")).toBeNull();
  });

  test("findPublic tidak membocorkan password_hash", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);

    const id = await users.create("fajar", "rahasia123");
    const pub = (await users.findPublic(id)) as Record<string, unknown>;
    expect(pub.username).toBe("fajar");
    expect(pub.password_hash).toBeUndefined();
  });

  test("usernameExists abaikan kapital", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    await users.create("fajar", "rahasia123");

    expect(await users.usernameExists("fajar")).toBe(true);
    expect(await users.usernameExists("Fajar")).toBe(true);
    expect(await users.usernameExists("FAJAR")).toBe(true);
    expect(await users.usernameExists("fajar2")).toBe(false);
  });
});
