/**
 * Dependency-free image dimension reader.
 *
 * Used by the anchor composition prototype: every part needs its natural
 * width/height so the server can compute a resolution-independent layout box.
 * Returns null when the format is unknown or the buffer is truncated — callers
 * must fall back to the canvas aspect ratio instead of failing the upload.
 *
 * Supports PNG, JPEG, GIF, WEBP and SVG (text).
 */

export type Size = { width: number; height: number };

/** Read pixel dimensions from a file's bytes. */
export function imageSize(bytes: Uint8Array): Size | null {
  try {
    if (bytes.length >= 24 && isPng(bytes)) return pngSize(bytes);
    if (bytes.length >= 10 && isGif(bytes)) return gifSize(bytes);
    if (bytes.length >= 4 && isWebp(bytes)) return webpSize(bytes);
    if (bytes.length >= 4 && isJpeg(bytes)) return jpegSize(bytes);
    return svgSize(new TextDecoder().decode(bytes.subarray(0, 4096)));
  } catch {
    return null;
  }
}

/** Read dimensions from an SVG document's width/height or viewBox. */
export function svgSize(text: string): Size | null {
  if (!/<svg[\s>]/i.test(text)) return null;
  const tag = text.match(/<svg[^>]*>/i)?.[0];
  if (!tag) return null;

  const width = attrNumber(tag, "width");
  const height = attrNumber(tag, "height");
  if (width && height) return { width, height };

  const viewBox = tag.match(/viewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  if (viewBox) {
    const nums = viewBox.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      return { width: nums[2], height: nums[3] };
    }
  }
  return null;
}

function attrNumber(tag: string, name: string): number | null {
  const raw = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
  if (!raw) return null;
  const value = parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47];
const isPng = (b: Uint8Array) => PNG_SIG.every((v, i) => b[i] === v);
const isGif = (b: Uint8Array) =>
  String.fromCharCode(b[0]!, b[1]!, b[2]!) === "GIF";
const isWebp = (b: Uint8Array) =>
  String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === "RIFF" &&
  String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === "WEBP";
const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;

function pngSize(b: Uint8Array): Size | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width && height ? { width, height } : null;
}

function gifSize(b: Uint8Array): Size | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  return width && height ? { width, height } : null;
}

function webpSize(b: Uint8Array): Size | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
  if (chunk === "VP8X" && b.length >= 30) {
    const width = 1 + (view.getUint8(24) | (view.getUint8(25) << 8) | (view.getUint8(26) << 16));
    const height = 1 + (view.getUint8(27) | (view.getUint8(28) << 8) | (view.getUint8(29) << 16));
    return { width, height };
  }
  if (chunk === "VP8 " && b.length >= 30) {
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width && height ? { width, height } : null;
  }
  if (chunk === "VP8L" && b.length >= 25) {
    const bits = view.getUint32(21, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width && height ? { width, height } : null;
  }
  return null;
}

function jpegSize(b: Uint8Array): Size | null {
  let offset = 2;
  while (offset + 9 < b.length) {
    if (b[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = b[offset + 1]!;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 carry the frame size.
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    const segmentLength = (b[offset + 2]! << 8) | b[offset + 3]!;
    if (isSof) {
      const height = (b[offset + 5]! << 8) | b[offset + 6]!;
      const width = (b[offset + 7]! << 8) | b[offset + 8]!;
      return width && height ? { width, height } : null;
    }
    if (segmentLength < 2) return null;
    offset += 2 + segmentLength;
  }
  return null;
}
