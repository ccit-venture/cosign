import type { SqlDriver, SqlValue } from "../data/types";
import { hashPassword, verifyPassword } from "../passwords";

export type UserRole = "member" | "admin" | "superadmin";

/** Roles that may open the moderation panel. */
const PANEL_ROLES: UserRole[] = ["admin", "superadmin"];
export type UserStatus = "active" | "suspended";

export type PublicUser = {
  id: string;
  username: string;
  full_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  role: UserRole;
  status: UserStatus;
};

/** Row shape for the admin user list (includes moderation columns). */
export type AdminUserRow = PublicUser & {
  created_at: string;
  suspended_at: string | null;
  suspended_reason: string | null;
  karya_count: number;
};

/**
 * Precomputed argon2 hash of a random password, used only to keep
 * `verifyPassword` timing constant when the username does not exist.
 */
const DUMMY_HASH =
  "$argon2id$v=19$m=65536,t=2,p=1$wlQas72+XrrSOA60slXZnFgVs9NupG2G8D0Hn9AAogw$8yFIZ3q5XU+vLlU7CbQINxFqH1TyCD7hEW+dB1irSP8";

/** Model: users table — app auth. */
export class UserModel {
  constructor(private db: SqlDriver) {}

  /** Find full user (incl. password_hash) by username — for login. */
  async findByUsername(username: string): Promise<{
    id: string;
    username: string;
    password_hash: string;
    role: UserRole;
    status: UserStatus;
  } | null> {
    return await this.db.get<{
      id: string;
      username: string;
      password_hash: string;
      role: UserRole;
      status: UserStatus;
    }>("SELECT id, username, password_hash, role, status FROM users WHERE username = ?", [
      username,
    ]);
  }

  /** True if a username is taken, ignoring case ("Admin" matches "admin"). */
  async usernameExists(username: string): Promise<boolean> {
    const row = await this.db.get("SELECT 1 FROM users WHERE lower(username) = lower(?)", [
      username,
    ]);
    return row !== null;
  }

  /** Public user data by id (no password). */
  async findPublic(id: string): Promise<PublicUser | null> {
    return await this.db.get<PublicUser>(
      "SELECT id, username, full_name, bio, avatar_path, role, status FROM users WHERE id = ?",
      [id]
    );
  }

  /** Public user data by username (for profile page). */
  async findByUsernamePublic(username: string): Promise<PublicUser | null> {
    return await this.db.get<PublicUser>(
      "SELECT id, username, full_name, bio, avatar_path, role, status FROM users WHERE username = ?",
      [username]
    );
  }

  /** Update profile fields (full name, bio). */
  async updateProfile(id: string, data: { fullName: string; bio: string }): Promise<void> {
    await this.db.run("UPDATE users SET full_name = ?, bio = ? WHERE id = ?", [
      data.fullName || null,
      data.bio || null,
      id,
    ]);
  }

  /** Replace avatar path (returns the previous path for file cleanup). */
  async setAvatar(id: string, path: string | null): Promise<string | null> {
    const row = await this.db.get<{ avatar_path: string | null }>(
      "SELECT avatar_path FROM users WHERE id = ?",
      [id]
    );
    await this.db.run("UPDATE users SET avatar_path = ? WHERE id = ?", [path, id]);
    return row?.avatar_path ?? null;
  }

  /** Register: hash password, save user, return id. */
  async create(username: string, password: string, fullName?: string): Promise<string> {
    const id = crypto.randomUUID();
    const hash = await hashPassword(password);
    await this.db.run(
      "INSERT INTO users (id, username, full_name, password_hash) VALUES (?, ?, ?, ?)",
      [id, username, fullName ?? null, hash]
    );
    return id;
  }

  // --- admin / moderation ---

  /** Role + status only (cheap lookup for middleware). */
  async findAccess(id: string): Promise<{ role: UserRole; status: UserStatus } | null> {
    return await this.db.get<{ role: UserRole; status: UserStatus }>(
      "SELECT role, status FROM users WHERE id = ?",
      [id]
    );
  }

  /** True when the user may open /admin (admin or superadmin). */
  async isAdmin(id: string): Promise<boolean> {
    const row = await this.findAccess(id);
    return row !== null && PANEL_ROLES.includes(row.role);
  }

  /** True only for the highest role — the one allowed to touch other admins. */
  async isSuperAdmin(id: string): Promise<boolean> {
    return (await this.findAccess(id))?.role === "superadmin";
  }

  /** Role of a user (null when the user does not exist). */
  async roleOf(id: string): Promise<UserRole | null> {
    return (await this.findAccess(id))?.role ?? null;
  }

  /** True when the user is active (not suspended). */
  async isActive(id: string): Promise<boolean> {
    const row = await this.findAccess(id);
    return row?.status === "active";
  }

  /** Shared WHERE builder for the admin list + count (keeps them in sync). */
  private adminFilter(filter?: { status?: UserStatus; q?: string }) {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter?.status) {
      where.push("u.status = ?");
      params.push(filter.status);
    }
    if (filter?.q) {
      where.push("(u.username LIKE ? OR u.full_name LIKE ?)");
      params.push(`%${filter.q}%`, `%${filter.q}%`);
    }
    return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /** Admin list: every user with karya count, newest first. */
  async listForAdmin(filter?: { status?: UserStatus; q?: string }): Promise<AdminUserRow[]> {
    const { whereSql, params } = this.adminFilter(filter);
    return await this.db.all<AdminUserRow>(
      `SELECT u.id, u.username, u.full_name, u.bio, u.avatar_path, u.role, u.status,
                u.created_at, u.suspended_at, u.suspended_reason,
                (SELECT COUNT(*) FROM karya k WHERE k.user_id = u.id) AS karya_count
         FROM users u
         ${whereSql}
         ORDER BY u.created_at DESC`,
      params
    );
  }

  /** Same as listForAdmin but paginated (admin users table). */
  async listForAdminPage(
    filter: { status?: UserStatus; q?: string },
    limit: number,
    offset: number
  ): Promise<AdminUserRow[]> {
    const { whereSql, params } = this.adminFilter(filter);
    return await this.db.all<AdminUserRow>(
      `SELECT u.id, u.username, u.full_name, u.bio, u.avatar_path, u.role, u.status,
                u.created_at, u.suspended_at, u.suspended_reason,
                (SELECT COUNT(*) FROM karya k WHERE k.user_id = u.id) AS karya_count
         FROM users u
         ${whereSql}
         ORDER BY u.created_at DESC
         LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
  }

  /** Total accounts matching the admin filter (for the pager). */
  async countForAdmin(filter?: { status?: UserStatus; q?: string }): Promise<number> {
    const { whereSql, params } = this.adminFilter(filter);
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM users u ${whereSql}`,
      params
    );
    return row?.n ?? 0;
  }

  /** Admin detail by id (includes moderation columns). */
  async findForAdmin(id: string): Promise<AdminUserRow | null> {
    return await this.db.get<AdminUserRow>(
      `SELECT u.id, u.username, u.full_name, u.bio, u.avatar_path, u.role, u.status,
                u.created_at, u.suspended_at, u.suspended_reason,
                (SELECT COUNT(*) FROM karya k WHERE k.user_id = u.id) AS karya_count
         FROM users u WHERE u.id = ?`,
      [id]
    );
  }

  /** Suspend a user: blocks login and hides their published works. */
  async suspend(id: string, reason: string): Promise<void> {
    await this.db.run(
      "UPDATE users SET status = 'suspended', suspended_at = datetime('now'), suspended_reason = ? WHERE id = ?",
      [reason || null, id]
    );
  }

  /** Reactivate a suspended user. */
  async reactivate(id: string): Promise<void> {
    await this.db.run(
      "UPDATE users SET status = 'active', suspended_at = NULL, suspended_reason = NULL WHERE id = ?",
      [id]
    );
  }

  /** Promote to admin or demote to member. */
  async setRole(id: string, role: UserRole): Promise<void> {
    await this.db.run("UPDATE users SET role = ? WHERE id = ?", [role, id]);
  }

  /** Find a user id by username (CLI helper). */
  async idByUsername(username: string): Promise<string | null> {
    const row = await this.db.get<{ id: string }>(
      "SELECT id FROM users WHERE lower(username) = lower(?)",
      [username]
    );
    return row?.id ?? null;
  }

  /** Verify login: return userId if password matches, null otherwise. */
  async verifyPassword(username: string, password: string): Promise<string | null> {
    const row = await this.findByUsername(username);
    // Always run a verify (even for unknown users) against a dummy hash so the
    // response time doesn't reveal whether the username exists (timing attack).
    const hash = row?.password_hash ?? DUMMY_HASH;
    const ok = await verifyPassword(password, hash);
    return row && ok ? row.id : null;
  }
}
