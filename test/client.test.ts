import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { Window } from "happy-dom";
import { createTestApp, registerUser, formHeaders, formPostHeaders } from "./helpers";

/**
 * DOM tests for the canvas editor (public/studio-canvas.js).
 *
 * These catch the class of bug the HTTP tests cannot see: a drag that moves the
 * picture but not the hidden fields, or a control that resets them.
 */

const SCRIPT = readFileSync("public/studio-canvas.js", "utf8");

const png = (name: string) => new File([new Uint8Array(33)], name, { type: "image/png" });

async function mountBuilder(variants = 2) {
  const app = await createTestApp();
  const cookie = await registerUser(app);
  const create = await app.request("/studio/works", {
    method: "POST",
    headers: { cookie, ...formPostHeaders },
    body: new URLSearchParams({ title: "Dom", description: "", category: "design" }).toString(),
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
  for (let i = 0; i < variants; i++) form.append("media", png(`v${i}.png`));
  await app.request(`/studio/works/${workId}/slots/${slotId}/parts`, {
    method: "POST",
    headers: { cookie, ...formHeaders },
    body: form,
  });

  const html = await (await app.request(`/studio/works/${workId}/slots`, { headers: { cookie } })).text();
  const win = new Window({ url: `http://localhost:3000/studio/works/${workId}/slots` });
  win.document.write(html);

  const compose = win.document.getElementById("compose")!;
  // happy-dom has no layout engine: fake a 400×500 canvas.
  compose.getBoundingClientRect = () =>
    ({ width: 400, height: 500, top: 0, left: 0, right: 400, bottom: 500, x: 0, y: 0 }) as never;
  const proto = win.Element.prototype as unknown as Record<string, unknown>;
  proto.setPointerCapture = () => {};
  proto.releasePointerCapture = () => {};

  new Function("window", "document", SCRIPT).call(win, win, win.document);

  const field = (name: string) =>
    win.document.querySelector(`#layout-form input[name="${name}"]`) as
      | { value: string }
      | null;

  const pointer = (type: string, x: number, y = 250) => {
    const event = new win.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: 1 });
    return event;
  };

  const canvasImage = () =>
    win.document.querySelector("#compose img[data-slot-id]") as unknown as {
      dataset: Record<string, string | undefined>;
      style: Record<string, string>;
      dispatchEvent: (event: unknown) => boolean;
    };

  /** Drag the image that is currently drawn on the canvas. */
  const dragCanvas = (toX: number, fromX = 200) => {
    const image = canvasImage();
    image.dispatchEvent(pointer("pointerdown", fromX));
    compose.dispatchEvent(pointer("pointermove", toX));
    image.dispatchEvent(pointer("pointerup", toX));
  };

  const thumbs = () =>
    [...win.document.querySelectorAll(".preview-pick")] as unknown as {
      dataset: Record<string, string | undefined>;
      dispatchEvent: (event: unknown) => boolean;
    }[];

  const clickThumb = (index: number) => {
    thumbs()[index]!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  };

  return { app, cookie, workId, slotId, win, compose, field, dragCanvas, thumbs, clickThumb, canvasImage };
}

describe("canvas editor (DOM)", () => {
  test("dragging writes the new anchor into the hidden fields", async () => {
    const { field, dragCanvas, canvasImage } = await mountBuilder();
    const partId = canvasImage().dataset.partId!;

    expect(field(`part_${partId}_ax`)!.value).toBe("0.5");
    dragCanvas(260); // +60px on a 400px canvas
    const moved = Number(field(`part_${partId}_ax`)!.value);
    expect(moved).not.toBe(0.5);
    // image moved on screen too
    expect(canvasImage().style.left).not.toBe("0%");
  });

  test("clicking the shown variant again does not reset the drag", async () => {
    const { field, dragCanvas, thumbs, clickThumb, canvasImage } = await mountBuilder();
    const partId = canvasImage().dataset.partId!;

    dragCanvas(260);
    const afterDrag = field(`part_${partId}_ax`)!.value;
    expect(afterDrag).not.toBe("0.5");

    // This is the reported bug: the thumbnail carries the server's old value.
    const index = thumbs().findIndex((thumb) => thumb.dataset.partId === partId);
    clickThumb(index);
    expect(field(`part_${partId}_ax`)!.value).toBe(afterDrag);
  });

  test("two variants can be dragged apart without losing either", async () => {
    const { field, dragCanvas, thumbs, clickThumb, canvasImage } = await mountBuilder();
    const first = canvasImage().dataset.partId!;

    dragCanvas(250, 200); // drag the shown variant right
    const firstAx = field(`part_${first}_ax`)!.value;

    // preview the other variant, then drag it the other way
    const otherIndex = thumbs().findIndex((thumb) => thumb.dataset.partId !== first);
    clickThumb(otherIndex);
    const second = canvasImage().dataset.partId!;
    expect(second).not.toBe(first);
    dragCanvas(150, 200);
    const secondAx = field(`part_${second}_ax`)!.value;

    // …and back to the first: its drag is still there, on screen too
    const secondLeft = canvasImage().style.left;
    clickThumb(thumbs().findIndex((thumb) => thumb.dataset.partId === first));
    expect(field(`part_${first}_ax`)!.value).toBe(firstAx);
    expect(field(`part_${second}_ax`)!.value).toBe(secondAx);
    expect(firstAx).not.toBe(secondAx);
    // the picture moves with the variant: two different positions
    expect(canvasImage().style.left).not.toBe(secondLeft);
  });

  test("previewing a variant is remembered in the URL", async () => {
    const { win, thumbs, clickThumb, canvasImage } = await mountBuilder();
    expect(win.location.search).toBe("");

    const otherIndex = thumbs().findIndex((thumb) => thumb.dataset.partId !== canvasImage().dataset.partId);
    clickThumb(otherIndex);
    expect(win.location.search).toBe(`?preview=${canvasImage().dataset.partId}`);
  });
});

describe("canvas editor — four-side resize + free move", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  function resizeFrom(
    win: InstanceType<typeof Window>,
    side: string,
    dx: number,
    dy: number
  ) {
    const handle = win.document.querySelector(`.resize-handle[data-resize="${side}"]`) as unknown as {
      dispatchEvent: (event: unknown) => boolean;
    };
    expect(handle).toBeTruthy();
    const start = new win.MouseEvent("pointerdown", { clientX: 200, clientY: 250, bubbles: true, cancelable: true });
    Object.assign(start, { pointerId: 2 });
    handle.dispatchEvent(start);
    const move = new win.MouseEvent("pointermove", { clientX: 200 + dx, clientY: 250 + dy, bubbles: true });
    Object.assign(move, { pointerId: 2 });
    handle.dispatchEvent(move);
    const up = new win.MouseEvent("pointerup", { clientX: 200 + dx, clientY: 250 + dy, bubbles: true });
    Object.assign(up, { pointerId: 2 });
    handle.dispatchEvent(up);
  }

  const boxOf = (win: InstanceType<typeof Window>) => {
    const el = win.document.querySelector("#compose img[data-slot-id]") as unknown as {
      style: Record<string, string>;
    };
    return {
      left: parseFloat(el.style.left),
      top: parseFloat(el.style.top),
      width: parseFloat(el.style.width),
      height: parseFloat(el.style.height),
    };
  };

  test("resizing from the east edge keeps the west edge pinned", async () => {
    const { win } = await mountBuilder();
    const before = boxOf(win);
    resizeFrom(win, "e", 40, 0); // +40px on a 400px canvas = +10%
    const after = boxOf(win);
    expect(after.width).toBeCloseTo(before.width + 10, 1);
    expect(after.left).toBeCloseTo(before.left, 1);
    expect(after.top).toBeCloseTo(before.top + (before.height - after.height) / 2, 1);
  });

  test("resizing from the north edge keeps the south edge pinned", async () => {
    const { win } = await mountBuilder();
    const before = boxOf(win);
    const bottomBefore = before.top + before.height;
    resizeFrom(win, "n", 0, 40); // drag down → shrink from the top
    const after = boxOf(win);
    expect(after.height).toBeLessThan(before.height);
    expect(after.top + after.height).toBeCloseTo(bottomBefore, 1);
  });

  test("resizing from the north-west corner keeps the south-east corner pinned", async () => {
    const { win } = await mountBuilder();
    const before = boxOf(win);
    const rightBefore = before.left + before.width;
    const bottomBefore = before.top + before.height;
    resizeFrom(win, "nw", 30, 30);
    const after = boxOf(win);
    expect(after.left + after.width).toBeCloseTo(rightBefore, 1);
    expect(after.top + after.height).toBeCloseTo(bottomBefore, 1);
  });

  test("a small layer can still be dragged to the bottom of the canvas", async () => {
    const { win, canvasImage, field } = await mountBuilder();
    // Shrink hard, then drag down past the old anchor clamp.
    resizeFrom(win, "se", -140, -140); // 100% → 65% width
    // Move pointer far below the canvas.
    const el = canvasImage();
    const start = new win.MouseEvent("pointerdown", { clientX: 200, clientY: 250, bubbles: true, cancelable: true });
    Object.assign(start, { pointerId: 1 });
    el.dispatchEvent(start);

    const move = new win.MouseEvent("pointermove", { clientX: 200, clientY: 1200, bubbles: true });
    Object.assign(move, { pointerId: 1 });
    win.document.getElementById("compose")!.dispatchEvent(move);
    const up = new win.MouseEvent("pointerup", { clientX: 200, clientY: 1200, bubbles: true });
    Object.assign(up, { pointerId: 1 });
    el.dispatchEvent(up);

    const partId = canvasImage().dataset.partId!;
    const ay = Number(field(`part_${partId}_ay`)!.value);
    // Old clamp stopped at 2 (and render clamped to 1); moving far down needs > 2.
    expect(ay).toBeLessThan(0);
    void wait;
  });
});

describe("canvas editor — Ctrl+S + autosave", () => {
  /** Wait for the debounced autosave (700 ms) to fire. */
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("Ctrl+S submits the layout form exactly once (preventDefault)", async () => {
    const { win, dragCanvas } = await mountBuilder();
    let submits = 0;
    const form = win.document.getElementById("layout-form") as unknown as { requestSubmit: () => void; dataset: Record<string, string | undefined> };
    (form as unknown as { requestSubmit: () => void }).requestSubmit = () => {
      submits++;
    };

    dragCanvas(260);
    const event = new win.KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    win.document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(submits).toBe(1);

    // Ctrl+S again without new edits must not double-save.
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(submits).toBe(1);
  });

  test("an edit auto-saves without any keyboard shortcut", async () => {
    const { win, dragCanvas } = await mountBuilder();
    let submits = 0;
    const form = win.document.getElementById("layout-form") as unknown as { requestSubmit: () => void; dataset: Record<string, string | undefined> };
    (form as unknown as { requestSubmit: () => void }).requestSubmit = () => {
      submits++;
    };

    dragCanvas(260);
    expect(form.dataset.dirty).toBe("1");
    await wait(800);
    expect(submits).toBe(1);
  });

  test("the save confirmation clears dirty state and stops the autosave", async () => {
    const { win, dragCanvas } = await mountBuilder();
    let submits = 0;
    const form = win.document.getElementById("layout-form") as unknown as { requestSubmit: () => void; dataset: Record<string, string | undefined> };
    (form as unknown as { requestSubmit: () => void }).requestSubmit = () => {
      submits++;
    };

    dragCanvas(260);
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(submits).toBe(1);

    win.document.dispatchEvent(
      new win.CustomEvent("cosign:saved-scope", {
        detail: { value: { scope: "layout" } },
      })
    );
    expect(form.dataset.dirty).toBeUndefined();
    await wait(800);
    expect(submits).toBe(1); // the pending debounce was cancelled
  });

  test("edits made while a save is in flight are saved again, not dropped", async () => {
    const { win, dragCanvas } = await mountBuilder();
    let submits = 0;
    const form = win.document.getElementById("layout-form") as unknown as { requestSubmit: () => void; dataset: Record<string, string | undefined> };
    (form as unknown as { requestSubmit: () => void }).requestSubmit = () => {
      submits++;
    };

    dragCanvas(260);
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(submits).toBe(1);

    // Another drag while the first request is still unanswered.
    dragCanvas(300);
    win.document.dispatchEvent(
      new win.CustomEvent("cosign:saved-scope", {
        detail: { value: { scope: "layout" } },
      })
    );
    expect(form.dataset.dirty).toBe("1");
    await wait(800);
    expect(submits).toBe(2);
  });

  test("a quick action carrying the pending layout does not trigger a second save", async () => {
    const { win, dragCanvas } = await mountBuilder();
    const layoutForm = win.document.getElementById("layout-form") as unknown as {
      requestSubmit: () => void;
      dataset: Record<string, string | undefined>;
    };
    let layoutSubmits = 0;
    layoutForm.requestSubmit = () => {
      layoutSubmits++;
    };

    const cardForm = win.document.querySelector(
      "#slot-card-" + win.document.querySelector("#compose img[data-slot-id]")!.getAttribute("data-slot-id") + " form[hx-post]"
    ) as unknown as {
      dispatchEvent: (event: unknown) => boolean;
      dataset: Record<string, string | undefined>;
    };
    expect(cardForm).toBeTruthy();

    dragCanvas(260);
    cardForm.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    win.document.dispatchEvent(
      new win.CustomEvent("htmx:beforeRequest", { detail: { elt: cardForm } })
    );
    win.document.dispatchEvent(
      new win.CustomEvent("htmx:afterRequest", {
        detail: { elt: cardForm, successful: true },
      })
    );

    expect(layoutForm.dataset.dirty).toBeUndefined();
    await wait(800);
    expect(layoutSubmits).toBe(0);
  });

  test("choosing files in an upload picker submits the form immediately", async () => {
    const { win, workId } = await mountBuilder();
    const input = win.document.getElementById("drop-input") as unknown as {
      files: unknown;
      dispatchEvent: (event: unknown) => boolean;
      value?: string;
    };
    const form = win.document.getElementById("drop-form") as unknown as {
      requestSubmit: () => void;
    };
    let submits = 0;
    (form as unknown as { requestSubmit: () => void }).requestSubmit = () => {
      submits++;
    };

    const file = new win.File(["x"], "head.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    expect(submits).toBe(1);
    void workId;
  });
});
