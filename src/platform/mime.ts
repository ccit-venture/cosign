/** MIME type dari ekstensi path — dipakai storage disk maupun R2. */
const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  obj: "text/plain",
  fbx: "application/octet-stream",
  stl: "model/stl",
  usdz: "model/vnd.usdz+zip",
};

export function mimeFromPath(path: string): string {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  return MIME[ext] ?? "application/octet-stream";
}
