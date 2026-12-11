import { runtime } from "./runtime";

/**
 * Facade hashing password — implementasi dipilih saat boot:
 * argon2id (`Bun.password`) di server, PBKDF2 (Web Crypto) di Workers.
 */
export function hashPassword(password: string): Promise<string> {
  return runtime().passwords.hash(password);
}

export function verifyPassword(password: string, stored: string): Promise<boolean> {
  return runtime().passwords.verify(password, stored);
}
