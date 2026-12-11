import type { SqlDriver } from "../data/types";

export type Comment = {
  id: string;
  karya_id: string;
  user_id: string;
  body: string;
  created_at: string;
};

export type CommentWithAuthor = Comment & {
  username: string;
  avatar_path: string | null;
};

/** Model: comments table — discussion on a karya. */
export class CommentModel {
  constructor(private db: SqlDriver) {}

  /** List comments of one karya (oldest first) with author info. */
  /** Total comments (admin dashboard). */
  async countAll(): Promise<number> {
    const row = await this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM comments");
    return row?.n ?? 0;
  }

  async byKarya(karyaId: string): Promise<CommentWithAuthor[]> {
    return await this.db.all<CommentWithAuthor>(
      `SELECT c.*, u.username, u.avatar_path
         FROM comments c
         JOIN users u ON u.id = c.user_id
         WHERE c.karya_id = ?
         ORDER BY c.created_at ASC, c.id ASC`,
      [karyaId]
    );
  }

  /** Add a comment, return id. */
  async create(karyaId: string, userId: string, body: string): Promise<string> {
    const id = crypto.randomUUID();
    await this.db.run("INSERT INTO comments (id, karya_id, user_id, body) VALUES (?, ?, ?, ?)", [
      id,
      karyaId,
      userId,
      body,
    ]);
    return id;
  }

  /** Find one comment (for delete permission check). */
  async findById(id: string): Promise<Comment | null> {
    return await this.db.get<Comment>("SELECT * FROM comments WHERE id = ?", [id]);
  }

  /** Delete one comment. */
  async delete(id: string): Promise<void> {
    await this.db.run("DELETE FROM comments WHERE id = ?", [id]);
  }

  /** Delete every comment on a karya (when the karya is deleted). */
  async deleteByKarya(karyaId: string): Promise<void> {
    await this.db.run("DELETE FROM comments WHERE karya_id = ?", [karyaId]);
  }
}
