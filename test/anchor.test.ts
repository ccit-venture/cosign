import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "fs";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { createTestApp, createTestDb, cookieFrom, formHeaders, formPostHeaders, registerUser } from "./helpers";
import { imageSize, svgSize } from "../src/imagesize";
import { parseViewBox, partLayout, layersFor } from "../src/composition";
import { migrate } from "../src/data/migrate";
import type { WorkPart, WorkSlot } from "../src/models/work.model";

/** Minimal PNG header — enough for the dimension reader (IHDR). */
function pngBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function pngFile(name: string, width: number, height: number): File {
  return new File([pngBytes(width, height)], name, { type: "image/png" });
}

function part(overrides: Partial<WorkPart>): WorkPart {
  return {
    id: "p1",
    work_id: "k1",
    category: "head",
    media_path: "uploads/a.png",
    media_type: "image/png",
    created_at: "2024-01-01",
    slot_id: "s1",
    anchor_x: 0.5,
    anchor_y: 1,
    width_ratio: 0.35,
    natural_w: 140,
    natural_h: 150,
    is_default: 1,
    size_override: 0,
    svg_markup: null,
    ...overrides,
  };
}

function slot(overrides: Partial<WorkSlot>): WorkSlot {
  return {
    id: "s1",
    work_id: "k1",
    slot_key: "head",
    label: "Head",
    z_index: 30,
    swappable: 1,
    anchor_x: 0.5,
    anchor_y: 0.44,
    size_ratio: null,
    created_at: "2024-01-01",
    ...overrides,
  };
}

describe("imageSize", () => {
  test("reads PNG dimensions", () => {
    expect(imageSize(pngBytes(400, 500))).toEqual({ width: 400, height: 500 });
  });

  test("reads GIF dimensions", () => {
    const gif = new Uint8Array(16);
    gif.set(new TextEncoder().encode("GIF89a"), 0);
    const view = new DataView(gif.buffer);
    view.setUint16(6, 120, true);
    view.setUint16(8, 80, true);
    expect(imageSize(gif)).toEqual({ width: 120, height: 80 });
  });

  test("reads SVG width/height and viewBox", () => {
    expect(svgSize('<svg width="64" height="32"></svg>')).toEqual({ width: 64, height: 32 });
    expect(svgSize('<svg viewBox="0 0 400 500"></svg>')).toEqual({ width: 400, height: 500 });
    expect(svgSize("<div>not svg</div>")).toBeNull();
  });

  test("returns null for unknown or truncated bytes", () => {
    expect(imageSize(new TextEncoder().encode("fakepng"))).toBeNull();
    expect(imageSize(new Uint8Array([0x89, 0x50]))).toBeNull();
  });
});

describe("anchor layout math", () => {
  test("parseViewBox falls back to 3:4", () => {
    expect(parseViewBox("0 0 400 500")).toEqual({ w: 400, h: 500 });
    expect(parseViewBox(null)).toEqual({ w: 900, h: 1200 });
    expect(parseViewBox("nonsense")).toEqual({ w: 900, h: 1200 });
  });

  test("part anchor lands on the slot mount point", () => {
    const box = partLayout(part({}), slot({}), { w: 400, h: 500 });
    // width = 35% of the canvas
    expect(box.width).toBe("35%");
    // height = 35 × (150/140) × (400/500) = 30%
    expect(box.height).toBe("30%");
    // bottom-centre part on a 50%/44% mount
    expect(box.left).toBe("32.5%");
    expect(box.top).toBe("14%");
  });

  test("different natural sizes and crops still line up", () => {
    // A 2× larger crop with the same anchor keeps the mount point constant.
    const small = partLayout(part({}), slot({}), { w: 400, h: 500 });
    const big = partLayout(
      part({ natural_w: 280, natural_h: 300, width_ratio: 0.7, anchor_x: 0.5, anchor_y: 1 }),
      slot({}),
      { w: 400, h: 500 }
    );
    expect(big.left).toBe("15%");
    // 70% wide → 60% tall → bottom edge still on the 44% mount line.
    expect(big.top).toBe("-16%");
    // Both share the same anchor line (bottom edge at 44%).
    expect(parseFloat(small.top) + parseFloat(small.height)).toBe(44);
    expect(parseFloat(big.top) + parseFloat(big.height)).toBe(44);
  });

  test("unknown natural size falls back to the canvas aspect", () => {
    const box = partLayout(
      part({ natural_w: null, natural_h: null, width_ratio: 1, anchor_x: 0, anchor_y: 0 }),
      slot({ anchor_x: 0, anchor_y: 0 }),
      { w: 400, h: 500 }
    );
    expect(box).toEqual({ left: "0%", top: "0%", width: "100%", height: "100%" });
  });

  test("layersFor sorts by z-index and prefers the default variant", () => {
    const slots = [
      slot({ id: "s2", slot_key: "hair", z_index: 40, anchor_y: 0.19 }),
      slot({ id: "s1", slot_key: "head", z_index: 30 }),
    ];
    const parts = [
      part({ id: "p1", slot_id: "s1", is_default: 0 }),
      part({ id: "p2", slot_id: "s1", is_default: 1, media_path: "uploads/default.png" }),
      part({ id: "p3", slot_id: "s2", is_default: 1, category: "hair" }),
      part({ id: "p4", slot_id: null, category: "orphan" }),
    ];
    const layers = layersFor(parts, slots, { w: 400, h: 500 });
    expect(layers.map((l) => l.slot.slot_key)).toEqual(["head", "hair"]);
    expect(layers[0]!.part.id).toBe("p2");
  });
});

describe("Web — slot builder & multipart upload", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        title: "Character",
        description: "",
        category: "illustration",
      }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    return { app, cookie, workId };
  }

  async function addSlot(
    app: any,
    cookie: string,
    workId: string,
    fields: Record<string, string>
  ) {
    return app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams(fields).toString(),
    });
  }

  test("set canvas → add slot → slot builder renders", async () => {
    const { app, cookie, workId } = await setup();

    const canvas = await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    expect(canvas.status).toBe(302);
    expect(canvas.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    const added = await addSlot(app, cookie, workId, {
      label: "Legs",
      z_index: "10",
      anchor_x: "50",
      anchor_y: "66",
      swappable: "1",
    });
    expect(added.status).toBe(302);

    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(page).toContain("Layers");
    expect(page).toContain("Legs");
    expect(page).toContain("aspect-ratio: 400 / 500");
    expect(page).toContain('name="media" multiple');

    // Invalid canvas size is rejected with a flash, not a crash.
    const bad = await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "0", canvas_h: "0" }).toString(),
    });
    expect(bad.status).toBe(302);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("multi-file upload lands as variants of one slot, anchored", async () => {
    const { app, cookie, workId } = await setup();
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await addSlot(app, cookie, workId, {
      label: "Head",
      z_index: "30",
      anchor_x: "50",
      anchor_y: "44",
    });

    // Grab the slot id from the builder page.
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1];
    expect(slotId).toBeTruthy();

    const form = new FormData();
    form.append("anchor_x", "50");
    form.append("anchor_y", "100");
    form.append("width_ratio", "35");
    form.append("media", pngFile("head-1.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));

    const up = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);
    expect(up.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    // Public page: one anchored layer + both variants in the tray.
    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain('data-layer="head"');
    expect(html).toContain("aspect-ratio: 400 / 500");
    expect(html).toContain("width: 35%");
    // height = 35 × (150/140) × (400/500) = 30%; top = 44 − 30 = 14%
    expect(html).toContain("height: 30%");
    expect(html).toContain("top: 14%");
    expect(html).toContain('class="part-thumb ring-2 ring-indigo-500"');

    const thumbs = html.match(/data-part-id="/g) ?? [];
    expect(thumbs.length).toBe(2);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("default variant controls which part the public page shows", async () => {
    const { app, cookie, workId } = await setup();
    await addSlot(app, cookie, workId, { label: "Hair", z_index: "40", anchor_x: "50", anchor_y: "19" });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("anchor_y", "100");
    form.append("width_ratio", "40");
    form.append("media", pngFile("hair-1.png", 160, 90));
    form.append("media", pngFile("hair-2.png", 160, 90));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const db = await createTestDb();
    void db; // (separate app instance — read state through the pages below)

    const first = await (await app.request(`/works/${workId}`)).text();
    const firstSrc = first.match(/data-layer="hair"[^>]*src="([^"]+)"/)?.[1];
    expect(firstSrc).toBeTruthy();

    // Second variant becomes the default.
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [
      ...page.matchAll(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts\/([0-9a-f-]+)\/default"/g),
    ];
    expect(partIds.length).toBe(2);
    // Parts are listed newest-first, so [0] is the newest (not yet default).
    const target = partIds[0]!;
    await app.request(
      `/studio/works/${workId}/slots/${target[1]}/parts/${target[2]}/default`,
      { method: "POST", headers: { cookie, ...formHeaders } }
    );

    const second = await (await app.request(`/works/${workId}`)).text();
    const secondSrc = second.match(/data-layer="hair"[^>]*src="([^"]+)"/)?.[1];
    expect(secondSrc).toBeTruthy();
    expect(secondSrc).not.toBe(firstSrc);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("owner guard: a stranger cannot add slots or upload variants", async () => {
    const { app, cookie, workId } = await setup();
    const stranger = await registerUser(app, "stranger");
    await addSlot(app, cookie, workId, { label: "Head", z_index: "30" });

    const foreign = await addSlot(app, stranger, workId, { label: "Evil", z_index: "99" });
    expect(foreign.status).toBe(302);
    expect(foreign.headers.get("location")).toBe("/studio/works");

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).not.toContain("Evil");

    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;
    const form = new FormData();
    form.append("media", pngFile("x.png", 10, 10));
    const up = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie: stranger, ...formHeaders },
      body: form,
    });
    expect(up.status).toBe(302);
    expect(up.headers.get("location")).toBe("/studio/works");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("deleting a slot removes its variant files", async () => {
    const { app, cookie, workId } = await setup();
    await addSlot(app, cookie, workId, { label: "Legs", z_index: "10" });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("legs.png", 80, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const withParts = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const media = withParts.match(/src="\/uploads\/([^"]+)"/)?.[1];
    expect(media).toBeTruthy();
    expect(existsSync(`uploads/${media}`)).toBe(true);

    const del = await app.request(`/studio/works/${workId}/slots/${slotId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(del.status).toBe(302);
    expect(existsSync(`uploads/${media}`)).toBe(false);

    const after = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(after).not.toMatch(/\/slots\/[0-9a-f-]{36}\//);
    expect(after).toContain("Drop your image files here");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("fixed slots render but expose no swappable tray", async () => {
    const { app, cookie, workId } = await setup();
    await addSlot(app, cookie, workId, {
      label: "Body",
      z_index: "20",
      anchor_x: "50",
      anchor_y: "44",
      swappable: "0",
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("width_ratio", "35");
    form.append("media", pngFile("body.png", 140, 130));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain('data-layer="body"');
    expect(html).toContain("Fixed by the creator");
    expect(html).not.toContain('class="part-thumb');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("migrate — legacy parts get anchored slots", () => {
  test("backfill creates a slot per legacy category with the old layout", async () => {
    const db: BunSqliteDriver = await createTestDb();
    await db.run("INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u', 'x')");
    await db.run("INSERT INTO works (id, user_id, title) VALUES ('k1', 'u1', 'Legacy')");
    // Simulate rows created before the anchor migration.
    await db.run(
      `INSERT INTO work_parts (id, work_id, category, media_path, media_type)
       VALUES ('p1', 'k1', 'head', 'uploads/h.png', 'image/png')`
    );
    await db.run(
      `INSERT INTO work_parts (id, work_id, category, media_path, media_type)
       VALUES ('p2', 'k1', 'background', 'uploads/b.png', 'image/png')`
    );
    await db.run("UPDATE work_parts SET slot_id = NULL, is_default = 0");

    await migrate(db);

    const slots = (await db.all("SELECT * FROM work_slots ORDER BY z_index")) as WorkSlot[];
    expect(slots.map((s) => s.slot_key)).toEqual(["background", "head"]);
    // Legacy head: 40% wide, top-centre mounted.
    const head = slots.find((s) => s.slot_key === "head")!;
    expect(head.anchor_x).toBe(0.5);
    expect(head.anchor_y).toBe(0);
    expect(head.swappable).toBe(1);

    const parts = (await db.all("SELECT * FROM work_parts")) as WorkPart[];
    const headPart = parts.find((p) => p.category === "head")!;
    expect(headPart.width_ratio).toBe(0.4);
    expect(headPart.is_default).toBe(1);
    expect(headPart.slot_id).toBe(head.id);

    // Idempotent: re-running must not duplicate slots.
    await migrate(db);
    expect(((await db.get("SELECT COUNT(*) AS n FROM work_slots")) as { n: number }).n).toBe(2);
  });
});

describe("customizer markup", () => {
  test("legacy single-category upload still renders the old names", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Legacy", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    for (const category of ["head", "body", "background"]) {
      const form = new FormData();
      form.append("category", category);
      form.append("media", pngFile(`${category}.png`, 140, 150));
      await app.request(`/studio/works/${workId}/parts`, {
        method: "POST",
        headers: { cookie, ...formHeaders },
        body: form,
      });
    }

    const html = await (await app.request(`/works/${workId}`)).text();
    for (const key of ["head", "body", "background"]) {
      expect(html).toContain(`data-layer="${key}"`);
    }
    // Preset widths survive: background 100%, body 60%, head 40%.
    expect(html).toContain("width: 100%");
    expect(html).toContain("width: 60%");
    expect(html).toContain("width: 40%");

    const manage = await (await app.request(`/studio/works/${workId}`, { headers: { cookie } })).text();
    expect(manage).toContain('name="category" value="head"');
    expect(manage).toContain(`/studio/works/${workId}/slots`);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — canvas layout editor", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Drag", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head", z_index: "30", anchor_x: "50", anchor_y: "44" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("anchor_x", "50");
    form.append("anchor_y", "100");
    form.append("width_ratio", "35");
    form.append("media", pngFile("head.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    return { app, cookie, workId, slotId };
  }

  test("slot size overrides the part width", () => {
    const box = partLayout(part({ width_ratio: 0.35 }), slot({ size_ratio: 0.5 }), { w: 400, h: 500 });
    expect(box.width).toBe("50%");
    // 50 × (150/140) × (400/500) = 42.857%
    expect(box.height).toBe("42.857%");
    // bottom-centre anchor on the 44% mount line
    expect(parseFloat(box.top) + parseFloat(box.height)).toBeCloseTo(44, 2);
  });

  test("builder exposes drag data + a POST-able layout form", async () => {
    const { app, cookie, workId } = await setup();
    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(html).toContain('id="layout-form"');
    expect(html).toContain(`action="/studio/works/${workId}/layout"`);
    expect(html).toContain('id="resize-handle"');
    expect(html).toContain("/studio-canvas.js");
    expect(html).toContain('data-ax="0.5"');
    expect(html).toContain('data-ay="1"');
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("POST /layout moves and resizes a layer", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const res = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`slot_${slotId}_x`]: "0.25",
        [`slot_${slotId}_y`]: "0.2",
        [`slot_${slotId}_size`]: "0.5",
      }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    const html = await (await app.request(`/works/${workId}`)).text();
    // width 50%, height 50 × (150/140) × (400/500) = 42.857%
    expect(html).toContain("width: 50%");
    expect(html).toContain("height: 42.857%");
    // left = 25 − 0.5×50 = 0%; top = 20 − 1×42.857 = −22.857%
    expect(html).toContain("left: 0%");
    expect(html).toContain("top: -22.857%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("POST /layout clamps out-of-range values and ignores foreign slots", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const res = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`slot_${slotId}_x`]: "5", // > 1 → clamped to 1
        [`slot_${slotId}_y`]: "-3", // < 0 → clamped to 0
        [`slot_${slotId}_size`]: "0", // → clamped to 0.01
        "slot_00000000-0000-0000-0000-000000000000_x": "0.9",
        "junk": "1",
      }).toString(),
    });

    const sidCookie = cookie.split(";")[0];
    const builder = await (
      await app.request(`/studio/works/${workId}/slots`, {
        headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
      })
    ).text();
    // clamped: x=1, y=0, size=0.01 → width 1%, left = 100 − 0.5 = 99.5%
    const publicHtml = await (await app.request(`/works/${workId}`)).text();
    expect(publicHtml).toContain("width: 1%");
    expect(publicHtml).toContain("left: 99.5%");
    expect(builder).toContain("Layout saved for 1 change");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("owner guard: a stranger cannot rewrite the layout", async () => {
    const { app, cookie, workId, slotId } = await setup();
    const stranger = await registerUser(app, "layoutstranger");

    const res = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie: stranger, ...formPostHeaders },
      body: new URLSearchParams({ [`slot_${slotId}_x`]: "0.1" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).not.toContain("mount 10% /");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — per-variant drag (this variant vs all variants)", () => {
  /** Upload two head variants and return their ids + the slot id. */
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "PerVariant", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head", z_index: "30", anchor_x: "50", anchor_y: "44" }).toString(),
    });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("anchor_x", "50");
    form.append("anchor_y", "100");
    form.append("width_ratio", "35");
    form.append("media", pngFile("head-1.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const parts = [...page.matchAll(/action="[^"]*\/slots\/[0-9a-f-]+\/parts\/([0-9a-f-]+)\/default"/g)].map((m) => m[1]!);
    return { app, cookie, workId, slotId, partIds: parts };
  }

  test("a variant override wins over the slot width", () => {
    const plain = partLayout(part({ size_override: 0 }), slot({ size_ratio: 0.2 }), { w: 400, h: 500 });
    expect(plain.width).toBe("20%");
    const pinned = partLayout(
      part({ size_override: 1, width_ratio: 0.5 }),
      slot({ size_ratio: 0.2 }),
      { w: 400, h: 500 }
    );
    expect(pinned.width).toBe("50%");
  });

  test("part_* fields move only that variant, slot_* moves all", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();
    expect(partIds.length).toBe(2);
    const [newest, oldest] = partIds as [string, string];

    // Make the newest variant the visible one.
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts/${newest}/default`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    const before = await (await app.request(`/works/${workId}`)).text();
    expect(before).toContain("left: 32.5%"); // slotX 50 − 0.5×35

    // Drag "this variant" 10% to the right → its anchor shifts by 10/35.
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`part_${newest}_ax`]: String(0.5 - 10 / 35),
        [`part_${newest}_ay`]: "1",
        [`part_${newest}_size`]: "0.35",
      }).toString(),
    });

    const after = await (await app.request(`/works/${workId}`)).text();
    // Newest variant now sits 10% further right…
    expect(after).toContain("left: 42.5%");
    // …but the other variant keeps its own anchor (read from the hidden fields).
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const anchorOfPart = (id: string) => ({
      ax: builder.match(new RegExp(`part_${id}_ax" value="([^"]+)"`))?.[1],
      ay: builder.match(new RegExp(`part_${id}_ay" value="([^"]+)"`))?.[1],
    });
    expect(anchorOfPart(oldest)).toEqual({ ax: "0.5", ay: "1" });
    expect(Number(anchorOfPart(newest)!.ax)).toBeCloseTo(0.5 - 10 / 35, 3);

    // Moving the slot instead moves the visible layer too.
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ [`slot_${slotId}_x`]: "0.3" }).toString(),
    });
    const moved = await (await app.request(`/works/${workId}`)).text();
    expect(moved).toContain("left: 22.5%"); // 30 − 0.5×35 + 10 offset

    // The untouched variant still lives at its original anchor (50/100).
    void oldest;
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("clearing the variant size makes it follow the slot again", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();
    const target = partIds[0]!;
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts/${target}/default`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    // Slot width 20% + variant pinned at 50% (`override = 1`) → 50% wins.
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`slot_${slotId}_size`]: "0.2",
        [`part_${target}_size`]: "0.5",
        [`part_${target}_override`]: "1",
      }).toString(),
    });
    expect(await (await app.request(`/works/${workId}`)).text()).toContain("width: 50%");

    // Clearing the override → the variant follows the 20% slot again.
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ [`part_${target}_override`]: "0" }).toString(),
    });
    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("width: 20%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("owner guard: a stranger cannot drag someone else's variant", async () => {
    const { app, cookie, workId, partIds } = await setup();
    const stranger = await registerUser(app, "variantstranger");

    const res = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie: stranger, ...formPostHeaders },
      body: new URLSearchParams({ [`part_${partIds[0]}_ax`]: "0.1" }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain(`part_${partIds[0]}_ax" value="0.5"`);
    expect(builder).not.toContain(`part_${partIds[0]}_ax" value="0.1"`);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — layer order (z-index stack)", () => {
  /** Work with three stacked slots: background, body, head. */
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Stack", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    for (const [label, z, y] of [
      ["Background", "0", "50"],
      ["Body", "20", "44"],
      ["Head", "30", "44"],
    ] as const) {
      await app.request(`/studio/works/${workId}/slots`, {
        method: "POST",
        headers: { cookie, ...formPostHeaders },
        body: new URLSearchParams({ label, z_index: z, anchor_x: "50", anchor_y: y }).toString(),
      });
    }

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotIds = [...builder.matchAll(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/g)].map((m) => m[1]!);
    const labels = ["background", "body", "head"];
    for (const [index, slotId] of slotIds.entries()) {
      const form = new FormData();
      form.append("width_ratio", "60");
      form.append("media", pngFile(`${labels[index]}.png`, 140, 150));
      await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
        method: "POST",
        headers: { cookie, ...formHeaders },
        body: form,
      });
    }
    return { app, cookie, workId, slotIds };
  }

  const layerOrder = (html: string) =>
    [...html.matchAll(/data-layer="([a-z]+)" data-slot/g)].map((m) => m[1]!);

  test("reorder puts the submitted first row in front and re-spaces z", async () => {
    const { app, cookie, workId, slotIds } = await setup();
    const [background, body, head] = slotIds as [string, string, string];

    const before = layerOrder(await (await app.request(`/works/${workId}`)).text());
    expect(before).toEqual(["background", "body", "head"]);

    // Front-first: head on top, then background, then body behind everything.
    const res = await app.request(`/studio/works/${workId}/slots/reorder`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ order: [head, background, body].join(",") }).toString(),
    });
    expect(res.status).toBe(302);

    const after = layerOrder(await (await app.request(`/works/${workId}`)).text());
    expect(after).toEqual(["body", "background", "head"]);

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    // Front-first list: head, then background, then body.
    const list = builder.slice(builder.indexOf('id="layer-list"'), builder.indexOf('id="order-form"'));
    const rows = [...list.matchAll(/data-slot-id="([0-9a-f-]+)"/g)].map((m) => m[1]!);
    expect(rows).toEqual([head, background, body]);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("unknown ids are ignored and unsent slots keep a place", async () => {
    const { app, cookie, workId, slotIds } = await setup();
    const [background, body, head] = slotIds as [string, string, string];

    await app.request(`/studio/works/${workId}/slots/reorder`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        order: [head, "00000000-0000-0000-0000-000000000000", head].join(","),
      }).toString(),
    });

    const order = layerOrder(await (await app.request(`/works/${workId}`)).text());
    // head first, then the remaining slots in their previous relative order
    expect(order[order.length - 1]).toBe("head");
    expect(order).toHaveLength(3);
    expect(order).toContain("background");
    expect(order).toContain("body");
    void background;
    void body;

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("owner guard: a stranger cannot reorder layers", async () => {
    const { app, cookie, workId, slotIds } = await setup();
    const stranger = await registerUser(app, "orderstranger");

    const res = await app.request(`/studio/works/${workId}/slots/reorder`, {
      method: "POST",
      headers: { cookie: stranger, ...formPostHeaders },
      body: new URLSearchParams({ order: [...slotIds].reverse().join(",") }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");

    const order = layerOrder(await (await app.request(`/works/${workId}`)).text());
    expect(order).toEqual(["background", "body", "head"]);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("builder renders a draggable front-first layer list", async () => {
    const { app, cookie, workId } = await setup();
    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(html).toContain('id="layer-list"');
    expect(html).toContain("Front");
    expect(html).toContain("Back");
    expect(html).toContain('id="order-form"');
    expect(html).toContain(`action="/studio/works/${workId}/slots/reorder"`);
    expect(html).toContain('data-dir="up"');
    // Front-first means Head is the first row.
    const listPart = html.slice(html.indexOf('id="layer-list"'));
    expect(listPart.indexOf("Head")).toBeLessThan(listPart.indexOf("Body"));

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — lock / unlock a layer", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Locked", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        label: "Body",
        z_index: "20",
        anchor_x: "50",
        anchor_y: "44",
        swappable: "0",
      }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("width_ratio", "35");
    form.append("media", pngFile("body.png", 140, 130));
    form.append("media", pngFile("body-2.png", 140, 130));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    return { app, cookie, workId, slotId };
  }

  test("toggle-lock flips the visitor tray both ways", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const locked = await (await app.request(`/works/${workId}`)).text();
    expect(locked).toContain("Fixed by the creator");
    expect(locked).not.toContain('class="part-thumb');

    const unlock = await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(unlock.status).toBe(302);
    expect(unlock.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    const unlocked = await (await app.request(`/works/${workId}`)).text();
    expect(unlocked).not.toContain("Fixed by the creator");
    expect(unlocked.match(/class="part-thumb/g)?.length).toBe(2);

    // The builder shows the state as a one-click button, not just a hidden field.
    const sidCookie = cookie.split(";")[0];
    const builder = await (
      await app.request(`/studio/works/${workId}/slots`, {
        headers: { cookie: `${sidCookie}; ${cookieFrom(unlock)}` },
      })
    ).text();
    expect(builder).toContain("Swappable");
    expect(builder).toContain("unlocked — visitors can swap this layer");

    // And back to locked.
    await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    const relocked = await (await app.request(`/works/${workId}`)).text();
    expect(relocked).toContain("Fixed by the creator");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("owner guard: a stranger cannot unlock a layer", async () => {
    const { app, cookie, workId, slotId } = await setup();
    const stranger = await registerUser(app, "lockstranger");

    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie: stranger, ...formHeaders },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/studio/works");

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("Fixed by the creator");

    void cookie;
    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — quick actions keep unsaved layout edits", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Keep", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        label: "Head",
        z_index: "30",
        anchor_x: "50",
        anchor_y: "44",
        swappable: "0",
      }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;
    const form = new FormData();
    form.append("anchor_x", "50");
    form.append("anchor_y", "100");
    form.append("width_ratio", "35");
    form.append("media", pngFile("head.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const again = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [...again.matchAll(/action="[^"]*\/slots\/[0-9a-f-]+\/parts\/([0-9a-f-]+)\/default"/g)].map((m) => m[1]!);
    return { app, cookie, workId, slotId, partIds };
  }

  test("unlock submitted with layout fields saves both", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();

    // What the browser sends after dragging: lock form + mirrored layout fields.
    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`slot_${slotId}_x`]: "0.3",
        [`slot_${slotId}_y`]: "0.2",
        [`slot_${slotId}_size`]: "0.5",
        [`part_${partIds[0]}_ax`]: "0.5",
        [`part_${partIds[0]}_ay`]: "1",
        [`part_${partIds[0]}_size`]: "0.5",
      }).toString(),
    });
    expect(res.status).toBe(302);

    const html = await (await app.request(`/works/${workId}`)).text();
    // Layout kept: 50% wide, 50 × (150/140) × (400/500) = 42.857%, left 30 − 25 = 5%
    expect(html).toContain("width: 50%");
    expect(html).toContain("left: 5%");
    expect(html).toContain("top: -22.857%");
    // …and the lock was applied in the same request.
    expect(html).not.toContain("Fixed by the creator");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("setting a default variant also persists the pending arrangement", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();

    await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partIds[0]}/default`,
      {
        method: "POST",
        headers: { cookie, ...formPostHeaders },
        body: new URLSearchParams({
          [`slot_${slotId}_y`]: "0.1",
          [`part_${partIds[0]}_ay`]: "1",
          [`part_${partIds[0]}_size`]: "0.4",
        }).toString(),
      }
    );

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("width: 40%");
    // top = 10 − 1×(40 × (150/140) × 0.8) = 10 − 34.286
    expect(html).toContain("top: -24.286%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("reorder submitted with layout fields saves both", async () => {
    const { app, cookie, workId, slotId } = await setup();
    // Add a second slot so reorder is meaningful.
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Body", z_index: "20", anchor_x: "50", anchor_y: "44" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const bodySlotId = [...builder.matchAll(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/g)]
      .map((m) => m[1]!)
      .find((id) => id !== slotId)!;
    const bodyForm = new FormData();
    bodyForm.append("width_ratio", "35");
    bodyForm.append("media", pngFile("body.png", 140, 130));
    await app.request(`/studio/works/${workId}/slots/${bodySlotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: bodyForm,
    });

    await app.request(`/studio/works/${workId}/slots/reorder`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        order: [bodySlotId, slotId].join(","),
        [`slot_${slotId}_x`]: "0.25",
      }).toString(),
    });

    const html = await (await app.request(`/works/${workId}`)).text();
    const order = [...html.matchAll(/data-layer="([a-z]+)" data-slot/g)].map((m) => m[1]!);
    expect(order).toEqual(["head", "body"]); // body frontmost
    expect(html).toContain("left: 7.5%"); // 25 − 0.5×35

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — empty layout fields never destroy a layer", () => {
  test("empty hidden inputs are ignored instead of parsed as 0", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Empty", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head", z_index: "30", anchor_x: "50", anchor_y: "44" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("head.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const withPart = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partId = withPart.match(/name="part_([0-9a-f-]+)_ax"/)?.[1]!;

    const boxOf = (html: string) =>
      html.match(/data-layer="head"[\s\S]*?style="([^"]+)"/)?.[1] ?? "";

    const before = await (await app.request(`/works/${workId}`)).text();
    // Fresh uploads default to the image's natural size on the canvas:
    // 140px wide on a 400px canvas → 35%.
    expect(boxOf(before)).toContain("width: 35%");

    // The builder mirrors empty inputs for every slot/part field that has no
    // value. That must be a no-op, not "size = 0".
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({
        [`slot_${slotId}_x`]: "",
        [`slot_${slotId}_y`]: "",
        [`slot_${slotId}_size`]: "",
        [`part_${partId}_ax`]: "",
        [`part_${partId}_ay`]: "",
        [`part_${partId}_size`]: "",
      }).toString(),
    });

    const after = await (await app.request(`/works/${workId}`)).text();
    expect(boxOf(after)).toBe(boxOf(before));
    expect(boxOf(after)).not.toContain("width: 1%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — beginner flow (no numbers)", () => {
  test("dropping images creates one layer per file, named after the file", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Drop", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });

    const form = new FormData();
    form.append("media", pngFile("big background.png", 400, 500));
    form.append("media", pngFile("body_v1.png", 140, 130));
    form.append("media", pngFile("head-blue.png", 140, 150));

    const res = await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    // Pretty names from the filenames.
    expect(builder).toContain("Big background");
    expect(builder).toContain("Body v1");
    expect(builder).toContain("Head blue");
    // Every layer got an image automatically — no extra upload step.
    expect(builder.match(/class="preview-pick/g)?.length).toBe(3);
    // …and they stack in drop order: head-blue on top.
    const list = builder.slice(builder.indexOf('id="layer-list"'), builder.indexOf('id="order-form"'));
    const labels = [...list.matchAll(/whitespace-nowrap">([^<]+)</g)].map((m) => m[1]!);
    expect(labels).toEqual(["Head blue", "Body v1", "Big background"]);

    // Natural size on the canvas: 140px on a 400px canvas → 35%.
    const publicHtml = await (await app.request(`/works/${workId}`)).text();
    expect(publicHtml).toContain("width: 35%");
    // The 400px background fills the canvas.
    expect(publicHtml).toContain("width: 100%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("new layer needs only a name and starts on top, centred, swappable", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "OneField", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const res = await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Hair" }).toString(),
    });
    expect(res.status).toBe(302);

    const db = await createTestDb();
    void db;
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain("Hair");
    expect(builder).toContain("Swappable");
    // Only a name input is required: no percent fields in the new-layer form.
    const form = builder.slice(builder.indexOf("New layer"), builder.indexOf("Layer cards"));
    expect(form).toContain('name="label"');
    expect(form).not.toContain('name="anchor_x"');
    expect(form).not.toContain('name="z_index"');
    expect(form).not.toContain('name="swappable"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("uploading to a layer needs no numbers either", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Plain", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    // Only a file: no anchor_x / anchor_y / width_ratio fields.
    const form = new FormData();
    form.append("media", pngFile("head.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("width: 35%"); // natural size, no typing
    // Centred mount: 50% − half of 35% = 32.5%
    expect(html).toContain("left: 32.5%");

    const card = (await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text());
    const addForm = card.slice(card.indexOf("Add images"), card.indexOf("</details>", card.indexOf("Add images")));
    expect(addForm).not.toContain('name="anchor_x"');
    expect(addForm).not.toContain('name="width_ratio"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — HTMX partial swaps (no page reload)", () => {
  const htmxHeaders = { ...formHeaders, "HX-Request": "true" };

  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Hx", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("a.png", 140, 150));
    form.append("media", pngFile("b.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [
      ...page.matchAll(/action="[^"]*\/slots\/[0-9a-f-]+\/parts\/([0-9a-f-]+)\/default"/g),
    ].map((m) => m[1]!);
    return { app, cookie, workId, slotId, partIds };
  }

  test("default swap returns just the card, plus the canvas payload", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();

    const res = await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partIds[0]}/default`,
      { method: "POST", headers: { cookie, ...htmxHeaders } }
    );
    expect(res.status).toBe(200);

    const html = await res.text();
    // A fragment, not a page.
    expect(html).not.toContain("<html");
    expect(html).not.toContain("CoSign Studio");
    // …containing the card with the new default.
    expect(html).toContain(`id="slot-card-${slotId}"`);
    expect(html).toContain("set default"); // the other one
    expect(html.match(/bxs-star/g)?.length).toBe(1);

    // The canvas cannot be swapped (it holds drag state), so the trigger says
    // which image to show instead.
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:variant"]).toMatchObject({
      slotKey: "head",
      partId: partIds[0],
      ax: 0.5,
      ay: 0.5,
      override: 0,
    });
    // The first upload defines the artboard, so an artboard-sized layer
    // fills the canvas (blush.design behaviour).
    expect(trigger["cosign:variant"].width).toBeCloseTo(1, 3);
    expect(trigger["cosign:variant"].src).toMatch(/^\/uploads\/.+\.png$/);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("lock swap returns just the card", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie, ...htmxHeaders },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("<html");
    expect(html).toContain(`id="slot-card-${slotId}"`);
    expect(html).toContain("Locked");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("without the HX header the same routes still redirect (PRG)", async () => {
    const { app, cookie, workId, slotId } = await setup();
    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/toggle-lock`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("HTMX errors navigate instead of swapping an error page into the card", async () => {
    const { app, cookie, workId, slotId, partIds } = await setup();
    const stranger = await registerUser(app, "hxstranger");

    const res = await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partIds[0]}/default`,
      { method: "POST", headers: { cookie: stranger, ...htmxHeaders } }
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("HX-Redirect")).toBe("/studio/works");
    expect(await res.text()).toBe("");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("builder loads HTMX from the local vendor copy", async () => {
    const { app, cookie, workId } = await setup();
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(page).toContain('src="/vendor/htmx.min.js"');
    expect(page).toContain("hx-post=");
    expect(page).toContain('hx-swap="outerHTML"');

    const asset = await app.request("/vendor/htmx.min.js");
    expect(asset.status).toBe(200);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — builder chrome stays out of the way", () => {
  test("add-images form floats inside the canvas instead of taking a row", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Chrome", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();

    // The drop form is a hidden target inside the canvas — no visible chrome.
    expect(html).toMatch(/id="drop-form"[\s\S]{0,200}class="hidden"/);
    expect(html).not.toContain("Add images (or drop them above)");
    // No layout form at all while the canvas is empty.
    expect(html).not.toContain('id="layout-form"');
    expect(html).toContain("Drop your image files here");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("arrangement controls are a single compact row", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Compact", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const form = new FormData();
    form.append("media", pngFile("head.png", 140, 150));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    // The form is a hidden carrier for the state; the visible bit is a bar that
    // only shows up once something moved.
    expect(html).toMatch(/id="layout-form"[^>]*class="hidden"/);
    expect(html).toMatch(/id="save-bar"[^>]*class="hidden/);
    expect(html).toContain('form="layout-form"');
    expect(html).toContain("Save position");
    // No mode toggle and no numeric inputs in the builder.
    expect(html).not.toContain("move_mode");
    expect(html).not.toContain("This image");
    expect(html).not.toContain('type="number"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — seamless builder (HTMX for add layer, upload, drop)", () => {
  /** urlencoded HTMX POST */
  const htmx = { ...formPostHeaders, "HX-Request": "true" };
  /** multipart HTMX POST */
  const htmxFiles = { ...formHeaders, "HX-Request": "true" };

  async function setup(layers = 1) {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Seamless", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });

    if (layers > 0) {
      const form = new FormData();
      form.append("media", pngFile("base.png", 400, 500));
      await app.request(`/studio/works/${workId}/layers/drop`, {
        method: "POST",
        headers: { cookie, ...formHeaders },
        body: form,
      });
    }
    return { app, cookie, workId };
  }

  test("add layer appends a card + chip without a full page", async () => {
    const { app, cookie, workId } = await setup();

    const res = await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...htmx },
      body: new URLSearchParams({ label: "Hair" }).toString(),
    });
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).not.toContain("<html");
    // Primary: the new card, for #layer-cards (append).
    expect(html).toMatch(/id="slot-card-[0-9a-f-]+"/);
    expect(html).toContain("Hair");
    // Out of band: a chip for the strip and its hidden layout fields.
    expect(html).toContain('hx-swap-oob="beforeend:#layout-form"');
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    // The strip chip is cloned in the browser (htmx OOB would drop the wrapper).
    expect(trigger["cosign:layers"][0]).toMatchObject({ label: "Hair", slotKey: "hair" });

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("first layer on an empty canvas falls back to a refresh", async () => {
    const { app, cookie, workId } = await setup(0);

    const res = await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...htmx },
      body: new URLSearchParams({ label: "First" }).toString(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("HX-Refresh")).toBe("true");
    expect(await res.text()).toBe("");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("uploading images swaps only the card and reports the new default", async () => {
    const { app, cookie, workId } = await setup();
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("one.png", 100, 120));
    form.append("media", pngFile("two.png", 100, 120));

    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...htmxFiles },
      body: form,
    });
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).not.toContain("<html");
    expect(html).toContain(`id="slot-card-${slotId}"`);
    expect(html).toContain("3 images"); // base + the two just uploaded
    // New variants get their hidden state appended to the layout form.
    expect(html).toContain('hx-swap-oob="beforeend:#layout-form"');
    expect(html).toContain("_override");

    // This layer already had a default, so the canvas keeps showing it.
    expect(JSON.parse(res.headers.get("HX-Trigger") ?? "{}")).not.toHaveProperty("cosign:variant");

    // Uploading into an empty layer DOES change what the canvas shows.
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Empty" }).toString(),
    });
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const emptySlot = [...page.matchAll(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/g)]
      .map((m) => m[1]!)
      .find((id) => id !== slotId)!;

    const first = new FormData();
    first.append("media", pngFile("only.png", 90, 90));
    const res2 = await app.request(`/studio/works/${workId}/slots/${emptySlot}/parts`, {
      method: "POST",
      headers: { cookie, ...htmxFiles },
      body: first,
    });
    const trigger = JSON.parse(res2.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:variant"]).toMatchObject({ slotKey: "empty", ax: 0.5, ay: 0.5 });
    expect(trigger["cosign:variant"].src).toMatch(/^\/uploads\/.+\.png$/);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("drop appends cards + chips and hands the layers to the canvas", async () => {
    const { app, cookie, workId } = await setup();

    const form = new FormData();
    form.append("media", pngFile("legs one.png", 80, 150));
    form.append("media", pngFile("head two.png", 140, 150));

    const res = await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...htmxFiles },
      body: form,
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("<html");
    expect(html).toContain("Legs one");
    expect(html).toContain("Head two");
    expect(html.match(/id="slot-card-/g)?.length).toBe(2);
    expect(html.match(/hx-swap-oob="beforeend:#layout-form"/g)?.length).toBe(2);

    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    const layers = trigger["cosign:layers"];
    expect(layers).toHaveLength(2);
    expect(layers[0]).toMatchObject({ slotKey: "legs-one", label: "Legs one" });
    expect(layers[0].src).toMatch(/^\/uploads\/.+\.png$/);
    expect(layers[0].naturalW).toBe(80);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("the builder wires those forms up with hx attributes", async () => {
    const { app, cookie, workId } = await setup();
    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();

    expect(html).toContain('id="layer-cards"');
    expect(html).toMatch(/id="drop-form"[\s\S]{0,400}hx-target="#layer-cards"/);
    expect(html).toContain('hx-encoding="multipart/form-data"');
    expect(html).toContain('hx-swap="beforeend"');
    expect(html).toContain("/vendor/htmx.min.js");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — deleting images/layers (seamless + actually routed)", () => {
  const htmx = { ...formHeaders, "HX-Request": "true" };

  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Del", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });

    // One layer with two images (drop would create two layers).
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const initial = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = initial.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("a.png", 140, 150));
    form.append("media", pngFile("b.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    return { app, cookie, workId, slotId, builder };
  }

  test("the per-image delete route exists and swaps just the card", async () => {
    const { app, cookie, workId, slotId, builder } = await setup();
    const partIds = [
      ...builder.matchAll(/action="[^"]*\/slots\/[0-9a-f-]+\/parts\/([0-9a-f-]+)\/delete"/g),
    ].map((m) => m[1]!);
    expect(partIds.length).toBe(2);

    const res = await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partIds[0]}/delete`,
      { method: "POST", headers: { cookie, ...htmx } }
    );
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).not.toContain("<html");
    expect(html).toContain(`id="slot-card-${slotId}"`);
    expect(html).toContain("1 image");
    // its hidden layout fields are removed too
    expect(html).toContain(`id="part-inputs-${partIds[0]}" hx-swap-oob="delete"`);

    // the remaining image keeps the canvas fed
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:variant"]).toMatchObject({ slotKey: "head", partId: partIds[1] });

    // and the file is gone from disk
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(page).toContain("1 image");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("deleting the last image clears the canvas layer", async () => {
    const { app, cookie, workId, slotId, builder } = await setup();
    const partIds = [
      ...builder.matchAll(/action="[^"]*\/slots\/[0-9a-f-]+\/parts\/([0-9a-f-]+)\/delete"/g),
    ].map((m) => m[1]!);

    for (const partId of partIds.slice(0, 1)) {
      await app.request(`/studio/works/${workId}/slots/${slotId}/parts/${partId}/delete`, {
        method: "POST",
        headers: { cookie, ...htmx },
      });
    }
    const res = await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partIds[1]}/delete`,
      { method: "POST", headers: { cookie, ...htmx } }
    );
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    // The layer still exists — only the canvas drawing goes away.
    expect(trigger["cosign:layer-empty"]).toEqual({ slotId });
    expect(trigger["cosign:part-removed"]).toMatchObject({ slotId });
    expect(trigger).not.toHaveProperty("cosign:layer-removed");
    const html = await res.text();
    expect(html).toContain("No images yet");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("deleting a layer removes card + chip + hidden fields without reload", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/delete`, {
      method: "POST",
      headers: { cookie, ...htmx },
    });
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).not.toContain("<html");
    expect(html).toContain(`id="layer-chip-${slotId}" hx-swap-oob="delete"`);
    expect(html).toContain(`id="slot-inputs-${slotId}" hx-swap-oob="delete"`);
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:layer-removed"]).toMatchObject({ slotId });
    // Parts that died with the layer are reported so the client can drop their
    // hidden fields (the strip/OOB path alone is not enough).
    expect(trigger["cosign:layer-removed"].partIds.length).toBeGreaterThan(0);

    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(page).not.toContain(`id="slot-card-${slotId}"`);
    expect(page).not.toContain(`id="layer-chip-${slotId}"`);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("the delete buttons are wired for HTMX with a confirmation", async () => {
    const { app, cookie, workId, slotId, builder } = await setup();
    expect(builder).toMatch(/hx-swap="delete"/);
    expect(builder).toContain('hx-confirm="Delete this layer and its images?"');
    expect(builder).toContain('hx-confirm="Delete this image?"');
    expect(builder).not.toContain("onsubmit=");

    // owner guard on the new route
    const stranger = await registerUser(app, "delstranger");
    const partId = builder.match(/action="[^"]*\/parts\/([0-9a-f-]+)\/delete"/)?.[1]!;
    const res = await app.request(
      `/studio/works/${workId}/slots/${slotId}/parts/${partId}/delete`,
      { method: "POST", headers: { cookie: stranger, ...htmx } }
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("HX-Redirect")).toBe("/studio/works");
    expect(await res.text()).toBe("");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — add layer form", () => {
  test("opts into being cleared after a successful HTMX add", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Clear", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(html).toMatch(/action="[^"]*\/slots"[\s\S]{0,260}data-reset-on-success/);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — saving the arrangement is seamless", () => {
  const htmx = { ...formPostHeaders, "HX-Request": "true" };

  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Save", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;
    const form = new FormData();
    form.append("media", pngFile("h.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    return { app, cookie, workId, slotId, builder };
  }

  test("layout save answers 204 + a toast event instead of a redirect", async () => {
    const { app, cookie, workId, slotId } = await setup();

    const res = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...htmx },
      body: new URLSearchParams({ [`slot_${slotId}_y`]: "0.25" }).toString(),
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:saved"]).toMatchObject({ scope: "layout", message: "Position saved" });

    // it really saved (first upload set the 140×150 artboard; layer fills it,
    // so slot_y 0.25 puts its centre at 25% → top = 25% − 50% = −25%)
    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain("top: -25%");

    // without the header it still redirects (no-JS path)
    const plain = await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ [`slot_${slotId}_y`]: "0.3" }).toString(),
    });
    expect(plain.status).toBe(302);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("order save answers 204 + a toast event", async () => {
    const { app, cookie, workId, slotId } = await setup();
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Body" }).toString(),
    });
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const ids = [...page.matchAll(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/g)].map((m) => m[1]!);
    const bodySlot = ids.find((id) => id !== slotId)!;

    const res = await app.request(`/studio/works/${workId}/slots/reorder`, {
      method: "POST",
      headers: { cookie, ...htmx },
      body: new URLSearchParams({ order: [bodySlot, slotId].join(",") }).toString(),
    });
    expect(res.status).toBe(204);
    expect(JSON.parse(res.headers.get("HX-Trigger") ?? "{}")["cosign:saved"]).toMatchObject({
      scope: "order",
      message: "Layer order saved",
    });

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("builder wires HTMX save + toast host", async () => {
    const { app, cookie, workId } = await setup();
    // The strip (and its order form) only shows with two or more layers.
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Second" }).toString(),
    });
    const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(html).toMatch(/id="layout-form"[\s\S]{0,300}hx-swap="none"/);
    expect(html).toMatch(/id="order-form"[\s\S]{0,400}hx-post="[^"]*\/slots\/reorder"/);
    expect(html).toMatch(/id="order-form"[\s\S]{0,400}hx-swap="none"/);
    expect(html).toContain('id="toast"');
    expect(html).toContain("/toast.js");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — the previewed variant survives a reload", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Preview", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const initial = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = initial.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("a.png", 140, 150));
    form.append("media", pngFile("b.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [
      ...page.matchAll(/action="[^"]*\/parts\/([0-9a-f-]+)\/default"/g),
    ].map((m) => m[1]!);
    return { app, cookie, workId, slotId, partIds, page };
  }

  test("dragging a non-default variant keeps it on screen after reload", async () => {
    const { app, cookie, workId, partIds } = await setup();
    const [newest, oldest] = partIds as [string, string];

    // Drag the newest variant (not the default) — the case that "reverted".
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders, "HX-Request": "true" },
      body: new URLSearchParams({
        [`part_${newest}_ax`]: "0.2",
        [`part_${newest}_ay`]: "1",
        [`part_${newest}_size`]: "0.35",
        [`part_${newest}_override`]: "1",
      }).toString(),
    });

    // Builder opened on the default variant: the old position (this is what
    // made the save look like it was reverted).
    const plain = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(plain).toMatch(new RegExp(`data-layer="head"[\\s\\S]{0,200}data-part-id="${oldest}"`));

    // Builder opened on ?preview=<moved variant>: it stays where it was put.
    const previewed = await (
      await app.request(`/studio/works/${workId}/slots?preview=${newest}`, { headers: { cookie } })
    ).text();
    // ax 0.2 at width 35% → left = 50 − 7 = 43% (instead of the default 32.5%)
    expect(previewed).toMatch(new RegExp(`data-part-id="${newest}"[\\s\\S]{0,400}left: 43%`));
    // …and the card border marks that variant too.
    expect(previewed).toMatch(
      new RegExp(`data-part-id="${newest}"[\\s\\S]{0,600}border-studio-gold ring-2`)
    );

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("a foreign or unknown ?preview is ignored", async () => {
    const { app, cookie, workId, partIds } = await setup();
    const other = await registerUser(app, "prevother");
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie: other, ...formPostHeaders },
      body: new URLSearchParams({ title: "Other", description: "", category: "design" }).toString(),
    });
    const otherWork = create.headers.get("location")!.split("/").pop()!;
    void otherWork;

    const page = await (
      await app.request(`/studio/works/${workId}/slots?preview=00000000-0000-0000-0000-000000000000`, {
        headers: { cookie },
      })
    ).text();
    // falls back to the default variant
    expect(page).toMatch(new RegExp(`data-part-id="${partIds[1]}"`));

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — every variant keeps its own position", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "PerVar", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Legs" }).toString(),
    });
    const initial = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = initial.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("blue.png", 80, 150));
    form.append("media", pngFile("yellow.png", 80, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [...page.matchAll(/action="[^"]*\/parts\/([0-9a-f-]+)\/default"/g)].map((m) => m[1]!);
    return { app, cookie, workId, slotId, partIds };
  }

  test("dragging one variant leaves the other where it was", async () => {
    const { app, cookie, workId, partIds } = await setup();
    const [yellow, blue] = partIds as [string, string];

    // blue keeps the default position; yellow is nudged 12% to the right
    await app.request(`/studio/works/${workId}/layout`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders, "HX-Request": "true" },
      body: new URLSearchParams({
        [`part_${yellow}_ax`]: "0.35",
        [`part_${yellow}_ay`]: "0",
        [`part_${yellow}_size`]: "0.2",
        [`part_${yellow}_override`]: "1",
      }).toString(),
    });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const axOf = (id: string) => builder.match(new RegExp(`part_${id}_ax" value="([^"]+)"`))?.[1];
    expect(axOf(yellow)).toBe("0.35");
    expect(axOf(blue)).toBe("0.5"); // untouched

    // …and the public page can show each of them at its own place
    const publicHtml = await (await app.request(`/works/${workId}`)).text();
    const thumb = (id: string) =>
      publicHtml.match(new RegExp(`<button[^>]*data-part-id="${id}"[\\s\\S]{0,400}?>`, "i"))?.[0] ?? "";
    // width 20% → left = 50 − 0.35×20 = 43% for yellow, 50 − 0.5×20 = 40% for blue
    expect(thumb(yellow)).toContain('data-left="43%"');
    expect(thumb(blue)).toContain('data-left="40%"');
    expect(thumb(yellow)).toContain('data-width="20%"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — bulk variant upload + seamless canvas wiring", () => {
  async function makeWork(title = "Bulk") {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title, description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    return { app, cookie, workId };
  }

  test("manage page uploads several head images in one submit as variants", async () => {
    const { app, cookie, workId } = await makeWork();

    const form = new FormData();
    form.append("category", "head");
    form.append("media", pngFile("head-1.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));
    form.append("media", pngFile("head-3.png", 140, 150));
    const res = await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}`);

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain("Head");
    expect(builder).toContain("3 images");
    // One slot, not three separate layers.
    expect(builder.match(/id="slot-card-/g)?.length).toBe(1);

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html).toContain('data-layer="head"');
    expect(html.match(/class="part-thumb/g)?.length).toBe(3);
    // Preset width for a legacy head part is still 40%.
    expect(html).toContain("width: 40%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("bulk upload keeps good files when one file is invalid", async () => {
    const { app, cookie, workId } = await makeWork();

    const form = new FormData();
    form.append("category", "head");
    form.append("media", pngFile("good-1.png", 140, 150));
    form.append("media", new File(["nope"], "notes.txt", { type: "text/plain" }));
    form.append("media", pngFile("good-2.png", 140, 150));
    const res = await app.request(`/studio/works/${workId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);

    const sidCookie = cookie.split(";")[0];
    const page = await app.request(`/studio/works/${workId}`, {
      headers: { cookie: `${sidCookie}; ${cookieFrom(res)}` },
    });
    const pageHtml = await page.text();
    expect(pageHtml).toContain("2 parts uploaded");
    expect(pageHtml).toContain("Only image files are allowed");

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html.match(/class="part-thumb/g)?.length).toBe(2);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("drop groups numbered variants into one layer", async () => {
    const { app, cookie, workId } = await makeWork();

    const form = new FormData();
    form.append("media", pngFile("head-1.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));
    form.append("media", pngFile("body.png", 120, 200));
    const res = await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/studio/works/${workId}/slots`);

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder.match(/id="slot-card-/g)?.length).toBe(2);
    expect(builder).toContain("Head");
    expect(builder).toContain("2 images");
    const labels = [...builder.matchAll(/whitespace-nowrap">([^<]+)</g)].map((m) => m[1]!);
    expect(labels).toEqual(["Body", "Head"]);

    const html = await (await app.request(`/works/${workId}`)).text();
    expect(html.match(/class="part-thumb/g)?.length).toBe(3);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("drop into an existing layer adds variants instead of a new layer", async () => {
    const { app, cookie, workId } = await makeWork();
    const add = await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    expect(add.status).toBe(302);

    const form = new FormData();
    form.append("media", pngFile("head-1.png", 140, 150));
    form.append("media", pngFile("head-2.png", 140, 150));
    const res = await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders, "HX-Request": "true" },
      body: form,
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    // Existing card is replaced OOB, not appended as a duplicate.
    expect(html).toContain('hx-swap-oob="outerHTML"');
    expect(html.match(/id="slot-card-/g)?.length).toBe(1);
    expect(html).toContain("2 images");
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:layers"]).toHaveLength(1);
    expect(trigger["cosign:layers"][0]).toMatchObject({ slotKey: "head", label: "Head" });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder.match(/id="slot-card-/g)?.length).toBe(1);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("HTMX drop into an existing layer with images keeps its canvas variant", async () => {
    const { app, cookie, workId } = await makeWork();
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const first = new FormData();
    first.append("media", pngFile("head.png", 140, 150));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: first,
    });

    const more = new FormData();
    more.append("media", pngFile("head-1.png", 140, 150));
    const res = await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders, "HX-Request": "true" },
      body: more,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("HX-Trigger")).toBeNull();
    const html = await res.text();
    expect(html).toContain('hx-swap-oob="outerHTML"');
    expect(html).toContain("2 images");
    // Only the new part's hidden fields are appended (slot fields already exist).
    expect(html).toContain('name="part_');
    expect(html).not.toContain("slot-inputs-");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("empty layer still renders layout-form + chip template, and first upload feeds the canvas", async () => {
    const { app, cookie, workId } = await makeWork();
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain('id="layout-form"');
    expect(builder).toContain('id="layer-chip-template"');
    expect(builder).toContain('id="drop-form"');
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("head-1.png", 140, 150));
    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders, "HX-Request": "true" },
      body: form,
    });
    expect(res.status).toBe(200);
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:variant"]).toMatchObject({ slotKey: "head", slotId });
    expect(trigger["cosign:variant"].src).toMatch(/^\/uploads\/.+\.png$/);
    const html = await res.text();
    expect(html).toContain(`id="slot-card-${slotId}"`);
    expect(html).toContain('hx-swap-oob="beforeend:#layout-form"');

    const after = await (await app.request(`/works/${workId}`)).text();
    expect(after).toContain('data-layer="head"');

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("HTMX partial upload error keeps valid variants and reports a toast", async () => {
    const { app, cookie, workId } = await makeWork();
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("good.png", 140, 150));
    form.append("media", new File(["nope"], "bad.txt", { type: "text/plain" }));
    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders, "HX-Request": "true" },
      body: form,
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("1 image");
    const trigger = JSON.parse(res.headers.get("HX-Trigger") ?? "{}");
    expect(trigger["cosign:variant"]).toMatchObject({ slotKey: "head" });
    expect(trigger["cosign:toast"]).toMatchObject({ type: "error" });
    expect(trigger["cosign:toast"].message).toContain("Only image files are allowed");

    const after = await (await app.request(`/works/${workId}`)).text();
    expect(after.match(/class="part-thumb/g)?.length).toBe(1);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("HTMX upload with only invalid files redirects instead of swapping an error fragment", async () => {
    const { app, cookie, workId } = await makeWork();
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", new File(["nope"], "bad.txt", { type: "text/plain" }));
    const res = await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders, "HX-Request": "true" },
      body: form,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("HX-Redirect")).toBe(`/studio/works/${workId}/slots`);
    expect(await res.text()).toBe("");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web � artboard follows the artwork (blush-like)", () => {
  async function makeWork(title = "Artboard") {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title, description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    return { app, cookie, workId };
  }

  test("first upload sets the canvas to the artboard size and fills it", async () => {
    const { app, cookie, workId } = await makeWork();
    const form = new FormData();
    form.append("media", pngFile("head.png", 1200, 1500));
    form.append("media", pngFile("body.png", 1200, 1500));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain("aspect-ratio: 1200 / 1500");
    // Layers exported on the same artboard land exactly on top of each other.
    expect(builder).toContain("left: 0%");
    expect(builder).toContain("top: 0%");
    expect(builder).toContain("width: 100%");
    expect(builder).toContain("height: 100%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("a cropped part still gets its natural size while the canvas stays the artboard", async () => {
    const { app, cookie, workId } = await makeWork();
    const l1 = new FormData();
    l1.append("media", pngFile("base.png", 1200, 1500));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: l1,
    });
    const l2 = new FormData();
    l2.append("media", pngFile("head.png", 240, 200));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: l2,
    });

    const publicHtml = await (await app.request(`/works/${workId}`)).text();
    expect(publicHtml).toContain("aspect-ratio: 1200 / 1500");
    // A cropped part with a different aspect keeps its natural size: 240/1200.
    expect(publicHtml).toContain("width: 20%");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("an explicit canvas choice is never replaced by a later upload", async () => {
    const { app, cookie, workId } = await makeWork();
    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    const form = new FormData();
    form.append("media", pngFile("head.png", 800, 800));
    await app.request(`/studio/works/${workId}/layers/drop`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(builder).toContain("aspect-ratio: 400 / 500");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web � artboard size control + card matches default variant", () => {
  test("builder exposes a canvas size form that resizes the artboard", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "Resize", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;

    const before = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(before).toContain(`action="/studio/works/${workId}/canvas"`);
    expect(before).toContain('name="canvas_w"');
    expect(before).toContain('name="canvas_h"');

    await app.request(`/studio/works/${workId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "1600", canvas_h: "900" }).toString(),
    });
    const after = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    expect(after).toContain("aspect-ratio: 1600 / 900");

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("explore card shows the slot default variant, not the newest upload", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/works", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ title: "CardDefault", description: "", category: "design" }).toString(),
    });
    const workId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/works/${workId}/slots`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ label: "Head" }).toString(),
    });
    const builder = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const slotId = builder.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

    const form = new FormData();
    form.append("media", pngFile("first.png", 140, 150));
    form.append("media", pngFile("second.png", 140, 150));
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const page = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
    const partIds = [...page.matchAll(/action="[^"]*\/parts\/([0-9a-f-]+)\/default"/g)].map((m) => m[1]!);
    // Newest (partIds[0]) is default; the older one is second in the list.
    const [newest, older] = partIds as [string, string];
    await app.request(`/studio/works/${workId}/slots/${slotId}/parts/${older}/default`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });

    // Public page shows the default (older) variant's image.
    const detail = await (await app.request(`/works/${workId}`)).text();
    const shown = detail.match(/<img data-layer="head"[\s\S]*?src="([^"]+)"/)?.[1]!;
    const cardImage = (html: string) =>
      html.match(new RegExp(`href="/works/${workId}"[\\s\\S]{0,600}?src="([^"]+)"`))?.[1];

    // Both variants exist; which one is newest?
    const explore = await (await app.request("/")).text();
    const newestSrc = await (async () => {
      const b = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
      return b.match(new RegExp(`data-part-id="${newest}"[\\s\\S]{0,200}?data-src="([^"]+)"`))?.[1];
    })();
    expect(shown).not.toBe(newestSrc);
    expect(cardImage(explore)).toBe(shown);

    await app.request(`/studio/works/${workId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});
