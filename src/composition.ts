import { WorkModel, type WorkPart, type WorkSlot } from "./models/work.model";

/**
 * Part path per category for a card: the slot's default variant, falling back
 * to the newest part when nothing is flagged. Cards must match what the public
 * work page shows (the default slot variant), not the most recent upload.
 */
export function defaultParts(parts: WorkPart[]): Record<string, string> {
  const map: Record<string, string> = {};
  const flagged = new Set<string>();
  for (const p of parts) {
    if (flagged.has(p.category)) continue;
    if (p.is_default === 1) {
      map[p.category] = p.media_path;
      flagged.add(p.category);
    } else if (!map[p.category]) {
      map[p.category] = p.media_path;
    }
  }
  return map;
}

/** Group parts by category (for the customizer / manage pages). */
export function partsByCategory(parts: WorkPart[]): Record<string, WorkPart[]> {
  const map: Record<string, WorkPart[]> = {};
  for (const p of parts) {
    (map[p.category] ??= []).push(p);
  }
  return map;
}

// --- anchor composition -------------------------------------------------

export type Canvas = { w: number; h: number };

/** CSS box in container percentages — resolution independent. */
export type LayoutBox = { left: string; top: string; width: string; height: string };

const DEFAULT_CANVAS: Canvas = { w: 900, h: 1200 };

/** Parse a "0 0 W H" viewBox into a canvas, falling back to 3:4. */
export function parseViewBox(viewBox: string | null | undefined): Canvas {
  if (!viewBox) return DEFAULT_CANVAS;
  const nums = viewBox.trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || !nums.every(Number.isFinite)) return DEFAULT_CANVAS;
  const [, , w, h] = nums as [number, number, number, number];
  if (w <= 0 || h <= 0) return DEFAULT_CANVAS;
  return { w, h };
}

/**
 * Place one part so its own anchor lands on the slot's mount point.
 *
 * All outputs are percentages of the composition container, so the same
 * numbers work at any render size (card, preview, full page) and can be
 * mirrored by the canvas exporter.
 *
 *   width    = width_ratio × 100
 *   height   = width × (natural h/w) × (canvas w/h)
 *   left     = slotAnchor.x − partAnchor.x × width
 *   top      = slotAnchor.y − partAnchor.y × height
 */
export function partLayout(part: WorkPart, slot: WorkSlot, canvas: Canvas): LayoutBox {
  const aspect =
    part.natural_w && part.natural_h ? part.natural_h / part.natural_w : canvas.h / canvas.w;
  const widthPct = effectiveSize(part, slot) * 100;
  const heightPct = widthPct * aspect * (canvas.w / canvas.h);
  const leftPct = slot.anchor_x * 100 - clampUnit(part.anchor_x) * widthPct;
  const topPct = slot.anchor_y * 100 - clampUnit(part.anchor_y) * heightPct;
  return {
    left: pct(leftPct),
    top: pct(topPct),
    width: pct(widthPct),
    height: pct(heightPct),
  };
}

/**
 * Layer width as a fraction of the canvas width. The slot wins (one width for
 * every variant), then the part's own ratio, then full width.
 */
export function effectiveSize(part: WorkPart, slot: WorkSlot): number {
  // A variant may pin its own width ("this variant only"), otherwise the slot
  // width wins so that resizing a slot moves every variant together.
  if (part.size_override === 1) return clampRatio(part.width_ratio);
  const slotSize = slot.size_ratio;
  if (typeof slotSize === "number" && Number.isFinite(slotSize) && slotSize > 0) {
    return Math.min(10, slotSize);
  }
  return clampRatio(part.width_ratio);
}

/** One rendered layer: which part sits in which slot, and where. */
export type Layer = {
  slot: WorkSlot;
  part: WorkPart;
  box: LayoutBox;
  isDefault: boolean;
  /** Effective layer width (fraction of canvas) — used by the canvas editor. */
  sizeRatio: number;
};

/** Pick the part each slot shows: its default, else the newest variant. */
export function defaultPartFor(parts: WorkPart[]): WorkPart | null {
  if (parts.length === 0) return null;
  return parts.find((p) => p.is_default === 1) ?? parts[0]!;
}

/**
 * Build the layer stack for a work: slots ordered by z-index, each with its
 * default part and computed box. Slots without parts are skipped.
 */
export function layersFor(
  parts: WorkPart[],
  slots: WorkSlot[],
  canvas: Canvas,
  /** Variant the creator is previewing — keeps a drag attached to it on reload. */
  previewPartId?: string | null
): Layer[] {
  const bySlot = new Map<string, WorkPart[]>();
  for (const p of parts) {
    if (!p.slot_id) continue;
    const list = bySlot.get(p.slot_id) ?? [];
    list.push(p);
    bySlot.set(p.slot_id, list);
  }
  const layers: Layer[] = [];
  // Sort defensively: callers usually pass model order, but the layer stack
  // (and therefore the visible result) must always follow z-index.
  const ordered = [...slots].sort((a, b) => a.z_index - b.z_index);
  for (const slot of ordered) {
    const variants = bySlot.get(slot.id) ?? [];
    const previewed = previewPartId
      ? variants.find((candidate) => candidate.id === previewPartId)
      : undefined;
    const part = previewed ?? defaultPartFor(variants);
    if (!part) continue;
    layers.push({
      slot,
      part,
      box: partLayout(part, slot, canvas),
      isDefault: part.is_default === 1,
      sizeRatio: effectiveSize(part, slot),
    });
  }
  return layers;
}

/** Slot metadata + its variants, for the studio builder and public trays. */
export type SlotGroup = { slot: WorkSlot; parts: WorkPart[]; defaultId: string | null };

export function slotGroups(parts: WorkPart[], slots: WorkSlot[]): SlotGroup[] {
  const bySlot = new Map<string, WorkPart[]>();
  for (const p of parts) {
    if (!p.slot_id) continue;
    const list = bySlot.get(p.slot_id) ?? [];
    list.push(p);
    bySlot.set(p.slot_id, list);
  }
  return slots
    .slice()
    .sort((a, b) => a.z_index - b.z_index)
    .map((slot) => {
      const variants = bySlot.get(slot.id) ?? [];
      return {
        slot,
        parts: variants,
        defaultId: defaultPartFor(variants)?.id ?? null,
      };
    });
}

/** Attach composition (latest parts + like count) to a list of work rows. */
export async function withComposition(items: unknown[], work: WorkModel) {
  const rows = items as Array<Record<string, unknown>>;
  // Batch queries for the whole list instead of 2 queries per work (N+1).
  const ids = rows.map((k) => String(k.id));
  const [partsByWork, likesByWork, assetsByWork, assetCounts] = await Promise.all([
    work.partsForMany(ids),
    work.likeCountsForMany(ids),
    work.firstAssetsForMany(ids),
    work.assetCountsForMany(ids),
  ]);
  return rows.map((k) => {
    const id = String(k.id);
    const parts = partsByWork[id] ?? [];
    return {
      ...k,
      parts: defaultParts(parts),
      like_count: likesByWork[id] ?? 0,
      asset: assetsByWork[id] ?? null,
      asset_count: assetCounts[id] ?? 0,
      // Vector works are one document: the card renders the composed SVG instead
      // of stacking three <img> with canvas rules (which mangled them).
      vector:
        String(k.render_mode ?? "canvas") === "vector"
          ? buildVectorPreview(parts, String(k.view_box ?? ""))
          : null,
    };
  });
}

/**
 * Default composition of a vector work, ready to inline in a card.
 * Returns null when the work has no SVG layers (falls back to the img stack).
 */
export function buildVectorPreview(parts: WorkPart[], viewBox: string): string | null {
  const layers = parts.filter((part) => part.svg_markup);
  if (layers.length === 0) return null;
  const seen = new Set<string>();
  const chosen: string[] = [];
  for (const part of layers) {
    const slot = part.slot_id ?? part.category;
    if (seen.has(slot)) continue;
    seen.add(slot);
    chosen.push(part.svg_markup!);
  }
  // A bare <g> cannot be rendered on its own: wrap it in the canvas document.
  const box = parseViewBox(viewBox);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box.w} ${box.h}" ` +
    `preserveAspectRatio="xMidYMid meet">${chosen.join("")}</svg>`
  );
}

/**
 * Part anchor as a fraction of its own box. It may sit outside 0..1: dragging
 * a small layer across the canvas needs an anchor far from its mount point, and
 * resizing from a corner keeps the opposite edge pinned (anchor shifts with it).
 */
function clampUnit(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0.5;
  return Math.min(100, Math.max(-100, value));
}

/** Part width as a fraction of the canvas width (defaults to full width). */
function clampRatio(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 1;
  return Math.min(10, value);
}

/** Percent string with 3 decimals (stable for tests and DOM diffs). */
function pct(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return `${rounded === 0 ? 0 : rounded}%`;
}
