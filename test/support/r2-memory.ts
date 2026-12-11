import type { R2BucketLike, R2ObjectBody } from "../../src/platform/storage-r2";

type Stored = { data: Uint8Array; contentType?: string };

/**
 * Tiruan R2 di memori untuk test jalur Worker (tanpa binding Cloudflare).
 * Menyediakan subset yang dipakai `R2Storage`: put/get/delete/head.
 */
export class MemoryR2 implements R2BucketLike {
  private readonly objects = new Map<string, Stored>();

  async put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<void> {
    const data = value instanceof Uint8Array ? value : new Uint8Array(value);
    this.objects.set(key, { data, contentType: options?.httpMetadata?.contentType });
  }

  async get(key: string): Promise<R2ObjectBody | null> {
    const stored = this.objects.get(key);
    if (!stored) return null;
    return {
      // Streaming path: serveUpload() prefers this over arrayBuffer().
      body: new Blob([stored.data]).stream(),
      arrayBuffer: async () =>
        stored.data.buffer.slice(
          stored.data.byteOffset,
          stored.data.byteOffset + stored.data.byteLength
        ) as ArrayBuffer,
      httpMetadata: { contentType: stored.contentType },
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async head(key: string): Promise<unknown | null> {
    return this.objects.get(key) ?? null;
  }

  /** Untuk assertion test. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}
