import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { renderBundleModule, viewBundle } from "../scripts/build-views";
import { migrationSql, D1_MIGRATION_PATH } from "../scripts/build-d1-migration";
import { SCHEMA_SQL } from "../src/data/schema";

/**
 * Dua artefak hasil generate dipakai saat deploy (template Worker dan migrasi
 * D1). Test ini menjaga keduanya tetap sinkron dengan sumbernya, supaya
 * `bun run worker:deploy` / `d1:migrate:remote` tidak mengirim versi basi.
 */
test("src/views.generated.ts sinkron dengan views/", async () => {
  const file = readFileSync(new URL("../src/views.generated.ts", import.meta.url), "utf8");
  expect(file).toBe(renderBundleModule());
  expect(viewBundle().length).toBeGreaterThan(30);

  // Worker tidak boleh mengevaluasi string: template harus berupa fungsi
  // (sudah dikompilasi), bukan source yang di-`new Function` saat runtime.
  const { VIEW_TEMPLATES } = await import("../src/views.generated");
  expect(typeof VIEW_TEMPLATES["/layouts/homepage"]).toBe("function");
  expect(file).not.toContain("new Function(");
});

test("migrations/d1/0001_init.sql sinkron dengan src/data/schema.ts", () => {
  const file = readFileSync(D1_MIGRATION_PATH, "utf8");
  expect(file).toBe(migrationSql());
  // Skema D1 harus memuat semua tabel inti.
  for (const table of [
    "users",
    "sessions",
    "karya",
    "karya_parts",
    "karya_slots",
    "likes",
    "comments",
    "moderation_log",
    "follows",
    "karya_assets",
  ]) {
    expect(SCHEMA_SQL).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
  }
});
