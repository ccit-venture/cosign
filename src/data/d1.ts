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

/** One write collected inside `withTransaction()`. */
type QueuedWrite = { sql: string; params: SqlValue[] };

/** Driver Cloudflare D1 — async native, tanpa transaksi eksplisit. */
export class D1Driver implements SqlDriver {
  readonly kind = "d1" as const;

  /** Writes buffered while a `withTransaction()` block is open. */
  private queued: QueuedWrite[] | null = null;

  constructor(private readonly d1: D1Database) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const result = await this.d1.prepare(sql).bind(...params).all<T>();
    return result.results ?? [];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T | null> {
    return (await this.d1.prepare(sql).bind(...params).first<T>()) ?? null;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
    // Inside withTransaction(): collect instead of executing, so the whole
    // block lands as one atomic D1 batch.
    if (this.queued) {
      this.queued.push({ sql, params });
      return { changes: 0 };
    }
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
   * D1 tidak punya `BEGIN`/`COMMIT`, tapi `batch()` bersifat atomik (semua
   * statement sukses atau tidak ada yang diterapkan). Jadi `run()` di dalam
   * `fn` ditampung dulu, lalu dikirim sebagai satu batch.
   *
   * Batasan yang perlu diingat saat menulis `fn`:
   * - `all()`/`get()` tetap langsung jalan, jadi **jangan** membaca data yang
   *   baru ditulis di dalam blok yang sama — pembacaannya belum terjadi.
   * - `run()` mengembalikan `{ changes: 0 }` selama buffering; jangan
   *   mengandalkan jumlah baris di dalam blok.
   * - Blok bersarang ikut buffer milik blok terluar.
   */
  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.queued) return fn();
    this.queued = [];
    try {
      const result = await fn();
      const writes = this.queued;
      if (writes.length > 0) {
        await this.d1.batch(
          writes.map((write) => this.d1.prepare(write.sql).bind(...write.params))
        );
      }
      return result;
    } finally {
      // Dropped on error → nothing was applied (the batch never ran).
      this.queued = null;
    }
  }
}
