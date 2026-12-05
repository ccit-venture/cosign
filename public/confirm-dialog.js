// CoSign — standard confirmation dialog (`<dialog>` in views/partials).
//
// Three ways in, one look:
//   - HTMX forms with hx-confirm  → the native browser popup is replaced
//   - plain forms with data-confirm
//   - window.cosignConfirm(message, label) for ad-hoc use
//
// Without JavaScript the forms simply submit, exactly like before.
(function () {
  const dialog = document.getElementById("confirm-dialog");
  if (!dialog || typeof dialog.showModal !== "function") {
    // Very old browser: fall back to the native dialog so nothing breaks.
    window.cosignConfirm = (message) => Promise.resolve(window.confirm(message || "Are you sure?"));
    return;
  }

  const messageEl = document.getElementById("confirm-message");
  const okButton = document.getElementById("confirm-ok");
  const defaultLabel = okButton ? okButton.textContent : "Delete";
  let resolveCurrent = null;

  function ask(message, label) {
    if (messageEl) messageEl.textContent = message || "Are you sure?";
    if (okButton) okButton.textContent = label || defaultLabel;
    return new Promise((resolve) => {
      resolveCurrent = resolve;
      dialog.returnValue = "";
      dialog.showModal();
    });
  }

  dialog.addEventListener("close", () => {
    const confirmed = dialog.returnValue === "confirm";
    const resolve = resolveCurrent;
    resolveCurrent = null;
    if (resolve) resolve(confirmed);
  });

  // Click on the backdrop cancels.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close("cancel");
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") dialog.close("cancel");
  });

  window.cosignConfirm = ask;

  // 1) HTMX: replace htmx's native confirm().
  document.addEventListener("htmx:confirm", (event) => {
    if (!event.detail || !event.detail.question) return;
    event.preventDefault();
    ask(event.detail.question).then((ok) => {
      if (ok) event.detail.issueRequest(true);
    });
  });

  // 2) Plain forms: <form data-confirm="…">
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target?.closest?.("form[data-confirm]");
      if (!form) return;
      event.preventDefault();
      ask(form.dataset.confirm).then((ok) => {
        if (ok) form.submit();
      });
    },
    true
  );
})();
