import type { SqlDriver } from "../data/types";

export type ModerationAction =
  | "karya.takedown"
  | "karya.restore"
  | "user.suspend"
  | "user.reactivate"
  | "user.promote"
  | "user.demote";

export type ModerationEntry = {
  id: string;
  admin_id: string;
  admin_username: string;
  action: ModerationAction;
  target_type: "karya" | "user";
  target_id: string;
  reason: string | null;
  created_at: string;
};

/** Model: moderation_log — audit trail for every admin action. */
export class ModerationModel {
  constructor(private db: SqlDriver) {}

  /** Append one entry. Never throws for a missing admin row (FK not enforced). */
  async log(data: {
    adminId: string;
    action: ModerationAction;
    targetType: "karya" | "user";
    targetId: string;
    reason?: string | null;
  }): Promise<void> {
    await this.db.run(
      `INSERT INTO moderation_log (id, admin_id, action, target_type, target_id, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        data.adminId,
        data.action,
        data.targetType,
        data.targetId,
        data.reason?.trim() || null,
      ]
    );
  }

  /** Recent entries, newest first (admin dashboard feed). */
  async recent(limit = 100): Promise<ModerationEntry[]> {
    return await this.db.all<ModerationEntry>(
      `SELECT m.*, COALESCE(u.username, '(deleted)') AS admin_username
         FROM moderation_log m
         LEFT JOIN users u ON u.id = m.admin_id
         ORDER BY m.created_at DESC, m.rowid DESC
         LIMIT ?`,
      [limit]
    );
  }

  /**
   * Shared WHERE builder for the paginated list + count.
   * `admin` accepts a username (clean URLs: ?admin=superadmin) or a raw id
   * (old links), hence the OR.
   */
  private filterSql(filter?: { admin?: string; action?: string }) {
    const where: string[] = [];
    const params: string[] = [];
    if (filter?.admin) {
      where.push("(u.username = ? OR m.admin_id = ?)");
      params.push(filter.admin, filter.admin);
    }
    if (filter?.action) {
      where.push("m.action = ?");
      params.push(filter.action);
    }
    return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /** Paginated audit trail with optional admin/action filters. */
  async list(
    filter: { admin?: string; action?: string },
    limit: number,
    offset: number
  ): Promise<ModerationEntry[]> {
    const { whereSql, params } = this.filterSql(filter);
    return await this.db.all<ModerationEntry>(
      `SELECT m.*, COALESCE(u.username, '(deleted)') AS admin_username
         FROM moderation_log m
         LEFT JOIN users u ON u.id = m.admin_id
         ${whereSql}
         ORDER BY m.created_at DESC, m.rowid DESC
         LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
  }

  /** Total rows matching the filter (for the pager). */
  async count(filter?: { admin?: string; action?: string }): Promise<number> {
    const { whereSql, params } = this.filterSql(filter);
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM moderation_log m
         LEFT JOIN users u ON u.id = m.admin_id
         ${whereSql}`,
      params
    );
    return row?.n ?? 0;
  }

  /** Admins who appear in the log (usernames for the filter dropdown). */
  async adminOptions(): Promise<string[]> {
    const rows = await this.db.all<{ username: string }>(
      `SELECT DISTINCT COALESCE(u.username, '(deleted)') AS username
         FROM moderation_log m
         LEFT JOIN users u ON u.id = m.admin_id
         ORDER BY username ASC`
    );
    return rows.map((r) => r.username);
  }

  /** Actions that actually appear in the log (for the filter dropdown). */
  async actionOptions(): Promise<string[]> {
    const rows = await this.db.all<{ action: string }>(
      "SELECT DISTINCT action FROM moderation_log ORDER BY action ASC"
    );
    return rows.map((r) => r.action);
  }

  /** Entries for one target (shown on the karya/user detail pages). */
  async forTarget(
    targetType: "karya" | "user",
    targetId: string
  ): Promise<ModerationEntry[]> {
    return await this.db.all<ModerationEntry>(
      `SELECT m.*, COALESCE(u.username, '(deleted)') AS admin_username
         FROM moderation_log m
         LEFT JOIN users u ON u.id = m.admin_id
         WHERE m.target_type = ? AND m.target_id = ?
         ORDER BY m.created_at DESC, m.rowid DESC`,
      [targetType, targetId]
    );
  }

  /** Count per action — dashboard summary. */
  async counts(): Promise<Record<string, number>> {
    const rows = await this.db.all<{ action: string; n: number }>(
      "SELECT action, COUNT(*) AS n FROM moderation_log GROUP BY action"
    );
    const out: Record<string, number> = {};
    for (const r of rows) out[r.action] = r.n;
    return out;
  }
}
