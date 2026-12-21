/* Applies the saved appearance before first paint to avoid a theme flash. External file so CSP can forbid inline scripts. */
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem("harness-appearance") || "null");
    var colors = { dark: "#0f1013", light: "#f3f4f7", midnight: "#0b1019", forest: "#0a0f16" };
    var sonido = { dark: "dark", light: "light", midnight: "glass", forest: "canto" };
    if (saved && colors[saved]) {
      document.documentElement.dataset.skin = saved;
      document.documentElement.dataset.theme = sonido[saved];
      document.querySelector('meta[name="theme-color"]').setAttribute("content", colors[saved]);
    }
  } catch (_) { /* localStorage may be unavailable in private windows. */ }
})();
