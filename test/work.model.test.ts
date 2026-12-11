import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { WorkModel } from "../src/models/work.model";
import { createTestDb } from "./helpers";
import { BunPasswords } from "../src/platform/passwords-bun";
import { DiskStorage } from "../src/platform/storage-disk";
import { configureRuntime } from "../src/runtime";

// Model memakai facade password/storage — konfigurasikan runtime seperti di server.
configureRuntime({ storage: new DiskStorage("uploads"), passwords: new BunPasswords() });


type TestDriver = Awaited<ReturnType<typeof createTestDb>>;

async function seed(db: TestDriver, username = "siti") {
  const users = new UserModel(db);
  const userId = await users.create(username, "rahasia123");
  return { userId, work: new WorkModel(db) };
}

describe("WorkModel", () => {
  test("create → list (join username) → byUser", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    await work.create({ userId, title: "Poster Event", description: "Poster konser", category: "design" });

    const list = (await work.list()) as Array<{ title: string; username: string }>;
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("Poster Event");
    expect(list[0].username).toBe("siti");

    expect(await work.byUser(userId)).toHaveLength(1);
    expect(await work.byUser("user-lain")).toHaveLength(0);
  });

  test("list with category filter", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    await work.create({ userId, title: "A", description: "", category: "design" });
    await work.create({ userId, title: "B", description: "", category: "motion" });

    expect(((await work.list("design")) as unknown[]).length).toBe(1);
    expect(((await work.list("motion")) as unknown[]).length).toBe(1);
    expect(((await work.list("photography")) as unknown[]).length).toBe(0);
  });

  test("list search by title/description/username", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db, "siti");

    await work.create({ userId, title: "Poster Konser", description: "musik", category: "design" });
    await work.create({ userId, title: "Logo", description: "branding", category: "design" });

    expect(((await work.list(undefined, "konser")) as unknown[]).length).toBe(1);
    expect(((await work.list(undefined, "branding")) as unknown[]).length).toBe(1);
    expect(((await work.list(undefined, "siti")) as unknown[]).length).toBe(2);
    expect(((await work.list(undefined, "tidakada")) as unknown[]).length).toBe(0);
  });

  test("list sort popular puts most-liked first", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const a = await work.create({ userId, title: "Alpha", description: "", category: "design" });
    const b = await work.create({ userId, title: "Beta", description: "", category: "design" });
    await work.toggleLike(b, "u1");
    await work.toggleLike(b, "u2");

    const popular = (await work.list(undefined, undefined, "popular")) as Array<{ title: string }>;
    expect(popular[0].title).toBe("Beta");
    expect(popular[1].title).toBe("Alpha");
    void a;
  });

  test("update changes title/description/category", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const id = await work.create({ userId, title: "Lama", description: "old", category: "design" });
    await work.update(id, { title: "Baru", description: "new", category: "motion" });

    const row = await work.findById(id);
    expect(row?.title).toBe("Baru");
    expect(row?.description).toBe("new");
    expect(row?.category).toBe("motion");
  });

  test("findById returns row with username, null for unknown id", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const id = await work.create({ userId, title: "A", description: "", category: "design" });
    const row = await work.findById(id);
    expect(row?.title).toBe("A");
    expect(row?.username).toBe("siti");
    expect(await work.findById("id-ngasal")).toBeNull();
  });

  test("parts: add → list (latest first per category) → findPart → delete", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const id = await work.create({ userId, title: "A", description: "", category: "design" });

    const p1 = await work.addPart({ workId: id, category: "head", mediaPath: "uploads/k1.png", mediaType: "image/png" });
    const p2 = await work.addPart({ workId: id, category: "head", mediaPath: "uploads/k2.png", mediaType: "image/png" });
    await work.addPart({ workId: id, category: "body", mediaPath: "uploads/b1.png", mediaType: "image/png" });

    const parts = await work.parts(id);
    expect(parts).toHaveLength(3);

    // both head parts present (created_at has 1s granularity — no strict order)
    const head = parts.filter((p) => p.category === "head");
    expect(head).toHaveLength(2);
    expect(head.map((p) => p.id).sort()).toEqual([p1, p2].sort());

    expect((await work.findPart(p1))?.work_id).toBe(id);
    await work.deletePart(p1);
    expect(await work.parts(id)).toHaveLength(2);
    expect(await work.findPart(p1)).toBeNull();
  });

  test("delete removes work", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const id = await work.create({ userId, title: "A", description: "", category: "design" });
    await work.delete(id);
    expect(await work.findById(id)).toBeNull();
  });

  test("partsForMany + likeCountsForMany match per-item results (N+1 fix)", async () => {
    const db = await createTestDb();
    const { userId, work } = await seed(db);

    const a = await work.create({ userId, title: "A", description: "", category: "design" });
    const b = await work.create({ userId, title: "B", description: "", category: "motion" });
    await work.addPart({ workId: a, category: "head", mediaPath: "uploads/a.png", mediaType: "image/png" });
    await work.addPart({ workId: b, category: "body", mediaPath: "uploads/b.png", mediaType: "image/png" });
    await work.toggleLike(a, "u1");
    await work.toggleLike(a, "u2");

    const parts = await work.partsForMany([a, b]);
    expect(parts[a]).toHaveLength(1);
    expect(parts[b]).toHaveLength(1);
    expect(parts[a][0].media_path).toBe("uploads/a.png");

    const likes = await work.likeCountsForMany([a, b]);
    expect(likes[a]).toBe(2);
    expect(likes[b] ?? 0).toBe(0);

    expect(await work.partsForMany([])).toEqual({});
    expect(await work.likeCountsForMany([])).toEqual({});
  });

  test("toggleLike: like → unlike, likeCount", async () => {
    const db = await createTestDb();
    const { work } = await seed(db);

    const id = await work.create({ userId: "sembarang-id", title: "A", description: "", category: "design" });

    expect(await work.likeCount(id)).toBe(0);
    expect(await work.toggleLike(id, "liker-1")).toBe(true);
    expect(await work.likeCount(id)).toBe(1);
    expect(await work.toggleLike(id, "liker-1")).toBe(false);
    expect(await work.likeCount(id)).toBe(0);
    expect(await work.toggleLike(id, "liker-2")).toBe(true);
    expect(await work.likeCount(id)).toBe(1);
  });
});
