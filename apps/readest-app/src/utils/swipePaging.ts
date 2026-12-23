import { turnRowPage } from '@/utils/rowPaging';

// Less than the 8px a finger moves on Android before it scrolls: once it does, nothing stops it.
const SWIPE_PX = 7;
// Of a text taller than half a page, what a page repeats from the one before: more than a line.
const TEXT_OVERLAP_PX = 32;

let swipe: { x: number; y: number; target: Element; scroller?: Element } | null;

const isRoot = (el: Element) => el === document.scrollingElement;

/** The scroller a finger on `target` would scroll `direction` (1: on, -1: back), as browsers pick it. */
const findScroller = (target: Element, direction: number) => {
  for (let el: Element | null = target; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (/^(none|pan-x)$/.test(style.touchAction)) return;
    if (isRoot(el) ? style.overflowY !== 'hidden' : /auto|scroll/.test(style.overflowY)) {
      const left = direction > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
      if (left > 1) return el;
      if (/contain|none/.test(style.overscrollBehaviorY)) return;
    }
    if (style.position === 'fixed') return;
  }
  return;
};

/** The part of a scroller that shows, free of its sticky header and footer, in the window. */
const getPage = (scroller: Element) => {
  const { top, left } = isRoot(scroller) ? { top: 0, left: 0 } : scroller.getBoundingClientRect();
  let start = top + scroller.clientTop;
  let end = Math.min(start + scroller.clientHeight, window.innerHeight);
  start = Math.max(start, 0);
  let panel: Element | null = scroller;
  while (getComputedStyle(panel).position !== 'fixed') {
    panel = panel.parentElement;
    if (!panel || isRoot(panel)) break;
    if (getComputedStyle(panel).overflowY === 'visible') continue;
    const box = panel.getBoundingClientRect();
    start = Math.max(start, box.top);
    end = Math.min(end, box.bottom);
  }
  const x = left + scroller.clientLeft + scroller.clientWidth / 2;
  const stickyAt = (y: number) => {
    let el = document.elementFromPoint(x, y);
    while (el && el !== scroller && getComputedStyle(el).position !== 'sticky') {
      el = el.parentElement;
    }
    return el === scroller ? undefined : el?.getBoundingClientRect();
  };
  return { top: stickyAt(start + 1)?.bottom ?? start, bottom: stickyAt(end - 1)?.top ?? end };
};

/** The row, no taller than `limit`, or else the lines of text, that the edge of a page at `y` cuts. */
const getCutRow = (el: Element, y: number, limit: number): { top: number; bottom: number } => {
  for (const child of el.children) {
    const box = child.getBoundingClientRect();
    if (box.top < y - 1 && box.bottom > y + 1) {
      return box.height <= limit ? box : getCutRow(child, y, limit);
    }
  }
  const hasText = Array.from(el.childNodes).some(
    (node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim(),
  );
  const overlap = hasText ? Math.min(TEXT_OVERLAP_PX, limit) : 0;
  return { top: y - overlap, bottom: y + overlap };
};

/** Turns a scroller one page. The row its edge cut is whole on the next page. */
const turnPage = (scroller: Element, direction: number) => {
  if (scroller.querySelector('[data-page-row]')) {
    turnRowPage(scroller, direction);
    return;
  }
  // Virtuoso's rows overflow a wrapper as tall as the scroller.
  const rows = scroller.querySelector(':scope > [data-viewport-type="element"]') ?? scroller;
  const page = getPage(scroller);
  const limit = (page.bottom - page.top) / 2;
  const scrollBy = (top: number) => scroller.scrollBy({ top, behavior: 'instant' });
  if (direction < 0) {
    scrollBy(getCutRow(rows, page.top, limit).bottom - page.bottom);
    return;
  }
  const { top } = getCutRow(rows, page.bottom, limit);
  const start = scroller.scrollTop;
  scrollBy(top - page.top);
  // A header may stick only now, over that row.
  scrollBy(Math.min(0, top - (scroller.scrollTop - start) - getPage(scroller).top));
};

const handleStart = (event: TouchEvent) => {
  const { touches, target } = event;
  swipe =
    touches.length === 1 && target instanceof Element
      ? { x: touches[0]!.clientX, y: touches[0]!.clientY, target }
      : null;
};

const handleMove = (event: TouchEvent) => {
  if (!swipe) return;
  if (!swipe.scroller) {
    const dx = event.touches[0]!.clientX - swipe.x;
    const dy = event.touches[0]!.clientY - swipe.y;
    if (Math.hypot(dx, dy) < SWIPE_PX) return;
    const isSwipe = !event.defaultPrevented && Math.abs(dy) > Math.abs(dx);
    swipe.scroller = isSwipe ? findScroller(swipe.target, -dy) : undefined;
    if (!swipe.scroller) {
      swipe = null;
      return;
    }
  }
  if (event.cancelable) event.preventDefault();
};

const handleEnd = (event: TouchEvent) => {
  if (swipe?.scroller) {
    // Lite clicks where a finger lifts that scrolled nothing.
    event.preventDefault();
    const dy = event.changedTouches[0]!.clientY - swipe.y;
    if (Math.abs(dy) >= SWIPE_PX) turnPage(swipe.scroller, -Math.sign(dy));
  }
  swipe = null;
};

const handleCancel = () => {
  swipe = null;
};

/**
 * Whether a swipe turns the page of what it would scroll, for e-ink: such a screen is too slow to
 * follow a finger, and smears. Only the app's own pages and panels: a book's page is a document of
 * its own.
 */
export const setSwipePaging = (isOn: boolean) => {
  if (!isOn) {
    window.removeEventListener('touchstart', handleStart, true);
    window.removeEventListener('touchmove', handleMove);
    window.removeEventListener('touchend', handleEnd, true);
    window.removeEventListener('touchcancel', handleCancel, true);
    window.removeEventListener('contextmenu', handleCancel, true);
    return;
  }
  // A page that keeps its touches to itself stops them on their way up. What takes over a move
  // (a drag) has cancelled it by then.
  window.addEventListener('touchstart', handleStart, { capture: true, passive: true });
  window.addEventListener('touchmove', handleMove, { passive: false });
  window.addEventListener('touchend', handleEnd, { capture: true, passive: false });
  window.addEventListener('touchcancel', handleCancel, true);
  // a long press, whose drag selects text
  window.addEventListener('contextmenu', handleCancel, true);
};
