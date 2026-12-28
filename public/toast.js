// CoSign — standard toast (bottom-centre).
//
//   window.cosignToast("Position saved")
//   HX-Trigger: {"cosign:saved": {"message": "Position saved", "scope": "layout"}}
//
// Anything that still uses the flash cookie keeps working; this is only for
// actions that must not reload the page.
(function () {
  const host = document.getElementById("toast");
  const messageEl = document.getElementById("toast-message");
  const iconEl = document.getElementById("toast-icon");
  if (!host || !messageEl) return;

  let timer = null;

  function hide() {
    host.classList.add("hidden");
    host.classList.remove("flex", "animate-toast-in");
  }

  function toast(message, type = "success") {
    if (!message) return;
    messageEl.textContent = message;
    if (iconEl) {
      iconEl.className =
        type === "error"
          ? "bx bx-error-circle text-base text-rose-300"
          : "bx bx-check-circle text-base text-studio-gold";
    }
    host.classList.remove("hidden");
    host.classList.add("flex", "animate-toast-in");
    clearTimeout(timer);
    timer = setTimeout(hide, 2600);
  }

  window.cosignToast = toast;

  // Server-driven: {"cosign:saved": {"message": "…", "scope": "layout"}}
  document.addEventListener("cosign:saved", (event) => {
    const detail = event.detail?.value ?? event.detail ?? {};
    toast(detail.message || "Saved");
    // Let other scripts clear their "unsaved" state.
    if (detail.scope) {
      document.dispatchEvent(
        new CustomEvent("cosign:saved-scope", { detail: { value: detail } })
      );
    }
  });

  // Partial failures that still keep the page: {"cosign:toast": {"message": "…", "type": "error"}}
  document.addEventListener("cosign:toast", (event) => {
    const detail = event.detail?.value ?? event.detail ?? {};
    toast(detail.message, detail.type || "error");
  });
})();
