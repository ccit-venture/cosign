/**
 * Preflight sebelum `wrangler deploy`.
 *
 * Deploy dengan `wrangler.jsonc` yang masih berisi placeholder menghasilkan
 * Worker yang hidup tapi rusak: D1 tidak terhubung (semua halaman 500) atau
 * semua form POST dibalas 403 karena CSRF_ORIGIN salah. Lebih murah gagal di
 * sini daripada sesudah deploy.
 *
 * Jalankan: `bun run deploy:check` (otomatis dipanggil `bun run worker:deploy`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";

// Overridable so the test can point at a temporary config file / project root.
const CONFIG = process.env.PREFLIGHT_CONFIG ?? "wrangler.jsonc";
const ROOT = process.env.PREFLIGHT_ROOT ?? ".";
const PLACEHOLDERS = ["GANTI_DENGAN", "REPLACE_WITH", "example.com", "change-me"];

const problems: string[] = [];

function fail(message: string): void {
  problems.push(message);
}

if (!existsSync(CONFIG)) {
  fail(`tidak menemukan ${CONFIG}`);
} else {
  const raw = readFileSync(CONFIG, "utf8");

  // Comment-aware enough for our own file: strip `// …` and `/* … *\/`.
  const json = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  let config: any;
  try {
    config = JSON.parse(json);
  } catch (error) {
    fail(`${CONFIG} bukan JSON valid setelah komentar dilepas: ${String(error)}`);
  }

  if (config) {
    const databaseId = config.d1_databases?.[0]?.database_id ?? "";
    if (!databaseId || PLACEHOLDERS.some((p) => databaseId.includes(p))) {
      fail(
        `d1_databases[0].database_id masih placeholder. Jalankan "wrangler d1 create cosign" lalu salin id-nya ke ${CONFIG}.`
      );
    }

    const bucket = config.r2_buckets?.[0]?.bucket_name ?? "";
    if (!bucket || PLACEHOLDERS.some((p) => bucket.includes(p))) {
      fail(
        `r2_buckets[0].bucket_name masih placeholder. Jalankan "wrangler r2 bucket create cosign-uploads".`
      );
    }

    const origin = config.vars?.CSRF_ORIGIN ?? "";
    if (!origin || PLACEHOLDERS.some((p) => origin.includes(p))) {
      fail(
        `vars.CSRF_ORIGIN masih placeholder. Isi dengan domain publik (https://…), kalau tidak semua form POST dibalas 403.`
      );
    } else if (!/^https:\/\//.test(origin)) {
      fail(`vars.CSRF_ORIGIN harus https:// di production (sekarang "${origin}").`);
    }

    if (config.main !== "src/worker.ts") {
      fail(`main harus "src/worker.ts" (sekarang "${config.main}").`);
    }
  }
}

// Hasil build tidak di-commit; pastikan ada sebelum upload.
for (const artifact of ["public/style.css", "src/views.generated.ts", "migrations/d1/0001_init.sql"]) {
  if (!existsSync(join(ROOT, artifact))) {
    fail(`${artifact} belum ada — jalankan "bun run worker:deploy" (sudah membangun otomatis) atau langkah build manualnya.`);
  }
}

if (problems.length > 0) {
  console.error("\n✖ Preflight deploy gagal:\n");
  for (const problem of problems) console.error(`  • ${problem}`);
  console.error("");
  process.exit(1);
}

console.log("✔ Preflight deploy lolos — wrangler.jsonc siap.");
