import { runtime } from "./runtime";

export const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // 20MB
// Request body cap: file limit + headroom for multipart boundaries/fields.
export const MAX_UPLOAD_BODY = MAX_IMAGE_SIZE + 1024 * 1024;
/**
 * Extension comes from the *declared MIME type*, never from the filename: an
 * upload named `evil.html` with `type: image/png` must be stored as `.png`, so
 * the file can never be served back as HTML from our own origin.
 */
const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};
const IMAGE_TYPES = Object.keys(EXT_BY_TYPE);
const UPLOAD_PREFIX = "uploads"; // path yang disimpan di DB: uploads/<uuid>.<ext>

/** Validate an uploaded image file. */
export function saveImage(
  file: File
): { ok: true; path: string } | { ok: false; error: string } {
  if (!IMAGE_TYPES.includes(file.type)) {
    return { ok: false, error: "Only image files are allowed (JPG, PNG, GIF, WEBP)." };
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return { ok: false, error: "Image size limit is 20MB." };
  }
  const ext = EXT_BY_TYPE[file.type] ?? "bin";
  return { ok: true, path: `${UPLOAD_PREFIX}/${crypto.randomUUID()}.${ext}` };
}

/** Simpan bytes ke storage active (disk di server, R2 di Workers). */
export async function putUpload(path: string, data: Uint8Array, contentType?: string): Promise<void> {
  await runtime().storage.put(path, data, contentType);
}

/** Simpan `File` dari form multipart ke storage active. */
export async function putUploadFile(path: string, file: File): Promise<void> {
  await putUpload(path, new Uint8Array(await file.arrayBuffer()), file.type || undefined);
}

/** Hapus upload; file yang sudah tidak ada diabaikan. */
export async function removeUpload(path: string | null): Promise<void> {
  if (!path) return;
  await runtime().storage.delete(path);
}

/** Cek keberadaan file upload (mis. avatar lama saat ganti foto). */
export async function uploadExists(path: string): Promise<boolean> {
  return runtime().storage.exists(path);
}
