import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

/**
 * `bun run deploy:check` menolak deploy kalau `wrangler.jsonc` masih berisi
 * placeholder. Tanpa guard ini, Worker ter-deploy dengan D1 tak terhubung
 * (semua halaman 500) atau CSRF_ORIGIN salah (semua form POST 403).
 */
function runPreflight(config: string) {
  const dir = mkdtempSync(join(tmpdir(), "preflight-"));
  const file = join(dir, "wrangler.jsonc");
  writeFileSync(file, config);
  const result = Bun.spawnSync(["bun", "run", "scripts/preflight-deploy.ts"], {
    env: { ...process.env, PREFLIGHT_CONFIG: file },
    cwd: import.meta.dir + "/..",
  });
  return { code: result.exitCode, out: String(result.stderr) + String(result.stdout) };
}

const READY = `{
  "main": "src/worker.ts",
  "d1_databases": [{ "binding": "DB", "database_name": "cosign", "database_id": "1234abcd-0000-0000-0000-abcdefabcdef" }],
  "r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "cosign-uploads" }],
  "vars": { "CSRF_ORIGIN": "https://cosign.example.org" }
}`;

describe("preflight deploy", () => {
  test("config lengkap → lolos", () => {
    const { code, out } = runPreflight(READY);
    expect(out).toContain("lolos");
    expect(code).toBe(0);
  });

  test("database_id placeholder → gagal", () => {
    const { code, out } = runPreflight(READY.replace("1234abcd-0000-0000-0000-abcdefabcdef", "GANTI_DENGAN_DATABASE_ID_D1"));
    expect(code).toBe(1);
    expect(out).toContain("database_id masih placeholder");
  });

  test("CSRF_ORIGIN placeholder atau bukan https → gagal", () => {
    const placeholder = runPreflight(READY.replace("https://cosign.example.org", "https://cosign.example.com"));
    expect(placeholder.code).toBe(1);
    expect(placeholder.out).toContain("CSRF_ORIGIN");

    const http = runPreflight(READY.replace("https://cosign.example.org", "http://localhost:8787"));
    expect(http.code).toBe(1);
    expect(http.out).toContain("harus https://");
  });

  test("komentar // di config tidak membuat gagal", () => {
    const withComments = READY.replace('"main": "src/worker.ts",', '// entry Worker\n  "main": "src/worker.ts",');
    const { code } = runPreflight(withComments);
    expect(code).toBe(0);
  });
});
