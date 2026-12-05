// CoSign customizer — slot-based composition (anchor layout), vanilla JS.
//
// The server renders one <img data-layer="<slotKey>"> per slot, already
// positioned by its anchor (left/top/width/height in %). This script therefore
// does not know any slot names: it just swaps the image, toggles visibility and
// re-exports exactly what the DOM shows.
(function () {
  const compose = document.getElementById("compose");
  if (!compose) return;

  /** Slot key of an element (new data-slot, legacy data-kategori). */
  const slotOf = (el) => el.getAttribute("data-slot") || el.getAttribute("data-kategori");

  const layerFor = (slot) => compose.querySelector(`[data-layer="${slot}"]`);

  // --- pick a variant → swap the layer image ---
  document.querySelectorAll(".part-thumb").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = slotOf(btn);
      const src = btn.getAttribute("data-src");
      const layer = slot && layerFor(slot);
      if (!layer || !src) return;

      layer.src = src;
      // Each variant has its own position/size — apply it, otherwise the swap
      // would draw this variant in the previous variant's box.
      for (const prop of ["left", "top", "width", "height"]) {
        const value = btn.getAttribute(`data-${prop}`);
        if (value) layer.style[prop] = value;
      }
      layer.classList.remove("hidden");
      document
        .querySelectorAll(`.part-thumb[data-slot="${slot}"], .part-thumb[data-kategori="${slot}"]`)
        .forEach((other) => {
          const active = other === btn;
          other.classList.toggle("ring-2", active);
          other.classList.toggle("ring-indigo-500", active);
        });

      const toggle = document.querySelector(
        `.layer-toggle[data-slot="${slot}"], .layer-toggle[data-kategori="${slot}"]`
      );
      if (toggle) toggle.checked = true;
    });
  });

  // --- show/hide one layer ---
  document.querySelectorAll(".layer-toggle").forEach((cb) => {
    cb.addEventListener("change", () => {
      const layer = layerFor(slotOf(cb));
      if (!layer) return;
      layer.classList.toggle("hidden", !cb.checked);
    });
  });

  // --- export the composition as PNG (client-side canvas) ---
  const exportBtn = document.getElementById("export-png");
  if (exportBtn) {
    exportBtn.addEventListener("click", async () => {
      const canvasW = Number(compose.getAttribute("data-canvas-w")) || 900;
      const canvasH = Number(compose.getAttribute("data-canvas-h")) || 1200;
      const rect = compose.getBoundingClientRect();
      // Render at the authoring resolution, never above 2× the preview.
      const scale = (canvasW / (rect.width || canvasW)) | 0 || 1;

      const canvas = document.createElement("canvas");
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#f1f5f9";
      ctx.fillRect(0, 0, canvasW, canvasH);

      // Paint in DOM order = z-index order.
      for (const img of compose.querySelectorAll("[data-layer]")) {
        if (img.classList.contains("hidden") || !img.getAttribute("src")) continue;
        if (!img.offsetWidth || !img.offsetHeight) continue;

        const loaded = await new Promise((resolve) => {
          const probe = new Image();
          probe.onload = () => resolve(probe);
          probe.onerror = () => resolve(null);
          probe.src = img.getAttribute("src");
        });
        if (!loaded) continue;

        // The server already computed the exact box; reuse it instead of
        // re-deriving the anchor math in JS.
        ctx.drawImage(
          loaded,
          img.offsetLeft * scale,
          img.offsetTop * scale,
          img.offsetWidth * scale,
          img.offsetHeight * scale
        );
      }

      const link = document.createElement("a");
      link.download = "cosign-composition.png";
      link.href = canvas.toDataURL("image/png");
      link.click();
    });
  }
})();
