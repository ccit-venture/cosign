import { Hono } from "hono";
import type { Context } from "hono";
import type { Db } from "../runtime";
import { UserModel, type UserStatus } from "../models/user.model";
import { KaryaModel } from "../models/karya.model";
import { CommentModel } from "../models/comment.model";
import { ModerationModel } from "../models/moderation.model";
import { requireAdmin } from "../middleware/admin.middleware";
import { view, redirect, flashSuccess, flashError, type AppEnv } from "../view";
import { withComposition } from "../composition";

/**
 * Admin controller (mounted at /admin): moderation & management.
 * All mutations are form POST + redirect (PRG) — no JSON API.
 */
export function adminController(db: Db) {
  const app = new Hono<AppEnv>();

  const users = new UserModel(db.driver);
  const karya = new KaryaModel(db.driver);
  const comments = new CommentModel(db.driver);
  const log = new ModerationModel(db.driver);

  app.use("*", requireAdmin(db));

  /** Role of the admin performing the request. */
  async function actorRole(c: Context<AppEnv>): Promise<"admin" | "superadmin"> {
    return (await users.isSuperAdmin(c.get("userId") as string)) ? "superadmin" : "admin";
  }

  /**
   * Who may moderate whom:
   *   - nobody touches their own account
   *   - a superadmin can act on members and admins
   *   - an admin can act on members only
   *   - a superadmin account can never be touched from the panel (CLI only)
   */
  async function canActOn(
    c: Context<AppEnv>,
    target: { id: string; role: "member" | "admin" | "superadmin" }
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (target.id === c.get("userId")) {
      return { ok: false, message: "You cannot moderate your own account." };
    }
    if (target.role === "superadmin") {
      return {
        ok: false,
        message: "Superadmin accounts can only be changed from the CLI (bun run admin:revoke).",
      };
    }
    if (target.role === "admin" && (await actorRole(c)) !== "superadmin") {
      return { ok: false, message: "Only a superadmin can moderate another admin." };
    }
    return { ok: true };
  }

  /** Preset takedown reasons — the last one reveals a custom text field. */
  const OTHER_REASON = "Other (write your own)";
  const TAKEDOWN_REASONS = [
    "Inappropriate imagery",
    "Hateful or harassing content",
    "Spam or misleading content",
    "Copyright / not the creator's own work",
    OTHER_REASON,
  ];

  /** Rows per page in the admin tables (kept small enough to scan). */
  const PER_PAGE = 12;

  /** Parse ?page= safely and clamp it to the available range. */
  function pager(c: Context<AppEnv>, total: number) {
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const raw = Number.parseInt(c.req.query("page") ?? "1", 10);
    const page = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), pages) : 1;
    return {
      page,
      pages,
      total,
      perPage: PER_PAGE,
      offset: (page - 1) * PER_PAGE,
      from: total === 0 ? 0 : (page - 1) * PER_PAGE + 1,
      to: Math.min(page * PER_PAGE, total),
    };
  }

  // GET /admin — dashboard
  app.get("/", async (c) => {
    const allUsers = await users.listForAdmin();
    const allKarya = await karya.listForAdmin();
    const counts = {
      users: allUsers.length,
      suspended: allUsers.filter((u) => u.status === "suspended").length,
      admins: allUsers.filter((u) => u.role === "admin").length,
      works: allKarya.length,
      takenDown: allKarya.filter((k) => k.status === "taken_down").length,
      comments: await comments.countAll(),
    };
    return view(c, "admin/dashboard", {
      counts,
      actorRole: await actorRole(c),
      recentLog: await log.recent(8),
      recentTakedowns: allKarya.filter((k) => k.status === "taken_down").slice(0, 5),
    });
  });

  // GET /admin/works — all works with status filter
  app.get("/works", async (c) => {
    const status = c.req.query("status") ?? "";
    const q = c.req.query("q")?.trim() ?? "";
    const filter = {
      status: status === "taken_down" || status === "published" ? status : undefined,
      q: q || undefined,
    };
    const meta = pager(c, await karya.countForAdmin(filter));
    const rows = await karya.listForAdminPage(filter, PER_PAGE, meta.offset);
    return view(c, "admin/works/index", {
      karya: rows,
      aktif: status,
      q,
      meta,
    });
  });

  // GET /admin/works/:id — preview + moderation panel
  app.get("/works/:id", async (c) => {
    const item = await karya.findById(c.req.param("id")!);
    if (!item) {
      flashError(c, "Work not found.");
      return redirect(c, "/admin/works");
    }
    const rows = (await withComposition([item], karya)) as Array<
      Record<string, unknown> & { parts: Record<string, string>; like_count: number }
    >;
    const withComp = rows[0];
    return view(c, "admin/works/show", {
      karya: withComp,
      raw: item,
      reasonOptions: TAKEDOWN_REASONS,
      otherReason: OTHER_REASON,
      author: await users.findForAdmin(item.user_id),
      history: await log.forTarget("karya", item.id),
      comments: await comments.byKarya(item.id),
    });
  });

  // POST /admin/works/:id/takedown — soft delete with a reason
  app.post("/works/:id/takedown", async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item) {
      flashError(c, "Work not found.");
      return redirect(c, "/admin/works");
    }
    const body = await c.req.parseBody();
    const choice = String(body.reason ?? "").trim();
    const custom = String(body.custom_reason ?? "").trim();
    // "Other" resolves to the custom text; anything else must be a known preset.
    const reason =
      choice === OTHER_REASON ? custom : TAKEDOWN_REASONS.includes(choice) ? choice : "";
    if (!reason) {
      flashError(
        c,
        choice === OTHER_REASON
          ? "Write your own reason before taking this work down."
          : "A reason is required to take a work down."
      );
      return redirect(c, `/admin/works/${id}`);
    }
    await karya.takedown(id, c.get("userId") as string, reason);
    await log.log({
      adminId: c.get("userId") as string,
      action: "karya.takedown",
      targetType: "karya",
      targetId: id,
      reason,
    });
    flashSuccess(c, `"${item.judul}" is now hidden from the public site.`);
    return redirect(c, `/admin/works/${id}`);
  });

  // POST /admin/works/:id/restore — undo a takedown
  app.post("/works/:id/restore", async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item) {
      flashError(c, "Work not found.");
      return redirect(c, "/admin/works");
    }
    await karya.restore(id);
    await log.log({
      adminId: c.get("userId") as string,
      action: "karya.restore",
      targetType: "karya",
      targetId: id,
    });
    flashSuccess(c, `"${item.judul}" is public again.`);
    return redirect(c, `/admin/works/${id}`);
  });

  // GET /admin/users — all accounts with status filter
  app.get("/users", async (c) => {
    const status = c.req.query("status") ?? "";
    const q = c.req.query("q")?.trim() ?? "";
    const filter = {
      status: status === "active" || status === "suspended" ? (status as UserStatus) : undefined,
      q: q || undefined,
    };
    const meta = pager(c, await users.countForAdmin(filter));
    const rows = await users.listForAdminPage(filter, PER_PAGE, meta.offset);
    return view(c, "admin/users/index", {
      users: rows,
      aktif: status,
      q,
      meta,
      actorRole: await actorRole(c),
    });
  });

  // GET /admin/users/:id — account detail + moderation panel
  app.get("/users/:id", async (c) => {
    const target = await users.findForAdmin(c.req.param("id")!);
    if (!target) {
      flashError(c, "User not found.");
      return redirect(c, "/admin/users");
    }
    return view(c, "admin/users/show", {
      target,
      actorRole: await actorRole(c),
      isSelf: target.id === c.get("userId"),
      works: (await karya.listForAdmin()).filter((k) => k.user_id === target.id),
      history: await log.forTarget("user", target.id),
    });
  });

  // POST /admin/users/:id/suspend — deactivate + kill all sessions
  app.post("/users/:id/suspend", async (c) => {
    const id = c.req.param("id")!;
    const target = await users.findForAdmin(id);
    if (!target) {
      flashError(c, "User not found.");
      return redirect(c, "/admin/users");
    }
    const allowed = await canActOn(c, target);
    if (!allowed.ok) {
      flashError(c, allowed.message);
      return redirect(c, `/admin/users/${id}`);
    }
    const body = await c.req.parseBody();
    const reason = String(body.reason ?? "").trim();
    if (!reason) {
      flashError(c, "A reason is required to suspend an account.");
      return redirect(c, `/admin/users/${id}`);
    }
    await users.suspend(id, reason);
    // Suspension is immediate: drop every session so no tab stays logged in.
    await db.driver.run("DELETE FROM sessions WHERE user_id = ?", [id]);
    await log.log({
      adminId: c.get("userId") as string,
      action: "user.suspend",
      targetType: "user",
      targetId: id,
      reason,
    });
    flashSuccess(c, `@${target.username} is suspended. Their works are hidden.`);
    return redirect(c, `/admin/users/${id}`);
  });

  // POST /admin/users/:id/reactivate
  app.post("/users/:id/reactivate", async (c) => {
    const id = c.req.param("id")!;
    const target = await users.findForAdmin(id);
    if (!target) {
      flashError(c, "User not found.");
      return redirect(c, "/admin/users");
    }
    const allowed = await canActOn(c, target);
    if (!allowed.ok) {
      flashError(c, allowed.message);
      return redirect(c, `/admin/users/${id}`);
    }
    await users.reactivate(id);
    await log.log({
      adminId: c.get("userId") as string,
      action: "user.reactivate",
      targetType: "user",
      targetId: id,
    });
    flashSuccess(c, `@${target.username} is active again.`);
    return redirect(c, `/admin/users/${id}`);
  });

  // POST /admin/users/:id/role — superadmin only
  app.post("/users/:id/role", async (c) => {
    const id = c.req.param("id")!;
    const target = await users.findForAdmin(id);
    if (!target) {
      flashError(c, "User not found.");
      return redirect(c, "/admin/users");
    }
    if (id === c.get("userId")) {
      flashError(c, "You cannot change your own role.");
      return redirect(c, `/admin/users/${id}`);
    }
    if ((await actorRole(c)) !== "superadmin") {
      flashError(c, "Only a superadmin can change roles.");
      return redirect(c, `/admin/users/${id}`);
    }
    if (target.role === "superadmin") {
      flashError(c, "Superadmin accounts can only be changed from the CLI (bun run admin:revoke).");
      return redirect(c, `/admin/users/${id}`);
    }
    const body = await c.req.parseBody();
    const role = String(body.role ?? "");
    if (role !== "admin" && role !== "member") {
      flashError(c, "Invalid role.");
      return redirect(c, `/admin/users/${id}`);
    }
    await users.setRole(id, role);
    await log.log({
      adminId: c.get("userId") as string,
      action: role === "admin" ? "user.promote" : "user.demote",
      targetType: "user",
      targetId: id,
    });
    flashSuccess(
      c,
      role === "admin" ? `@${target.username} is now an admin.` : `@${target.username} is now a member.`
    );
    return redirect(c, `/admin/users/${id}`);
  });

  // GET /admin/log — audit trail (paginated, filter by admin & action)
  app.get("/log", async (c) => {
    const adminFilter = c.req.query("admin") ?? "";
    const action = c.req.query("action") ?? "";
    const filter = {
      admin: adminFilter || undefined,
      action: action || undefined,
    };
    const meta = pager(c, await log.count(filter));
    const entries = await log.list(filter, PER_PAGE, meta.offset);
    return view(c, "admin/log", {
      entries,
      meta,
      aktifAdmin: adminFilter,
      aktifAction: action,
      adminOptions: await log.adminOptions(),
      actionOptions: await log.actionOptions(),
    });
  });

  return app;
}
