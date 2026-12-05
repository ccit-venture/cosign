import { randomUUID } from "crypto";
import type { Database } from "bun:sqlite";

export type KaryaPart = {
  id: string;
  karya_id: string;
  kategori: string; // mirrors the slot key (kept for legacy cards)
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

/** How a karya is composed: raster layers with anchors, or one vector document. */
export type RenderMode = "canvas" | "vector";

/** One layer of the composition: a z-index, a mount point and a swap policy. */
export type KaryaSlot = {
  id: string;
  karya_id: string;
  slot_key: string; // slug per karya, e.g. 'head', 'legs'
  label: string;
  z_index: number;
  swappable: number; // 0 | 1
  anchor_x: number; // mount point, fraction of canvas width
  anchor_y: number; // mount point, fraction of canvas height
  size_ratio: number | null; // layer width / canvas width (NULL = part's own width_ratio)
  created_at: string;
};

export type KaryaAsset = {
  id: string;
  karya_id: string;
  nama: string | null;
  media_path: string;
  media_type: string | null;
  created_at: string;
};

/** Model: karya + karya_parts + likes. */
export class KaryaModel {
  constructor(private db: Database) {}

  /** List published karya from active creators (explore), optional filter/search/sort. */
  list(kategori?: string, q?: string, sort?: string) {
    // Moderation: taken-down works and suspended authors never hit the explore page.
    const where: string[] = ["k.status = 'published'", "u.status = 'active'"];
    const params: string[] = [];
    if (kategori) {
      where.push("k.kategori = ?");
      params.push(kategori);
    }
    if (q) {
      where.push("(k.judul LIKE ? OR k.deskripsi LIKE ? OR u.username LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const orderSql =
      sort === "popular"
        ? "ORDER BY like_count DESC, k.created_at DESC"
        : sort === "oldest"
          ? "ORDER BY k.created_at ASC"
          : "ORDER BY k.created_at DESC";
    return this.db
      .query(
        `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM karya k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.karya_id = k.id
         ${whereSql}
         GROUP BY k.id
         ${orderSql}`
      )
      .all(...params);
  }

  /** List karya owned by one user (includes username + like count for public cards). */
  byUser(userId: string) {
    return this.db
      .query(
        `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM karya k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.karya_id = k.id
         WHERE k.user_id = ?
         GROUP BY k.id
         ORDER BY k.created_at DESC`
      )
      .all(userId);
  }

  /** List published karya of one user (public profile page). */
  byUserPublic(userId: string) {
    return this.db
      .query(
        `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM karya k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.karya_id = k.id
         WHERE k.user_id = ? AND k.status = 'published'
         GROUP BY k.id
         ORDER BY k.created_at DESC`
      )
      .all(userId);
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
      where.push("(k.judul LIKE ? OR u.username LIKE ?)");
      params.push(`%${filter.q}%`, `%${filter.q}%`);
    }
    return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  /** Admin list: every karya regardless of status, with author + like count. */
  listForAdmin(filter?: { status?: string; q?: string }) {
    const { whereSql, params } = this.adminFilter(filter);
    return this.db
      .query(
        `SELECT k.*, u.username, u.status AS author_status,
                COUNT(l.user_id) AS like_count
         FROM karya k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.karya_id = k.id
         ${whereSql}
         GROUP BY k.id
         ORDER BY k.created_at DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;
  }

  /** Same as listForAdmin but paginated (admin works table). */
  listForAdminPage(filter: { status?: string; q?: string }, limit: number, offset: number) {
    const { whereSql, params } = this.adminFilter(filter);
    return this.db
      .query(
        `SELECT k.*, u.username, u.status AS author_status,
                COUNT(l.user_id) AS like_count
         FROM karya k
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.karya_id = k.id
         ${whereSql}
         GROUP BY k.id
         ORDER BY k.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
  }

  /** Total rows matching the admin filter (for the pager). */
  countForAdmin(filter?: { status?: string; q?: string }): number {
    const { whereSql, params } = this.adminFilter(filter);
    const row = this.db
      .query(
        `SELECT COUNT(*) AS n
         FROM karya k
         JOIN users u ON u.id = k.user_id
         ${whereSql}`
      )
      .get(...params) as { n: number } | null;
    return row?.n ?? 0;
  }

  /** Soft delete: hide a work from the public site but keep the data. */
  takedown(id: string, adminId: string, reason: string) {
    this.db
      .query(
        "UPDATE karya SET status = 'taken_down', takedown_reason = ?, takedown_by = ?, takedown_at = datetime('now') WHERE id = ?"
      )
      .run(reason || null, adminId, id);
  }

  /** Undo a takedown. */
  restore(id: string) {
    this.db
      .query(
        "UPDATE karya SET status = 'published', takedown_reason = NULL, takedown_by = NULL, takedown_at = NULL WHERE id = ?"
      )
      .run(id);
  }

  /** Find one karya by id. */
  findById(id: string) {
    return this.db
      .query("SELECT k.*, u.username FROM karya k JOIN users u ON u.id = k.user_id WHERE k.id = ?")
      .get(id) as
      | {
          id: string;
          user_id: string;
          judul: string;
          deskripsi: string | null;
          kategori: string | null;
          tipe: string;
          view_box: string;
          render_mode: RenderMode;
          username: string;
        }
      | null;
  }

  /** Canvas/viewBox of a karya (falls back to 3:4). */
  viewBox(karyaId: string): string {
    const row = this.db.query("SELECT view_box FROM karya WHERE id = ?").get(karyaId) as
      | { view_box: string | null }
      | null;
    return row?.view_box || "0 0 900 1200";
  }

  /** How this karya is composed ("canvas" | "vector"). */
  renderMode(karyaId: string): RenderMode {
    const row = this.db.query("SELECT render_mode FROM karya WHERE id = ?").get(karyaId) as
      | { render_mode: string | null }
      | null;
    return row?.render_mode === "vector" ? "vector" : "canvas";
  }

  setRenderMode(karyaId: string, mode: RenderMode) {
    this.db.query("UPDATE karya SET render_mode = ? WHERE id = ?").run(mode, karyaId);
  }

  /** Store the canvas ("0 0 W H") a karya's parts are authored against. */
  setViewBox(karyaId: string, viewBox: string) {
    this.db.query("UPDATE karya SET view_box = ? WHERE id = ?").run(viewBox, karyaId);
  }

  /** Create new karya (no media — parts/assets are added separately), return id. */
  create(data: {
    userId: string;
    judul: string;
    deskripsi: string;
    kategori: string;
    tipe?: string;
  }): string {
    const id = randomUUID();
    this.db
      .query(
        "INSERT INTO karya (id, user_id, judul, deskripsi, kategori, tipe) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(id, data.userId, data.judul, data.deskripsi, data.kategori, data.tipe ?? "2d");
    return id;
  }

  /** Update karya metadata (title, description, category). */
  update(
    id: string,
    data: { judul: string; deskripsi: string; kategori: string }
  ) {
    this.db
      .query("UPDATE karya SET judul = ?, deskripsi = ?, kategori = ? WHERE id = ?")
      .run(data.judul, data.deskripsi, data.kategori, id);
  }

  /** Delete karya. */
  delete(id: string) {
    this.db.query("DELETE FROM karya WHERE id = ?").run(id);
  }

  // --- slots ---

  /** Slots of one karya, bottom layer first. */
  slots(karyaId: string): KaryaSlot[] {
    return this.db
      .query("SELECT * FROM karya_slots WHERE karya_id = ? ORDER BY z_index ASC, created_at ASC")
      .all(karyaId) as KaryaSlot[];
  }

  findSlot(slotId: string): KaryaSlot | null {
    return this.db.query("SELECT * FROM karya_slots WHERE id = ?").get(slotId) as KaryaSlot | null;
  }

  findSlotByKey(karyaId: string, slotKey: string): KaryaSlot | null {
    return this.db
      .query("SELECT * FROM karya_slots WHERE karya_id = ? AND slot_key = ?")
      .get(karyaId, slotKey) as KaryaSlot | null;
  }

  /** Create a slot (layer) on a karya, return its id. */
  addSlot(data: {
    karyaId: string;
    slotKey: string;
    label: string;
    zIndex?: number;
    swappable?: number;
    anchorX?: number;
    anchorY?: number;
  }): string {
    const id = randomUUID();
    this.db
      .query(
        `INSERT INTO karya_slots (id, karya_id, slot_key, label, z_index, swappable, anchor_x, anchor_y)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        data.karyaId,
        data.slotKey,
        data.label,
        data.zIndex ?? 0,
        data.swappable ?? 1,
        data.anchorX ?? 0.5,
        data.anchorY ?? 0.5
      );
    return id;
  }

  /** Update slot metadata (label, z-index, swap policy, mount point). */
  updateSlot(
    slotId: string,
    data: {
      label: string;
      zIndex: number;
      swappable: number;
      anchorX: number;
      anchorY: number;
      sizeRatio?: number | null;
    }
  ) {
    this.db
      .query(
        "UPDATE karya_slots SET label = ?, z_index = ?, swappable = ?, anchor_x = ?, anchor_y = ?, size_ratio = ? WHERE id = ?"
      )
      .run(
        data.label,
        data.zIndex,
        data.swappable,
        data.anchorX,
        data.anchorY,
        data.sizeRatio ?? null,
        slotId
      );
  }

  /** Persist a drag/resize from the canvas editor (mount point + layer width). */
  updateSlotLayout(
    slotId: string,
    data: { anchorX: number; anchorY: number; sizeRatio: number | null }
  ) {
    this.db
      .query("UPDATE karya_slots SET anchor_x = ?, anchor_y = ?, size_ratio = ? WHERE id = ?")
      .run(data.anchorX, data.anchorY, data.sizeRatio, slotId);
  }

  deleteSlot(slotId: string) {
    this.db.query("DELETE FROM karya_slots WHERE id = ?").run(slotId);
  }

  /**
   * Rewrite the layer stack. `idsTopFirst` is back-to-front reversed: the first
   * id becomes the frontmost layer and the rest go behind it, spaced by 10 so
   * a manual z-index edit still has room between neighbours.
   */
  reorderSlots(karyaId: string, idsTopFirst: string[]) {
    const setZ = this.db.query(
      "UPDATE karya_slots SET z_index = ? WHERE id = ? AND karya_id = ?"
    );
    this.db.transaction(() => {
      idsTopFirst.forEach((slotId, index) => {
        setZ.run((idsTopFirst.length - 1 - index) * 10, slotId, karyaId);
      });
    })();
  }

  /** Parts attached to one slot, newest first. */
  partsBySlot(slotId: string): KaryaPart[] {
    return this.db
      .query("SELECT * FROM karya_parts WHERE slot_id = ? ORDER BY created_at DESC, rowid DESC")
      .all(slotId) as KaryaPart[];
  }

  // --- parts ---

  /** List parts of one karya (latest first per kategori). */
  parts(karyaId: string): KaryaPart[] {
    return this.db
      .query(
        "SELECT * FROM karya_parts WHERE karya_id = ? ORDER BY kategori, created_at DESC, rowid DESC"
      )
      .all(karyaId) as KaryaPart[];
  }

  /** Add a part image to a karya, return id. */
  addPart(data: {
    karyaId: string;
    kategori: string;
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
  }): string {
    const id = randomUUID();
    if (data.isDefault) {
      // Only one default per slot.
      this.db
        .query("UPDATE karya_parts SET is_default = 0 WHERE slot_id = ?")
        .run(data.slotId ?? null);
    }
    this.db
      .query(
        `INSERT INTO karya_parts
         (id, karya_id, kategori, media_path, media_type, slot_id, anchor_x, anchor_y,
          width_ratio, natural_w, natural_h, is_default, size_override, svg_markup)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        data.karyaId,
        data.kategori,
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
        data.svgMarkup ?? null
      );
    return id;
  }

  /** Mark one part as the slot default (clears the flag on its siblings). */
  setDefaultPart(slotId: string, partId: string) {
    this.db.transaction(() => {
      this.db.query("UPDATE karya_parts SET is_default = 0 WHERE slot_id = ?").run(slotId);
      this.db
        .query("UPDATE karya_parts SET is_default = 1 WHERE id = ? AND slot_id = ?")
        .run(partId, slotId);
    })();
  }

  /**
   * Re-anchor / rescale one variant without re-uploading it.
   * `widthRatio: null` clears the per-variant override (the variant follows the
   * slot width again).
   */
  updatePartBox(
    partId: string,
    data: {
      anchorX: number;
      anchorY: number;
      widthRatio: number | null;
      /** Defaults to "override" whenever a width is supplied. */
      override?: number;
    }
  ) {
    const override = data.override ?? (data.widthRatio === null ? 0 : 1);
    this.db
      .query(
        `UPDATE karya_parts SET anchor_x = ?, anchor_y = ?, width_ratio = ?,
           size_override = ? WHERE id = ?`
      )
      .run(data.anchorX, data.anchorY, data.widthRatio, override ? 1 : 0, partId);
  }

  /** Find one part (for delete + file cleanup). */
  findPart(partId: string): KaryaPart | null {
    return this.db
      .query("SELECT * FROM karya_parts WHERE id = ?")
      .get(partId) as KaryaPart | null;
  }

  /** Delete one part. */
  deletePart(partId: string) {
    this.db.query("DELETE FROM karya_parts WHERE id = ?").run(partId);
  }

  // --- 3D assets ---

  /** List 3D assets of one karya (newest first). */
  assets(karyaId: string): KaryaAsset[] {
    return this.db
      .query("SELECT * FROM karya_assets WHERE karya_id = ? ORDER BY created_at DESC, id DESC")
      .all(karyaId) as KaryaAsset[];
  }

  /** Add a 3D asset to a karya, return id. */
  addAsset(data: {
    karyaId: string;
    nama: string;
    mediaPath: string;
    mediaType: string;
  }): string {
    const id = randomUUID();
    this.db
      .query(
        "INSERT INTO karya_assets (id, karya_id, nama, media_path, media_type) VALUES (?, ?, ?, ?, ?)"
      )
      .run(id, data.karyaId, data.nama, data.mediaPath, data.mediaType);
    return id;
  }

  /** Find one asset (for delete + file cleanup). */
  findAsset(assetId: string): KaryaAsset | null {
    return this.db
      .query("SELECT * FROM karya_assets WHERE id = ?")
      .get(assetId) as KaryaAsset | null;
  }

  /** Delete one asset. */
  deleteAsset(assetId: string) {
    this.db.query("DELETE FROM karya_assets WHERE id = ?").run(assetId);
  }

  // --- likes ---

  /** Toggle like: return true if liked, false if unliked. */
  toggleLike(karyaId: string, userId: string): boolean {
    const exists = this.db
      .query("SELECT 1 FROM likes WHERE karya_id = ? AND user_id = ?")
      .get(karyaId, userId);
    if (exists) {
      this.db
        .query("DELETE FROM likes WHERE karya_id = ? AND user_id = ?")
        .run(karyaId, userId);
      return false;
    }
    this.db
      .query("INSERT INTO likes (karya_id, user_id) VALUES (?, ?)")
      .run(karyaId, userId);
    return true;
  }

  /** Whether a user has liked a karya. */
  hasLiked(karyaId: string, userId: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM likes WHERE karya_id = ? AND user_id = ?")
      .get(karyaId, userId);
  }

  /** Number of likes on one karya. */
  likeCount(karyaId: string): number {
    const row = this.db
      .query("SELECT COUNT(*) AS n FROM likes WHERE karya_id = ?")
      .get(karyaId) as { n: number };
    return row.n;
  }

  // --- batch queries (avoid N+1 on list pages) ---

  /** Parts for many karya in one query, grouped by karya_id. */
  partsForMany(karyaIds: string[]): Record<string, KaryaPart[]> {
    const map: Record<string, KaryaPart[]> = {};
    if (karyaIds.length === 0) return map;
    const placeholders = karyaIds.map(() => "?").join(",");
    const rows = this.db
      .query(
        `SELECT * FROM karya_parts WHERE karya_id IN (${placeholders}) ORDER BY kategori, created_at DESC, rowid DESC`
      )
      .all(...karyaIds) as KaryaPart[];
    for (const p of rows) (map[p.karya_id] ??= []).push(p);
    return map;
  }

  /** First (newest) 3D asset per karya in one query, keyed by karya_id. */
  firstAssetsForMany(karyaIds: string[]): Record<string, KaryaAsset> {
    const map: Record<string, KaryaAsset> = {};
    if (karyaIds.length === 0) return map;
    const placeholders = karyaIds.map(() => "?").join(",");
    const rows = this.db
      .query(
        `SELECT * FROM karya_assets WHERE karya_id IN (${placeholders}) ORDER BY karya_id, created_at DESC, id DESC`
      )
      .all(...karyaIds) as KaryaAsset[];
    for (const a of rows) if (!map[a.karya_id]) map[a.karya_id] = a;
    return map;
  }

  /** 3D asset counts for many karya in one query, keyed by karya_id. */
  assetCountsForMany(karyaIds: string[]): Record<string, number> {
    const map: Record<string, number> = {};
    if (karyaIds.length === 0) return map;
    const placeholders = karyaIds.map(() => "?").join(",");
    const rows = this.db
      .query(
        `SELECT karya_id, COUNT(*) AS n FROM karya_assets WHERE karya_id IN (${placeholders}) GROUP BY karya_id`
      )
      .all(...karyaIds) as { karya_id: string; n: number }[];
    for (const r of rows) map[r.karya_id] = r.n;
    return map;
  }

  /** Like counts for many karya in one query, keyed by karya_id. */
  likeCountsForMany(karyaIds: string[]): Record<string, number> {
    const map: Record<string, number> = {};
    if (karyaIds.length === 0) return map;
    const placeholders = karyaIds.map(() => "?").join(",");
    const rows = this.db
      .query(
        `SELECT karya_id, COUNT(*) AS n FROM likes WHERE karya_id IN (${placeholders}) GROUP BY karya_id`
      )
      .all(...karyaIds) as { karya_id: string; n: number }[];
    for (const r of rows) map[r.karya_id] = r.n;
    return map;
  }
}