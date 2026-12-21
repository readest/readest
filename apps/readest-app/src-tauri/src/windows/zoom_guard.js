// Runs in every frame before its own scripts. The windows are created with
// WebView2's zoom on, since it drops touchpad pinches otherwise (#9107). The app
// zooms books and images itself, so here WebView2 is kept from zooming the app.
(() => {
  const topOrigin = [...location.ancestorOrigins].at(-1) ?? window.origin;
  // The windows that show other sites are created with the zoom off.
  if (!/^https?:\/\/(tauri\.)?localhost(:\d+)?$/.test(topOrigin)) return;

  // Ctrl+wheel, which a touchpad pinch arrives as.
  window.addEventListener('wheel', (event) => event.ctrlKey && event.preventDefault(), {
    capture: true,
    passive: false,
  });

  // Ctrl+0, Ctrl+Plus and Ctrl+Minus by key code, as WebView2 reads them on
  // every keyboard layout. AltGr comes with Ctrl and Alt, and types characters.
  const ZOOM_KEYS = [48, 96, 107, 109, 187, 189];
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.ctrlKey && !event.altKey && ZOOM_KEYS.includes(event.keyCode)) {
        event.preventDefault();
      }
    },
    { capture: true },
  );

  // A touchscreen pinch, which would also take the fingers from the reader.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('html { touch-action: pan-x pan-y }');
  document.adoptedStyleSheets.push(sheet);

  // That turns the browser's two-finger scroll off too, so two fingers scroll
  // here, by as far as the middle between them goes.
  const fingers = new Map();
  const rest = { x: 0, y: 0 };
  let frame = 0;
  const parentOf = (node) =>
    node.assignedSlot ?? node.parentNode ?? node.host ?? node.defaultView?.frameElement;
  const scroll = (target, left, top) => {
    for (let node = target; node; node = parentOf(node)) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const isRoot = node === node.ownerDocument.documentElement;
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      // It had no two-finger scroll to begin with, or has its own.
      if (!isRoot && !/auto|manipulation|pinch-zoom/.test(style.touchAction)) return;
      const scrolls = isRoot ? /auto|scroll|visible/ : /auto|scroll/;
      const { scrollLeft, scrollTop } = node;
      // foliate-paginator's own scrollBy takes other arguments.
      Element.prototype.scrollBy.call(node, {
        left: scrolls.test(style.overflowX) ? left : 0,
        top: scrolls.test(style.overflowY) ? top : 0,
        behavior: 'instant',
      });
      if (node.scrollLeft !== scrollLeft || node.scrollTop !== scrollTop) return;
    }
  };
  const onPointer = (type, listener) =>
    window.addEventListener(type, (event) => event.pointerType === 'touch' && listener(event), {
      capture: true,
    });
  onPointer('pointerdown', (event) => {
    if (event.isPrimary) fingers.clear();
    fingers.set(event.pointerId, event);
    rest.x = rest.y = 0;
  });
  onPointer('pointermove', (event) => {
    const last = fingers.get(event.pointerId);
    if (!last) return;
    fingers.set(event.pointerId, event);
    if (fingers.size !== 2) return;
    rest.x += (last.screenX - event.screenX) / 2;
    rest.y += (last.screenY - event.screenY) / 2;
    // Once both have moved: one after the other, a pinch would scroll at an edge.
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      // Whole pixels only: the browser would round the fractions of slow moves away.
      const [left, top] = [Math.trunc(rest.x), Math.trunc(rest.y)];
      rest.x -= left;
      rest.y -= top;
      if (left || top) scroll(event.target, left, top);
    });
  });
  // The browser cancels the fingers it scrolls with itself.
  const lift = (event) => fingers.delete(event.pointerId);
  onPointer('pointerup', lift);
  onPointer('pointercancel', lift);
})();
