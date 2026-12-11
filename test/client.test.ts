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
  const create = await app.request("/studio/publications", {
    method: "POST",
    headers: { cookie, ...formPostHeaders },
    body: new URLSearchParams({ judul: "Dom", deskripsi: "", kategori: "design" }).toString(),
  });
  const karyaId = create.headers.get("location")!.split("/").pop()!;
  await app.request(`/studio/karya/${karyaId}/canvas`, {
    method: "POST",
    headers: { cookie, ...formPostHeaders },
    body: new URLSearchParams({ canvas_w: "400", canvas_h: "500" }).toString(),
  });
  await app.request(`/studio/karya/${karyaId}/slots`, {
    method: "POST",
    headers: { cookie, ...formPostHeaders },
    body: new URLSearchParams({ label: "Legs" }).toString(),
  });
  const initial = await (await app.request(`/studio/karya/${karyaId}/slots`, { headers: { cookie } })).text();
  const slotId = initial.match(/action="[^"]*\/slots\/([0-9a-f-]+)\/parts"/)?.[1]!;

  const form = new FormData();
  for (let i = 0; i < variants; i++) form.append("media", png(`v${i}.png`));
  await app.request(`/studio/karya/${karyaId}/slots/${slotId}/parts`, {
    method: "POST",
    headers: { cookie, ...formHeaders },
    body: form,
  });

  const html = await (await app.request(`/studio/karya/${karyaId}/slots`, { headers: { cookie } })).text();
  const win = new Window({ url: `http://localhost:3000/studio/karya/${karyaId}/slots` });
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

  return { app, cookie, karyaId, slotId, win, compose, field, dragCanvas, thumbs, clickThumb, canvasImage };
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
