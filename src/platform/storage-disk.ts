import { existsSync } from "fs";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import type { Storage } from "./storage";
import { mimeFromPath } from "./mime";

/**
 * Storage di filesystem lokal (server/Docker/test).
 * Path di DB berbentuk `uploads/<file>`; bagian `uploads/` dibuang lalu
 * digabung dengan `baseDir` supaya foldernya bisa dikonfigurasi.
 */
export class DiskStorage implements Storage {
  constructor(private readonly baseDir = "uploads") {}

  private file(path: string): string {
    return join(this.baseDir, path.replace(/^uploads\//, ""));
  }

  async put(path: string, data: Uint8Array): Promise<void> {
    const file = this.file(path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }

  async get(path: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    const file = this.file(path);
    if (!existsSync(file)) return null;
    return { data: new Uint8Array(readFileSync(file)), contentType: mimeFromPath(path) };
  }

  async delete(path: string): Promise<void> {
    try {
      unlinkSync(this.file(path));
    } catch {
      // sudah tidak ada — abaikan
    }
  }

  async exists(path: string): Promise<boolean> {
    return existsSync(this.file(path));
  }
}
