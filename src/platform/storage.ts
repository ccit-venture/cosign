/** Media storage: disk lokal (server) atau R2 (Cloudflare Workers). */
export interface Storage {
  /** Simpan bytes di `path` (mis. `uploads/<uuid>.png`). */
  put(path: string, data: Uint8Array, contentType?: string): Promise<void>;
  /** Baca isi file (null bila tidak ada). */
  get(path: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}
