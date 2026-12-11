// CoSign — vector customizer.
//
// The whole composition is already in the document (one <g data-slot data-part>
// per variant), so swapping a part is a display flip: no request, no re-render.
(function () {
  const compose = document.getElementById("compose-vector");
  if (!compose) return;

  const groupsOf = (slot) =>
    [...compose.querySelectorAll(`g[data-slot="${CSS.escape(slot)}"][data-part]`)];

  function select(slot, part) {
    for (const group of groupsOf(slot)) {
      const visible = group.getAttribute("data-part") === part;
      if (visible) group.removeAttribute("display");
      else group.setAttribute("display", "none");
    }
    document
      .querySelectorAll(`.vector-pick[data-slot-key="${CSS.escape(slot)}"]`)
      .forEach((button) => {
        const active = button.getAttribute("data-part") === part;
        button.classList.toggle("border-indigo-500", active);
        button.classList.toggle("bg-indigo-50", active);
        button.classList.toggle("border-slate-200", !active);
        button.classList.toggle("bg-slate-50", !active);
        button.setAttribute("aria-pressed", active ? "true" : "false");
      });
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest(".vector-pick");
    if (!button) return;
    const slot = button.getAttribute("data-slot-key");
    const part = button.getAttribute("data-part");
    if (!slot || !part) return;
    select(slot, part);
    // Shareable URL: ?head=Smiling&hair=Golden
    const url = new URL(window.location.href);
    url.searchParams.set(slot, part);
    window.history.replaceState(null, "", url);
  });

  // Download the composition as one SVG file.
  const exportLink = document.getElementById("export-svg");
  if (exportLink) {
    exportLink.addEventListener("click", () => {
      const svg = compose.querySelector("svg");
      if (!svg) return;
      const clone = svg.cloneNode(true);
      // strip hidden variants before exporting
      clone.querySelectorAll('[display="none"]').forEach((node) => node.remove());
      const blob = new Blob([clone.outerHTML], { type: "image/svg+xml" });
      exportLink.href = URL.createObjectURL(blob);
    });
  }
})();
