import type { SqlDriver } from "./data/types";
import type { Storage } from "./platform/storage";
import type { Passwords } from "./platform/passwords";

/**
 * `Db` di-inject per app (mudah di-test); `storage`/`passwords` diset sekali
 * saat boot lewat `configureRuntime()` karena bergantung pada runtime
 * (disk+argon2 vs R2+PBKDF2) dan tidak dipakai di level request.
 */
export interface Db {
  driver: SqlDriver;
  kind: "sqlite" | "d1";
}

export interface Runtime {
  storage: Storage;
  passwords: Passwords;
}

let current: Runtime | null = null;

export function configureRuntime(next: Runtime): void {
  current = next;
}

export function runtime(): Runtime {
  if (!current) {
    throw new Error(
      "Runtime belum dikonfigurasi — panggil configureRuntime() saat boot (lihat src/index.ts / src/worker.ts)."
    );
  }
  return current;
}
