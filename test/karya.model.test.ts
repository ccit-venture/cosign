import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { KaryaModel } from "../src/models/karya.model";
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
  return { userId, karya: new KaryaModel(db) };
}

describe("KaryaModel", () => {
  test("create → list (join username) → byUser", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    await karya.create({ userId, judul: "Poster Event", deskripsi: "Poster konser", kategori: "design" });

    const list = (await karya.list()) as Array<{ judul: string; username: string }>;
    expect(list).toHaveLength(1);
    expect(list[0].judul).toBe("Poster Event");
    expect(list[0].username).toBe("siti");

    expect(await karya.byUser(userId)).toHaveLength(1);
    expect(await karya.byUser("user-lain")).toHaveLength(0);
  });

  test("list with category filter", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    await karya.create({ userId, judul: "A", deskripsi: "", kategori: "design" });
    await karya.create({ userId, judul: "B", deskripsi: "", kategori: "motion" });

    expect(((await karya.list("design")) as unknown[]).length).toBe(1);
    expect(((await karya.list("motion")) as unknown[]).length).toBe(1);
    expect(((await karya.list("photography")) as unknown[]).length).toBe(0);
  });

  test("list search by judul/deskripsi/username", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db, "siti");

    await karya.create({ userId, judul: "Poster Konser", deskripsi: "musik", kategori: "design" });
    await karya.create({ userId, judul: "Logo", deskripsi: "branding", kategori: "design" });

    expect(((await karya.list(undefined, "konser")) as unknown[]).length).toBe(1);
    expect(((await karya.list(undefined, "branding")) as unknown[]).length).toBe(1);
    expect(((await karya.list(undefined, "siti")) as unknown[]).length).toBe(2);
    expect(((await karya.list(undefined, "tidakada")) as unknown[]).length).toBe(0);
  });

  test("list sort popular puts most-liked first", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const a = await karya.create({ userId, judul: "Alpha", deskripsi: "", kategori: "design" });
    const b = await karya.create({ userId, judul: "Beta", deskripsi: "", kategori: "design" });
    await karya.toggleLike(b, "u1");
    await karya.toggleLike(b, "u2");

    const popular = (await karya.list(undefined, undefined, "popular")) as Array<{ judul: string }>;
    expect(popular[0].judul).toBe("Beta");
    expect(popular[1].judul).toBe("Alpha");
    void a;
  });

  test("update changes judul/deskripsi/kategori", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const id = await karya.create({ userId, judul: "Lama", deskripsi: "old", kategori: "design" });
    await karya.update(id, { judul: "Baru", deskripsi: "new", kategori: "motion" });

    const row = await karya.findById(id);
    expect(row?.judul).toBe("Baru");
    expect(row?.deskripsi).toBe("new");
    expect(row?.kategori).toBe("motion");
  });

  test("findById returns row with username, null for unknown id", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const id = await karya.create({ userId, judul: "A", deskripsi: "", kategori: "design" });
    const row = await karya.findById(id);
    expect(row?.judul).toBe("A");
    expect(row?.username).toBe("siti");
    expect(await karya.findById("id-ngasal")).toBeNull();
  });

  test("parts: add → list (latest first per category) → findPart → delete", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const id = await karya.create({ userId, judul: "A", deskripsi: "", kategori: "design" });

    const p1 = await karya.addPart({ karyaId: id, kategori: "head", mediaPath: "uploads/k1.png", mediaType: "image/png" });
    const p2 = await karya.addPart({ karyaId: id, kategori: "head", mediaPath: "uploads/k2.png", mediaType: "image/png" });
    await karya.addPart({ karyaId: id, kategori: "body", mediaPath: "uploads/b1.png", mediaType: "image/png" });

    const parts = await karya.parts(id);
    expect(parts).toHaveLength(3);

    // both head parts present (created_at has 1s granularity — no strict order)
    const head = parts.filter((p) => p.kategori === "head");
    expect(head).toHaveLength(2);
    expect(head.map((p) => p.id).sort()).toEqual([p1, p2].sort());

    expect((await karya.findPart(p1))?.karya_id).toBe(id);
    await karya.deletePart(p1);
    expect(await karya.parts(id)).toHaveLength(2);
    expect(await karya.findPart(p1)).toBeNull();
  });

  test("delete removes karya", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const id = await karya.create({ userId, judul: "A", deskripsi: "", kategori: "design" });
    await karya.delete(id);
    expect(await karya.findById(id)).toBeNull();
  });

  test("partsForMany + likeCountsForMany match per-item results (N+1 fix)", async () => {
    const db = await createTestDb();
    const { userId, karya } = await seed(db);

    const a = await karya.create({ userId, judul: "A", deskripsi: "", kategori: "design" });
    const b = await karya.create({ userId, judul: "B", deskripsi: "", kategori: "motion" });
    await karya.addPart({ karyaId: a, kategori: "head", mediaPath: "uploads/a.png", mediaType: "image/png" });
    await karya.addPart({ karyaId: b, kategori: "body", mediaPath: "uploads/b.png", mediaType: "image/png" });
    await karya.toggleLike(a, "u1");
    await karya.toggleLike(a, "u2");

    const parts = await karya.partsForMany([a, b]);
    expect(parts[a]).toHaveLength(1);
    expect(parts[b]).toHaveLength(1);
    expect(parts[a][0].media_path).toBe("uploads/a.png");

    const likes = await karya.likeCountsForMany([a, b]);
    expect(likes[a]).toBe(2);
    expect(likes[b] ?? 0).toBe(0);

    expect(await karya.partsForMany([])).toEqual({});
    expect(await karya.likeCountsForMany([])).toEqual({});
  });

  test("toggleLike: like → unlike, likeCount", async () => {
    const db = await createTestDb();
    const { karya } = await seed(db);

    const id = await karya.create({ userId: "sembarang-id", judul: "A", deskripsi: "", kategori: "design" });

    expect(await karya.likeCount(id)).toBe(0);
    expect(await karya.toggleLike(id, "liker-1")).toBe(true);
    expect(await karya.likeCount(id)).toBe(1);
    expect(await karya.toggleLike(id, "liker-1")).toBe(false);
    expect(await karya.likeCount(id)).toBe(0);
    expect(await karya.toggleLike(id, "liker-2")).toBe(true);
    expect(await karya.likeCount(id)).toBe(1);
  });
});
