import { mimeFromPath } from "./mime";
import type { Storage } from "./storage";

/** Subset API R2 yang dipakai — struktural, tanpa dependency workers-types. */
export interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Present on real R2; optional so the in-memory test bucket stays simple. */
  body?: ReadableStream;
  httpMetadata?: { contentType?: string };
}
export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<unknown | null>;
}

/** Storage media di R2; objek disajikan lewat route worker `/uploads/*`. */
export class R2Storage implements Storage {
  constructor(private readonly bucket: R2BucketLike) {}

  private key(path: string): string {
    return path.replace(/^\/+/, "");
  }

  async put(path: string, data: Uint8Array, contentType?: string): Promise<void> {
    await this.bucket.put(this.key(path), data, {
      httpMetadata: { contentType: contentType ?? mimeFromPath(path) },
    });
  }

  async get(path: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    const object = await this.bucket.get(this.key(path));
    if (!object) return null;
    return {
      data: new Uint8Array(await object.arrayBuffer()),
      contentType: object.httpMetadata?.contentType ?? mimeFromPath(path),
    };
  }

  async delete(path: string): Promise<void> {
    await this.bucket.delete(this.key(path));
  }

  async getStream(path: string): Promise<{ body: ReadableStream; contentType: string } | null> {
    const object = await this.bucket.get(this.key(path));
    if (!object?.body) return null;
    return {
      body: object.body,
      contentType: object.httpMetadata?.contentType ?? mimeFromPath(path),
    };
  }

  async exists(path: string): Promise<boolean> {
    return (await this.bucket.head(this.key(path))) !== null;
  }
}
