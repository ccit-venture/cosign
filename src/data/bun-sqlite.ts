import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import type { SqlDriver, SqlValue } from "./types";

/**
 * Driver SQLite untuk Bun (server / Docker / test).
 * `bun:sqlite` sinkron; method di sini membungkusnya jadi async agar kode model
 * bisa sama dengan jalur D1 di Cloudflare Workers.
 */
export class BunSqliteDriver implements SqlDriver {
  readonly kind = "sqlite" as const;

  constructor(readonly raw: Database) {}

  /** Buka (dan buat bila perlu) file SQLite + folder induknya. */
  static open(file: string, opts: { wal?: boolean } = {}): BunSqliteDriver {
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    if (dir) mkdirSync(dir, { recursive: true });
    const raw = new Database(file, { create: true });
    if (opts.wal !== false) raw.exec("PRAGMA journal_mode = WAL;");
    return new BunSqliteDriver(raw);
  }

  static memory(): BunSqliteDriver {
    return new BunSqliteDriver(new Database(":memory:"));
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.raw.query(sql).all(...(params as never[])) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T | null> {
    return (this.raw.query(sql).get(...(params as never[])) as T | null) ?? null;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
    const result = this.raw.query(sql).run(...(params as never[]));
    return { changes: Number(result.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.raw.exec(sql);
  }

  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    this.raw.exec("BEGIN");
    try {
      const result = await fn();
      this.raw.exec("COMMIT");
      return result;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.raw.close();
  }
}
