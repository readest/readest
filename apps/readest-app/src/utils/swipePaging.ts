import { turnRowPage } from '@/utils/rowPaging';

// Less than the 8px a finger moves on Android before it scrolls: once it does, nothing stops it.
const SWIPE_PX = 7;
// Of a text taller than half a page, what a page repeats from the one before: more than a line.
const TEXT_OVERLAP_PX = 32;

/** Turns a page: 1 for the one on, -1 for the one back. */
export type TurnPage = (direction: number) => void;
/** How to turn what a finger that went `dx`, `dy` on `target` would scroll, if a swipe should. */
export type ClaimSwipe = (target: Element, dx: number, dy: number) => TurnPage | undefined;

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

/** The part of a scroller that shows, free of its sticky header and footer, in its window. */
const getPage = (scroller: Element) => {
  const { top, left } = isRoot(scroller) ? { top: 0, left: 0 } : scroller.getBoundingClientRect();
  let start = top + scroller.clientTop;
  let end = start + scroller.clientHeight;
  // where the scroller's window is in that of the panel: a book's page is a frame
  let offset = 0;
  const clip = (from: number, to: number) => {
    start = Math.max(start, from - offset);
    end = Math.min(end, to - offset);
  };
  let panel = scroller;
  while (getComputedStyle(panel).position !== 'fixed') {
    let parent = panel.parentElement;
    if (!parent && panel.ownerDocument !== document) {
      parent = panel.ownerDocument.defaultView!.frameElement as HTMLElement;
      offset = parent.getBoundingClientRect().top;
    }
    if (!parent || isRoot(parent)) break;
    panel = parent;
    if (getComputedStyle(panel).overflowY === 'visible') continue;
    const box = panel.getBoundingClientRect();
    clip(box.top, box.bottom);
  }
  clip(0, window.innerHeight);
  const x = left + scroller.clientLeft + scroller.clientWidth / 2;
  const stickyAt = (y: number) => {
    let el = scroller.ownerDocument.elementFromPoint(x, y);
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

/** Turns what a swipe up or down would scroll. */
export const claimScroller: ClaimSwipe = (target, dx, dy) => {
  const scroller = Math.abs(dy) > Math.abs(dx) ? findScroller(target, -dy) : undefined;
  return scroller && ((direction) => turnPage(scroller, direction));
};

/**
 * Turns a page as a swipe lifts instead of scrolling with the finger, for e-ink: such a screen is
 * too slow to follow, and smears. Returns what stops it.
 */
export const watchSwipes = (area: Window | HTMLElement, claim: ClaimSwipe) => {
  let swipe: {
    x: number;
    y: number;
    target: Element;
    turn?: TurnPage;
    isSideways?: boolean;
  } | null;

  const handleStart = (e: Event) => {
    const { touches, target } = e as TouchEvent;
    // Not `instanceof`: a book's page has an Element of its own.
    swipe =
      touches.length === 1 && (target as Node).nodeType === Node.ELEMENT_NODE
        ? { x: touches[0]!.screenX, y: touches[0]!.screenY, target: target as Element }
        : null;
  };
  const handleMove = (e: Event) => {
    const { touches } = e as TouchEvent;
    // A second finger on another page of a book shows only here.
    if (touches.length > 1) swipe = null;
    if (!swipe) return;
    if (!swipe.turn) {
      const touch = touches[0]!;
      const dx = touch.screenX - swipe.x;
      const dy = touch.screenY - swipe.y;
      if (Math.hypot(dx, dy) < SWIPE_PX) return;
      swipe.turn = e.defaultPrevented ? undefined : claim(swipe.target, dx, dy);
      swipe.isSideways = Math.abs(dx) > Math.abs(dy);
      if (!swipe.turn) {
        swipe = null;
        return;
      }
    }
    if (e.cancelable) e.preventDefault();
  };
  const handleEnd = (e: Event) => {
    if (swipe?.turn) {
      // Lite clicks where a finger lifts that scrolled nothing.
      e.preventDefault();
      const touch = (e as TouchEvent).changedTouches[0]!;
      const moved = swipe.isSideways ? touch.screenX - swipe.x : touch.screenY - swipe.y;
      if (Math.abs(moved) >= SWIPE_PX) swipe.turn(-Math.sign(moved));
    }
    swipe = null;
  };
  const handleCancel = () => {
    swipe = null;
  };

  // A page that keeps its touches to itself stops them on their way up. What takes over a move
  // (a drag) has cancelled it by then.
  area.addEventListener('touchstart', handleStart, { capture: true, passive: true });
  area.addEventListener('touchmove', handleMove, { passive: false });
  area.addEventListener('touchend', handleEnd, { capture: true, passive: false });
  area.addEventListener('touchcancel', handleCancel, true);
  // a long press, whose drag selects text
  area.addEventListener('contextmenu', handleCancel, true);
  return () => {
    area.removeEventListener('touchstart', handleStart, true);
    area.removeEventListener('touchmove', handleMove);
    area.removeEventListener('touchend', handleEnd, true);
    area.removeEventListener('touchcancel', handleCancel, true);
    area.removeEventListener('contextmenu', handleCancel, true);
  };
};

let unwatch: (() => void) | undefined;

/** Whether swipes turn the pages of the app's lists and panels. Books watch their own. */
export const setSwipePaging = (isOn: boolean) => {
  unwatch?.();
  unwatch = isOn ? watchSwipes(window, claimScroller) : undefined;
};
