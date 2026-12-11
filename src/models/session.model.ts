import type { SqlDriver } from "../data/types";

/** Session lifetime (days) — keep in sync with the `sid` cookie maxAge. */
export const SESSION_TTL_DAYS = 7;
const TTL = `-${SESSION_TTL_DAYS} days`;

/** Model: tabel sessions — session cookie. */
export class SessionModel {
  constructor(private db: SqlDriver) {}

  /** Buat session baru (sekaligus buang session kedaluwarsa), return sid. */
  async create(userId: string): Promise<string> {
    await this.db.run("DELETE FROM sessions WHERE created_at <= datetime('now', ?)", [
      TTL,
    ]);
    const sid = crypto.randomUUID();
    await this.db.run("INSERT INTO sessions (id, user_id) VALUES (?, ?)", [sid, userId]);
    return sid;
  }

  /** Cari userId dari sid (null kalau tidak ada / sudah kedaluwarsa). */
  async findBySid(sid: string): Promise<string | null> {
    const row = await this.db.get<{ user_id: string }>(
      "SELECT user_id FROM sessions WHERE id = ? AND created_at > datetime('now', ?)",
      [sid, TTL]
    );
    return row?.user_id ?? null;
  }

  /** Hapus session (logout). */
  async delete(sid: string): Promise<void> {
    await this.db.run("DELETE FROM sessions WHERE id = ?", [sid]);
  }
}
