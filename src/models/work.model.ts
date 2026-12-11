import type { SqlDriver } from "../data/types";

export type WorkPart = {
  id: string;
  work_id: string;
  category: string; // mirrors the slot key (kept for legacy cards)
  media_path: string;
  media_type: string | null;
  created_at: string;
  slot_id: string | null;
  anchor_x: number; // part anchor, fraction of its own width
  anchor_y: number; // part anchor, fraction of its own height
  width_ratio: number | null; // part width as a fraction of the canvas width
  natural_w: number | null;
  natural_h: number | null;
  is_default: number; // 0 | 1
  size_override: number; // 1 = width_ratio wins over the slot width
  svg_markup: string | null; // vector mode: sanitized <g data-slot data-part>
};

/** How a work is composed: raster layers with anchors, or one vector document. */
export type RenderMode = "canvas" | "vector";

/** One layer of the composition: a z-index, a mount point and a swap policy. */
export type WorkSlot = {
  id: string;
  work_id: string;
  slot_key: string; // slug per work, e.g. 'head', 'legs'
  label: string;
  z_index: number;
  swappable: number; // 0 | 1
  anchor_x: number; // mount point, fraction of canvas width
  anchor_y: number; // mount point, fraction of canvas height
  size_ratio: number | null; // layer width / canvas width (NULL = part's own width_ratio)
  created_at: string;
};

export type WorkAsset = {
  id: string;
  work_id: string;
  name: string | null;
  media_path: string;
  media_type: string | null;
  created_at: string;
};

/** Cards per page on the public lists (explore, profile, feed). */
export const PER_PAGE = 24;

/**
 * D1 allows at most 100 bound parameters per query, so `IN (?,?,…)` lists are
 * split. 90 leaves room for the other parameters in the same statement.
 */
const MAX_IN_PARAMS = 90;

function chunks<T>(items: T[], size = MAX_IN_PARAMS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Model: work + work_parts + likes. */
export class WorkModel {
  constructor(private db: SqlDriver) {}

  /** Shared WHERE builder for explore + its count (keeps them in sync). */
  private exploreFilter(category?: string, q?: string) {
    // Moderation: taken-down works and suspended authors never hit the explore page.
    const where: string[] = ["k.status = 'published'", "u.status = 'active'"];
    const params: string[] = [];
    if (category) {
      where.push("k.category = ?");
      params.push(category);
    }
    if (q) {
      where.push("(k.title LIKE ? OR k.description LIKE ? OR u.username LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /**
   * List published work from active creators (explore).
   *
   * `page` is 1-based; pass it to get one page back. Without it the query is
   * unbounded (used by admin/export paths), so every public page passes one —
   * an unbounded list is what made the D1 explore page exceed its 100-bind
   * limit once the gallery grew.
   */
  async list(category?: string, q?: string, sort?: string, page?: number, perPage = PER_PAGE) {
    const { whereSql, params } = this.exploreFilter(category, q);
    const orderSql =
      sort === "popular"
        ? "ORDER BY like_count DESC, k.created_at DESC"
        : sort === "oldest"
          ? "ORDER BY k.created_at ASC"
          : "ORDER BY k.created_at DESC";
    const limitSql = page ? "LIMIT ? OFFSET ?" : "";
    const args = page ? [...params, perPage, (page - 1) * perPage] : params;
    return await this.db.all(
      `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM works k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         ${whereSql}
         GROUP BY k.id
         ${orderSql}
         ${limitSql}`,
      args
    );
  }

  /** Total rows `list()` would return for the same filters. */
  async countExplore(category?: string, q?: string): Promise<number> {
    const { whereSql, params } = this.exploreFilter(category, q);
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM works k
         JOIN users u ON u.id = k.user_id
         ${whereSql}`,
      params
    );
    return Number(row?.n ?? 0);
  }

  /** List work owned by one user (includes username + like count for public cards). */
  async byUser(userId: string) {
    return await this.db.all(
      `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM works k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         WHERE k.user_id = ?
         GROUP BY k.id
         ORDER BY k.created_at DESC`,
      [userId]
    );
  }

  /** List published work of one user (public profile page). */
  async byUserPublic(userId: string, page?: number, perPage = PER_PAGE) {
    const limitSql = page ? "LIMIT ? OFFSET ?" : "";
    const args = page ? [userId, perPage, (page - 1) * perPage] : [userId];
    return await this.db.all(
      `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM works k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         WHERE k.user_id = ? AND k.status = 'published'
         GROUP BY k.id
         ORDER BY k.created_at DESC
         ${limitSql}`,
      args
    );
  }

  /** Total published work of one user (for the profile pager). */
  async countByUserPublic(userId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM works WHERE user_id = ? AND status = 'published'",
      [userId]
    );
    return Number(row?.n ?? 0);
  }

  /** Shared WHERE builder for the admin list + count (keeps them in sync). */
  private adminFilter(filter?: { status?: string; q?: string }) {
    const where: string[] = [];
    const params: string[] = [];
    if (filter?.status) {
      where.push("k.status = ?");
      params.push(filter.status);
    }
    if (filter?.q) {
      where.push("(k.title LIKE ? OR u.username LIKE ?)");
      params.push(`%${filter.q}%`, `%${filter.q}%`);
    }
    return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /** Admin list: every work regardless of status, with author + like count. */
  async listForAdmin(filter?: { status?: string; q?: string }) {
    const { whereSql, params } = this.adminFilter(filter);
    return await this.db.all<Record<string, unknown>>(
      `SELECT k.*, u.username, u.status AS author_status,
                COUNT(l.user_id) AS like_count
         FROM works k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         ${whereSql}
         GROUP BY k.id
         ORDER BY k.created_at DESC`,
      params
    );
  }

  /** Same as listForAdmin but paginated (admin works table). */
  async listForAdminPage(
    filter: { status?: string; q?: string },
    limit: number,
    offset: number
  ) {
    const { whereSql, params } = this.adminFilter(filter);
    return await this.db.all<Record<string, unknown>>(
      `SELECT k.*, u.username, u.status AS author_status,
                COUNT(l.user_id) AS like_count
         FROM works k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         ${whereSql}
         GROUP BY k.id
         ORDER BY k.created_at DESC
         LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
  }

  /** Total rows matching the admin filter (for the pager). */
  async countForAdmin(filter?: { status?: string; q?: string }): Promise<number> {
    const { whereSql, params } = this.adminFilter(filter);
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM works k
         JOIN users u ON u.id = k.user_id
         ${whereSql}`,
      params
    );
    return row?.n ?? 0;
  }

  /** Soft delete: hide a work from the public site but keep the data. */
  async takedown(id: string, adminId: string, reason: string): Promise<void> {
    await this.db.run(
      "UPDATE works SET status = 'taken_down', takedown_reason = ?, takedown_by = ?, takedown_at = datetime('now') WHERE id = ?",
      [reason || null, adminId, id]
    );
  }

  /** Undo a takedown. */
  async restore(id: string): Promise<void> {
    await this.db.run(
      "UPDATE works SET status = 'published', takedown_reason = NULL, takedown_by = NULL, takedown_at = NULL WHERE id = ?",
      [id]
    );
  }

  /** Find one work by id. */
  async findById(id: string) {
    return await this.db.get<{
      id: string;
      user_id: string;
      title: string;
      description: string | null;
      category: string | null;
      type: string;
      view_box: string;
      render_mode: RenderMode;
      username: string;
    }>("SELECT k.*, u.username FROM works k JOIN users u ON u.id = k.user_id WHERE k.id = ?", [
      id,
    ]);
  }

  /** Canvas/viewBox of a work (falls back to 3:4). */
  async viewBox(workId: string): Promise<string> {
    const row = await this.db.get<{ view_box: string | null }>(
      "SELECT view_box FROM works WHERE id = ?",
      [workId]
    );
    return row?.view_box || "0 0 900 1200";
  }

  /** How this work is composed ("canvas" | "vector"). */
  async renderMode(workId: string): Promise<RenderMode> {
    const row = await this.db.get<{ render_mode: string | null }>(
      "SELECT render_mode FROM works WHERE id = ?",
      [workId]
    );
    return row?.render_mode === "vector" ? "vector" : "canvas";
  }

  async setRenderMode(workId: string, mode: RenderMode): Promise<void> {
    await this.db.run("UPDATE works SET render_mode = ? WHERE id = ?", [mode, workId]);
  }

  /** Store the canvas ("0 0 W H") a work's parts are authored against. */
  async setViewBox(workId: string, viewBox: string): Promise<void> {
    await this.db.run("UPDATE works SET view_box = ? WHERE id = ?", [viewBox, workId]);
  }

  /** Create new work (no media — parts/assets are added separately), return id. */
  async create(data: {
    userId: string;
    title: string;
    description: string;
    category: string;
    type?: string;
  }): Promise<string> {
    const id = crypto.randomUUID();
    await this.db.run(
      "INSERT INTO works (id, user_id, title, description, category, type) VALUES (?, ?, ?, ?, ?, ?)",
      [id, data.userId, data.title, data.description, data.category, data.type ?? "2d"]
    );
    return id;
  }

  /** Update work metadata (title, description, category). */
  async update(
    id: string,
    data: { title: string; description: string; category: string }
  ): Promise<void> {
    await this.db.run("UPDATE works SET title = ?, description = ?, category = ? WHERE id = ?", [
      data.title,
      data.description,
      data.category,
      id,
    ]);
  }

  /**
   * Delete a work **and every row that belongs to it**.
   *
   * The schema has no foreign keys (D1 and SQLite both allow that), so nothing
   * cascades: deleting only the `works` row used to leave parts, slots, 3D
   * assets, likes, and comments behind forever. Called inside one transaction
   * so a failure cannot leave half a deletion.
   */
  async delete(id: string): Promise<void> {
    const owned = ["work_parts", "work_slots", "work_assets", "likes", "comments"];
    await this.db.withTransaction(async () => {
      for (const table of owned) {
        await this.db.run(`DELETE FROM ${table} WHERE work_id = ?`, [id]);
      }
      await this.db.run("DELETE FROM works WHERE id = ?", [id]);
    });
  }

  // --- slots ---

  /** Slots of one work, bottom layer first. */
  async slots(workId: string): Promise<WorkSlot[]> {
    return await this.db.all<WorkSlot>(
      "SELECT * FROM work_slots WHERE work_id = ? ORDER BY z_index ASC, created_at ASC",
      [workId]
    );
  }

  async findSlot(slotId: string): Promise<WorkSlot | null> {
    return await this.db.get<WorkSlot>("SELECT * FROM work_slots WHERE id = ?", [slotId]);
  }

  async findSlotByKey(workId: string, slotKey: string): Promise<WorkSlot | null> {
    return await this.db.get<WorkSlot>(
      "SELECT * FROM work_slots WHERE work_id = ? AND slot_key = ?",
      [workId, slotKey]
    );
  }

  /** Create a slot (layer) on a work, return its id. */
  async addSlot(data: {
    workId: string;
    slotKey: string;
    label: string;
    zIndex?: number;
    swappable?: number;
    anchorX?: number;
    anchorY?: number;
  }): Promise<string> {
    const id = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO work_slots (id, work_id, slot_key, label, z_index, swappable, anchor_x, anchor_y)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.workId,
        data.slotKey,
        data.label,
        data.zIndex ?? 0,
        data.swappable ?? 1,
        data.anchorX ?? 0.5,
        data.anchorY ?? 0.5,
      ]
    );
    return id;
  }

  /** Update slot metadata (label, z-index, swap policy, mount point). */
  async updateSlot(
    slotId: string,
    data: {
      label: string;
      zIndex: number;
      swappable: number;
      anchorX: number;
      anchorY: number;
      sizeRatio?: number | null;
    }
  ): Promise<void> {
    await this.db.run(
      "UPDATE work_slots SET label = ?, z_index = ?, swappable = ?, anchor_x = ?, anchor_y = ?, size_ratio = ? WHERE id = ?",
      [
        data.label,
        data.zIndex,
        data.swappable,
        data.anchorX,
        data.anchorY,
        data.sizeRatio ?? null,
        slotId,
      ]
    );
  }

  /** Persist a drag/resize from the canvas editor (mount point + layer width). */
  async updateSlotLayout(
    slotId: string,
    data: { anchorX: number; anchorY: number; sizeRatio: number | null }
  ): Promise<void> {
    await this.db.run(
      "UPDATE work_slots SET anchor_x = ?, anchor_y = ?, size_ratio = ? WHERE id = ?",
      [data.anchorX, data.anchorY, data.sizeRatio, slotId]
    );
  }

  async deleteSlot(slotId: string): Promise<void> {
    await this.db.run("DELETE FROM work_slots WHERE id = ?", [slotId]);
  }

  /**
   * Rewrite the layer stack. `idsTopFirst` is back-to-front reversed: the first
   * id becomes the frontmost layer and the rest go behind it, spaced by 10 so
   * a manual z-index edit still has room between neighbours.
   */
  async reorderSlots(workId: string, idsTopFirst: string[]): Promise<void> {
    await this.db.withTransaction(async () => {
      for (const [index, slotId] of idsTopFirst.entries()) {
        await this.db.run(
          "UPDATE work_slots SET z_index = ? WHERE id = ? AND work_id = ?",
          [(idsTopFirst.length - 1 - index) * 10, slotId, workId]
        );
      }
    });
  }

  /** Parts attached to one slot, newest first. */
  async partsBySlot(slotId: string): Promise<WorkPart[]> {
    return await this.db.all<WorkPart>(
      "SELECT * FROM work_parts WHERE slot_id = ? ORDER BY created_at DESC, rowid DESC",
      [slotId]
    );
  }

  // --- parts ---

  /** List parts of one work (latest first per category). */
  async parts(workId: string): Promise<WorkPart[]> {
    return await this.db.all<WorkPart>(
      "SELECT * FROM work_parts WHERE work_id = ? ORDER BY category, created_at DESC, rowid DESC",
      [workId]
    );
  }

  /** Add a part image to a work, return id. */
  async addPart(data: {
    workId: string;
    category: string;
    mediaPath: string;
    mediaType: string;
    slotId?: string | null;
    anchorX?: number;
    anchorY?: number;
    widthRatio?: number | null;
    naturalW?: number | null;
    naturalH?: number | null;
    isDefault?: boolean;
    sizeOverride?: boolean;
    svgMarkup?: string | null;
  }): Promise<string> {
    const id = crypto.randomUUID();
    if (data.isDefault) {
      // Only one default per slot.
      await this.db.run("UPDATE work_parts SET is_default = 0 WHERE slot_id = ?", [
        data.slotId ?? null,
      ]);
    }
    await this.db.run(
      `INSERT INTO work_parts
         (id, work_id, category, media_path, media_type, slot_id, anchor_x, anchor_y,
          width_ratio, natural_w, natural_h, is_default, size_override, svg_markup)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.workId,
        data.category,
        data.mediaPath,
        data.mediaType,
        data.slotId ?? null,
        data.anchorX ?? 0.5,
        data.anchorY ?? 0.5,
        data.widthRatio ?? null,
        data.naturalW ?? null,
        data.naturalH ?? null,
        data.isDefault ? 1 : 0,
        data.sizeOverride ? 1 : 0,
        data.svgMarkup ?? null,
      ]
    );
    return id;
  }

  /** Mark one part as the slot default (clears the flag on its siblings). */
  async setDefaultPart(slotId: string, partId: string): Promise<void> {
    await this.db.withTransaction(async () => {
      await this.db.run("UPDATE work_parts SET is_default = 0 WHERE slot_id = ?", [slotId]);
      await this.db.run("UPDATE work_parts SET is_default = 1 WHERE id = ? AND slot_id = ?", [
        partId,
        slotId,
      ]);
    });
  }

  /**
   * Re-anchor / rescale one variant without re-uploading it.
   * `widthRatio: null` clears the per-variant override (the variant follows the
   * slot width again).
   */
  async updatePartBox(
    partId: string,
    data: {
      anchorX: number;
      anchorY: number;
      widthRatio: number | null;
      /** Defaults to "override" whenever a width is supplied. */
      override?: number;
    }
  ): Promise<void> {
    const override = data.override ?? (data.widthRatio === null ? 0 : 1);
    await this.db.run(
      `UPDATE work_parts SET anchor_x = ?, anchor_y = ?, width_ratio = ?,
           size_override = ? WHERE id = ?`,
      [data.anchorX, data.anchorY, data.widthRatio, override ? 1 : 0, partId]
    );
  }

  /** Find one part (for delete + file cleanup). */
  async findPart(partId: string): Promise<WorkPart | null> {
    return await this.db.get<WorkPart>("SELECT * FROM work_parts WHERE id = ?", [partId]);
  }

  /** Delete one part. */
  async deletePart(partId: string): Promise<void> {
    await this.db.run("DELETE FROM work_parts WHERE id = ?", [partId]);
  }

  // --- 3D assets ---

  /** List 3D assets of one work (newest first). */
  async assets(workId: string): Promise<WorkAsset[]> {
    return await this.db.all<WorkAsset>(
      "SELECT * FROM work_assets WHERE work_id = ? ORDER BY created_at DESC, id DESC",
      [workId]
    );
  }

  /** Add a 3D asset to a work, return id. */
  async addAsset(data: {
    workId: string;
    name: string;
    mediaPath: string;
    mediaType: string;
  }): Promise<string> {
    const id = crypto.randomUUID();
    await this.db.run(
      "INSERT INTO work_assets (id, work_id, name, media_path, media_type) VALUES (?, ?, ?, ?, ?)",
      [id, data.workId, data.name, data.mediaPath, data.mediaType]
    );
    return id;
  }

  /** Find one asset (for delete + file cleanup). */
  async findAsset(assetId: string): Promise<WorkAsset | null> {
    return await this.db.get<WorkAsset>("SELECT * FROM work_assets WHERE id = ?", [assetId]);
  }

  /** Delete one asset. */
  async deleteAsset(assetId: string): Promise<void> {
    await this.db.run("DELETE FROM work_assets WHERE id = ?", [assetId]);
  }

  // --- likes ---

  /** Toggle like: return true if liked, false if unliked. */
  async toggleLike(workId: string, userId: string): Promise<boolean> {
    const exists = await this.db.get("SELECT 1 FROM likes WHERE work_id = ? AND user_id = ?", [
      workId,
      userId,
    ]);
    if (exists) {
      await this.db.run("DELETE FROM likes WHERE work_id = ? AND user_id = ?", [
        workId,
        userId,
      ]);
      return false;
    }
    await this.db.run("INSERT INTO likes (work_id, user_id) VALUES (?, ?)", [workId, userId]);
    return true;
  }

  /** Whether a user has liked a work. */
  async hasLiked(workId: string, userId: string): Promise<boolean> {
    return !!(await this.db.get(
      "SELECT 1 FROM likes WHERE work_id = ? AND user_id = ?",
      [workId, userId]
    ));
  }

  /** Number of likes on one work. */
  async likeCount(workId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM likes WHERE work_id = ?",
      [workId]
    );
    return row?.n ?? 0;
  }

  // --- batch queries (avoid N+1 on list pages) ---
  //
  // All four helpers split their id list (see MAX_IN_PARAMS): a page of 101+
  // works used to build `IN (?,…×101)`, which D1 rejects outright with
  // "too many SQL variables" — that was a 500 on the explore page.

  /** Parts for many work in one query per chunk, grouped by work_id. */
  async partsForMany(workIds: string[]): Promise<Record<string, WorkPart[]>> {
    const map: Record<string, WorkPart[]> = {};
    for (const group of chunks(workIds)) {
      const placeholders = group.map(() => "?").join(",");
      const rows = await this.db.all<WorkPart>(
        `SELECT * FROM work_parts WHERE work_id IN (${placeholders}) ORDER BY category, created_at DESC, rowid DESC`,
        group
      );
      for (const row of rows) (map[row.work_id] ??= []).push(row);
    }
    return map;
  }

  /** First (newest) 3D asset per work, keyed by work_id. */
  async firstAssetsForMany(workIds: string[]): Promise<Record<string, WorkAsset>> {
    const map: Record<string, WorkAsset> = {};
    for (const group of chunks(workIds)) {
      const placeholders = group.map(() => "?").join(",");
      const rows = await this.db.all<WorkAsset>(
        `SELECT * FROM work_assets WHERE work_id IN (${placeholders}) ORDER BY work_id, created_at DESC, id DESC`,
        group
      );
      for (const row of rows) if (!map[row.work_id]) map[row.work_id] = row;
    }
    return map;
  }

  /** 3D asset counts for many work, keyed by work_id. */
  async assetCountsForMany(workIds: string[]): Promise<Record<string, number>> {
    const map: Record<string, number> = {};
    for (const group of chunks(workIds)) {
      const placeholders = group.map(() => "?").join(",");
      const rows = await this.db.all<{ work_id: string; n: number }>(
        `SELECT work_id, COUNT(*) AS n FROM work_assets WHERE work_id IN (${placeholders}) GROUP BY work_id`,
        group
      );
      for (const row of rows) map[row.work_id] = row.n;
    }
    return map;
  }

  /** Like counts for many work, keyed by work_id. */
  async likeCountsForMany(workIds: string[]): Promise<Record<string, number>> {
    const map: Record<string, number> = {};
    for (const group of chunks(workIds)) {
      const placeholders = group.map(() => "?").join(",");
      const rows = await this.db.all<{ work_id: string; n: number }>(
        `SELECT work_id, COUNT(*) AS n FROM likes WHERE work_id IN (${placeholders}) GROUP BY work_id`,
        group
      );
      for (const row of rows) map[row.work_id] = row.n;
    }
    return map;
  }
}
