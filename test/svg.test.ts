import { describe, expect, test } from "bun:test";
import { createTestApp, formHeaders, formPostHeaders, registerUser } from "./helpers";
import {
  buildMasterSvg,
  svgBounds,
  variantThumbnail,
  componentParts,
  componentSlots,
  parseViewBoxSize,
  sameViewBox,
  sanitizeSvg,
  selectVariants,
  wrapAsComponent,
} from "../src/svg";

const GOOD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">
  <path d="M10 10 L100 100" fill="#1f2a44"/>
  <circle cx="200" cy="150" r="70" fill="#ffd9b3"/>
</svg>`;

describe("sanitizeSvg — hostile payloads are rejected", () => {
  const evil: [string, string][] = [
    ["script", `<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>`],
    ["onload", `<svg viewBox="0 0 10 10" onload="alert(1)"></svg>`],
    ["foreignObject", `<svg viewBox="0 0 10 10"><foreignObject><iframe src="//evil"></iframe></foreignObject></svg>`],
    ["iframe", `<svg viewBox="0 0 10 10"><iframe src="//evil"></iframe></svg>`],
    ["js href", `<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><text>x</text></a></svg>`],
    ["embedded raster", `<svg viewBox="0 0 10 10"><image href="https://evil/x.png"/></svg>`],
    ["style import", `<svg viewBox="0 0 10 10"><style>@import url(//evil/x.css)</style></svg>`],
    ["doctype entity", `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 10 10"/>`],
    ["external use", `<svg viewBox="0 0 10 10"><use href="https://evil/s.svg#a"/></svg>`],
  ];

  for (const [name, payload] of evil) {
    test(`rejects ${name}`, () => {
      const result = sanitizeSvg(payload);
      expect(result.ok).toBe(false);
    });
  }

  test("rejects a file without viewBox", () => {
    const result = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("viewBox");
  });

  test("rejects non-SVG text", () => {
    expect(sanitizeSvg("just a text file").ok).toBe(false);
  });

  test("rejects oversized markup", () => {
    const huge = `<svg viewBox="0 0 10 10">${"<rect x='1' y='1' width='1' height='1'/>".repeat(60000)}</svg>`;
    expect(sanitizeSvg(huge).ok).toBe(false);
  });
});

describe("sanitizeSvg — real exports survive", () => {
  test("keeps drawing elements and presentation attributes", () => {
    const result = sanitizeSvg(GOOD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.viewBox).toBe("0 0 400 500");
    expect(result.svg).toContain("<path");
    expect(result.svg).toContain('fill="#1f2a44"');
    expect(result.svg).toContain("<circle");
    expect(result.svg).not.toContain("<script");
  });

  test("drops unknown elements but keeps the drawing", () => {
    const result = sanitizeSvg(
      `<svg viewBox="0 0 10 10" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.0">
        <metadata>hi</metadata><sodipodi:namedview pagecolor="#fff"/>
        <path d="M0 0 L10 10" stroke="#000"/>
      </svg>`
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.svg).toContain("<path");
    expect(result.svg).not.toContain("inkscape");
    expect(result.svg).not.toContain("<metadata");
  });

  test("keeps groups and gradient defs", () => {
    const result = sanitizeSvg(`<svg viewBox="0 0 100 100">
      <defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
      <g transform="translate(5 5)"><rect width="10" height="10" fill="url(#g)"/></g>
    </svg>`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.svg).toContain("linearGradient");
    expect(result.svg).toContain('transform="translate(5 5)"');
  });
});

describe("viewBox helpers", () => {
  test("parseViewBoxSize", () => {
    expect(parseViewBoxSize("0 0 400 500")).toEqual({ w: 400, h: 500 });
    expect(parseViewBoxSize("bad")).toBeNull();
    expect(parseViewBoxSize("0 0 0 10")).toBeNull();
  });

  test("sameViewBox tolerates sub-pixel drift", () => {
    expect(sameViewBox("0 0 400 500", "0 0 400 500")).toBe(true);
    expect(sameViewBox("0 0 400 500", "0 0 400.2 499.8")).toBe(true);
    expect(sameViewBox("0 0 400 500", "0 0 800 500")).toBe(false);
  });
});

describe("Blush-style composition", () => {
  test("one file per layer is wrapped into a component group", () => {
    const layer = sanitizeSvg(`<svg viewBox="0 0 400 500"><circle cx="200" cy="150" r="70" fill="#ffd9b3"/></svg>`);
    expect(layer.ok).toBe(true);
    if (!layer.ok) return;

    const group = wrapAsComponent(layer.svg, "head", "Smiling");
    expect(group).toContain('data-slot="head"');
    expect(group).toContain('data-part="Smiling"');
    expect(group).toContain("<circle");
    // the per-file <svg> wrapper is gone, the platform owns the canvas
    expect(group.match(/<svg/g)).toBeNull();
  });

  test("master document holds every component in drawing order", () => {
    const master = buildMasterSvg("0 0 400 500", [
      { slot: "background", part: "cream", markup: `<g data-slot="background" data-part="cream"><rect width="400" height="500" fill="#fdf3d7"/></g>` },
      { slot: "head", part: "smile", markup: `<g data-slot="head" data-part="smile"><circle cx="200" cy="150" r="70"/></g>` },
      { slot: "head", part: "wink", markup: `<g data-slot="head" data-part="wink"><circle cx="200" cy="150" r="60"/></g>` },
    ]);
    expect(master.startsWith("<svg")).toBe(true);
    expect(master).toContain('viewBox="0 0 400 500"');
    expect(componentSlots(master)).toEqual(["background", "head"]);
    expect(componentParts(master)).toEqual({ background: ["cream"], head: ["smile", "wink"] });
  });

  test("selectVariants hides everything but the chosen variant", () => {
    const master = buildMasterSvg("0 0 10 10", [
      { slot: "head", part: "a", markup: `<g data-slot="head" data-part="a"><rect width="1" height="1"/></g>` },
      { slot: "head", part: "b", markup: `<g data-slot="head" data-part="b"><rect width="2" height="2"/></g>` },
      { slot: "body", part: "x", markup: `<g data-slot="body" data-part="x"><rect width="3" height="3"/></g>` },
    ]);

    const withB = selectVariants(master, { head: "b" });
    // "a" is hidden, "b" and body/x stay visible
    expect(withB).toMatch(/data-part="a"[^>]*display="none"/);
    expect(withB).not.toMatch(/data-part="b"[^>]*display="none"/);
    expect(withB).not.toMatch(/data-part="x"[^>]*display="none"/);

    // no choice → the first variant of each slot is the default
    const plain = selectVariants(master, {});
    expect(plain).toMatch(/data-part="a"/);
    expect(plain).not.toMatch(/data-part="a"[^>]*display="none"/);
    expect(plain).toMatch(/data-part="b"[^>]*display="none"/);
  });

  test("everything except the default is hidden when nothing is chosen", () => {
    const master = buildMasterSvg("0 0 10 10", [
      { slot: "head", part: "a", markup: `<g data-slot="head" data-part="a"><rect width="1" height="1"/></g>` },
      { slot: "head", part: "b", markup: `<g data-slot="head" data-part="b"><rect width="2" height="2"/></g>` },
      { slot: "head", part: "c", markup: `<g data-slot="head" data-part="c"><rect width="3" height="3"/></g>` },
    ]);
    const html = selectVariants(master, {});
    expect(html.match(/display="none"/g)?.length).toBe(2);
  });

  test("selectVariants is idempotent (already-hidden stays hidden)", () => {
    const master = buildMasterSvg("0 0 10 10", [
      { slot: "head", part: "a", markup: `<g data-slot="head" data-part="a"><rect width="1" height="1"/></g>` },
      { slot: "head", part: "b", markup: `<g data-slot="head" data-part="b"><rect width="2" height="2"/></g>` },
    ]);
    const once = selectVariants(master, { head: "b" });
    const twice = selectVariants(once, { head: "b" });
    expect(twice.match(/display="none"/g)?.length).toBe(1);
  });
});

describe("Web — vector mode (upload SVG layers, render one document)", () => {
  async function setup() {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ judul: "Vector", deskripsi: "", kategori: "illustration" }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/karya/${karyaId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    return { app, cookie, karyaId };
  }

  const svgFile = (name: string, inner: string) =>
    new File(
      [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">${inner}</svg>`],
      name,
      { type: "image/svg+xml" }
    );

  async function upload(app: any, cookie: string, karyaId: string, files: File[]) {
    const form = new FormData();
    for (const file of files) form.append("media", file);
    return app.request(`/studio/karya/${karyaId}/layers/svg`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });
  }

  test("one SVG per layer becomes a master document", async () => {
    const { app, cookie, karyaId } = await setup();
    const res = await upload(app, cookie, karyaId, [
      svgFile("background.svg", `<rect width="400" height="500" fill="#fdf3d7"/>`),
      svgFile("head.svg", `<circle cx="200" cy="150" r="70" fill="#ffd9b3"/>`),
      svgFile("head2.svg", `<circle cx="200" cy="150" r="60" fill="#e8a100"/>`),
    ]);
    expect(res.status).toBe(302);

    const page = await (await app.request(`/karya/${karyaId}`)).text();
    // whole composition in one response, as inline SVG groups
    expect(page).toContain('id="compose-vector"');
    // count markers inside the canvas document only (thumbnails carry them too)
    const canvasDoc = page.slice(page.indexOf('id="compose-vector"'), page.indexOf('Part pickers'));
    expect(canvasDoc.match(/data-slot="/g)?.length).toBeGreaterThanOrEqual(3);
    expect(page).toContain('data-slot="background"');
    expect(page).toContain('data-part="head"');
    expect(page).toContain('data-part="head2"');
    // tray buttons know slot + variant
    expect(page).toContain('class="vector-pick');
    expect(page).toContain('data-slot-key="head"');

    // ?head=head2 hides the other variant server-side
    const chosen = await (await app.request(`/karya/${karyaId}?head=head2`)).text();
    expect(chosen.match(/display="none"/g)?.length).toBe(1);

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("an SVG from another artboard is rejected", async () => {
    const { app, cookie, karyaId } = await setup();
    const wrongSize = new File(
      [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><circle cx="1" cy="1" r="1"/></svg>`],
      "big.svg",
      { type: "image/svg+xml" }
    );
    const res = await upload(app, cookie, karyaId, [wrongSize]);
    expect(res.status).toBe(302);

    // nothing was stored: no layer card, no vector document
    const builder = await (await app.request(`/studio/karya/${karyaId}/slots`, { headers: { cookie } })).text();
    expect(builder).not.toContain('id="slot-card-');
    const publicPage = await (await app.request(`/karya/${karyaId}`)).text();
    expect(publicPage).not.toContain("compose-vector");

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });

  test("a hostile SVG is never stored", async () => {
    const { app, cookie, karyaId } = await setup();
    const evil = new File(
      [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><script>alert(1)</script><circle cx="1" cy="1" r="1"/></svg>`],
      "evil.svg",
      { type: "image/svg+xml" }
    );
    await upload(app, cookie, karyaId, [evil]);

    const page = await (await app.request(`/karya/${karyaId}`)).text();
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).not.toContain("compose-vector");

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — vector layer naming", () => {
  test("trailing digits make a variant of the same layer", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ judul: "Names", deskripsi: "", kategori: "illustration" }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/karya/${karyaId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });

    const svg = (inner: string) =>
      new File(
        [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">${inner}</svg>`],
        "",
        { type: "image/svg+xml" }
      );
    const form = new FormData();
    const names = ["head.svg", "head-2.svg", "head3.svg", "legs.svg"];
    names.forEach((name, index) => {
      const file = svg(`<circle cx="200" cy="${100 + index * 10}" r="10" fill="#123456"/>`);
      form.append("media", new File([file], name, { type: "image/svg+xml" }));
    });
    await app.request(`/studio/karya/${karyaId}/layers/svg`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const page = await (await app.request(`/karya/${karyaId}`)).text();
    // three head variants land in ONE layer, legs in another
    const sections = [...page.matchAll(/data-slot-section="([^"]+)"/g)].map((m) => m[1]!);
    expect(sections.sort()).toEqual(["head", "legs"]);
    const canvas = page.slice(page.indexOf('id="compose-vector"'), page.indexOf('data-slot-section'));
    expect(canvas.match(/data-part="head/g)?.length).toBe(3);
    expect(page).toContain('data-part="head"');
    expect(page).toContain('data-part="head-2"');
    expect(page).toContain('data-part="head3"');

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — vector file naming forms", () => {
  test("head.gold.svg is a variant of head, not a new layer", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ judul: "Dots", deskripsi: "", kategori: "illustration" }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/karya/${karyaId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "200", canvas_h: "300" }).toString(),
    });

    const form = new FormData();
    for (const name of ["head.svg", "head.gold.svg", "head.navy.svg", "legs.svg", "legs.2.svg"]) {
      form.append(
        "media",
        new File([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><circle cx="10" cy="10" r="5" fill="#123"/></svg>`], name, {
          type: "image/svg+xml",
        })
      );
    }
    await app.request(`/studio/karya/${karyaId}/layers/svg`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const page = await (await app.request(`/karya/${karyaId}`)).text();
    const sections = [...page.matchAll(/data-slot-section="([^"]+)"/g)].map((m) => m[1]!);
    expect(sections.sort()).toEqual(["head", "legs"]);
    const canvas = page.slice(page.indexOf('id="compose-vector"'), page.indexOf('data-slot-section'));
    expect(canvas.match(/data-part="head/g)?.length).toBe(3);
    expect(page).toContain('data-part="head.gold"');
    expect(page).toContain('data-part="head.navy"');

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — stacking order from file names", () => {
  test("numeric prefix pins the layer order", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ judul: "Ordered", deskripsi: "", kategori: "illustration" }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/karya/${karyaId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "200", canvas_h: "300" }).toString(),
    });

    // uploaded in the wrong order on purpose; the prefix must win
    const form = new FormData();
    for (const name of ["30-head.svg", "10-background.svg", "20-body.svg"]) {
      form.append(
        "media",
        new File([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="10" height="10"/></svg>`], name, {
          type: "image/svg+xml",
        })
      );
    }
    await app.request(`/studio/karya/${karyaId}/layers/svg`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const page = await (await app.request(`/karya/${karyaId}`)).text();
    const order = [...page.matchAll(/data-slot-section="([^"]+)"/g)].map((m) => m[1]!);
    expect(order.sort()).toEqual(["background", "body", "head"]);

    // document order = drawing order, so background comes first in the SVG
    const svg = page.slice(page.indexOf('id="compose-vector"'));
    expect(svg.indexOf('data-slot="background"')).toBeLessThan(svg.indexOf('data-slot="head"'));

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Web — vector guide page", () => {
  test("explains the export standard and needs auth", async () => {
    const app = await createTestApp();

    const guest = await app.request("/studio/publications/vector-guide");
    expect(guest.status).toBe(302);
    expect(guest.headers.get("location")).toContain("/studio/login");

    const cookie = await registerUser(app);
    const res = await app.request("/studio/publications/vector-guide", { headers: { cookie } });
    expect(res.status).toBe(200);
    const html = await res.text();

    // the six rules
    expect(html).toContain("One artboard for everything");
    expect(html).toContain("Draw each layer at its final position");
    expect(html).toContain("One layer = one file");
    expect(html).toContain("Number prefix = stacking order");
    // naming convention shown with a real example
    expect(html).toContain("head.svg");
    expect(html).toContain("head.gold.svg");
    expect(html).toContain("01-background");
    // failure modes
    expect(html).toContain("What gets rejected");
    expect(html).toContain("Different viewBox per file");
    // the sample pack is a download, not a terminal command
    expect(html).toContain("/studio/publications/vector-guide/pack.zip");
  });

  test("publications links to it", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const html = await (await app.request("/studio/publications", { headers: { cookie } })).text();
    expect(html).toContain('href="/studio/publications/vector-guide"');
  });
});

describe("variant thumbnails", () => {
  test("frames the drawing, not the whole artboard", () => {
    const markup = `<g data-slot="head" data-part="head"><circle cx="200" cy="150" r="62" fill="#FFD9B3"/></g>`;
    const thumb = variantThumbnail(markup);
    const vb = thumb.match(/viewBox="([^"]+)"/)![1]!.split(" ").map(Number);
    // circle spans 138..262 x 88..212, plus 8% padding
    expect(vb[0]).toBeLessThan(138);
    expect(vb[0]! + vb[2]!).toBeGreaterThan(262);
    expect(vb[2]!).toBeLessThan(200); // far smaller than the 400x500 artboard
    expect(thumb).toContain("<circle");
  });

  test("empty variant gets a neutral tile, not a 1x1 svg", () => {
    const thumb = variantThumbnail(`<g data-slot="glasses" data-part="glasses"></g>`);
    expect(thumb).toContain('viewBox="0 0 400 500"');
    expect(thumb).not.toContain('viewBox="0 0 1 1"');
  });

  test("each layer in the sample pack frames a different area", async () => {
    // the four layers of the sample pack should not share a bbox
    const boxes = [
      `<rect x="168" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>`,
      `<circle cx="200" cy="150" r="62" fill="#FFD9B3"/>`,
      `<rect x="150" y="240" width="100" height="130" rx="26" fill="#2C3A5C"/>`,
    ].map((inner) => svgBounds(inner)!);
    const keys = boxes.map((b) => `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}`);
    expect(new Set(keys).size).toBe(3);
  });
});

describe("Web — sample pack download (no terminal needed)", () => {
  test("requires auth and serves a zip the OS can open", async () => {
    const app = await createTestApp();

    const guest = await app.request("/studio/publications/vector-guide/pack.zip");
    expect(guest.status).toBe(302);
    expect(guest.headers.get("location")).toContain("/studio/login");

    const cookie = await registerUser(app);
    const res = await app.request("/studio/publications/vector-guide/pack.zip", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain("cosign-vector-pack.zip");

    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(1000);
    // local file header signature + end-of-central-directory signature
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const text = new TextDecoder().decode(bytes);
    for (const name of ["01-background.svg", "04-head.gold.svg", "README.txt"]) {
      expect(text).toContain(name);
    }
  });

  test("the guide offers only the download, no terminal commands", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const html = await (
      await app.request("/studio/publications/vector-guide", { headers: { cookie } })
    ).text();
    expect(html).toContain('href="/studio/publications/vector-guide/pack.zip"');
    expect(html).toContain("Download the sample pack");
    // the page is for designers: no terminal commands anywhere on it
    expect(html).not.toContain("bun run seed");
    expect(html).not.toContain("maintainer");
  });
});

describe("Web — vector works on cards", () => {
  test("explore card inlines the composed SVG, no /uploads/uploads or raw svg <img>", async () => {
    const app = await createTestApp();
    const cookie = await registerUser(app);
    const create = await app.request("/studio/publications", {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ judul: "Card Vector", deskripsi: "", kategori: "illustration" }).toString(),
    });
    const karyaId = create.headers.get("location")!.split("/").pop()!;
    await app.request(`/studio/karya/${karyaId}/canvas`, {
      method: "POST",
      headers: { cookie, ...formPostHeaders },
      body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
    });
    const form = new FormData();
    for (const [name, inner] of [
      ["01-background.svg", '<rect width="400" height="500" fill="#FDF3D7"/>'],
      ["02-legs.svg", '<rect x="168" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>'],
      ["03-head.svg", '<circle cx="200" cy="150" r="62" fill="#FFD9B3"/>'],
    ] as const) {
      form.append("media", new File(
        [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">${inner}</svg>`],
        name,
        { type: "image/svg+xml" }
      ));
    }
    await app.request(`/studio/karya/${karyaId}/layers/svg`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
      body: form,
    });

    const home = await (await app.request("/")).text();
    // the card carries the composed layers as markup…
    expect(home).toContain('data-slot="head"');
    // …and definitely not the old broken paths
    expect(home).not.toContain("/uploads/uploads/");
    // the composed markup must be wrapped in an <svg> so the browser can draw it
    expect(home).toMatch(/<svg[^>]*viewBox="0 0 400 500"[^>]*>\s*<g data-slot="background"/);

    await app.request(`/studio/karya/${karyaId}/delete`, {
      method: "POST",
      headers: { cookie, ...formHeaders },
    });
  });
});

describe("Docs — maintainer commands live in the README, not the UI", () => {
  test("README documents the CLI seeder and the single source of the pack", async () => {
    const readme = await Bun.file(new URL("../README.md", import.meta.url)).text();
    expect(readme).toContain("## Maintainer (CLI)");
    expect(readme).toContain("bun run seed:vector");
    expect(readme).toContain("bun run seed:anchor");
    expect(readme).toContain("src/vector-sample-pack.ts");
    // and it says out loud that designers do not need a terminal
    expect(readme).toMatch(/tidak dibutuhkan tim desain/i);
  });
});
