import { spawn } from "bun";
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { deflateSync } from "zlib";
import { chromium, type Browser, type Page } from "playwright-core";

declare const document: { querySelectorAll(s: string): ArrayLike<unknown>; body: { innerText: string }; getElementById(id: string): { innerText: string } | null };
type El = {
  dataset: Record<string, string | undefined>;
  style: Record<string, string>;
};

const ROOT = path.join(import.meta.dir, "..");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 3457;
const ORIGIN = `http://localhost:${PORT}`;

function pngBytes(width: number, height: number): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) raw[y * (1 + width * 4)] = 0;
  const compressed = new Uint8Array(deflateSync(raw));
  const chunks: Uint8Array[] = [];
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  chunks.push(sig);
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width);
  iv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  chunks.push(chunk("IHDR", ihdr));
  chunks.push(chunk("IDAT", compressed));
  chunks.push(chunk("IEND", new Uint8Array(0)));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`E2E FAILED: ${message}`);
}

async function waitServer(url: string) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not start");
}

async function countLayoutPosts(page: Page, action: () => Promise<void>) {
  let count = 0;
  const onRequest = (req: { method: () => string; url: () => string }) => {
    if (req.method() === "POST" && /\/layout$/.test(req.url())) count++;
  };
  page.on("request", onRequest);
  await action();
  await page.waitForTimeout(1200);
  page.off("request", onRequest);
  return count;
}

async function main() {
  const tmp = mkdtempSync(path.join(tmpdir(), "cosign-e2e-"));
  const dbFile = path.join(tmp, "e2e.db");
  const uploadDir = path.join(tmp, "uploads");
  mkdirSync(uploadDir, { recursive: true });
  const filesDir = path.join(tmp, "files");
  mkdirSync(filesDir, { recursive: true });
  const head1 = path.join(filesDir, "head-1.png");
  const head2 = path.join(filesDir, "head-2.png");
  const body = path.join(filesDir, "body.png");
  writeFileSync(head1, pngBytes(120, 140));
  writeFileSync(head2, pngBytes(120, 140));
  writeFileSync(body, pngBytes(160, 200));

  const server = spawn(
    [process.execPath, "src/index.ts"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        DB_FILE: dbFile,
        UPLOAD_DIR: uploadDir,
        PORT: String(PORT),
        CSRF_ORIGIN: ORIGIN,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  let browser: Browser | null = null;
  const logs: string[] = [];
  try {
    await waitServer(`${ORIGIN}/health`);
    browser = await chromium.launch({ executablePath: EDGE, headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => logs.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().includes("Failed to load resource")) {
        logs.push(`console: ${msg.text()}`);
      }
    });
    // The external boxicons stylesheet is offline in this environment; ignore it.
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().startsWith(ORIGIN)) {
        logs.push(`http ${res.status()}: ${res.url()}`);
      }
    });

    // 1) Register + create 2D work.
    await page.goto(`${ORIGIN}/studio/register`);
    await page.fill("#username", "e2euser");
    await page.fill("#password", "secret123");
    await Promise.all([page.waitForURL(`${ORIGIN}/studio`), page.click("button[type=submit]")]);

    await page.goto(`${ORIGIN}/studio/works/new`);
    await page.fill("#title", "E2E Work");
    await Promise.all([
      page.waitForURL(/\/studio\/works\/[0-9a-f-]+$/),
      page.locator('form[action="/studio/works"] button[type=submit]').click(),
    ]);
    const workId = page.url().split("/").pop()!;

    // 2) Manage page: pick files → auto-submit, no upload click.
    const manageInput = page.locator('form[action$="/parts"] input[type="file"]').first();
    await Promise.all([
      page.waitForNavigation(),
      manageInput.setInputFiles([head1, head2]),
    ]);
    assert(await page.locator("text=2 parts added").count(), "manage upload flash");
    assert(await page.locator(".preview-pick").count() >= 2, "manage shows two variants");

    // 3) Builder: the manage upload already created the Head layer; add Body
    //    via the visible Upload button (pick → auto-submit, no click needed).
    await page.goto(`${ORIGIN}/studio/works/${workId}/slots`);
    await page.waitForSelector("section[id^=slot-card-]");
    assert(await page.locator("section[id^=slot-card-]").count() === 1, "one Head card on builder");
    // The first upload set the artboard to the image size (blush-like).
    const aspect = await page.locator("#compose").evaluate((el: El) => el.style.aspectRatio || "");
    assert(aspect.replace(/\s/g, "") === "120/140", `artboard follows first upload (got ${aspect})`);
    const slotId = (await page.locator("section[id^=slot-card-]").first().getAttribute("id"))!.replace(
      "slot-card-",
      ""
    );

    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#drop-pick")]);
    await chooser.setFiles([body]);
    await page.waitForFunction(() => document.querySelectorAll("#compose img[data-slot-id]").length === 2);
    await page.waitForFunction(() => /Body/.test(document.body.innerText));

    // 4) Drag the canvas image → autosave (no shortcut).
    const img = page.locator("#compose img[data-slot-id]").first();
    const before = await img.evaluate((el: El) => ({ ax: el.dataset.ax, ay: el.dataset.ay, left: el.style.left }));
    const box = (await img.boundingBox())!;
    const canvasBox = (await page.locator("#compose").boundingBox())!;
    const autoSavePosts = await countLayoutPosts(page, async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 25, { steps: 6 });
      await page.mouse.up();
    });
    assert(autoSavePosts === 1, `drag autosaves exactly once (got ${autoSavePosts})`);

    await page.reload();
    const after = await page
      .locator("#compose img[data-slot-id]")
      .last()
      .evaluate((el: El) => ({ ax: el.dataset.ax, ay: el.dataset.ay, left: el.style.left }));
    assert(after.ax !== before.ax || after.ay !== before.ay, "drag position persisted after reload");

    // 5) Ctrl+S saves immediately, exactly one request, toast shown.
    const img2 = page.locator("#compose img[data-slot-id]").last();
    const preDrag = await img2.evaluate((el: El) => el.style.left);
    const box2 = (await img2.boundingBox())!;
    await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
    await page.mouse.down();
    await page.mouse.move(box2.x + box2.width / 2 - 25, box2.y + box2.height / 2, { steps: 5 });
    // Ctrl+S before the 700ms debounce fires: must flush once.
    const ctrlSPosts = await countLayoutPosts(page, async () => {
      await page.keyboard.press("Control+s");
    });
    await page.mouse.up();
    assert(ctrlSPosts === 1, `Ctrl+S saves exactly once (got ${ctrlSPosts})`);
    const moved = await img2.evaluate((el: El) => el.style.left);
    assert(preDrag !== moved, `drag moved the layer (${preDrag} -> ${moved})`);

    // 6) Quick action while dirty: layout mirrored into the action → no /layout duplicate.
    const box3 = (await page.locator("#compose img[data-slot-id]").last().boundingBox())!;
    await page.mouse.move(box3.x + box3.width / 2, box3.y + box3.height / 2);
    await page.mouse.down();
    await page.mouse.move(box3.x + box3.width / 2 + 20, box3.y + box3.height / 2, { steps: 3 });
    await page.mouse.up();
    const layoutPostsBefore = await countLayoutPosts(page, async () => {
      await page.locator("form[hx-post$='/toggle-lock'] button[type=submit]").first().click();
      await page.waitForTimeout(900);
    });
    assert(layoutPostsBefore === 0, `quick action carries layout, no duplicate /layout (got ${layoutPostsBefore})`);

    // 7) Reorder layers → autosave order once.
    const reorderPosts = await countLayoutPosts(page, async () => {
      const rows = page.locator("#layer-list li[data-slot-id]");
      assert((await rows.count()) === 2, "two layer chips");
      await rows.last().locator(".layer-up").click();
    });
    assert(reorderPosts === 1, `reorder autosaves once (got ${reorderPosts})`);
    await page.reload();
    const chipLabels = await page.locator("#layer-list li[data-slot-id] span.whitespace-nowrap").allTextContents();
    assert(chipLabels[0] === "Head", `reorder persisted, front is Head (got ${chipLabels.join(",")})`);

    // 8) Add image to existing card auto-submits (pick → upload, no button click).
    await page.locator(`#slot-card-${slotId} details summary`).click();
    const cardInput = page.locator(`#slot-card-${slotId} form[action$="/parts"] input[type="file"]`).first();
    await cardInput.setInputFiles([head2]);
    await page.waitForFunction(
      (id) => /3 images/.test(document.getElementById("slot-card-" + id)?.innerText ?? ""),
      slotId
    );

    // 9) Public page reflects the work.
    await page.goto(`${ORIGIN}/works/${workId}`);
    assert(await page.locator("img[data-layer]").count() >= 2, "public page shows stacked layers");

    // 10) Cleanup via UI (custom confirm dialog).
    await page.goto(`${ORIGIN}/studio/works/${workId}`);
    await page.locator(`form[action="/studio/works/${workId}/delete"] button`).click();
    await page.locator("#confirm-ok").click();
    await page.waitForURL(`${ORIGIN}/studio/works`);

    assert(logs.length === 0, `browser errors: ${logs.join(" | ")}`);
    console.log("E2E PASS — 2D save/autosave/Ctrl+S/upload flow verified");
  } finally {
    if (browser) await browser.close();
    server.kill();
    await server.exited;
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
