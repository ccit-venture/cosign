import { describe, expect, test } from "bun:test";
import { UserModel } from "../src/models/user.model";
import { KaryaModel } from "../src/models/karya.model";
import { FollowModel } from "../src/models/follow.model";
import { createTestDb } from "./helpers";
import { BunPasswords } from "../src/platform/passwords-bun";
import { DiskStorage } from "../src/platform/storage-disk";
import { configureRuntime } from "../src/runtime";

// Model memakai facade password/storage — konfigurasikan runtime seperti di server.
configureRuntime({ storage: new DiskStorage("uploads"), passwords: new BunPasswords() });


describe("FollowModel", () => {
  test("toggle follow, isFollowing, follower/following counts", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    const follows = new FollowModel(db);
    const alice = await users.create("alice", "rahasia123");
    const bob = await users.create("bob", "rahasia123");

    expect(await follows.isFollowing(alice, bob)).toBe(false);
    expect(await follows.toggle(alice, bob)).toBe(true);
    expect(await follows.isFollowing(alice, bob)).toBe(true);
    expect(await follows.followerCount(bob)).toBe(1);
    expect(await follows.followingCount(alice)).toBe(1);
    expect(await follows.followerCount(alice)).toBe(0);

    expect(await follows.toggle(alice, bob)).toBe(false);
    expect(await follows.isFollowing(alice, bob)).toBe(false);
    expect(await follows.followerCount(bob)).toBe(0);
  });

  test("feed only returns works from followed creators", async () => {
    const db = await createTestDb();
    const users = new UserModel(db);
    const karya = new KaryaModel(db);
    const follows = new FollowModel(db);
    const fan = await users.create("fan", "rahasia123");
    const followed = await users.create("followed", "rahasia123");
    const stranger = await users.create("stranger", "rahasia123");

    await karya.create({ userId: followed, judul: "Followed Work", deskripsi: "", kategori: "design" });
    await karya.create({ userId: stranger, judul: "Stranger Work", deskripsi: "", kategori: "design" });
    await karya.create({ userId: fan, judul: "Own Work", deskripsi: "", kategori: "design" });

    await follows.toggle(fan, followed);
    const feed = (await follows.feed(fan)) as unknown as Array<{ judul: string; username: string }>;
    expect(feed).toHaveLength(1);
    expect(feed[0].judul).toBe("Followed Work");
    expect(feed[0].username).toBe("followed");

    await follows.toggle(fan, followed);
    expect(await follows.feed(fan)).toHaveLength(0);
  });
});
