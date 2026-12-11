/**
 * SVG part pipeline — the "vector" mode.
 *
 * Two jobs:
 *   1. `sanitizeSvg()` — allowlist-only rewrite of an uploaded SVG. SVG is XML
 *      that can run JavaScript, so nothing else is allowed to touch the file.
 *   2. `maskComponents()` / `swapComponent()` — the Blush-style composition:
 *      one master SVG with `<g data-slot="body">` groups whose children are the
 *      variants of that slot.
 *
 * The platform convention (what creators must follow) is deliberately small:
 *   - one root <svg> with a viewBox and no width/height
 *   - one <g> per layer, marked with `data-slot="<slug>"` (or data-part for a
 *     variant name); nested groups keep their order as z-index
 *   - a variant is one of those groups; when the creator exports one layer per
 *     file, the platform wraps each file into its group automatically.
 */

export type SvgCheck = { ok: true; svg: string; viewBox: string } | { ok: false; error: string };

/** Elements that are pure drawing — the only ones kept. */
const ALLOWED_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "clipPath",
  "mask",
  "linearGradient",
  "radialGradient",
  "stop",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "title",
  "desc",
]);

/** Presentation attributes: harmless, they only describe how something looks. */
const ALLOWED_ATTRS = new Set([
  "xmlns",
  "xmlns:xlink",
  "viewBox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "d",
  "points",
  "dx",
  "dy",
  "rotate",
  "textLength",
  "preserveAspectRatio",
  "transform",
  "gradientTransform",
  "gradientUnits",
  "spreadMethod",
  "offset",
  "stop-color",
  "stop-opacity",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "clip-path",
  "clip-rule",
  "mask",
  "maskUnits",
  "maskContentUnits",
  "id",
  "class",
  "data-slot",
  "data-part",
]);

/**
 * Custom attributes the platform reads. Anything else namespaced (`blush:`,
 * `inkscape:`, …) is stripped: those tools are not part of the contract.
 */
export const MAX_SVG_BYTES = 2 * 1024 * 1024; // 2MB of markup is a lot for line art

/** Sanitize one uploaded SVG and read its canvas. */
export function sanitizeSvg(raw: string): SvgCheck {
  if (raw.length > MAX_SVG_BYTES) {
    return { ok: false, error: "SVG is too large (max 2MB)." };
  }
  const trimmed = raw.trim();
  if (!/^<svg[\s>]/.test(trimmed) && !/^<\?xml/.test(trimmed)) {
    return { ok: false, error: "This file is not a valid SVG." };
  }

  // Reject active or remote content before rewriting anything.
  const blocked = [
    [/<\s*script/i, "SVG contains a <script> element."],
    [/<\s*foreignObject/i, "SVG contains <foreignObject>."],
    [/<\s*iframe/i, "SVG contains an <iframe>."],
    [/<\s*image/i, "Embedded raster images are not allowed — export vectors only."],
    [/<\s*style/i, "Inline <style> is not allowed — use presentation attributes."],
    [/\son\w+\s*=/i, "SVG contains an event handler (on…)."],
    [/@import/i, "SVG uses @import."],
    [/javascript:/i, "SVG contains a javascript: URL."],
    [/<!(?:DOCTYPE|ENTITY)/i, "SVG must not declare DOCTYPE/ENTITY."],
    [/<\s*use\b[^>]*href\s*=\s*["']?(?:https?:|\/\/|data:)/i, "SVG references external content."],
  ] as const;
  for (const [pattern, message] of blocked) {
    if (pattern.test(trimmed)) return { ok: false, error: message };
  }

  const viewBox = readViewBox(trimmed);
  if (!viewBox) {
    return { ok: false, error: "SVG has no viewBox — export with the artboard as viewBox." };
  }

  const cleaned = rewriteElements(trimmed);
  if (!cleaned.ok) return { ok: false, error: cleaned.error };

  return { ok: true, svg: cleaned.svg, viewBox };
}

/** "0 0 400 500" → { w, h } (the x/y offset is kept but not needed here). */
export function parseViewBoxSize(viewBox: string): { w: number; h: number } | null {
  const nums = viewBox.trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || !nums.every(Number.isFinite)) return null;
  return nums[2]! > 0 && nums[3]! > 0 ? { w: nums[2]!, h: nums[3]! } : null;
}

/** Make two SVG canvases comparable: same viewBox, or "did the canvas change?" */
export function sameViewBox(a: string, b: string): boolean {
  const parse = (v: string) => v.trim().split(/[\s,]+/).map(Number);
  const left = parse(a);
  const right = parse(b);
  if (left.length !== 4 || right.length !== 4) return false;
  return left.every((value, index) => Math.abs(value - (right[index] ?? NaN)) < 0.5);
}

function readViewBox(svg: string): string | null {
  const match = svg.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (!match) return null;
  const size = parseViewBoxSize(match[1]!);
  return size ? match[1]!.trim() : null;
}

/**
 * Walk every tag and keep only allowlisted elements/attributes.
 * Regex is fine here *because* the allowlist is closed: anything we do not
 * understand is removed, so an exotic syntax can never smuggle something in.
 */
function rewriteElements(svg: string): { ok: true; svg: string } | { ok: false; error: string } {
  let dropped = 0;
  const out = svg.replace(/<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>])*?)(\/?)>/g, (full, tag: string, attrs: string, selfClose: string) => {
    const name = tag;
    const isClosingAllowed = ALLOWED_ELEMENTS.has(name);
    if (!isClosingAllowed) {
      dropped++;
      return "";
    }
    const keptAttrs = attrs.replace(
      /([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g,
      (whole, attr: string, _raw: string, double?: string, single?: string) => {
        const value = double ?? single ?? "";
        if (!ALLOWED_ATTRS.has(attr)) return "";
        if (!isSafeAttributeValue(value)) return "";
        return `${attr}="${escapeAttr(value)}"`;
      }
    );
    return `<${name}${keptAttrs}${selfClose}>`;
  });

  // Closing tags of dropped elements must go too, or the markup stays broken.
  const fixed = out.replace(/<\/([a-zA-Z][\w:-]*)>/g, (whole, tag: string) =>
    ALLOWED_ELEMENTS.has(tag) ? whole : ""
  );

  if (!/<svg[\s>]/i.test(fixed)) {
    return { ok: false, error: "SVG has no drawable content after cleaning." };
  }
  if (dropped > 0 && !/<(?:path|rect|circle|ellipse|line|polyline|polygon|text|g)\b/i.test(fixed)) {
    return { ok: false, error: "SVG has no drawable shapes." };
  }
  return { ok: true, svg: fixed.trim() };
}

function isSafeAttributeValue(value: string): boolean {
  const lower = value.toLowerCase();
  if (lower.includes("javascript:")) return false;
  if (/url\(\s*['"]?(?:https?:|\/\/|data:)/i.test(value)) return false;
  // external references in fill/stroke/clip-path/mask
  if (/^(?:https?:)?\/\//i.test(value.trim())) return false;
  return true;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// --- Blush-style composition -------------------------------------------

export type SvgComponent = {
  /** Slot key (layer) this group belongs to. */
  slot: string;
  /** Variant name shown in the tray. */
  part: string;
  /** The group's markup, already sanitized. */
  markup: string;
};

/**
 * Wrap a plain layer export into a component group.
 * Creators export one file per variant; the platform adds the envelope so they
 * never have to hand-write attributes.
 */
export function wrapAsComponent(svg: string, slot: string, part: string): string {
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/i, "").replace(/<\/svg>\s*$/i, "");
  return `<g data-slot="${escapeAttr(slot)}" data-part="${escapeAttr(part)}">${inner}</g>`;
}

/**
 * Build the master document: one <svg> with every component group nested.
 * Browsers draw in document order, so the caller passes groups back-to-front.
 */
export function buildMasterSvg(viewBox: string, components: SvgComponent[]): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${escapeAttr(viewBox)}" preserveAspectRatio="xMidYMid meet">`,
    ...components.map((component) => component.markup),
    "</svg>",
  ].join("");
}

/**
 * Pick the visible variant of every component and hide the rest.
 *
 * Returns the SVG with `display="none"` on the variants that are not selected —
 * this is what the public page serves, so one request draws the whole
 * composition and swapping a part is a pure client-side attribute flip.
 */
export function selectVariants(masterSvg: string, chosen: Record<string, string>): string {
  // First variant per slot is the default when the caller did not pick one.
  // (Without this, "no choice" meant "show every variant at once".)
  const firstOf = new Map<string, string>();
  for (const match of masterSvg.matchAll(/<g\b[^>]*>/g)) {
    const slot = match[0].match(/data-slot="([^"]+)"/)?.[1];
    const part = match[0].match(/data-part="([^"]+)"/)?.[1];
    if (slot && part && !firstOf.has(slot)) firstOf.set(slot, part);
  }

  return masterSvg.replace(/<g\b[^>]*>/g, (tag) => {
    const slot = tag.match(/data-slot="([^"]+)"/)?.[1];
    const part = tag.match(/data-part="([^"]+)"/)?.[1];
    if (!slot || !part) return tag;

    const wanted = chosen[slot] ?? firstOf.get(slot);
    const visible = wanted === part;
    // Rebuild the tag without touching anything else, so repeated calls (server
    // render + a later swap) converge on the same markup.
    const withoutDisplay = tag.replace(/\s*display="none"/g, "");
    const withVariant = withoutDisplay.includes("data-variant=")
      ? withoutDisplay
      : withoutDisplay.replace(/^<g/, `<g data-variant="${part}"`);
    return visible ? withVariant : withVariant.replace(/>$/, ` display="none">`);
  });
}

/** Slot keys present in a master document, in drawing order. */
export function componentSlots(masterSvg: string): string[] {
  const slots: string[] = [];
  for (const match of masterSvg.matchAll(/<g\b[^>]*data-slot="([^"]+)"/g)) {
    if (!slots.includes(match[1]!)) slots.push(match[1]!);
  }
  return slots;
}

/** Variants available per slot, in document order. */
export function componentParts(masterSvg: string): Record<string, string[]> {
  const parts: Record<string, string[]> = {};
  for (const match of masterSvg.matchAll(/<g\b[^>]*data-slot="([^"]+)"[^>]*data-part="([^"]+)"/g)) {
    const slot = match[1]!;
    const part = match[2]!;
    (parts[slot] ??= []).push(part);
  }
  return parts;
}

// --- variant thumbnails ------------------------------------------------

export type Bounds = { x: number; y: number; w: number; h: number };

/**
 * Absolute points a path visits. Handles the absolute (upper-case) and relative
 * (lower-case) forms of M L H V C S Q T A Z, which covers what design tools
 * export. Control points are included on purpose: they only enlarge the box.
 */
function pathPoints(d: string): Array<[number, number]> {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  const points: Array<[number, number]> = [];
  let x = 0;
  let y = 0;
  let command = "";
  let i = 0;

  const num = () => Number(tokens[i++]);
  const push = (px: number, py: number) => {
    x = px;
    y = py;
    points.push([x, y]);
  };

  while (i < tokens.length) {
    const token = tokens[i]!;
    if (/[a-zA-Z]/.test(token)) {
      command = token;
      i++;
      if (/[zZ]/.test(command)) continue;
    }
    if (!command) break;

    const relative = command === command.toLowerCase();
    const cx = relative ? x : 0;
    const cy = relative ? y : 0;

    switch (command.toUpperCase()) {
      case "M":
      case "L":
      case "T":
        push(cx + num(), cy + num());
        // extra pairs after M are implicit L
        if (command === "M") command = "L";
        break;
      case "H":
        push(cx + num(), y);
        break;
      case "V":
        push(x, cy + num());
        break;
      case "C":
        push(cx + num(), cy + num());
        push(cx + num(), cy + num());
        push(cx + num(), cy + num());
        break;
      case "S":
      case "Q":
        push(cx + num(), cy + num());
        push(cx + num(), cy + num());
        break;
      case "A":
        num();
        num();
        num();
        num();
        num();
        push(cx + num(), cy + num());
        break;
      default:
        return points;
    }
  }
  return points;
}

/**
 * Rough bounding box of an SVG fragment, in its own coordinate space.
 *
 * This is for *thumbnails only*: every number in the geometry attributes is
 * treated as a coordinate pair, which is an over-estimate for curves and arcs
 * but always frames the drawing. Building a perfect bbox would need a real
 * path parser and is not worth it for a 64px tile.
 */
export function svgBounds(markup: string): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const add = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };

  // paths: walk the commands so relative offsets are not mistaken for points
  for (const match of markup.matchAll(/\sd="([^"]+)"/g)) {
    for (const point of pathPoints(match[1]!)) add(point[0], point[1]);
  }
  // polylines/polygons: an absolute list of pairs
  for (const match of markup.matchAll(/\spoints="([^"]+)"/g)) {
    const nums = (match[1]!.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    for (let i = 0; i + 1 < nums.length; i += 2) add(nums[i]!, nums[i + 1]!);
  }
  // primitives with explicit geometry
  for (const tag of markup.matchAll(/<(circle|ellipse|rect|line)\b([^>]*)>/g)) {
    const attrs = tag[2]!;
    const value = (name: string) => {
      const found = attrs.match(new RegExp(`\\s${name}="(-?[\\d.]+)"`));
      return found ? Number(found[1]) : 0;
    };
    if (tag[1] === "circle") {
      const cx = value("cx");
      const cy = value("cy");
      const r = value("r");
      add(cx - r, cy - r);
      add(cx + r, cy + r);
    } else if (tag[1] === "ellipse") {
      const cx = value("cx");
      const cy = value("cy");
      const rx = value("rx");
      const ry = value("ry");
      add(cx - rx, cy - ry);
      add(cx + rx, cy + ry);
    } else if (tag[1] === "rect") {
      const x = value("x");
      const y = value("y");
      add(x, y);
      add(x + value("width"), y + value("height"));
    } else {
      add(value("x1"), value("y1"));
      add(value("x2"), value("y2"));
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  if (w <= 0 || h <= 0) return null;
  return { x: minX, y: minY, w, h };
}

/**
 * A single layer file, framed to its own drawing so a thumbnail shows the
 * object instead of a mostly-empty artboard.
 */
export function variantThumbnail(markup: string, pad = 0.08): string {
  const box = svgBounds(markup);
  // An intentionally empty variant (e.g. "no glasses") has nothing to frame:
  // fall back to the canvas so the tile looks like the others, not like a bug.
  if (!box) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500" preserveAspectRatio="xMidYMid meet">
      <rect x="150" y="220" width="100" height="60" rx="12" fill="#E2E8F0" opacity="0.6"/>
    </svg>`;
  }
  const margin = Math.max(box.w, box.h) * pad;
  const vb = `${box.x - margin} ${box.y - margin} ${box.w + margin * 2} ${box.h + margin * 2}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" preserveAspectRatio="xMidYMid meet">${markup}</svg>`;
}
