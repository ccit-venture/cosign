import { Hono } from "hono";
import type { Db } from "../runtime";
import { UserModel } from "../models/user.model";
import { WorkModel } from "../models/work.model";
import { FollowModel } from "../models/follow.model";
import { requireAuth } from "../middleware/auth.middleware";
import { view, redirect, flashSuccess, flashError, type AppEnv } from "../view";
import { withComposition } from "../composition";
import { pageMeta, parsePage } from "../pagination";
import { PER_PAGE } from "../models/work.model";

/** Fixed list of work categories (used for filters & forms). */
export const CATEGORY_LIST = ["design", "illustration", "photography", "motion", "other"];

/** Old Indonesian slugs → English, so bookmarks and in-flight forms keep working. */
export const CATEGORY_ALIASES: Record<string, string> = {
  desain: "design",
  ilustrasi: "illustration",
  fotografi: "photography",
  motion: "motion",
  lainnya: "other",
};

/** Normalise a category slug (accepts legacy Indonesian values). */
export function normalizeCategory(raw: string | undefined | null): string | undefined {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return undefined;
  const mapped = CATEGORY_ALIASES[value] ?? value;
  return CATEGORY_LIST.includes(mapped) ? mapped : undefined;
}

/** Controller: public pages — homepage explore & profile. */
export function pageController(db: Db) {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const work = new WorkModel(db.driver);
    const category = normalizeCategory(c.req.query("category"));
    const q = c.req.query("q")?.trim() || undefined;
    const sort = c.req.query("sort") || "newest";

    const total = await work.countExplore(category, q);
    const meta = pageMeta(total, parsePage(c.req.query("page")), PER_PAGE);
    const items = await withComposition(
      await work.list(category, q, sort, meta.page, PER_PAGE),
      work
    );

    return view(c, "homepage/index", {
      work: items,
      categoryList: CATEGORY_LIST,
      active: category ?? "",
      q: q ?? "",
      sort,
      meta,
    });
  });

  app.get("/profile/:username", async (c) => {
    const users = new UserModel(db.driver);
    const user = await users.findByUsernamePublic(c.req.param("username"));
    // Suspended accounts are invisible to the public.
    if (!user || user.status !== "active") {
      flashError(c, "User not found.");
      return redirect(c, "/");
    }
    const work = new WorkModel(db.driver);
    const follows = new FollowModel(db.driver);
    const viewer = c.get("user");
    const total = await work.countByUserPublic(user.id);
    const meta = pageMeta(total, parsePage(c.req.query("page")), PER_PAGE);
    const items = await withComposition(
      await work.byUserPublic(user.id, meta.page, PER_PAGE),
      work
    );
    return view(c, "homepage/profile", {
      profile: user,
      work: items,
      meta,
      isSelf: viewer?.id === user.id,
      isFollowing: viewer ? await follows.isFollowing(viewer.id, user.id) : false,
      followerCount: await follows.followerCount(user.id),
      followingCount: await follows.followingCount(user.id),
    });
  });

  // POST /profile/:username/follow — toggle follow
  app.post("/profile/:username/follow", requireAuth(db), async (c) => {
    const users = new UserModel(db.driver);
    const target = await users.findByUsernamePublic(c.req.param("username")!);
    if (!target || target.status !== "active") {
      flashError(c, "User not found.");
      return redirect(c, "/");
    }
    const followerId = c.get("userId");
    if (followerId === target.id) {
      flashError(c, "You cannot follow yourself.");
      return redirect(c, `/profile/${target.username}`);
    }
    const nowFollowing = await new FollowModel(db.driver).toggle(followerId, target.id);
    flashSuccess(
      c,
      nowFollowing ? `Now following @${target.username}.` : `Unfollowed @${target.username}.`
    );
    return redirect(c, `/profile/${target.username}`);
  });

  // GET /feed — works from creators the logged-in user follows
  app.get("/feed", requireAuth(db), async (c) => {
    const work = new WorkModel(db.driver);
    const follows = new FollowModel(db.driver);
    const userId = c.get("userId") as string;
    const total = await follows.countFeed(userId);
    const meta = pageMeta(total, parsePage(c.req.query("page")), PER_PAGE);
    const items = await withComposition(
      await follows.feed(userId, meta.page, PER_PAGE),
      work
    );
    return view(c, "homepage/feed", { work: items, meta });
  });

  return app;
}
