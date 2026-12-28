// Makes wide/tall block content (tables, code blocks, equations) scroll inside the
// reading column and gives scroll boxes priority when routing touch/wheel gestures.
// The matching CSS lives in getLayoutStyles()
// in ./style.ts and keys off these class names.

export const SCROLL_WRAPPER_CLASS = 'scroll-wrapper';
// Marks a wrapped table that fits its column: the wrapper drops to overflow:visible
// (not a scroll container — never clips, never captures gestures). A wider table
// keeps the default overflow:auto and scrolls. Toggled by updateTableFit.
export const SCROLL_WRAPPER_FIT_CLASS = 'scroll-wrapper-fit';
// Only the wrapper that applyScrollableStyle injects (around tables and display
// equations), or the display <math> in it, captures swipe/wheel gestures so
// scrolling it doesn't turn the page. pre/code and inline math aren't routed.
// Chromium clamps a display <math> to the column (style.ts) and scrolls it itself,
// so its wrapper measures as fit; in WebKit the overflow reaches the wrapper.
const SCROLLABLE_SELECTOR = `.${SCROLL_WRAPPER_CLASS}, .${SCROLL_WRAPPER_CLASS} > math`;
const SCROLL_WRAPPER_TOLERANCE_PX = 4;
const TOUCH_SLOP_PX = 8;
// Set on <html> when links get an enlarged hit area (applyLinkHitArea in ./style.ts),
// which reaches this far past each link.
export const LINK_HIT_AREA_CLASS = 'link-hit-area';
export const LINK_HIT_AREA_PX = 10;
const SCROLL_WRAPPER_TOUCH_SCROLL_FLAG = 'data-readest-scroll-wrapper-touch-scroll';

const canScrollX = (el: Element) => el.scrollWidth - el.clientWidth > SCROLL_WRAPPER_TOLERANCE_PX;
const canScrollY = (el: Element) => {
  if (el.scrollHeight - el.clientHeight <= SCROLL_WRAPPER_TOLERANCE_PX) return false;
  // Chromium sizes a <math> to its glyphs but counts the math font's taller line as
  // overflow: a few pixels that grow with the font size (#9865). Only an equation
  // clamped to the page by max-height (style.ts) has more to scroll to.
  if (el.localName !== 'math') return true;
  const maxHeight = Number.parseFloat(getComputedStyle(el).maxHeight);
  return el.clientHeight >= maxHeight - SCROLL_WRAPPER_TOLERANCE_PX;
};

/**
 * Nearest scroll box (table/equation wrapper, or display <math>) that can actually scroll
 * the gesture, or null. Walks up so a non-scrollable inner match (inline <code>, a
 * <pre><code> whose <pre> is the real scroller) doesn't shadow a scrollable
 * ancestor (e.g. a wide table wrapping that code).
 *
 * This module runs in the top-window realm but `target` comes from the iframe's
 * realm, so `target instanceof Element` is always false here — duck-type on
 * `closest` instead so the lookup works across realms.
 */
export const findScrollableBox = (target: EventTarget | null): HTMLElement | null => {
  if (!target || !('closest' in target)) return null;
  let el: Element | null = (target as Element).closest(SCROLLABLE_SELECTOR);
  while (el) {
    // A fit wrapper is overflow:visible and can't scroll, whatever its scroll sizes say.
    const fits = el.classList.contains(SCROLL_WRAPPER_FIT_CLASS);
    // Either axis: a tall code block scrolls vertically though it fits horizontally.
    if (!fits && (canScrollX(el) || canScrollY(el))) return el as HTMLElement;
    el = el.parentElement?.closest(SCROLLABLE_SELECTOR) ?? null;
  }
  return null;
};

/**
 * By default a scroll box owns swipes along each of its scrollable axes,
 * including at an edge. Swipes along any other axis reach the paginator.
 */
export const shouldTableScrollConsumeTouch = (
  wrapper: HTMLElement,
  dx: number,
  dy: number,
): boolean => {
  if (Math.abs(dx) > Math.abs(dy)) return Math.abs(dx) >= TOUCH_SLOP_PX && canScrollX(wrapper);
  return Math.abs(dy) >= TOUCH_SLOP_PX && canScrollY(wrapper);
};

/** Finger direction that leaves a full-page table at its current horizontal edge. */
const getFullPageTableExitDirection = (wrapper: HTMLElement): number => {
  const doc = wrapper.ownerDocument;
  if (
    !doc.body?.classList.contains('paginated-mode') ||
    !wrapper.firstElementChild?.matches('table') ||
    !canScrollX(wrapper) ||
    !canScrollY(wrapper)
  ) {
    return 0;
  }
  const style = doc.defaultView?.getComputedStyle(wrapper);
  const pageHeight = Number.parseFloat(style?.getPropertyValue('--available-height') ?? '');
  if (
    !(pageHeight > 0) ||
    wrapper.getBoundingClientRect().height < pageHeight - SCROLL_WRAPPER_TOLERANCE_PX
  ) {
    return 0;
  }

  const extent = wrapper.scrollWidth - wrapper.clientWidth;
  // Modern browsers expose negative scrollLeft toward the left of an RTL box.
  const rtl = style?.direction === 'rtl';
  if (wrapper.scrollLeft <= (rtl ? -extent : 0) + 1) return 1;
  if (wrapper.scrollLeft >= (rtl ? 0 : extent) - 1) return -1;
  return 0;
};

/**
 * A wheel/trackpad along a box's scrollable axis scrolls the box and never turns
 * the page, even at the edge — so trackpad momentum (or wheeling past the end of a
 * code block) can't chain into a page turn. The box owns that axis.
 */
export const shouldTableScrollConsumeWheel = (
  wrapper: HTMLElement,
  deltaX: number,
  deltaY: number,
): boolean => {
  if (Math.abs(deltaX) > Math.abs(deltaY)) return canScrollX(wrapper);
  return canScrollY(wrapper);
};

/**
 * Capture-phase touch + wheel routing so foliate's paginator and readest's wheel
 * pagination do not steal scrolls over a scroll box. Attached once per iframe document.
 */
export const applyTableTouchScroll = (document: Document) => {
  const root = document.documentElement;
  if (root.getAttribute(SCROLL_WRAPPER_TOUCH_SCROLL_FLAG) === 'true') return;
  root.setAttribute(SCROLL_WRAPPER_TOUCH_SCROLL_FLAG, 'true');

  let touchStartX = 0;
  let touchStartY = 0;
  let activeWrapper: HTMLElement | null = null;
  let exitDirection = 0;
  let swipeStaysInTable: boolean | undefined;

  const onTouchStart = (e: TouchEvent) => {
    activeWrapper = findScrollableBox(e.target);
    exitDirection =
      activeWrapper && e.touches.length === 1 ? getFullPageTableExitDirection(activeWrapper) : 0;
    swipeStaysInTable = undefined;
    if (!activeWrapper) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    touchStartX = touch.screenX;
    touchStartY = touch.screenY;
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!activeWrapper) return;
    if (!activeWrapper.contains(e.target as Node)) return;

    const touch = e.changedTouches[0];
    if (!touch) return;

    const dx = touch.screenX - touchStartX;
    const dy = touch.screenY - touchStartY;
    if (exitDirection) {
      // Decide once per swipe, so a drag inside the table cannot turn a page
      // when it reaches an edge or reverses direction before release.
      if (
        swipeStaysInTable === undefined &&
        Math.max(Math.abs(dx), Math.abs(dy)) >= TOUCH_SLOP_PX
      ) {
        swipeStaysInTable = Math.abs(dx) <= Math.abs(dy) || Math.sign(dx) !== exitDirection;
      }
      if (swipeStaysInTable !== false) e.stopImmediatePropagation();
      return;
    }
    if (!shouldTableScrollConsumeTouch(activeWrapper, dx, dy)) return;

    e.stopImmediatePropagation();
  };

  const onTouchEnd = () => {
    activeWrapper = null;
  };

  // Trackpad / mouse wheel over a scroll box generates wheel events (not touch).
  // foliate has no wheel handler, but readest forwards iframe wheel events to
  // pagination (see handleWheel -> 'iframe-wheel'), so a wheel over a scrollable box
  // would both scroll the box and turn the page.
  const onWheel = (e: WheelEvent) => {
    const wrapper = findScrollableBox(e.target);
    if (!wrapper) return;
    if (!shouldTableScrollConsumeWheel(wrapper, e.deltaX, e.deltaY)) return;
    // Native overflow scrolling of the box still happens (no preventDefault);
    // we only stop pagination from also acting on this wheel.
    e.stopImmediatePropagation();
  };

  const opts = { capture: true, passive: false } as const;
  document.addEventListener('touchstart', onTouchStart, opts);
  document.addEventListener('touchmove', onTouchMove, opts);
  document.addEventListener('touchend', onTouchEnd, opts);
  document.addEventListener('touchcancel', onTouchEnd, opts);
  document.addEventListener('wheel', onWheel, { capture: true, passive: true });
};

/**
 * A display equation: a <math> that is explicitly display="block", or that is the
 * sole content of its nearest block container, possibly through a chain of inline
 * wrappers that are themselves sole children (<div><span><math/></span></div>).
 * Those need a scroll wrapper. An inline <math> sitting among text must be left
 * alone so it keeps flowing with the text, even when it is the only child of an
 * inline <span> (how DITA/MathType exports mark every inline formula, #480): a
 * block wrapper there breaks the line and indents the formula.
 */
const isDisplayMath = (math: Element, win: Window | null): boolean => {
  if (math.getAttribute('display') === 'block') return true;
  let el: Element = math;
  for (;;) {
    const parent = el.parentElement;
    if (!parent) return false;
    for (const node of parent.childNodes) {
      if (node === el) continue;
      if (node.nodeType === Node.ELEMENT_NODE) return false;
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return false;
    }
    if (!win?.getComputedStyle(parent).display.startsWith('inline')) return true;
    el = parent;
  }
};

/**
 * Wrap each table — and each display equation — in a horizontally-scrollable
 * container so content wider than the column scrolls instead of overflowing the
 * page. A box that fits is marked fit (overflow:visible — not a scroll container).
 *
 * Math needs the wrapper as well as overflow on the <math> itself: WebKit's <math>
 * box reports scrollWidth === clientWidth even when its content overflows, so it
 * can't scroll on its own — but the wrapping <div>'s scrollWidth does reflect the
 * overflow. Chromium's <math> scrolls itself, and findScrollableBox routes to it.
 */
export const applyScrollableStyle = (document: Document) => {
  const win = document.defaultView;
  const wrap = (el: Element) => {
    const parent = el.parentElement;
    if (!parent || parent.classList.contains(SCROLL_WRAPPER_CLASS)) return;
    const wrapper = document.createElement('div');
    wrapper.className = SCROLL_WRAPPER_CLASS;
    // cfi-skip keeps this layout-only wrapper out of CFIs: the wrapped element and
    // its descendants keep the same CFI they had before wrapping, so existing
    // highlights/bookmarks inside a table or equation still resolve.
    wrapper.setAttribute('cfi-skip', '');
    parent.insertBefore(wrapper, el);
    wrapper.appendChild(el);
    hoistNegativeMargins(el, wrapper, win);
    decideTableFit(wrapper, win);
  };
  // skip the hidden placeholders of a chunked section (foliate-js section-chunks.js)
  document.querySelectorAll('table:not([data-foliate-chunk])').forEach(wrap);
  document.querySelectorAll('math').forEach((math) => {
    if (isDisplayMath(math, win)) wrap(math);
  });
};

/**
 * Move any NEGATIVE margins from the wrapped element onto the wrapper, zeroing
 * them on the element. The wrapper is an overflow:auto clip box; a negative
 * margin on the element pulls its content past the box edge, where overflow
 * clips it — a decorative TOC laid out with nested tables (`margin: -1em`) had
 * the top half of its heading cut off this way (#4439). Hoisting keeps the box
 * in the same place while letting the element sit flush inside it. Positive and
 * auto margins are left alone, so a genuinely over-wide table still counts as
 * overflowing and a centered table stays centered.
 */
const MARGIN_SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const;
const hoistNegativeMargins = (
  el: Element,
  wrapper: HTMLElement,
  win: (Window & typeof globalThis) | null,
) => {
  if (!win) return;
  const style = (el as HTMLElement).style;
  if (!style) return;
  const computed = win.getComputedStyle(el);
  for (const side of MARGIN_SIDES) {
    const prop = `margin${side}` as 'marginTop';
    const value = computed[prop];
    if (parseFloat(value) < 0) {
      wrapper.style[prop] = value;
      style[prop] = '0px';
    }
  }
};

/**
 * Toggle SCROLL_WRAPPER_FIT_CLASS: a table within tolerance of its column fits
 * (overflow:visible — not a scroll container), a wider one stays overflow:auto.
 *
 * A link's enlarged hit area is an absolutely positioned box that counts in the
 * wrapper's scrollWidth, so a right-aligned link in the last column made a table
 * that fits scroll by a few pixels (#6857). Overflow no wider than that hit area
 * still fits when the table's own box is within the column.
 */
export const updateTableFit = (wrapper: HTMLElement) => {
  const overflow = wrapper.scrollWidth - wrapper.clientWidth;
  wrapper.classList.toggle(
    SCROLL_WRAPPER_FIT_CLASS,
    overflow <= SCROLL_WRAPPER_TOLERANCE_PX || overflowIsLinkHitArea(wrapper, overflow),
  );
};

// The overflow is a link's hit area when hit areas are on, the table itself fits,
// and a link's hit area reaches past the wrapper's edge by that much.
const overflowIsLinkHitArea = (wrapper: HTMLElement, overflow: number) => {
  if (overflow > LINK_HIT_AREA_PX + SCROLL_WRAPPER_TOLERANCE_PX) return false;
  if (!wrapper.ownerDocument.documentElement.classList.contains(LINK_HIT_AREA_CLASS)) return false;
  const table = wrapper.querySelector<HTMLElement>(':scope > table');
  if (!table || table.offsetWidth - wrapper.clientWidth > SCROLL_WRAPPER_TOLERANCE_PX) return false;
  // Only overflow past the end edge scrolls: the right one, or the left one in RTL.
  const rtl = wrapper.ownerDocument.defaultView?.getComputedStyle(wrapper).direction === 'rtl';
  const left = wrapper.getBoundingClientRect().left + wrapper.clientLeft;
  const right = left + wrapper.clientWidth;
  return [...table.querySelectorAll('a')].some((a) => {
    const rect = a.getBoundingClientRect();
    const past = rtl ? left - rect.left : rect.right - right;
    return past + LINK_HIT_AREA_PX >= overflow - SCROLL_WRAPPER_TOLERANCE_PX;
  });
};

/**
 * Decide fit ONCE, after layout. applyScrollableStyle runs while the iframe is still
 * display:none (every width is 0), so the measurement must wait for layout — via a
 * ResizeObserver that disconnects on its first real measurement. It measures exactly
 * once and then never observes again, so it never fires during a page turn (a
 * *persistent* observer is what caused the #4391 relayerize storm).
 */
const decideTableFit = (wrapper: HTMLElement, win: (Window & typeof globalThis) | null) => {
  if (!win?.ResizeObserver) return; // no layout (jsdom): leave default (scrollable)
  const observer = new win.ResizeObserver(() => {
    if (wrapper.clientWidth <= 0) return; // not laid out yet
    updateTableFit(wrapper);
    observer.disconnect();
    remeasureAfterLateLayout(wrapper, win);
  });
  observer.observe(wrapper);
};

const FONT_POLL_MS = 100;
const FONT_POLL_MAX_MS = 10_000;

/**
 * The first measurement can land before a swapped-in web font or a decoded
 * image has widened the table (#6198): the cells measure in the fallback font,
 * the wrapper is marked fit, and once the real font arrives the table runs past
 * the column with overflow visible. Re-measure once the fonts settle and as each
 * image in the table loads — a bounded handful of checks, not a persistent
 * observer. `fonts.ready` is never touched: creating that promise crashes
 * WebContent on iOS <= 16 (#5654), so poll `fonts.status` like foliate does.
 */
const remeasureAfterLateLayout = (wrapper: HTMLElement, win: Window & typeof globalThis) => {
  const fonts = wrapper.ownerDocument.fonts;
  if (fonts?.status === 'loading') {
    const deadline = Date.now() + FONT_POLL_MAX_MS;
    const timer = win.setInterval(() => {
      if (fonts.status === 'loading' && Date.now() < deadline) return;
      win.clearInterval(timer);
      updateTableFit(wrapper);
    }, FONT_POLL_MS);
  }
  for (const img of Array.from(wrapper.querySelectorAll('img'))) {
    if (img.complete) continue;
    img.addEventListener('load', () => updateTableFit(wrapper), { once: true });
  }
};
