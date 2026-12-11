import { describe, expect, test } from "bun:test";
import { MAX_IMAGE_SIZE, saveImage } from "../src/uploads";

/**
 * Upload validation. The extension is derived from the declared MIME type, so
 * a caller that lies about the filename (`evil.html`) can never make us store
 * a file that the browser would serve as HTML from our own origin.
 */
describe("saveImage", () => {
  test("extension comes from MIME, not the filename", () => {
    const saved = saveImage(new File(["x"], "evil.html", { type: "image/png" }));
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.path).toMatch(/^uploads\/[0-9a-f-]{36}\.png$/);
  });

  test("each accepted MIME type maps to its own extension", () => {
    const cases: [string, string][] = [
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/gif", "gif"],
      ["image/webp", "webp"],
    ];
    for (const [type, ext] of cases) {
      const saved = saveImage(new File(["x"], `whatever.${ext}`, { type }));
      expect(saved.ok).toBe(true);
      if (saved.ok) expect(saved.path.endsWith(`.${ext}`)).toBe(true);
    }
  });

  test("rejects anything that is not an allowed image type", () => {
    for (const type of ["text/html", "image/svg+xml", "application/pdf", ""]) {
      const saved = saveImage(new File(["x"], "a.png", { type }));
      expect(saved.ok).toBe(false);
    }
  });

  test("rejects images above the size limit", () => {
    const big = new File([new Uint8Array(MAX_IMAGE_SIZE + 1)], "big.png", {
      type: "image/png",
    });
    const saved = saveImage(big);
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error).toContain("20MB");
  });
});
