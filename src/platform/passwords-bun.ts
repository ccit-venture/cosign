import type { Passwords } from "./passwords";

/**
 * Server/Docker: argon2id lewat `Bun.password` (format `$argon2id$...`).
 * Hash lama yang tersimpan tetap valid karena `Bun.password.verify` mendeteksi
 * formatnya sendiri.
 */
export class BunPasswords implements Passwords {
  hash(password: string): Promise<string> {
    return Bun.password.hash(password, { algorithm: "argon2id" });
  }

  async verify(password: string, stored: string): Promise<boolean> {
    try {
      return await Bun.password.verify(password, stored);
    } catch {
      return false;
    }
  }
}
