// Runs in every frame before its own scripts, see `enable_pinch_events`. The
// app zooms books and images itself, so WebView2 must not zoom the whole page:
// not on a touchpad pinch or Ctrl+wheel, and not on a touchscreen pinch, which
// also takes the fingers away from the app.
window.addEventListener('wheel', (event) => event.ctrlKey && event.preventDefault(), {
  capture: true,
  passive: false,
});
(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('html { touch-action: pan-x pan-y }');
  document.adoptedStyleSheets.push(sheet);
})();
