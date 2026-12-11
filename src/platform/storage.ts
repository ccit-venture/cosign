/** Media storage: disk lokal (server) atau R2 (Cloudflare Workers). */
export interface Storage {
  /** Simpan bytes di `path` (mis. `uploads/<uuid>.png`). */
  put(path: string, data: Uint8Array, contentType?: string): Promise<void>;
  /** Baca isi file (null bila tidak ada). */
  get(path: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  /**
   * Read the file as a stream when the backend supports it (R2 does). Workers
   * have 128 MB of memory, so piping beats buffering a 20 MB image + a copy.
   */
  getStream?(path: string): Promise<{ body: ReadableStream; contentType: string } | null>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}
