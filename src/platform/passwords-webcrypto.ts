import { algorithmOf, type Passwords } from "./passwords";

/**
 * Cloudflare Workers (dan runtime tanpa argon2): PBKDF2-SHA256 lewat Web Crypto.
 *
 * Format tersimpan: `pbkdf2-sha256$<iterations>$<salt-b64>$<hash-b64>`
 *
 * Catatan migrasi: hash `$argon2...` dari deploy server **tidak bisa**
 * diverifikasi di Workers (tidak ada argon2). Bila memindahkan data lama ke
 * D1, user tersebut perlu reset password — `verify()` mengembalikan false dan
 * mencatat peringatan sekali.
 */
export class WebCryptoPasswords implements Passwords {
  private warned = false;

  constructor(private readonly iterations = 100_000) {}

  private static b64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  private static unb64(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  private static async derive(
    password: string,
    salt: Uint8Array<ArrayBuffer>,
    iterations: number
  ): Promise<Uint8Array<ArrayBuffer>> {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
      "deriveBits",
    ]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      key,
      256
    );
    return new Uint8Array(bits);
  }

  async hash(password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await WebCryptoPasswords.derive(password, salt, this.iterations);
    return `pbkdf2-sha256$${this.iterations}$${WebCryptoPasswords.b64(salt)}$${WebCryptoPasswords.b64(hash)}`;
  }

  async verify(password: string, stored: string): Promise<boolean> {
    if (algorithmOf(stored) === "argon2") {
      if (!this.warned) {
        this.warned = true;
        console.warn(
          "[auth] hash argon2 tidak bisa diverifikasi di runtime ini — akun perlu reset password."
        );
      }
      return false;
    }
    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
    const iterations = Number(parts[1]);
    if (!Number.isFinite(iterations) || iterations <= 0) return false;

    const salt = WebCryptoPasswords.unb64(parts[2]!);
    const expected = WebCryptoPasswords.unb64(parts[3]!);
    const actual = await WebCryptoPasswords.derive(password, salt, iterations);

    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
    return diff === 0;
  }
}
