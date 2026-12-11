import { Database } from "bun:sqlite";
import type { D1Database, D1PreparedStatement } from "../../src/data/d1";

/**
 * Tiruan D1 di atas `bun:sqlite` untuk test: API sama dengan D1
 * (async, `prepare`/`bind`/`all`/`first`/`run`/`batch`) tapi tidak
 * menyediakan API sinkron milik Bun. Dipakai supaya jalur Worker
 * (D1Driver + R2 + PBKDF2) bisa diuji tanpa Wrangler.
 */
/** D1 rejects a statement with more than 100 bound parameters (hard limit). */
const MAX_BOUND_PARAMS = 100;

class SqliteStatement implements D1PreparedStatement {
  constructor(
    private readonly db: Database,
    private readonly sql: string,
    private readonly params: unknown[] = []
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    // Mirrored from production D1: `IN (?,…)` with 101 ids fails there, so the
    // fake driver must fail too — otherwise tests pass and the Worker 500s.
    if (values.length > MAX_BOUND_PARAMS) {
      throw new Error(
        `D1_ERROR: too many SQL variables (${values.length} > ${MAX_BOUND_PARAMS})`
      );
    }
    return new SqliteStatement(this.db, this.sql, values);
  }

  async all<T = Record<string, unknown>>(): Promise<{ results?: T[]; success: boolean }> {
    const results = this.db.query(this.sql).all(...(this.params as never[])) as T[];
    return { results, success: true };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.query(this.sql).get(...(this.params as never[])) as T | null) ?? null;
  }

  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    const result = this.db.query(this.sql).run(...(this.params as never[]));
    return { success: true, meta: { changes: Number(result.changes ?? 0) } };
  }
}

export class SqliteD1 implements D1Database {
  constructor(private readonly db: Database) {}

  prepare(sql: string): D1PreparedStatement {
    return new SqliteStatement(this.db, sql);
  }

  async batch(statements: D1PreparedStatement[]): Promise<unknown> {
    const results: unknown[] = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  async exec(sql: string): Promise<unknown> {
    this.db.exec(sql);
    return { count: 1, duration: 0 };
  }
}

export function sqliteD1(): { d1: SqliteD1; raw: Database } {
  const raw = new Database(":memory:");
  return { d1: new SqliteD1(raw), raw };
}
