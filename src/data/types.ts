/**
 * Kontrak SQL minimal yang dipakai model.
 *
 * Semua method async supaya satu implementasi bisa dipakai di dua runtime:
 * - `src/data/bun-sqlite.ts` — `bun:sqlite` (server/Docker, sinkron dibungkus async)
 * - `src/data/d1.ts`         — Cloudflare D1 (async native)
 */
export type SqlValue = string | number | bigint | boolean | null | Uint8Array;

export interface SqlDriver {
  /** Name driver — dipakai `/health` dan pesan error. */
  readonly kind: "sqlite" | "d1";

  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T | null>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  /** Jalankan skrip multi-statement (DDL). */
  exec(sql: string): Promise<void>;

  /**
   * Jalankan `fn` dalam transaksi bila runtime mendukungnya.
   * D1 tidak punya transaksi eksplisit: implementasinya menjalankan `fn`
   * berurutan tanpa atomisitas (lihat catatan di `src/data/d1.ts`).
   */
  withTransaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** Pecah skrip SQL jadi statement tunggal (aman untuk D1 `batch`). */
export function splitStatements(script: string): string[] {
  const withoutComments = script
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return withoutComments
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}
