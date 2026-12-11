import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { SCHEMA_SQL } from "../src/data/schema";

/**
 * Tulis migrasi D1 dari `SCHEMA_SQL` (satu sumber kebenaran dengan server).
 *
 * Hasilnya dipakai Wrangler:
 *   bun run d1:migrate:local    # D1 lokal (wrangler dev)
 *   bun run d1:migrate:remote   # D1 production
 *
 * File ini sengaja di-commit supaya `wrangler d1 migrations apply` bisa jalan
 * tanpa langkah generate; `test/d1-migration.test.ts` menjaga isinya tetap
 * sinkron dengan skema.
 */
const ROOT = join(import.meta.dir, "..");
export const D1_MIGRATION_PATH = join(ROOT, "migrations", "d1", "0001_init.sql");

export function migrationSql(): string {
  return `-- CoSign — skema awal untuk Cloudflare D1.
-- AUTO-GENERATED oleh scripts/build-d1-migration.ts dari src/data/schema.ts.
-- Regenerate: bun run d1:migration:build
${SCHEMA_SQL.trim()}
`;
}

if (import.meta.main) {
  mkdirSync(join(ROOT, "migrations", "d1"), { recursive: true });
  writeFileSync(D1_MIGRATION_PATH, migrationSql());
  console.log(`✔ ${D1_MIGRATION_PATH}`);
}
