/** Hash password — implementasi berbeda per runtime. */
export interface Passwords {
  /** Hash baru; format string menyimpan algoritma di dalamnya. */
  hash(password: string): Promise<string>;
  /** Verifikasi password terhadap hash tersimpan. */
  verify(password: string, stored: string): Promise<boolean>;
}

/** Apakah hash dibuat oleh algoritma yang tidak tersedia di runtime ini? */
export function algorithmOf(stored: string): "argon2" | "pbkdf2" | "unknown" {
  if (stored.startsWith("$argon2")) return "argon2";
  if (stored.startsWith("pbkdf2-sha256$")) return "pbkdf2";
  return "unknown";
}
