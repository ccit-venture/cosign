import type { SqlDriver } from "../data/types";

/** Model: follows table — social graph + personal feed. */
export class FollowModel {
  constructor(private db: SqlDriver) {}

  /** Whether followerId follows followeeId. */
  async isFollowing(followerId: string, followeeId: string): Promise<boolean> {
    return !!(await this.db.get(
      "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?",
      [followerId, followeeId]
    ));
  }

  /** Toggle follow: return true if now following, false if unfollowed. */
  async toggle(followerId: string, followeeId: string): Promise<boolean> {
    if (await this.isFollowing(followerId, followeeId)) {
      await this.db.run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", [
        followerId,
        followeeId,
      ]);
      return false;
    }
    await this.db.run("INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)", [
      followerId,
      followeeId,
    ]);
    return true;
  }

  /** Number of users following this user. */
  async followerCount(userId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM follows WHERE followee_id = ?",
      [userId]
    );
    return row?.n ?? 0;
  }

  /** Number of users this user follows. */
  async followingCount(userId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?",
      [userId]
    );
    return row?.n ?? 0;
  }

  /** Works from active creators the user follows, newest first. */
  async feed(
    userId: string,
    page?: number,
    perPage = 24
  ): Promise<Record<string, unknown>[]> {
    const limitSql = page ? "LIMIT ? OFFSET ?" : "";
    const args = page ? [userId, perPage, (page - 1) * perPage] : [userId];
    return await this.db.all<Record<string, unknown>>(
      `SELECT k.*, u.username, COUNT(l.user_id) AS like_count
         FROM follows f
         JOIN works k ON k.user_id = f.followee_id
         JOIN users u ON u.id = k.user_id
         LEFT JOIN likes l ON l.work_id = k.id
         WHERE f.follower_id = ? AND k.status = 'published' AND u.status = 'active'
         GROUP BY k.id
         ORDER BY k.created_at DESC
         ${limitSql}`,
      args
    );
  }

  /** Total rows `feed()` would return for the same user (for the pager). */
  async countFeed(userId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM follows f
         JOIN works k ON k.user_id = f.followee_id
         JOIN users u ON u.id = k.user_id
         WHERE f.follower_id = ? AND k.status = 'published' AND u.status = 'active'`,
      [userId]
    );
    return Number(row?.n ?? 0);
  }
}
