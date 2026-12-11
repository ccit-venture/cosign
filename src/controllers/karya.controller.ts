import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Db } from "../runtime";
import { KaryaModel } from "../models/karya.model";
import { CommentModel } from "../models/comment.model";
import { requireAuth, getUserId } from "../middleware/auth.middleware";
import { UserModel } from "../models/user.model";
import { view, redirect, flashSuccess, flashError, renderFragment, type AppEnv } from "../view";
import { partsByCategory, latestParts, parseViewBox, partLayout, layersFor, slotGroups } from "../composition";
import {
  saveImage,
  putUpload,
  putUploadFile,
  removeUpload,
  uploadExists,
  MAX_UPLOAD_BODY,
} from "../uploads";
import { imageSize } from "../imagesize";
import { PACK, PACK_HEIGHT, PACK_WIDTH } from "../vector-sample-pack";
import { zipFiles } from "../zip";
import {
  buildMasterSvg,
  componentParts,
  componentSlots,
  sanitizeSvg,
  selectVariants,
  variantThumbnail,
  wrapAsComponent,
  type SvgComponent,
} from "../svg";
import { MAX_SVG_BYTES } from "../svg";
import { KATEGORI_LIST, normalizeKategori } from "./page.controller";

export const PART_KATEGORI = ["head", "body", "background"];

/** Old Indonesian part slugs → English (backward compat for forms/bookmarks). */
export const PART_ALIASES: Record<string, string> = { kepala: "head", badan: "body" };

/**
 * Presets used when a legacy `kategori` upload arrives (no slot yet) and when
 * the migration backfills old rows. They reproduce the pre-anchor layout.
 */
export const KATEGORI_PRESETS: Record<
  string,
  {
    label: string;
    z: number;
    slotAnchor: [number, number];
    partAnchor: [number, number];
    widthRatio: number;
  }
> = {
  background: { label: "Background", z: 0, slotAnchor: [0.5, 0.5], partAnchor: [0.5, 0.5], widthRatio: 1 },
  body: { label: "Body", z: 20, slotAnchor: [0.5, 1], partAnchor: [0.5, 1], widthRatio: 0.6 },
  head: { label: "Head", z: 30, slotAnchor: [0.5, 0], partAnchor: [0.5, 0], widthRatio: 0.4 },
};

const MAX_SLOTS = 12;
const MAX_VARIANTS = 20;
const MAX_MULTI_FILES = 10;
const MAX_MULTI_BODY = MAX_UPLOAD_BODY * 4;

/** "Legs (front)" → "legs-front". Empty when the label has no usable chars. */
function slugify(raw: unknown): string {
  return String(raw ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Read a 0–100 form percent into a 0–1 fraction. */
function fraction(raw: unknown, fallback: number): number {
  const text = String(raw ?? "").trim().replace("%", "");
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value / 100));
}

/** Read an optional 0–100 percent as a canvas ratio; null keeps the natural size. */
function optionalRatio(raw: unknown): number | null {
  const text = String(raw ?? "").trim().replace("%", "");
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(1000, value) / 100;
}

/** Convert a checkbox/select value into a 0/1 flag. */
function flag(raw: unknown, fallback = 1): number {
  const text = String(raw ?? "").trim();
  if (!text) return fallback;
  return text === "0" || text === "false" || text === "off" ? 0 : 1;
}

/** Keep a value inside 0..1. */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Next free z-index: new layers land on top of the stack. */
function topZ(slots: { z_index: number }[]): number {
  return slots.reduce((max, slot) => Math.max(max, slot.z_index), 0) + 10;
}

/** "head-1.png" → "Head 1" (what a beginner expects to see in the list). */
function layerLabelFromFile(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
  if (!base) return "Layer";
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * Default width for a freshly uploaded image: its natural size on this canvas,
 * capped at the canvas width. Beginners never type a percentage this way.
 */
function naturalWidthRatio(
  size: { width: number; height: number } | null,
  canvas: { w: number; h: number }
): number {
  if (!size || !canvas.w) return 1;
  return Math.min(1, Math.max(0.01, size.width / canvas.w));
}

/**
 * Layer + variant + stacking order from an SVG file name.
 *
 *   head.svg              → layer "head",  variant "head"
 *   head.gold.svg         → layer "head",  variant "gold"   (preferred)
 *   head-2.svg            → layer "head",  variant "head-2" (digits = variant)
 *   01-head.svg           → same, and "01" is the layer's stacking order
 *
 * The numeric prefix exists because a folder of loose files has no stacking
 * information of its own; without it the layer order would be alphabetical.
 */
function svgLayerName(fileName: string): {
  slotKey: string;
  label: string;
  part: string;
  order: number | null;
} {
  const raw = fileName.split("/").pop()!.replace(/\.[^.]+$/, "").trim();
  const prefixed = raw.match(/^(\d{1,3})[-_.\s]+(.+)$/);
  const base = prefixed ? prefixed[2]!.trim() : raw;
  const order = prefixed ? Number(prefixed[1]) : null;
  const dot = base.indexOf(".");
  // "head.gold" → slot "head", part "gold"; "head" → slot and part "head"
  const slotKey = (dot > 0 ? base.slice(0, dot) : base.replace(/[-_\s]?\d+$/, "")).trim() || base;
  const label = slotKey.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { slotKey, label, part: base, order };
}

/** `data-part="…"` of a stored layer markup (the authoritative variant name). */
function markupPartName(markup: string): string | null {
  return markup.match(/data-part="([^"]+)"/)?.[1] ?? null;
}

/** Stable variant label used inside the master SVG (file name, no extension). */
function vectorPartName(part: { media_path: string; id: string }): string {
  const base = part.media_path.split("/").pop() ?? part.id;
  return base.replace(/\.[^.]+$/, "");
}

/** Do two SVG canvases cover the same artboard? */
function sameCanvas(a: string, canvas: { w: number; h: number }): boolean {
  const nums = a.trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4) return false;
  return Math.abs(nums[2]! - canvas.w) < 0.5 && Math.abs(nums[3]! - canvas.h) < 0.5;
}

/** Normalise a part slug (accepts legacy kepala/badan). Returns "" when invalid. */
function normalizePart(raw: unknown): string {
  const value = String(raw ?? "").trim().toLowerCase();
  const mapped = PART_ALIASES[value] ?? value;
  return PART_KATEGORI.includes(mapped) ? mapped : "";
}

/** Natural pixel size of an upload, or null when the format is unrecognised. */
async function readImageSize(file: File) {
  try {
    return imageSize(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return null;
  }
}
export const TIPE_LIST = ["2d", "3d"];
const ASSET_EXTS = ["glb", "gltf", "obj", "fbx", "stl", "usdz"];
const MAX_ASSET_SIZE = 50 * 1024 * 1024; // 50MB per file
const MAX_ASSET_BODY = MAX_ASSET_SIZE * 5 + 1024 * 1024; // up to 5 files per submit
const UPLOAD_DIR = "uploads"; // must stay in sync with serveStatic /uploads/* in app.ts

function isOwner(item: { user_id: string }, userId: string) {
  return item.user_id === userId;
}

/** Validate an uploaded 3D asset file (extension whitelist — MIME is unreliable). */
function saveAsset(
  file: File
): { ok: true; path: string; ext: string } | { ok: false; error: string } {
  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  if (!ASSET_EXTS.includes(ext)) {
    return { ok: false, error: "Only 3D files are allowed (GLB, GLTF, OBJ, FBX, STL, USDZ)." };
  }
  if (file.size === 0) {
    return { ok: false, error: "The 3D file is empty." };
  }
  if (file.size > MAX_ASSET_SIZE) {
    return { ok: false, error: "3D file size limit is 50MB." };
  }
  return { ok: true, path: `${UPLOAD_DIR}/${crypto.randomUUID()}.${ext}`, ext };
}

/** parseBody returns File or File[] for a repeated field — normalise to an array. */
function fileList(value: unknown): File[] {
  if (value instanceof File) return [value];
  if (Array.isArray(value)) return value.filter((f): f is File => f instanceof File);
  return [];
}

/** First value of a field that parseBody({ all: true }) may return as an array. */
function firstString(value: unknown): string {
  const v = Array.isArray(value) ? value[0] : value;
  return String(v ?? "").trim();
}
/**
 * Admin controller (mounted at /studio): manage karya & parts.
 * Internal paths are relative — mount at "/studio" → /studio/*.
 */
export function karyaAdminController(db: Db) {
  const app = new Hono<AppEnv>();

  const karya = new KaryaModel(db.driver);

  /** Shared overview data for the dashboard + publications list (batch, no N+1). */
  async function overview(userId: string) {
    const rows = (await karya.byUser(userId)) as Array<Record<string, unknown>>;
    // Batch queries for the whole list instead of one per karya (N+1).
    const ids = rows.map((k) => String(k.id));
    const [partsByKarya, assetsByKarya, likesByKarya] = await Promise.all([
      karya.partsForMany(ids),
      karya.assetCountsForMany(ids),
      karya.likeCountsForMany(ids),
    ]);
    const items = rows.map((k) => {
      const id = String(k.id);
      const parts = partsByKarya[id] ?? [];
      const present = [...new Set(parts.map((p) => p.kategori))];
      const missing =
        k.tipe === "2d" ? PART_KATEGORI.filter((kat) => !present.includes(kat)) : [];
      return {
        ...k,
        parts: latestParts(parts),
        like_count: likesByKarya[id] ?? 0,
        part_count: parts.length,
        asset_count: assetsByKarya[id] ?? 0,
        present,
        missing,
      };
    });
    const stats = {
      works: items.length,
      parts: items.reduce((n, k) => n + (k.part_count as number), 0),
      assets: items.reduce((n, k) => n + (k.asset_count as number), 0),
      likes: items.reduce((n, k) => n + (k.like_count as number), 0),
    };
    const incomplete = items.filter((k) => (k.missing as string[]).length > 0);
    return { items, incomplete, stats };
  }

  // GET /studio — creator dashboard: greeting, stats + works needing attention
  app.get("/", requireAuth(db), async (c) => {
    const { items, incomplete, stats } = await overview(c.get("userId"));
    return view(c, "studio/dashboard", {
      karya: items,
      incomplete,
      stats,
    });
  });

  // Legacy: the work list used to live at /studio/karya
  app.get("/karya", (c) => c.redirect("/studio/publications", 301));

  // GET /studio/publications — all works + create form
  app.get("/publications", requireAuth(db), async (c) => {
    const { items, incomplete, stats } = await overview(c.get("userId"));
    return view(c, "studio/publications", {
      karya: items,
      incomplete,
      stats,
      kategoriList: KATEGORI_LIST,
    });
  });

  // GET /studio/publications/vector-guide — export standard for the design team
  app.get("/publications/vector-guide", requireAuth(db), (c) => {
    return view(c, "studio/vector-guide", {});
  });

  // GET /studio/publications/vector-guide/pack.zip — the reference files
  app.get("/publications/vector-guide/pack.zip", requireAuth(db), (c) => {
    const readme = [
      "CoSign — vector sample pack",
      "",
      `Artboard: ${PACK_WIDTH} × ${PACK_HEIGHT}`,
      "",
      "Every file is one layer, drawn at its final position on that artboard.",
      "The numeric prefix is the stacking order (01 = back).",
      "A dot in the name marks a variant: head.svg, head.gold.svg, head.square.svg.",
      "",
      "Upload them all at once: a work → Switch to vector mode → Add SVG layers.",
      "",
      "Files:",
      ...Object.keys(PACK).map((name) => `  ${name}`),
      "",
    ].join("\n");

    const zip = zipFiles({ ...PACK, "README.txt": readme });
    return new Response(zip, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="cosign-vector-pack.zip"',
        "content-length": String(zip.length),
      },
    });
  });

  // GET /studio/publications/new — dedicated page for creating a work
  app.get("/publications/new", requireAuth(db), (c) => {
    return view(c, "studio/karya/new", { kategoriList: KATEGORI_LIST });
  });

  // POST /studio/publications — create work (parts added later)
  app.post("/publications", requireAuth(db), async (c) => {
    const body = await c.req.parseBody();
    const judul = String(body.judul ?? "").trim();
    const deskripsi = String(body.deskripsi ?? "").trim();
    const kategori = normalizeKategori(String(body.kategori ?? "")) ?? "other";
    let tipe = String(body.tipe ?? "2d").trim();
    if (!TIPE_LIST.includes(tipe)) {
      tipe = "2d";
    }
    if (!judul) {
      flashError(c, "Title is required.");
      return redirect(c, "/studio/publications/new");
    }
    const id = await karya.create({
      userId: c.get("userId") as string,
      judul,
      deskripsi,
      kategori,
      tipe,
    });
    if (tipe === "3d") {
      flashSuccess(c, "Work created. Now upload your 3D assets.");
      return redirect(c, `/studio/karya/${id}/3d`);
    }
    flashSuccess(c, "Work created. Now add head, body & background images.");
    return redirect(c, `/studio/karya/${id}`);
  });

  // GET /studio/karya/:id — manage parts (upload per category, delete part)
  app.get("/karya/:id", requireAuth(db), async (c) => {
    const item = await karya.findById(c.req.param("id")!);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    if (item.tipe === "3d") {
      return redirect(c, `/studio/karya/${item.id}/3d`);
    }
    const parts = await karya.parts(item.id);
    const canvas = parseViewBox(item.view_box);
    const slots = await karya.slots(item.id);
    return view(c, "studio/karya/show", {
      karya: item,
      byCategory: partsByCategory(parts),
      kategoriList: PART_KATEGORI,
      workKategoriList: KATEGORI_LIST,
      canvas,
      layers: layersFor(parts, slots, canvas),
      slotCount: slots.length,
    });
  });

  // GET /studio/karya/:id/3d — manage 3D assets
  app.get("/karya/:id/3d", requireAuth(db), async (c) => {
    const item = await karya.findById(c.req.param("id")!);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    if (item.tipe !== "3d") {
      return redirect(c, `/studio/karya/${item.id}`);
    }
    return view(c, "studio/karya/show3d", {
      karya: item,
      assets: await karya.assets(item.id),
      workKategoriList: KATEGORI_LIST,
    });
  });

  // POST /studio/karya/:id/3d — upload one or more 3D assets
  app.post(
    "/karya/:id/3d",
    requireAuth(db),
    bodyLimit({
      maxSize: MAX_ASSET_BODY,
      onError: (c) => {
        flashError(c, "Upload too large. Max 50MB per file.");
        return redirect(c, `/studio/karya/${c.req.param("id")!}/3d`);
      },
    }),
    async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    if (item.tipe !== "3d") {
      return redirect(c, `/studio/karya/${item.id}`);
    }
    const body = await c.req.parseBody({ all: true });
    const nama = firstString(body.nama);
    const files = fileList(body.media);

    if (files.length === 0) {
      flashError(c, "Choose a 3D file to upload.");
      return redirect(c, `/studio/karya/${id}/3d`);
    }

    let added = 0;
    const errors: string[] = [];
    for (const file of files) {
      const saved = saveAsset(file);
      if (!saved.ok) {
        errors.push(`${file.name}: ${saved.error}`);
        continue;
      }
      await putUploadFile(saved.path, file);
      if (!(await uploadExists(saved.path))) {
        errors.push(`${file.name}: failed to save on the server.`);
        continue;
      }
      await karya.addAsset({
        karyaId: id,
        nama: files.length === 1 && nama ? nama : file.name,
        mediaPath: saved.path,
        mediaType: file.type || saved.ext,
      });
      added++;
    }

    if (errors.length > 0) {
      const prefix = added > 0 ? `${added} asset(s) uploaded. ` : "";
      flashError(c, prefix + errors.join(" "));
    } else if (added > 0) {
      flashSuccess(c, added === 1 ? "3D asset uploaded." : `${added} 3D assets uploaded.`);
    }
    return redirect(c, `/studio/karya/${id}/3d`);
  });

  // POST /studio/karya/:id/3d/:aid/delete — remove one 3D asset
  app.post("/karya/:id/3d/:aid/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const asset = await karya.findAsset(c.req.param("aid")!);
    if (!asset || asset.karya_id !== id) {
      flashError(c, "Asset not found.");
      return redirect(c, `/studio/karya/${id}/3d`);
    }
    await karya.deleteAsset(asset.id);
    // file already gone is ignored by the storage layer
    await removeUpload(asset.media_path);
    flashSuccess(c, "3D asset deleted.");
    return redirect(c, `/studio/karya/${id}/3d`);
  });

  // POST /studio/karya/:id/edit — update title, description & category
  app.post("/karya/:id/edit", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    const judul = String(body.judul ?? "").trim();
    const deskripsi = String(body.deskripsi ?? "").trim();
    const kategori = normalizeKategori(String(body.kategori ?? "")) ?? "other";
    if (!judul) {
      flashError(c, "Title is required.");
      return redirect(c, `/studio/karya/${id}`);
    }
    await karya.update(id, { judul, deskripsi, kategori });
    flashSuccess(c, "Work updated.");
    return redirect(c, `/studio/karya/${id}`);
  });

  // --- anchor composition: canvas + slots + multi-file upload ---

  /** Shared loader for the slot builder page. */
  async function slotData(item: { id: string; view_box: string }, previewId: string | null = null) {
    const slots = await karya.slots(item.id);
    const parts = await karya.parts(item.id);
    const canvas = parseViewBox(item.view_box);
    return {
      slots,
      groups: slotGroups(parts, slots),
      canvas,
      previewId,
      layers: layersFor(parts, slots, canvas, previewId),
    };
  }

  /** `?preview=<partId>` — the variant the creator is currently working on. */
  async function previewFromQuery(karyaId: string, raw: string | undefined): Promise<string | null> {
    if (!raw) return null;
    const part = await karya.findPart(raw);
    return part && part.karya_id === karyaId ? part.id : null;
  }

  // GET /studio/karya/:id/slots — slot builder (anchors, multi-variant upload)
  app.get("/karya/:id/slots", requireAuth(db), async (c) => {
    const item = await karya.findById(c.req.param("id")!);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    if (item.tipe === "3d") return redirect(c, `/studio/karya/${item.id}/3d`);
    const previewId = await previewFromQuery(item.id, c.req.query("preview"));
    return view(c, "studio/karya/slots", {
      karya: item,
      ...(await slotData(item, previewId)),
      maxSlots: MAX_SLOTS,
      maxVariants: MAX_VARIANTS,
      renderMode: await karya.renderMode(item.id),
    });
  });

  /**
   * Everything the canvas needs to draw one layer without a page reload.
   * Sent through HTMX's HX-Trigger header — the canvas element itself is never
   * swapped, so drag state survives.
   */
  function layerPayload(card: { g: { slot: any; parts: any[]; defaultId: string | null } }) {
    const { slot, parts, defaultId } = card.g;
    const part = parts.find((p: any) => p.id === defaultId) ?? parts[0] ?? null;
    return {
      slotId: slot.id,
      slotKey: slot.slot_key,
      label: slot.label,
      zIndex: slot.z_index,
      slotX: slot.anchor_x,
      slotY: slot.anchor_y,
      slotSize: slot.size_ratio,
      partId: part?.id ?? null,
      src: part ? `/${part.media_path}` : null,
      ax: part?.anchor_x ?? 0.5,
      ay: part?.anchor_y ?? 0.5,
      width: part?.width_ratio ?? null,
      override: part?.size_override ?? 0,
      naturalW: part?.natural_w ?? null,
      naturalH: part?.natural_h ?? null,
    };
  }

  /**
   * Add a layer with beginner-proof defaults, returning the new slot id.
   * The builder form only sends a name; the optional fields stay supported so
   * advanced forms (and the seed/tests) can still be explicit.
   */
  /** HTMX request? Then the response is a fragment instead of a redirect. */  /** HTMX request? Then the response is a fragment instead of a redirect. */
  function isHtmx(c: any): boolean {
    return c.req.header("HX-Request") === "true";
  }

  /**
   * Errors must never be swapped into a card, so HTMX requests get HX-Redirect
   * (a real browser navigation) while normal requests keep the 302.
   */
  function failRedirect(c: any, to: string) {
    if (isHtmx(c)) {
      c.header("HX-Redirect", to);
      return c.body(null, 200);
    }
    return redirect(c, to);
  }

  /** Data needed to re-render one layer card (full page + HTMX partial). */
  async function slotCard(karyaId: string, slotId: string) {
    const slots = await karya.slots(karyaId);
    const parts = await karya.parts(karyaId);
    const group = slotGroups(parts, slots).find((entry) => entry.slot.id === slotId);
    const row = await karya.findById(karyaId);
    return group && row
      ? { g: group, karya: row, maxVariants: MAX_VARIANTS, previewId: null }
      : null;
  }

  async function createLayer(
    karyaId: string,
    label: string,
    baseKey: string,
    extra: {
      zIndex?: number;
      swappable?: number;
      anchorX?: number;
      anchorY?: number;
    } = {}
  ): Promise<string> {
    return await karya.addSlot({
      karyaId,
      slotKey: await uniqueSlotKey(karyaId, baseKey),
      label,
      zIndex: extra.zIndex ?? topZ(await karya.slots(karyaId)),
      swappable: extra.swappable ?? 1,
      anchorX: extra.anchorX ?? 0.5,
      anchorY: extra.anchorY ?? 0.5,
    });
  }

  /** Slugs must be unique per karya ("Head", "Head 2", …). */
  async function uniqueSlotKey(karyaId: string, baseKey: string): Promise<string> {
    let slotKey = baseKey;
    for (let n = 2; await karya.findSlotByKey(karyaId, slotKey); n++) slotKey = `${baseKey}-${n}`;
    return slotKey;
  }

  /**
   * Apply the canvas editor's hidden fields if the request carried them.
   *
   * Every form on the builder page submits these fields (studio-canvas.js
   * mirrors them on submit), so a quick action like "Unlock" or "Upload" saves
   * the pending drag too instead of throwing it away.
   */
  async function applyLayoutFields(body: Record<string, unknown>, karyaId: string): Promise<number> {
    const byId = new Map((await karya.slots(karyaId)).map((s) => [s.id, s]));
    if (byId.size === 0) return 0;

    // slot_<id>_x / _y / _size — one mount point + width per layer.
    const touched = new Map<string, { x?: number; y?: number; size?: number }>();
    // part_<id>_ax / _ay / _size / _override — per-variant anchor + width.
    const touchedParts = new Map<
      string,
      { ax?: number; ay?: number; size?: number; override?: number }
    >();

    for (const [key, raw] of Object.entries(body)) {
      const partMatch = key.match(/^part_([0-9a-fA-F-]{36})_(ax|ay|size|override)$/);
      if (partMatch) {
        const partId = partMatch[1]!;
        const entry = touchedParts.get(partId) ?? {};
        const text = String(raw).trim();
        // Empty = "no change" for every part field. Clearing an override is
        // explicit (part_<id>_override = 0), never implied by an empty size.
        if (text !== "") {
          const value = Number(text.replace("%", ""));
          if (Number.isFinite(value)) {
            if (partMatch[2] === "ax") entry.ax = value;
            if (partMatch[2] === "ay") entry.ay = value;
            if (partMatch[2] === "size") entry.size = value;
            if (partMatch[2] === "override") entry.override = value ? 1 : 0;
          }
        }
        touchedParts.set(partId, entry);
        continue;
      }
      const match = key.match(/^slot_([0-9a-fA-F-]{36})_(x|y|size)$/);
      if (!match) continue;
      const slotId = match[1]!;
      if (!byId.has(slotId)) continue;
      // An empty slot field means "leave it alone". Without this, a hidden
      // input with value "" would parse as 0 and collapse the layer to 1%.
      const text = String(raw).trim();
      if (text === "") continue;
      const value = Number(text.replace("%", ""));
      if (!Number.isFinite(value)) continue;
      const entry = touched.get(slotId) ?? {};
      if (match[2] === "x") entry.x = value;
      if (match[2] === "y") entry.y = value;
      if (match[2] === "size") entry.size = value;
      touched.set(slotId, entry);
    }

    for (const [slotId, entry] of touched) {
      const slot = byId.get(slotId)!;
      await karya.updateSlotLayout(slotId, {
        anchorX: clamp01(entry.x ?? slot.anchor_x),
        anchorY: clamp01(entry.y ?? slot.anchor_y),
        sizeRatio:
          entry.size === undefined ? slot.size_ratio : Math.min(3, Math.max(0.01, entry.size)),
      });
    }

    // Variant anchors are clamped wider than 0..1: a cropped part may need its
    // anchor outside the image for the composition to line up.
    let changedParts = 0;
    for (const [partId, entry] of touchedParts) {
      const part = await karya.findPart(partId);
      if (!part || part.karya_id !== karyaId) continue;
      await karya.updatePartBox(partId, {
        anchorX: Math.min(2, Math.max(-1, entry.ax ?? part.anchor_x)),
        anchorY: Math.min(2, Math.max(-1, entry.ay ?? part.anchor_y)),
        widthRatio:
          entry.size === undefined
            ? part.width_ratio
            : Math.min(3, Math.max(0.01, entry.size)),
        override: entry.override ?? part.size_override,
      });
      changedParts++;
    }

    return touched.size + changedParts;
  }

  /** Apply the layer stack if the request carried an `order` field. */
  async function applyOrderField(body: Record<string, unknown>, karyaId: string): Promise<boolean> {
    const raw = String(body.order ?? "").trim();
    if (!raw) return false;
    const slots = await karya.slots(karyaId);
    if (slots.length < 2) return false;
    const owned = new Set(slots.map((s) => s.id));
    const ordered: string[] = [];
    for (const id of raw.split(/[,\s]+/).map((v) => v.trim()).filter(Boolean)) {
      if (owned.has(id) && !ordered.includes(id)) ordered.push(id);
    }
    if (ordered.length === 0) return false;
    // Anything the browser left out keeps its place at the back.
    for (const slot of slots) if (!ordered.includes(slot.id)) ordered.push(slot.id);
    await karya.reorderSlots(karyaId, ordered);
    return true;
  }

  // POST /studio/karya/:id/layout — persist canvas drag/resize (one form, all slots)
  app.post("/karya/:id/layout", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    const layoutChanges = await applyLayoutFields(body, id);
    const orderChanged = await applyOrderField(body, id);

    if (isHtmx(c)) {
      // Nothing to swap: the canvas already shows what was saved. Answer with a
      // toast so the button does not reload the page.
      c.header(
        "HX-Trigger",
        JSON.stringify({
          "cosign:saved": {
            scope: "layout",
            message:
              layoutChanges === 0 && !orderChanged
                ? "Nothing changed"
                : "Position saved",
          },
        })
      );
      return c.body(null, 204);
    }

    const changed = layoutChanges + (orderChanged ? 1 : 0);
    flashSuccess(
      c,
      changed === 0 ? "Nothing changed." : `Layout saved for ${changed} change${changed === 1 ? "" : "s"}.`
    );
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/canvas — set the canvas every part is authored on
  app.post("/karya/:id/canvas", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    const w = Math.round(Number(String(body.canvas_w ?? "")));
    const h = Math.round(Number(String(body.canvas_h ?? "")));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w > 10000 || h > 10000) {
      flashError(c, "Canvas size must be between 1 and 10000 pixels.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    await karya.setViewBox(id, `0 0 ${w} ${h}`);
    flashSuccess(c, `Canvas set to ${w} × ${h}.`);
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots — add a layer slot
  app.post("/karya/:id/slots", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    if ((await karya.slots(id)).length >= MAX_SLOTS) {
      flashError(c, `A work can have at most ${MAX_SLOTS} slots.`);
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    await applyOrderField(body, id);
    const label = String(body.label ?? "").trim();
    const baseKey = slugify(body.slot_key) || slugify(label);
    if (!label || !baseKey) {
      flashError(c, "Give the layer a name first.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    // Beginners only type a name: everything else gets a sane default (on top
    // of the stack, centred, swappable). The canvas editor and the lock button
    // are where those get adjusted.
    const zRaw = Number(String(body.z_index ?? ""));
    const before = (await karya.slots(id)).length;
    const newSlotId = await createLayer(id, label, baseKey, {
      zIndex: Number.isFinite(zRaw) && String(body.z_index ?? "").trim() !== "" ? Math.round(zRaw) : undefined,
      swappable: flag(body.swappable, 1),
      anchorX: fraction(body.anchor_x, 0.5),
      anchorY: fraction(body.anchor_y, 0.5),
    });
    if (isHtmx(c)) {
      // First layer ever: there is no strip / layout form to append into yet.
      if (before === 0) {
        c.header("HX-Refresh", "true");
        return c.body(null, 200);
      }
      const card = await slotCard(id, newSlotId);
      if (!card) return failRedirect(c, `/studio/karya/${id}/slots`);
      // The strip chip is cloned client-side: htmx drops the wrapper element
      // for non-inline OOB swaps, which lost the chip's pill styling and its id.
      c.header("HX-Trigger", JSON.stringify({ "cosign:layers": [layerPayload(card)] }));
      return c.html(
        [
          renderFragment("studio/partials/slot-card", card),
          renderFragment("studio/partials/layout-inputs", {
            slot: card.g.slot,
            parts: [],
            oob: "beforeend:#layout-form",
          }),
        ].join("")
      );
    }

    flashSuccess(c, `Layer “${label}” added. Drop images on the canvas to fill it.`);
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/mode — switch between canvas (raster) and vector
  app.post("/karya/:id/mode", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return failRedirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    const mode = String(body.mode ?? "") === "vector" ? "vector" : "canvas";
    if (mode === "vector" && (await karya.parts(id)).some((part) => !part.svg_markup)) {
      flashError(c, "Switch to vector after uploading SVG layers only — remove the raster layers first.");
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }
    await karya.setRenderMode(id, mode);
    flashSuccess(c, mode === "vector" ? "Vector mode on." : "Canvas mode on.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/layers/svg — upload one file per vector layer
  app.post(
    "/karya/:id/layers/svg",
    requireAuth(db),
    bodyLimit({
      maxSize: MAX_SVG_BYTES * 6,
      onError: (c) => {
        flashError(c, "Those files are too large.");
        return redirect(c, `/studio/karya/${c.req.param("id")!}/slots`);
      },
    }),
    async (c) => {
      const id = c.req.param("id")!;
      const item = await karya.findById(id);
      if (!item || !isOwner(item, c.get("userId") as string)) {
        flashError(c, "Work not found.");
        return failRedirect(c, "/studio/publications");
      }

      const body = await c.req.parseBody({ all: true });
      await applyLayoutFields(body, id);
      const raw = body.media;
      const files = (Array.isArray(raw) ? raw : [raw]).filter(
        (f): f is File => f instanceof File && f.size > 0
      );
      if (files.length === 0) {
        flashError(c, "Choose at least one SVG.");
        return failRedirect(c, `/studio/karya/${id}/slots`);
      }

      const canvas = parseViewBox(await karya.viewBox(id));
      const canvasBox = `0 0 ${canvas.w} ${canvas.h}`;
      const created: { slotId: string; partId: string }[] = [];
      let failed: string | null = null;

      for (const file of files) {
        if ((await karya.slots(id)).length >= MAX_SLOTS) {
          failed = `A work can have at most ${MAX_SLOTS} layers.`;
          break;
        }
        if (!/\.svg$/i.test(file.name) && file.type !== "image/svg+xml") {
          failed = `"${file.name}" is not an SVG. Export vectors as .svg.`;
          break;
        }
        const text = await file.text();
        const clean = sanitizeSvg(text);
        if (!clean.ok) {
          failed = `"${file.name}": ${clean.error}`;
          break;
        }
        // One canvas per work: a part drawn on another artboard cannot line up.
        if (!sameCanvas(clean.viewBox, canvas)) {
          failed = `"${file.name}" uses viewBox ${clean.viewBox}, but this work is ${canvasBox}. Export every layer from the same artboard.`;
          break;
        }

        const { slotKey, label, part: partName, order } = svgLayerName(file.name);
        const existingSlot = await karya.findSlotByKey(id, slotKey);
        // "01-head.svg" pins the stacking order; otherwise it goes on top.
        const slot =
          existingSlot ?? {
            id: await createLayer(id, label, slotKey, {
              zIndex: order === null ? undefined : order * 10,
            }),
            slot_key: slotKey,
          };
        const stored = `${UPLOAD_DIR}/${crypto.randomUUID()}.svg`;
        await putUpload(stored, new TextEncoder().encode(clean.svg), "image/svg+xml");

        const hasDefault = (await karya.partsBySlot(slot.id)).some((p) => p.is_default === 1);
        const partId = await karya.addPart({
          karyaId: id,
          kategori: slot.slot_key,
          mediaPath: stored,
          mediaType: "image/svg+xml",
          slotId: slot.id,
          anchorX: 0.5,
          anchorY: 0.5,
          widthRatio: 1,
          isDefault: !hasDefault,
          svgMarkup: wrapAsComponent(clean.svg, slot.slot_key, partName),
        });
        created.push({ slotId: slot.id, partId });
      }

      if (created.length === 0) {
        flashError(c, failed ?? "Nothing was added.");
        return failRedirect(c, `/studio/karya/${id}/slots`);
      }
      // Uploading vectors makes the work a vector composition.
      await karya.setRenderMode(id, "vector");

      flashSuccess(
        c,
        `${created.length} SVG layer${created.length === 1 ? "" : "s"} added` +
          (failed ? ` — stopped early: ${failed}` : ".")
      );
      return redirect(c, `/studio/karya/${id}/slots`);
    }
  );

  // POST /studio/karya/:id/layers/drop — drag & drop images onto the canvas
  app.post(
    "/karya/:id/layers/drop",
    requireAuth(db),
    bodyLimit({
      maxSize: MAX_MULTI_BODY,
      onError: (c) => {
        flashError(c, "Those files are too large.");
        return redirect(c, `/studio/karya/${c.req.param("id")!}/slots`);
      },
    }),
    async (c) => {
      const id = c.req.param("id")!;
      const item = await karya.findById(id);
      if (!item || !isOwner(item, c.get("userId") as string)) {
        flashError(c, "Work not found.");
        return redirect(c, "/studio/publications");
      }
      const body = await c.req.parseBody({ all: true });
      await applyLayoutFields(body, id);
      await applyOrderField(body, id);

      const raw = body.media;
      const files = (Array.isArray(raw) ? raw : [raw]).filter(
        (f): f is File => f instanceof File && f.size > 0
      );
      if (files.length === 0) {
        flashError(c, "Drop at least one image.");
        return redirect(c, `/studio/karya/${id}/slots`);
      }

      const canvas = parseViewBox(await karya.viewBox(id));
      const before = (await karya.slots(id)).length;
      let added = 0;
      const createdSlotIds: string[] = [];
      for (const file of files) {
        if ((await karya.slots(id)).length >= MAX_SLOTS) {
          flashError(c, `A work can have at most ${MAX_SLOTS} layers.`);
          break;
        }
        const check = saveImage(file);
        if (!check.ok) {
          flashError(c, check.error);
          break;
        }
        const size = await readImageSize(file);
        await putUploadFile(check.path, file);
        if (!(await uploadExists(check.path))) {
          flashError(c, "Failed to save the image on the server.");
          break;
        }
        // One file = one layer named after the file. No numbers, no questions.
        const label = layerLabelFromFile(file.name);
        const slotId = await karya.addSlot({
          karyaId: id,
          slotKey: await uniqueSlotKey(id, slugify(label) || "layer"),
          label,
          zIndex: topZ(await karya.slots(id)),
          swappable: 1,
          anchorX: 0.5,
          anchorY: 0.5,
        });
        await karya.addPart({
          karyaId: id,
          kategori: slugify(label) || "layer",
          mediaPath: check.path,
          mediaType: file.type,
          slotId,
          anchorX: 0.5,
          anchorY: 0.5,
          widthRatio: naturalWidthRatio(size, canvas),
          naturalW: size?.width ?? null,
          naturalH: size?.height ?? null,
          isDefault: true,
        });
        createdSlotIds.push(slotId);
        added++;
      }

      if (isHtmx(c)) {
        // First layers ever: no strip / layout form / cards container yet.
        if (before === 0 || createdSlotIds.length === 0) {
          c.header("HX-Refresh", "true");
          return c.body(null, 200);
        }
        const cards = (
          await Promise.all(createdSlotIds.map((slotId) => slotCard(id, slotId)))
        ).filter((card): card is NonNullable<typeof card> => card !== null);
        c.header("HX-Trigger", JSON.stringify({ "cosign:layers": cards.map(layerPayload) }));
        return c.html(
          [
            // primary target: #layer-cards (append)
            ...cards.map((card) => renderFragment("studio/partials/slot-card", card)),
            // out-of-band: hidden layout fields (chips are cloned client-side)
            ...cards.map((card) =>
              renderFragment("studio/partials/layout-inputs", {
                slot: card.g.slot,
                parts: card.g.parts,
                oob: "beforeend:#layout-form",
              })
            ),
          ].join("")
        );
      }

      flashSuccess(
        c,
        added === 0
          ? "Nothing was added."
          : `${added} layer${added === 1 ? "" : "s"} added. Drag them on the canvas to arrange.`
      );
      return redirect(c, `/studio/karya/${id}/slots`);
    }
  );

  // POST /studio/karya/:id/slots/reorder — rewrite the layer stack (front first)
  app.post("/karya/:id/slots/reorder", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const slots = await karya.slots(id);
    if (slots.length < 2) {
      flashError(c, "Add at least two layers to reorder them.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }

    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    const submitted = String(body.order ?? "")
      .split(/[,\s]+/)
      .map((v) => v.trim())
      .filter(Boolean);
    const owned = new Set(slots.map((s) => s.id));
    const ordered: string[] = [];
    for (const slotId of submitted) {
      if (owned.has(slotId) && !ordered.includes(slotId)) ordered.push(slotId);
    }
    // Anything the browser did not send keeps its place at the back.
    for (const slot of slots) if (!ordered.includes(slot.id)) ordered.push(slot.id);

    if (ordered.length !== slots.length) {
      flashError(c, "Layer order is out of date. Reload and try again.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }

    await karya.reorderSlots(id, ordered);

    if (isHtmx(c)) {
      c.header(
        "HX-Trigger",
        JSON.stringify({
          "cosign:saved": { scope: "order", message: "Layer order saved" },
        })
      );
      return c.body(null, 204);
    }

    flashSuccess(c, `Layer order saved (${ordered.length} layers, front first).`);
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/toggle-lock — one-click visitor swap
  app.post("/karya/:id/slots/:sid/toggle-lock", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return failRedirect(c, "/studio/publications");
    }
    // The builder mirrors its pending drag into every form, so save it first.
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    await applyOrderField(body, id);
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }
    const next = slot.swappable ? 0 : 1;
    await karya.updateSlot(slot.id, {
      label: slot.label,
      zIndex: slot.z_index,
      swappable: next,
      anchorX: slot.anchor_x,
      anchorY: slot.anchor_y,
      sizeRatio: slot.size_ratio,
    });

    if (isHtmx(c)) {
      const card = await slotCard(id, slot.id);
      if (card) return c.html(renderFragment("studio/partials/slot-card", card));
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }

    flashSuccess(
      c,
      next
        ? `“${slot.label}” unlocked — visitors can swap this layer.`
        : `“${slot.label}” locked — visitors only see the default variant.`
    );
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/edit — change label/z/mount point/policy
  app.post("/karya/:id/slots/:sid/edit", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    await applyOrderField(body, id);
    const label = String(body.label ?? "").trim() || slot.label;
    const zRaw = Number(String(body.z_index ?? ""));
    await karya.updateSlot(slot.id, {
      label,
      zIndex: Number.isFinite(zRaw) ? Math.round(zRaw) : slot.z_index,
      swappable: flag(body.swappable, slot.swappable),
      anchorX: fraction(body.anchor_x, slot.anchor_x),
      anchorY: fraction(body.anchor_y, slot.anchor_y),
      sizeRatio:
        optionalRatio(body.size_ratio) === null ? slot.size_ratio : optionalRatio(body.size_ratio),
    });
    flashSuccess(c, "Slot updated.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/parts/:pid/delete — delete one image
  app.post("/karya/:id/slots/:sid/parts/:pid/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return failRedirect(c, "/studio/publications");
    }
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }
    const part = await karya.findPart(c.req.param("pid")!);
    if (!part || part.slot_id !== slot.id) {
      flashError(c, "Variant not found.");
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }

    // The builder mirrors pending drags into every form, so keep them.
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);

    await karya.deletePart(part.id);
    // A missing file is not an error (storage delete ignores it).
    await removeUpload(part.media_path);

    if (isHtmx(c)) {
      const card = await slotCard(id, slot.id);
      if (!card) return failRedirect(c, `/studio/karya/${id}/slots`);
      // The canvas must stop showing the removed image (and its broken box).
      const triggers: Record<string, unknown> = {
        "cosign:part-removed": { slotId: slot.id, partId: part.id },
      };
      if (card.g.defaultId) {
        triggers["cosign:variant"] = layerPayload(card);
      } else {
        // The layer still exists, it just has no image left to draw.
        triggers["cosign:layer-empty"] = { slotId: slot.id };
      }
      c.header("HX-Trigger", JSON.stringify(triggers));
      return c.html(
        [
          renderFragment("studio/partials/slot-card", card),
          `<span id="part-inputs-${part.id}" hx-swap-oob="delete"></span>`,
        ].join("")
      );
    }

    flashSuccess(c, "Image deleted.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/delete — delete slot + its files
  app.post("/karya/:id/slots/:sid/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const removedPartIds: string[] = [];
    for (const part of await karya.partsBySlot(slot.id)) {
      removedPartIds.push(part.id);
      await karya.deletePart(part.id);
      await removeUpload(part.media_path);
    }
    await karya.deleteSlot(slot.id);

    if (isHtmx(c)) {
      // The card is removed client-side (hx-swap="delete"); tell the canvas and
      // drop the strip chip + the hidden fields for this layer.
      c.header(
        "HX-Trigger",
        JSON.stringify({
          "cosign:layer-removed": {
            slotId: slot.id,
            partIds: removedPartIds,
          },
        })
      );
      return c.html(
        [
          `<li id="layer-chip-${slot.id}" hx-swap-oob="delete"></li>`,
          `<span id="slot-inputs-${slot.id}" hx-swap-oob="delete"></span>`,
        ].join("")
      );
    }

    flashSuccess(c, "Slot deleted.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/parts — upload 1..N variants at once
  app.post(
    "/karya/:id/slots/:sid/parts",
    requireAuth(db),
    bodyLimit({
      maxSize: MAX_MULTI_BODY,
      onError: (c) => {
        flashError(c, "Upload too large.");
        return redirect(c, `/studio/karya/${c.req.param("id")!}/slots`);
      },
    }),
    async (c) => {
      const id = c.req.param("id")!;
      const item = await karya.findById(id);
      if (!item || !isOwner(item, c.get("userId") as string)) {
        flashError(c, "Work not found.");
        return redirect(c, "/studio/publications");
      }
      const slot = await karya.findSlot(c.req.param("sid")!);
      if (!slot || slot.karya_id !== id) {
        flashError(c, "Slot not found.");
        return redirect(c, `/studio/karya/${id}/slots`);
      }

      // `all: true` — a <input multiple> sends the same field name many times,
      // and Hono only collects repeated values when explicitly asked to.
      const body = await c.req.parseBody({ all: true });
      await applyLayoutFields(body, id);
      await applyOrderField(body, id);
      const raw = body.media;
      const files = (Array.isArray(raw) ? raw : [raw]).filter(
        (f): f is File => f instanceof File && f.size > 0
      );
      if (files.length === 0) {
        flashError(c, "Choose at least one image to upload.");
        return redirect(c, `/studio/karya/${id}/slots`);
      }
      if (files.length > MAX_MULTI_FILES) {
        flashError(c, `Upload at most ${MAX_MULTI_FILES} files at a time.`);
        return redirect(c, `/studio/karya/${id}/slots`);
      }
      if ((await karya.partsBySlot(slot.id)).length + files.length > MAX_VARIANTS) {
        flashError(c, `This slot is full (max ${MAX_VARIANTS} variants).`);
        return redirect(c, `/studio/karya/${id}/slots`);
      }

      const canvas = parseViewBox(item.view_box);
      const anchorX = fraction(body.anchor_x, 0.5);
      const anchorY = fraction(body.anchor_y, 0.5);
      // No width given? Use the image's natural size on this canvas, so a
      // beginner uploads without typing any percentage.
      const requestedRatio = optionalRatio(body.width_ratio);
      const hasDefault = (await karya.partsBySlot(slot.id)).some((p) => p.is_default === 1);

      const saved: string[] = [];
      const addedIds: string[] = [];
      let added = 0;
      let failed: string | null = null;
      for (const [index, file] of files.entries()) {
        const check = saveImage(file);
        if (!check.ok) {
          failed = check.error;
          break;
        }
        const size = await readImageSize(file);
        await putUploadFile(check.path, file);
        if (!(await uploadExists(check.path))) {
          failed = "Failed to save the image on the server.";
          break;
        }
        saved.push(check.path);
        const partId = await karya.addPart({
          karyaId: id,
          // Legacy cards group by `kategori`; keep it mirroring the slot key.
          kategori: slot.slot_key,
          mediaPath: check.path,
          mediaType: file.type,
          slotId: slot.id,
          anchorX,
          anchorY,
          widthRatio: requestedRatio ?? naturalWidthRatio(size, canvas),
          naturalW: size?.width ?? null,
          naturalH: size?.height ?? null,
          // First variant of a slot becomes its default automatically.
          isDefault: !hasDefault && index === 0,
        });
        addedIds.push(partId);
        added++;
      }

      if (added === 0) {
        for (const path of saved) {
          await removeUpload(path);
        }
        flashError(c, failed ?? "Upload failed.");
        return redirect(c, `/studio/karya/${id}/slots`);
      }
      if (isHtmx(c)) {
        const card = await slotCard(id, slot.id);
        if (!card) return failRedirect(c, `/studio/karya/${id}/slots`);
        const fresh = card.g.parts.filter((p) => addedIds.includes(p.id));
        // If a new image became the default, the canvas must show it too.
        if (card.g.defaultId && addedIds.includes(card.g.defaultId)) {
          c.header(
            "HX-Trigger",
            JSON.stringify({ "cosign:variant": layerPayload(card) })
          );
        }
        return c.html(
          [
            renderFragment("studio/partials/slot-card", card),
            renderFragment("studio/partials/layout-inputs", {
              slot: card.g.slot,
              parts: fresh,
              partsOnly: true,
              oob: "beforeend:#layout-form",
            }),
          ].join("")
        );
      }

      flashSuccess(
        c,
        `${added} variant${added === 1 ? "" : "s"} uploaded to “${slot.label}”` +
          (failed ? ` — stopped early: ${failed}` : ".")
      );
      return redirect(c, `/studio/karya/${id}/slots`);
    }
  );

  // POST /studio/karya/:id/slots/:sid/parts/:pid/default — pick the shown variant
  app.post("/karya/:id/slots/:sid/parts/:pid/default", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return failRedirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    await applyOrderField(body, id);
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const part = await karya.findPart(c.req.param("pid")!);
    if (!part || part.slot_id !== slot.id) {
      flashError(c, "Variant not found.");
      return failRedirect(c, `/studio/karya/${id}/slots`);
    }
    await karya.setDefaultPart(slot.id, part.id);

    if (isHtmx(c)) {
      const card = await slotCard(id, slot.id);
      if (!card) return failRedirect(c, `/studio/karya/${id}/slots`);
      // The canvas sits outside this card, so tell the editor what changed.
      c.header(
        "HX-Trigger",
        JSON.stringify({
          "cosign:variant": {
            slotKey: slot.slot_key,
            partId: part.id,
            src: `/${part.media_path.replace(/^uploads\//, "uploads/")}`,
            ax: part.anchor_x,
            ay: part.anchor_y,
            width: part.width_ratio,
            override: part.size_override === 1 ? 1 : 0,
            slotSize: card.g.slot.size_ratio,
          },
        })
      );
      return c.html(renderFragment("studio/partials/slot-card", card));
    }

    flashSuccess(c, "Default variant updated.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/slots/:sid/parts/:pid/box — re-anchor one variant
  app.post("/karya/:id/slots/:sid/parts/:pid/box", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const slot = await karya.findSlot(c.req.param("sid")!);
    if (!slot || slot.karya_id !== id) {
      flashError(c, "Slot not found.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const part = await karya.findPart(c.req.param("pid")!);
    if (!part || part.slot_id !== slot.id) {
      flashError(c, "Variant not found.");
      return redirect(c, `/studio/karya/${id}/slots`);
    }
    const body = await c.req.parseBody();
    await applyLayoutFields(body, id);
    await karya.updatePartBox(part.id, {
      anchorX: fraction(body.anchor_x, part.anchor_x),
      anchorY: fraction(body.anchor_y, part.anchor_y),
      widthRatio: optionalRatio(body.width_ratio) ?? part.width_ratio,
    });
    flashSuccess(c, "Variant anchor updated.");
    return redirect(c, `/studio/karya/${id}/slots`);
  });

  // POST /studio/karya/:id/parts — upload a part image
  app.post(
    "/karya/:id/parts",
    requireAuth(db),
    // Cap the body before parseBody() buffers it into memory.
    bodyLimit({
      maxSize: MAX_UPLOAD_BODY,
      onError: (c) => {
        flashError(c, "Upload too large. Max 20MB.");
        return redirect(c, `/studio/karya/${c.req.param("id")!}`);
      },
    }),
    async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const body = await c.req.parseBody();
    const kategori = normalizePart(body.kategori);
    const file = body.media;

    if (!kategori) {
      flashError(c, "Invalid part category.");
      return redirect(c, `/studio/karya/${id}`);
    }
    if (!(file instanceof File)) {
      flashError(c, "Choose an image file to upload.");
      return redirect(c, `/studio/karya/${id}`);
    }
    const saved = saveImage(file);
    if (!saved.ok) {
      flashError(c, saved.error);
      return redirect(c, `/studio/karya/${id}`);
    }
    const size = await readImageSize(file);
    await putUploadFile(saved.path, file);
    if (!(await uploadExists(saved.path))) {
      flashError(c, "Failed to save the image on the server.");
      return redirect(c, `/studio/karya/${id}`);
    }
    // Legacy upload: map the category onto a slot, creating it on first use.
    const preset = KATEGORI_PRESETS[kategori]!;
    const existingSlot = await karya.findSlotByKey(id, kategori);
    const slot =
      existingSlot ?? {
        id: await karya.addSlot({
          karyaId: id,
          slotKey: kategori,
          label: preset.label,
          zIndex: preset.z,
          swappable: 1,
          anchorX: preset.slotAnchor[0],
          anchorY: preset.slotAnchor[1],
        }),
      };
    const hasDefault = (await karya.partsBySlot(slot.id)).some((p) => p.is_default === 1);
    await karya.addPart({
      karyaId: id,
      kategori,
      mediaPath: saved.path,
      mediaType: file.type,
      slotId: slot.id,
      anchorX: fraction(body.anchor_x, preset.partAnchor[0]),
      anchorY: fraction(body.anchor_y, preset.partAnchor[1]),
      widthRatio: optionalRatio(body.width_ratio) ?? preset.widthRatio,
      naturalW: size?.width ?? null,
      naturalH: size?.height ?? null,
      isDefault: !hasDefault,
    });
    flashSuccess(c, "Part added.");
    return redirect(c, `/studio/karya/${id}`);
  });

  // POST /studio/karya/:id/parts/:pid/delete — remove one part
  app.post("/karya/:id/parts/:pid/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    const part = await karya.findPart(c.req.param("pid")!);
    if (!part) {
      flashError(c, "Part not found.");
      return redirect(c, `/studio/karya/${id}`);
    }
    await karya.deletePart(part.id);
    await removeUpload(part.media_path);
    flashSuccess(c, "Part deleted.");
    return redirect(c, `/studio/karya/${id}`);
  });

  // POST /studio/karya/:id/delete — remove work + all part files
  app.post("/karya/:id/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item || !isOwner(item, c.get("userId") as string)) {
      flashError(c, "Work not found.");
      return redirect(c, "/studio/publications");
    }
    for (const p of await karya.parts(id)) {
      await removeUpload(p.media_path);
    }
    for (const a of await karya.assets(id)) {
      await removeUpload(a.media_path);
    }
    await new CommentModel(db.driver).deleteByKarya(id);
    await karya.delete(id);
    flashSuccess(c, "Work deleted.");
    return redirect(c, "/studio/publications");
  });

  return app;
}

/**
 * Public controller (mounted at /): karya detail/customizer + like.
 * Internal paths are relative — mount at "/" → /karya*.
 */
export function karyaPublicController(db: Db) {
  const app = new Hono<AppEnv>();

  const karya = new KaryaModel(db.driver);
  const comments = new CommentModel(db.driver);

  /** Vector master document + its slot/variant map for a karya (null if empty). */
  async function masterDocument(karyaId: string, chosen: Record<string, string> = {}) {
    const slots = await karya.slots(karyaId);
    const parts = (await karya.parts(karyaId)).filter((part) => part.svg_markup);
    const order = new Map(slots.map((slot, index) => [slot.id, { slot, index }]));
    const components: SvgComponent[] = [];
    for (const part of parts) {
      const entry = part.slot_id ? order.get(part.slot_id) : undefined;
      if (!entry) continue;
      components.push({
        slot: entry.slot.slot_key,
        // The markup already carries the variant name it was wrapped with;
        // reading it back keeps the tray, the URL and the thumbnails in sync.
        part: markupPartName(part.svg_markup!) ?? vectorPartName(part),
        markup: part.svg_markup!,
      });
    }
    // Document order = drawing order (z-index), then upload order inside a slot.
    components.sort((a, b) => {
      const left = slots.findIndex((slot) => slot.slot_key === a.slot);
      const right = slots.findIndex((slot) => slot.slot_key === b.slot);
      return left - right;
    });
    if (components.length === 0) return null;
    const master = buildMasterSvg(await karya.viewBox(karyaId), components);
    return {
      master,
      svg: selectVariants(master, chosen),
      slots: componentSlots(master),
      parts: componentParts(master),
    };
  }

  // GET /karya/:id — public detail + customizer
  app.get("/karya/:id", async (c) => {
    const item = await karya.findById(c.req.param("id")!);
    if (!item) {
      flashError(c, "Work not found.");
      return redirect(c, "/");
    }
    // Moderation: a taken-down work is invisible unless you own it (you get a
    // banner) or you are an admin reviewing it.
    const viewer = await getUserId(c, db);
    const viewerIsOwner = viewer === item.user_id;
    const viewerIsAdmin = viewer ? await new UserModel(db.driver).isAdmin(viewer) : false;
    if ((item as { status?: string }).status === "taken_down" && !viewerIsOwner && !viewerIsAdmin) {
      flashError(c, "This work is not available.");
      return redirect(c, "/");
    }
    const user = c.get("user" as never) as { id: string } | null;
    const like_count = await karya.likeCount(item.id);
    const liked = user ? await karya.hasLiked(item.id, user.id) : false;

    if (item.tipe === "3d") {
      return view(c, "homepage/karya-3d", {
        karya: { ...item, like_count, liked },
        assets: await karya.assets(item.id),
      });
    }

    const parts = await karya.parts(item.id);
    const slots = await karya.slots(item.id);
    const canvas = parseViewBox(item.view_box);

    // Vector mode: one document draws everything, chosen variants included.
    if ((await karya.renderMode(item.id)) === "vector") {
      const chosen: Record<string, string> = {};
      for (const [slot, value] of Object.entries(c.req.queries() ?? {})) {
        if (value?.[0]) chosen[slot] = value[0];
      }
      const doc = await masterDocument(item.id, chosen);
      if (doc) {
        // One framed thumbnail per variant, so the tray shows the object instead
        // of a label (same idea as Blush's swatch boxes).
        const previews: Record<string, Record<string, string>> = {};
        for (const slot of doc.slots) {
          previews[slot] = {};
          for (const part of doc.parts[slot] ?? []) {
            const row = parts.find(
              (candidate) =>
                candidate.svg_markup &&
                markupPartName(candidate.svg_markup) === part &&
                slots.find((s) => s.id === candidate.slot_id)?.slot_key === slot
            );
            if (row?.svg_markup) {
              previews[slot]![part] = variantThumbnail(row.svg_markup);
            }
          }
        }
        return view(c, "homepage/karya-vector", {
          karya: { ...item, like_count, liked },
          vector: true,
          svg: doc.svg,
          slots: doc.slots,
          variants: doc.parts,
          previews,
          chosen,
          comments: await comments.byKarya(item.id),
        });
      }
    }
    const data = {
      ...item,
      parts: latestParts(parts),
      like_count,
      liked,
    };
    // Every variant keeps its own box, so swapping in the customizer must move
    // the layer too (not just change the image).
    const tray = slotGroups(parts, slots).map((group) => ({
      ...group,
      parts: group.parts.map((part) => ({
        ...part,
        box: partLayout(part, group.slot, canvas),
      })),
    }));

    return view(c, "homepage/karya", {
      karya: data,
      byCategory: partsByCategory(parts),
      kategoriList: PART_KATEGORI,
      canvas,
      layers: layersFor(parts, slots, canvas),
      groups: slotGroups(parts, slots),
      tray,
      comments: await comments.byKarya(item.id),
    });
  });

  // POST /karya/:id/comments — add a comment
  app.post("/karya/:id/comments", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    if (!(await karya.findById(id))) {
      flashError(c, "Work not found.");
      return redirect(c, "/");
    }
    const body = await c.req.parseBody();
    const text = String(body.body ?? "").trim();
    if (!text) {
      flashError(c, "Comment cannot be empty.");
      return redirect(c, `/karya/${id}`);
    }
    if (text.length > 1000) {
      flashError(c, "Comment is too long (max 1000 characters).");
      return redirect(c, `/karya/${id}`);
    }
    await comments.create(id, c.get("userId") as string, text);
    flashSuccess(c, "Comment posted.");
    return redirect(c, `/karya/${id}`);
  });

  // POST /karya/:id/comments/:cid/delete — author or karya owner
  app.post("/karya/:id/comments/:cid/delete", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    const item = await karya.findById(id);
    if (!item) {
      flashError(c, "Work not found.");
      return redirect(c, "/");
    }
    const comment = await comments.findById(c.req.param("cid")!);
    if (!comment || comment.karya_id !== id) {
      flashError(c, "Comment not found.");
      return redirect(c, `/karya/${id}`);
    }
    const userId = c.get("userId") as string;
    if (comment.user_id !== userId && item.user_id !== userId) {
      flashError(c, "You cannot delete this comment.");
      return redirect(c, `/karya/${id}`);
    }
    await comments.delete(comment.id);
    flashSuccess(c, "Comment deleted.");
    return redirect(c, `/karya/${id}`);
  });

  // POST /karya/:id/like — toggle like
  app.post("/karya/:id/like", requireAuth(db), async (c) => {
    const id = c.req.param("id")!;
    if (!(await karya.findById(id))) {
      flashError(c, "Work not found.");
      return redirect(c, "/");
    }
    await karya.toggleLike(id, c.get("userId") as string);
    return redirect(c, `/karya/${id}`);
  });

  return app;
}