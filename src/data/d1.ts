import type { SqlDriver, SqlValue } from "./types";
import { splitStatements } from "./types";

/**
 * Bagian dari API D1 yang kita pakai — dideklarasikan struktural supaya repo
 * tidak perlu `@cloudflare/workers-types` saat build di Bun/Docker.
 */
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[]; success: boolean }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown>;
  exec(sql: string): Promise<unknown>;
}

/** Driver Cloudflare D1 — async native, tanpa transaksi eksplisit. */
export class D1Driver implements SqlDriver {
  readonly kind = "d1" as const;

  constructor(private readonly d1: D1Database) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const result = await this.d1.prepare(sql).bind(...params).all<T>();
    return result.results ?? [];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T | null> {
    return (await this.d1.prepare(sql).bind(...params).first<T>()) ?? null;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
    const result = await this.d1.prepare(sql).bind(...params).run();
    return { changes: Number(result.meta?.changes ?? 0) };
  }

  /** D1 `batch` = atomik; statement tunggal dikirim satu per satu. */
  async exec(sql: string): Promise<void> {
    const statements = splitStatements(sql);
    if (statements.length === 0) return;
    if (statements.length === 1) {
      await this.d1.prepare(statements[0]!).run();
      return;
    }
    await this.d1.batch(statements.map((statement) => this.d1.prepare(statement)));
  }

  /**
   * D1 tidak mendukung `BEGIN`/`COMMIT` eksplisit antar statement, jadi `fn`
   * dijalankan berurutan tanpa atomisitas. Operasi yang memakai ini (reorder
   * layer, set default varian) idempoten dan bisa diulang, sehingga kegagalan
   * di tengah hanya menyisakan state yang bisa diperbaiki dengan mengulang.
   */
  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}
