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
   * Jalankan beberapa tulisan sebagai satu unit.
   *
   * - Bun/SQLite: `BEGIN`/`COMMIT` sungguhan.
   * - D1: `batch()` (atomik), lihat catatan batasannya di `src/data/d1.ts`.
   */
  withTransaction<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Split an SQL script into single statements.
 *
 * A plain `split(";")` breaks on text that merely *contains* a semicolon —
 * `DEFAULT 'a;b'`, a `-- comment; like this`, or an escaped quote inside a
 * string. Those scripts are DDL/migrations, where a wrong split is a silent
 * data bug, so the scanner below tracks quotes and comments instead:
 *
 * - `'…'`, `"…"`, `` `…` `` are copied verbatim (a doubled quote is an escape,
 *   which matters for `''` in SQLite literals).
 * - `-- …` and block comments are copied verbatim (they belong to the statement
 *   that follows them; D1 tolerates them, so we do not strip them).
 * - Only a `;` in normal code ends a statement.
 */
export function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | null = null;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < script.length; i += 1) {
    const char = script[i]!;
    const next = script[i + 1];

    if (lineComment) {
      current += char;
      if (char === "\n") lineComment = false;
      continue;
    }

    if (blockComment) {
      current += char;
      if (char === "*" && next === "/") {
        current += "/";
        i += 1;
        blockComment = false;
      }
      continue;
    }

    if (quote) {
      current += char;
      if (char === quote) {
        // `''` / `""` inside a literal is an escaped quote, not the end.
        if (next === quote) {
          current += next;
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (char === "-" && next === "-") {
      lineComment = true;
      current += char;
      continue;
    }

    if (char === "/" && next === "*") {
      blockComment = true;
      current += char;
      continue;
    }

    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      continue;
    }

    if (char === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      continue;
    }

    current += char;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}
