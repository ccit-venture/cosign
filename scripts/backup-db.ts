import { Database } from "bun:sqlite";
import { env } from "bun";

/**
 * Buat snapshot SQLite yang konsisten selama server tetap berjalan.
 *
 *   bun run db:backup [tujuan]
 *
 * Default tujuan: di samping DB_FILE, bernama `<db>-backup-<timestamp>.db`.
 * `VACUUM INTO` menghasilkan satu file utuh (tanpa perlu menyalin -wal/-shm),
 * jadi aman dipakai walau ada request yang sedang menulis.
 */
const source = env.DB_FILE || "data/app.db";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
const target = process.argv[2] ?? source.replace(/(\.db)?$/, "") + `-backup-${stamp}.db`;

/** `VACUUM INTO` menerima string literal SQL — kutip tunggal harus di-escape. */
const literal = target.replace(/'/g, "''");

const db = new Database(source, { create: false });
try {
  db.exec(`VACUUM INTO '${literal}'`);
  console.log(`✔ snapshot → ${target}`);
} finally {
  db.close();
}
