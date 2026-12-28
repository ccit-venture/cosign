// CoSign — canvas layout editor for the slot builder (vanilla JS).
//
// Two levels of editing, because a "legs" slot may hold variants that need
// different placement:
//
//   This variant  → moves/resizes the part anchor + width of ONE variant
//                   (work_parts.anchor_*, width_ratio + size_override)
//   All variants  → moves/resizes the slot mount point + slot width
//                   (work_slots.anchor_*, size_ratio)
//
// Nothing is sent until Save: drags only write fractions into the hidden
// inputs of #layout-form, which is a normal form POST (no JSON API).
(function () {
  const compose = document.getElementById("compose");
  const form = document.getElementById("layout-form");
  if (!compose || !form) return;

  const canvasW = Number(compose.dataset.canvasW) || 900;
  const canvasH = Number(compose.dataset.canvasH) || 1200;

  const handles = [...compose.querySelectorAll(".resize-handle")];
  const saveBar = document.getElementById("save-bar");
  const saveBtn = document.getElementById("layout-save");

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const round = (v) => Math.round(v * 10000) / 10000;
  const num = (v, fallback = NaN) => (v === "" || v === null || v === undefined ? fallback : Number(v));

  const field = (name) => form.querySelector(`input[name="${name}"]`);
  const setField = (name, value) => {
    const el = field(name);
    if (el) el.value = value === null || value === undefined ? "" : String(round(value));
  };

  /** One editable layer per slot that currently has a variant. */
  const layers = [...compose.querySelectorAll("img[data-slot-id]")].map((el) => {
    const width = parseFloat(el.style.width) || 100;
    const height = parseFloat(el.style.height) || 100;
    return {
      el,
      slotId: el.dataset.slotId,
      slotKey: el.dataset.slot,
      name: el.dataset.label || el.dataset.slot,
      partId: el.dataset.partId,
      slotX: Number(el.dataset.x),
      slotY: Number(el.dataset.y),
      slotSize: num(el.dataset.slotSize, null),
      partWidth: num(el.dataset.partWidth, null),
      override: el.dataset.override === "1",
      ax: Number(el.dataset.ax),
      ay: Number(el.dataset.ay),
      unitFallback: height / width,
    };
  });

  /** height% / width% for the image currently shown. */
  function unitOf(layer) {
    return layer.el.naturalWidth > 0 && layer.el.naturalHeight > 0
      ? (layer.el.naturalHeight / layer.el.naturalWidth) * (canvasW / canvasH)
      : layer.unitFallback;
  }

  /** Width as a fraction of the canvas, honouring the variant override. */
  function sizeOf(layer) {
    if (layer.override && layer.partWidth) return layer.partWidth;
    if (layer.slotSize) return layer.slotSize;
    return layer.partWidth || 1;
  }

  let selected = null;
  let dirty = false;
  let saving = false;
  let saveTimer = null;
  let revision = 0;
  let savingRevision = 0;

  /** Mirror the strip order into the layout form so one save persists both. */
  function syncOrderField() {
    const orderValue = document.getElementById("order-value");
    if (!orderValue) return;
    let input = form.querySelector('input[name="order"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = "order";
      form.appendChild(input);
    }
    input.value = orderValue.value;
  }

  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(), 700);
  };

  const markDirty = () => {
    revision++;
    dirty = true;
    form.dataset.dirty = "1";
    saveBar?.classList.remove("hidden");
    saveBar?.classList.add("flex");
    saveBtn?.classList.remove("opacity-50");
    scheduleSave();
  };

  /** Save layout + order in one request. Returns false when nothing to save. */
  function save() {
    if (!dirty || saving) return false;
    saving = true;
    savingRevision = revision;
    syncOrderField();
    form.requestSubmit();
    return true;
  }

  function boxOf(layer) {
    const size = sizeOf(layer);
    const width = size * 100;
    const height = width * unitOf(layer);
    return {
      width,
      height,
      left: layer.slotX * 100 - layer.ax * width,
      top: layer.slotY * 100 - layer.ay * height,
    };
  }

  function apply(layer) {
    const box = boxOf(layer);
    // Keep the element describe the variant it actually shows.
    if (layer.partId) layer.el.dataset.partId = layer.partId;
    layer.el.dataset.x = String(round(layer.slotX));
    layer.el.dataset.y = String(round(layer.slotY));
    layer.el.dataset.ax = String(round(layer.ax));
    layer.el.dataset.ay = String(round(layer.ay));
    layer.el.dataset.size = String(round(sizeOf(layer)));
    layer.el.dataset.slotSize = layer.slotSize === null ? "" : String(round(layer.slotSize));
    layer.el.dataset.partWidth = layer.partWidth === null ? "" : String(round(layer.partWidth));
    layer.el.dataset.override = layer.override ? "1" : "0";
    layer.el.style.left = `${round(box.left)}%`;
    layer.el.style.top = `${round(box.top)}%`;
    layer.el.style.width = `${round(box.width)}%`;
    layer.el.style.height = `${round(box.height)}%`;
    writeFields(layer);
  }

  function writeFields(layer) {
    setField(`slot_${layer.slotId}_x`, layer.slotX);
    setField(`slot_${layer.slotId}_y`, layer.slotY);
    setField(`slot_${layer.slotId}_size`, layer.slotSize);
    setField(`part_${layer.partId}_ax`, layer.ax);
    setField(`part_${layer.partId}_ay`, layer.ay);
    setField(`part_${layer.partId}_size`, sizeOf(layer));
    // 0 = follow the layer's size again, 1 = this image keeps its own size.
    setField(`part_${layer.partId}_override`, layer.override ? 1 : 0);
  }

  /** Edge midpoints sit on the box edge for their axis; corners on both. */
  function placeHandles(layer) {
    if (!layer) return;
    const box = boxOf(layer);
    for (const el of handles) {
      const side = el.dataset.resize;
      const x = side.includes("w") ? box.left : side.includes("e") ? box.left + box.width : box.left + box.width / 2;
      const y = side.includes("n") ? box.top : side.includes("s") ? box.top + box.height : box.top + box.height / 2;
      el.style.left = `${round(x)}%`;
      el.style.top = `${round(y)}%`;
      el.classList.remove("hidden");
    }
  }

  function hideHandles() {
    for (const el of handles) el.classList.add("hidden");
  }

  function select(layer) {
    selected = layer;
    for (const other of layers) {
      const on = other === layer;
      other.el.classList.toggle("outline", on);
      other.el.classList.toggle("outline-2", on);
      other.el.classList.toggle("outline-studio-gold", on);
      other.el.classList.toggle("outline-offset-0", on);
    }
    if (layer) placeHandles(layer);
    else hideHandles();
  }

  // --- drag -------------------------------------------------------------

  let drag = null;

  compose.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".resize-handle")) return;
    const el = event.target.closest("img[data-slot-id]");
    if (!el) return;
    const layer = layers.find((l) => l.el === el);
    if (!layer) return;
    event.preventDefault();
    select(layer);
    el.setPointerCapture(event.pointerId);
    drag = {
      layer,
      rect: compose.getBoundingClientRect(),
      startX: event.clientX,
      startY: event.clientY,
      origin: { ax: layer.ax, ay: layer.ay },
    };
  });

  compose.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const { layer, rect, origin } = drag;
    const dx = (event.clientX - drag.startX) / rect.width;
    const dy = (event.clientY - drag.startY) / rect.height;

    // Dragging always moves the image you grabbed. Its anchor shifts by the
    // pointer delta, so the artwork stays under the cursor.
    const width = sizeOf(layer) || 1;
    const height = width * unitOf(layer);
    layer.ax = clamp(origin.ax - dx / width, -100, 100);
    layer.ay = clamp(origin.ay - dy / height, -100, 100);

    apply(layer);
    placeHandles(layer);
    markDirty();
  });

  const endDrag = (event) => {
    if (!drag) return;
    drag.layer.el.releasePointerCapture?.(event.pointerId);
    drag = null;
  };
  compose.addEventListener("pointerup", endDrag);
  compose.addEventListener("pointercancel", endDrag);

  // --- resize handles (four corners: the opposite corner stays pinned) ---

  for (const handle of handles) {
    let resize = null;
    handle.addEventListener("pointerdown", (event) => {
      if (!selected) return;
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);
      const box = boxOf(selected);
      resize = {
        layer: selected,
        side: handle.dataset.resize,
        rect: compose.getBoundingClientRect(),
        startX: event.clientX,
        startY: event.clientY,
        startWidth: box.width,
        startHeight: box.height,
        startLeft: box.left,
        startTop: box.top,
        slotX: selected.slotX * 100,
        slotY: selected.slotY * 100,
      };
    });
    handle.addEventListener("pointermove", (event) => {
      if (!resize) return;
      const { layer, side, rect, startWidth, startHeight, startLeft, startTop, slotX, slotY } =
        resize;
      const dx = ((event.clientX - resize.startX) / rect.width) * 100;
      const dy = ((event.clientY - resize.startY) / rect.height) * 100;
      const ratio = startHeight ? startHeight / startWidth : 1;

      // Width drives the box (height follows the image aspect). An edge handle
      // scales only its own axis; a corner combines both and picks the larger
      // delta so diagonal dragging feels natural.
      const hasX = side.includes("e") || side.includes("w");
      const hasY = side.includes("n") || side.includes("s");
      let width;
      if (hasX && hasY) {
        const rawWidth = side.includes("e") ? startWidth + dx : startWidth - dx;
        const rawHeight = side.includes("s") ? startHeight + dy : startHeight - dy;
        const fromHeight = rawHeight / (ratio || 1);
        const useHeight = Math.abs(rawHeight - startHeight) > Math.abs(rawWidth - startWidth) * ratio;
        width = useHeight ? fromHeight : rawWidth;
      } else if (hasX) {
        width = side.includes("e") ? startWidth + dx : startWidth - dx;
      } else {
        width = (side.includes("s") ? startHeight + dy : startHeight - dy) / (ratio || 1);
      }
      width = clamp(width, 1, 300);
      const height = width * ratio;

      layer.partWidth = width / 100;
      layer.override = true;

      // Keep the opposite edge (or the centre, for an edge perpendicular to
      // the drag) fixed: recompute the anchor for the new box.
      const left = side.includes("w")
        ? startLeft + (startWidth - width)
        : side.includes("e")
          ? startLeft
          : startLeft + (startWidth - width) / 2;
      const top = side.includes("n")
        ? startTop + (startHeight - height)
        : side.includes("s")
          ? startTop
          : startTop + (startHeight - height) / 2;
      layer.ax = width ? (slotX - left) / width : layer.ax;
      layer.ay = height ? (slotY - top) / height : layer.ay;

      apply(layer);
      placeHandles(layer);
      markDirty();
    });
    const endResize = (event) => {
      if (!resize) return;
      handle.releasePointerCapture?.(event.pointerId);
      resize = null;
    };
    handle.addEventListener("pointerup", endResize);
    handle.addEventListener("pointercancel", endResize);
  }

  // --- keyboard nudging -------------------------------------------------

  document.addEventListener("keydown", (event) => {
    if (!selected) return;
    const tag = (event.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;
    const step = event.shiftKey ? 0.02 : 0.005;
    const width = sizeOf(selected) || 1;
    const height = width * unitOf(selected);
    let handled = true;
    switch (event.key) {
      case "ArrowLeft":
        selected.ax = clamp(selected.ax - step / width, -100, 100);
        break;
      case "ArrowRight":
        selected.ax = clamp(selected.ax + step / width, -100, 100);
        break;
      case "ArrowUp":
        selected.ay = clamp(selected.ay - step / height, -100, 100);
        break;
      case "ArrowDown":
        selected.ay = clamp(selected.ay + step / height, -100, 100);
        break;
      default:
        handled = false;
    }
    if (!handled) return;
    event.preventDefault();
    apply(selected);
    placeHandles(selected);
    markDirty();
  });

  // --- preview a variant (thumbnail click) ------------------------------

  /**
   * The border marks "what the canvas is showing right now" — a temporary
   * preview. The gold star marks the default, which is a different thing.
   */
  function markPreviewed(slotKey, partId) {
    document.querySelectorAll(`.preview-pick[data-slot="${slotKey}"] img`).forEach((img) => {
      img.classList.remove("ring-2", "ring-studio-gold", "border-studio-gold");
      img.classList.add("border-slate-200");
    });
    const target = document.querySelector(
      `.preview-pick[data-slot="${slotKey}"][data-part-id="${partId}"] img`
    );
    if (!target) return;
    target.classList.remove("border-slate-200");
    target.classList.add("border-studio-gold", "ring-2", "ring-studio-gold");
  }

  /** Right-click a variant → make it the default (same form as the star). */
  document.addEventListener("contextmenu", (event) => {
    const button = event.target.closest(".preview-pick");
    if (!button) return;
    const form = button.closest("[data-variant]")?.querySelector("[data-default-form]");
    if (!form) return;
    event.preventDefault();
    if (form.dataset.isDefault === "1") return;
    form.requestSubmit();
  });

  // Delegated: HTMX swaps replace the thumbnails, so per-node listeners would
  // disappear after every star/lock update.
  document.addEventListener("click", (event) => {
    const btn = event.target.closest(".preview-pick");
    if (!btn) return;
    const layer = layers.find((l) => l.slotKey === btn.dataset.slot);
    const partId = btn.dataset.partId;
    if (!partId) return;
    markPreviewed(btn.dataset.slot, partId);
    if (!layer) return;

    // The hidden fields are the source of truth: they hold unsaved drags.
    // The thumbnail's data-* attributes are only the server's last render, so
    // they are a fallback (e.g. for fields added after an HTMX swap).
    const read = (name, fallback) => num(field(name)?.value, fallback);
    layer.partId = partId;
    layer.ax = read(`part_${partId}_ax`, btn.dataset.ax ? Number(btn.dataset.ax) : 0.5);
    layer.ay = read(`part_${partId}_ay`, btn.dataset.ay ? Number(btn.dataset.ay) : 0.5);
    const ownWidth = num(
      field(`part_${partId}_size`)?.value,
      btn.dataset.width ? Number(btn.dataset.width) : null
    );
    const pinned =
      field(`part_${partId}_override`)?.value === "1" ||
      (!field(`part_${partId}_override`) && btn.dataset.override === "1");
    layer.partWidth = ownWidth;
    layer.override = pinned && ownWidth !== null;

    layer.el.src = btn.dataset.src;
    layer.el.classList.remove("hidden");
    apply(layer);
    if (layer === selected) {
      placeHandles(layer);
    }
    rememberPreview(partId);
  });

  /** `?preview=<partId>`: which variant the canvas is showing right now. */
  function rememberPreview(partId) {
    const url = new URL(window.location.href);
    if (partId) url.searchParams.set("preview", partId);
    else url.searchParams.delete("preview");
    window.history.replaceState(null, "", url);
  }

  // A swapped/loaded image may report a different intrinsic size.
  for (const layer of layers) {
    layer.el.addEventListener("load", () => {
      apply(layer);
      if (layer === selected) placeHandles(layer);
    });
  }

  // --- save guard -------------------------------------------------------

  const clearDirty = () => {
    dirty = false;
    saving = false;
    delete form.dataset.dirty;
  };

  // Keep pending edits mirrored into the request, but do not mark clean until
  // the server confirms the save (a failed request must stay retryable).
  form.addEventListener("submit", () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    syncOrderField();
    if (dirty) {
      saving = true;
      savingRevision = revision;
    }
  });

  // The save is an HTMX request now: the page never reloads, so clear the
  // "unsaved" markers when the server confirms. Changes made while a save was
  // in flight bump `revision`, so they are saved again instead of being dropped.
  document.addEventListener("cosign:saved-scope", (event) => {
    const detail = event.detail?.value ?? event.detail ?? {};
    if (detail.scope !== "layout" && detail.scope !== "order") return;
    saving = false;
    const confirmed = detail.revision !== undefined ? Number(detail.revision) : savingRevision;
    if (revision !== confirmed) {
      scheduleSave();
      return;
    }
    clearTimeout(saveTimer);
    saveTimer = null;
    clearDirty();
    saveBar?.classList.add("hidden");
    saveBar?.classList.remove("flex");
  });

  form.addEventListener("htmx:afterRequest", (event) => {
    if (event.detail?.successful) {
      saving = false;
      return;
    }
    // Leave dirty=true so the next edit (or Ctrl+S) retries.
    saving = false;
    window.cosignToast?.("Save failed. Press Ctrl+S to retry.", "error");
  });

  // Ctrl/Cmd + S saves immediately instead of opening the browser page dialog.
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    if (event.repeat || saving) return;
    if (!save()) window.cosignToast?.("Nothing to save");
  });

  // Any order change marks the same save state as a layout drag.
  document.addEventListener("cosign:order-changed", () => {
    markDirty();
  });
  window.cosignLayoutSave = {
    revision: () => revision,
    syncOrderField,
    /** Stop the pending auto-save while another HTMX action carries the state. */
    pause() {
      clearTimeout(saveTimer);
      saveTimer = null;
    },
    /** The action failed: retry the autosave if edits are still pending. */
    resume() {
      if (dirty) scheduleSave();
    },
  };
  window.addEventListener("beforeunload", (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  if (layers.length > 0) select(layers[layers.length - 1]);
  saveBtn?.classList.add("opacity-50");

  /**
   * Called after an HTMX swap changes the default variant of a slot: the card
   * was re-rendered by the server, the canvas was not, so patch the layer here
   * (keeping the element identity, so drag state survives).
   */
  window.cosignCanvas = {
    /**
     * A new layer arrived without a page reload (drop / add layer): build its
     * <img> here so the existing drag state keeps working.
     */
    addLayer(detail) {
      if (!detail?.slotId || !detail.src) return;
      if (layers.some((l) => l.slotId === detail.slotId)) return;

      const img = document.createElement("img");
      img.dataset.layer = detail.slotKey;
      img.dataset.slot = detail.slotKey;
      img.dataset.slotId = detail.slotId;
      img.dataset.label = detail.label;
      img.dataset.partId = detail.partId ?? "";
      img.dataset.ax = detail.ax ?? 0.5;
      img.dataset.ay = detail.ay ?? 0.5;
      img.dataset.x = detail.slotX ?? 0.5;
      img.dataset.y = detail.slotY ?? 0.5;
      img.dataset.slotSize = detail.slotSize ?? "";
      img.dataset.partWidth = detail.width ?? "";
      img.dataset.override = detail.override ?? 0;
      img.src = detail.src;
      img.alt = detail.label || "";
      img.draggable = false;
      img.className = "absolute object-contain cursor-move select-none touch-none";
      img.style.zIndex = String(detail.zIndex ?? 0);
      compose.appendChild(img);

      const layer = {
        el: img,
        slotId: detail.slotId,
        slotKey: detail.slotKey,
        name: detail.label || detail.slotKey,
        partId: detail.partId ?? "",
        slotX: Number(detail.slotX ?? 0.5),
        slotY: Number(detail.slotY ?? 0.5),
        slotSize: detail.slotSize === null ? null : Number(detail.slotSize ?? NaN),
        partWidth: detail.width === null ? null : Number(detail.width ?? NaN),
        override: detail.override === 1,
        ax: Number(detail.ax ?? 0.5),
        ay: Number(detail.ay ?? 0.5),
        unitFallback:
          detail.naturalW && detail.naturalH
            ? (detail.naturalH / detail.naturalW) * (canvasW / canvasH)
            : 1,
      };
      layer.slotSize = Number.isFinite(layer.slotSize) ? layer.slotSize : null;
      layer.partWidth = Number.isFinite(layer.partWidth) ? layer.partWidth : null;
      layers.push(layer);
      img.addEventListener("load", () => apply(layer));
      apply(layer);
      select(layer);
    },

    /** A layer lost its last image (or was deleted): drop it from the canvas. */
    removeLayer(slotId) {
      const index = layers.findIndex((l) => l.slotId === slotId);
      if (index === -1) return;
      const [layer] = layers.splice(index, 1);
      layer.el.remove();
      if (selected === layer) {
        selected = null;
        hideHandles();
      }
    },

    setVariant(detail) {
      if (!detail?.slotKey) return;
      if (!detail.partId) {
        this.removeLayer(detail.slotId);
        return;
      }
      const layer =
        layers.find((l) => l.slotKey === detail.slotKey || (detail.slotId && l.slotId === detail.slotId)) ??
        null;
      // The card existed but no image was drawn yet (empty layer created via
      // "New layer"): the first upload has to create the canvas element.
      if (!layer) {
        this.addLayer(detail);
        return;
      }
      layer.partId = detail.partId;
      layer.ax = Number(detail.ax);
      layer.ay = Number(detail.ay);
      layer.partWidth = detail.width === null ? null : Number(detail.width);
      layer.slotSize = detail.slotSize === null ? null : Number(detail.slotSize);
      layer.override = detail.override === 1 && layer.partWidth !== null;
      if (detail.src) layer.el.src = detail.src;
      layer.el.classList.remove("hidden");
      apply(layer);
      if (layer === selected) {
        placeHandles(layer);
      }
      markPreviewed(layer.slotKey, detail.partId);
    },
  };
})();

// --- layer order list (run independently of the drag editor) -------------
(function () {
  const list = document.getElementById("layer-list");
  const orderForm = document.getElementById("order-form");
  const orderValue = document.getElementById("order-value");
  if (!list || !orderForm || !orderValue) return;

  const compose = document.getElementById("compose");

  const rows = () => [...list.querySelectorAll("li[data-slot-id]")];

  const markOrderDirty = () => {
    document.dispatchEvent(new (window.CustomEvent ?? CustomEvent)("cosign:order-changed"));
  };

  /**
   * The list is front-first, so the first row gets the highest z-index. Keeps
   * the numbers spaced by 10 and mirrors the change in the canvas preview.
   */
  function syncZ() {
    const items = rows();
    const total = items.length;
    items.forEach((row, index) => {
      const z = (total - 1 - index) * 10;
      const zLabel = row.querySelector("[data-z-label]");
      if (zLabel) zLabel.textContent = `z${z}`;
      const img = compose?.querySelector(`img[data-slot-id="${row.dataset.slotId}"]`);
      if (img) img.style.zIndex = String(z);
      const up = row.querySelector(".layer-up");
      const down = row.querySelector(".layer-down");
      if (up) up.disabled = index === 0;
      if (down) down.disabled = index === total - 1;
    });
    orderValue.value = items.map((row) => row.dataset.slotId).join(",");
  }

  let dragged = null;
  list.addEventListener("dragstart", (event) => {
    const row = event.target.closest("li[data-slot-id]");
    if (!row) return;
    dragged = row;
    row.classList.add("opacity-50");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", row.dataset.slotId);
  });
  list.addEventListener("dragend", () => {
    dragged?.classList.remove("opacity-50");
    dragged = null;
  });
  list.addEventListener("dragover", (event) => {
    if (!dragged) return;
    event.preventDefault();
    const row = event.target.closest("li[data-slot-id]");
    if (!row || row === dragged) return;
    // The strip is horizontal: compare on the X axis.
    const rect = row.getBoundingClientRect();
    const after = event.clientX > rect.left + rect.width / 2;
    list.insertBefore(dragged, after ? row.nextSibling : row);
    syncZ();
    markOrderDirty();
  });
  list.addEventListener("drop", (event) => event.preventDefault());

  list.addEventListener("click", (event) => {
    const button = event.target.closest(".layer-up, .layer-down");
    if (!button) return;
    const row = button.closest("li[data-slot-id]");
    if (!row) return;
    if (button.classList.contains("layer-up")) {
      if (row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
    } else if (row.nextElementSibling) {
      list.insertBefore(row.nextElementSibling, row);
    }
    syncZ();
    markOrderDirty();
  });

  // Normalise once on load, and again whenever HTMX appends chips.
  syncZ();
  window.cosignOrderSync = syncZ;
  document.addEventListener("htmx:afterSwap", () => syncZ());
  document.addEventListener("htmx:oobAfterSwap", () => syncZ());
})();

// --- keep pending edits when a quick action is submitted -----------------
//
// Every form on the builder page (lock, upload, delete, reorder, …) is a plain
// form POST that reloads the page. Without this, clicking "Unlock" in the
// middle of arranging layers would throw the unsaved drags away. Instead the
// hidden layout + order fields are mirrored into whichever form is submitting,
// so the controller saves the arrangement and the action in the same request.
(function () {
  const layoutForm = document.getElementById("layout-form");
  if (!layoutForm) return;
  const orderValue = document.getElementById("order-value");

  const mirror = (form) => {
    // Order lives in the layout form too: refresh it before copying so a quick
    // action never sends a stale stack.
    window.cosignLayoutSave?.syncOrderField?.();
    for (const input of layoutForm.querySelectorAll('input[type="hidden"][name]')) {
      const existing = form.querySelector(`input[name="${CSS.escape(input.name)}"]`);
      if (existing) {
        if (existing !== input) existing.value = input.value;
        continue;
      }
      const clone = document.createElement("input");
      clone.type = "hidden";
      clone.name = input.name;
      clone.value = input.value;
      form.appendChild(clone);
    }
    if (orderValue?.name && !form.querySelector('input[name="order"]')) {
      const clone = document.createElement("input");
      clone.type = "hidden";
      clone.name = "order";
      clone.value = orderValue.value;
      form.appendChild(clone);
    }
  };

  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!form || form.tagName !== "FORM") return;
      if (form === layoutForm || form.id === "order-form") return;
      mirror(form);
    },
    true
  );

  // The action request saves the mirrored layout + order too; pause the
  // autosave while it runs and remember which revision it carries, so a
  // successful action clears dirty state without writing the layout twice.
  document.addEventListener("htmx:beforeRequest", (event) => {
    const elt = event.detail?.elt;
        if (layoutForm.dataset.dirty !== "1") return;
    // The form event has already mirrored the fields by now (capture phase);
    // pause the autosave and remember the revision this request carries.
    window.cosignLayoutSave?.pause?.();
    elt.dataset.mirrorRevision = String(window.cosignLayoutSave?.revision?.() ?? "");
  });

  document.addEventListener("htmx:afterRequest", (event) => {
    const elt = event.detail?.elt;
    if (!elt || !elt.dataset || elt.dataset.mirrorRevision === undefined) return;
    const revision = Number(elt.dataset.mirrorRevision);
    delete elt.dataset.mirrorRevision;
    if (!event.detail?.successful) {
      window.cosignLayoutSave?.resume?.();
      return;
    }
    document.dispatchEvent(
      new (window.CustomEvent ?? CustomEvent)("cosign:saved-scope", {
        detail: { value: { scope: "layout", revision } },
      })
    );
  });
})();

// --- drag & drop images onto the canvas ----------------------------------
//
// Dropping a file creates a layer named after the file (server-side), so a
// beginner never has to think about "slots" or percentages.
(function () {
  const compose = document.querySelector("[data-drop-target]");
  const form = document.getElementById("drop-form");
  const input = document.getElementById("drop-input");
  if (!compose || !form || !input) return;

  const highlight = (on) => {
    compose.classList.toggle("border-studio-gold", on);
    compose.classList.toggle("bg-studio-gold-soft", on);
    compose.classList.toggle("border-slate-300", !on);
  };

  const isFileDrag = (event) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  compose.addEventListener("dragenter", (event) => {
    if (!isFileDrag(event)) return; // layer-list reordering is not a file drop
    event.preventDefault();
    highlight(true);
  });
  compose.addEventListener("dragover", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    highlight(true);
  });
  compose.addEventListener("dragleave", (event) => {
    if (event.target === compose) highlight(false);
  });
  compose.addEventListener("drop", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    highlight(false);
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    input.files = files;
    form.requestSubmit();
  });
  // One visible button opens the picker; choosing files uploads immediately.
  const pick = document.getElementById("drop-pick");
  pick?.addEventListener("click", () => input.click());

  // Clear the hidden input after the request so picking the same file again
  // still fires a change/submit.
  form.addEventListener("htmx:afterRequest", () => {
    input.value = "";
  });
})();

// --- auto-submit any HTMX file picker once files are chosen ---------------
//
// Both the canvas drop form and the "Add images" card form submit themselves
// when the picker closes, so uploading is pick → done (the Upload button stays
// for the no-JS path).
document.addEventListener("change", (event) => {
  const input = event.target;
  if (!input || input.tagName !== "INPUT" || input.type !== "file") return;
  if (!input.files || input.files.length === 0) return;
  const form = input.closest("form[hx-post]");
  if (!form || !form.hasAttribute("hx-encoding")) return;
  form.requestSubmit();
});

// --- rename a layer in place (delegated: cards get re-rendered by HTMX) ----
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-rename-toggle]");
  if (!button) return;
  const card = button.closest("section");
  const form = card?.querySelector("[data-rename-form]");
  if (!form) return;
  const isHidden = form.classList.contains("hidden");
  form.classList.toggle("hidden", !isHidden);
  form.classList.toggle("flex", isHidden);
  if (isHidden) form.querySelector('input[name="label"]')?.focus();
});

// HTMX responses carry the new default in an HX-Trigger event.
document.addEventListener("cosign:variant", (event) => {
  const detail = event.detail?.value ?? event.detail;
  window.cosignCanvas?.setVariant(detail);
  // A previously empty layer may not have had a strip chip yet.
  if (detail?.slotId && detail?.partId) addChip(detail);
  // The server just decided what the layer shows; drop a stale ?preview.
  const url = new URL(window.location.href);
  if (url.searchParams.has("preview")) {
    url.searchParams.delete("preview");
    window.history.replaceState(null, "", url);
  }
});

// --- chips in the front/back strip ---------------------------------------
//
// htmx cannot append an element via OOB (non-inline swaps keep only the
// children), so a chip created after page load is cloned from a <template>.
function addChip(layer) {
  const template = document.getElementById("layer-chip-template");
  const list = document.getElementById("layer-list");
  if (!template || !list || !layer?.slotId) return;
  if (document.getElementById("layer-chip-" + layer.slotId)) return;

  const chip = template.content.firstElementChild.cloneNode(true);
  chip.id = `layer-chip-${layer.slotId}`;
  chip.dataset.slotId = layer.slotId;
  const label = chip.querySelector("[data-chip-label]");
  if (label) label.textContent = layer.label || layer.slotKey || "";
  // New layers go on top, so their chip goes to the front (left edge).
  list.prepend(chip);
}

// A new layer (drop / "add layer") arrives with HX-Trigger: cosign:layers.
document.addEventListener("cosign:layers", (event) => {
  const detail = event.detail?.value ?? event.detail;
  const list = Array.isArray(detail) ? detail : detail ? [detail] : [];
  for (const layer of list) {
    window.cosignCanvas?.addLayer(layer);
    addChip(layer);
  }
  window.cosignOrderSync?.();
});

// The card is re-rendered by HTMX without knowing the client's preview, so
// re-mark whichever variant the canvas is showing.
document.addEventListener("htmx:afterSwap", () => {
  const previewId = new URL(window.location.href).searchParams.get("preview");
  if (!previewId) return;
  const button = document.querySelector(`.preview-pick[data-part-id="${previewId}"]`);
  if (!button) return;
  document
    .querySelectorAll(`.preview-pick[data-slot="${button.dataset.slot}"] img`)
    .forEach((img) => img.classList.remove("ring-2", "ring-studio-gold"));
  button.querySelector("img")?.classList.add("ring-2", "ring-studio-gold");
});

// --- cleanup after deletes ------------------------------------------------
//
// These run in addition to the server's OOB swaps: OOB is the declarative
// path, this is the guarantee (it also covers older browsers / partial
// failures), so the strip, the hidden fields and the canvas never go stale.

const detailOf = (event) => event.detail?.value ?? event.detail ?? {};

/** One image of a layer: drop its hidden layout fields. */
document.addEventListener("cosign:part-removed", (event) => {
  const detail = detailOf(event);
  if (detail.partId) document.getElementById(`part-inputs-${detail.partId}`)?.remove();
});

/** A layer lost its last image: the layer stays, the canvas loses the drawing. */
document.addEventListener("cosign:layer-empty", (event) => {
  const detail = detailOf(event);
  if (detail.slotId) window.cosignCanvas?.removeLayer(detail.slotId);
});

/** A layer was deleted: remove its card chip, hidden fields and canvas image. */
document.addEventListener("cosign:layer-removed", (event) => {
  const detail = detailOf(event);
  if (!detail.slotId) return;
  document.getElementById(`layer-chip-${detail.slotId}`)?.remove();
  document.getElementById(`slot-inputs-${detail.slotId}`)?.remove();
  for (const partId of detail.partIds ?? []) {
    document.getElementById(`part-inputs-${partId}`)?.remove();
  }
  window.cosignCanvas?.removeLayer(detail.slotId);
  // The strip changed, so rebuild the order value + arrows.
  window.cosignOrderSync?.();
});

// --- clear a form after a successful HTMX submit --------------------------
//
// The content is appended (the form itself is not re-rendered), so the browser
// keeps whatever was typed. Forms opt in with `data-reset-on-success`.
document.addEventListener("htmx:afterRequest", (event) => {
  const elt = event.detail?.elt;
  const form = elt?.closest?.("form[data-reset-on-success]");
  if (!form || !event.detail.successful) return;
  form.reset();
  form.querySelector('input[name="label"]')?.focus();
});
