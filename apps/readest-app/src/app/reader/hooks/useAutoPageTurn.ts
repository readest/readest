import { useEffect, useRef, useState } from 'react';
import { ViewSettings } from '@/types/book';
import { Insets } from '@/types/misc';
import { useReaderStore } from '@/store/readerStore';
import { focusCaretWindowPos } from '@/utils/sel';

const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

// How long a drag must rest in the page corner before the page turns, so passing
// through the corner, or stopping there for a moment, doesn't flip the page.
export const AUTO_TURN_DWELL_MS = 1000;
// The corner zone is a quarter-ellipse around the corner of the page: this
// fraction of each axis, but never more than the pixels below it, so it stays a
// corner on a wide screen.
const CORNER_FRACTION = 0.15;
const CORNER_MAX_PX = 50;
// Text is never part of the zone: a selection that ends at the last character of
// the page (always the end of the line in Chinese and Japanese) keeps the page
// (#9750). Without a margin past the last line, only this rim of the page is left,
// less than half a line. The ends of the lines get none: a character is selected
// from its middle on, and that can be as close to the edge.
const CORNER_MIN_MARGIN_PX = 8;

// 'br' ends the page and turns on, 'tl' begins it and turns back. Named for a
// left-to-right book; one that reads right to left has them mirrored.
export type Corner = 'br' | 'tl';
export type Point = { x: number; y: number };
// The armed corner, for the on-screen mark; `turned` once the page has flipped.
export type TurnHint = { corner: Corner; turned: boolean };

// The subset of useTextSelector's return that drives the shared corner auto-turn,
// passed to the range editors so their overlay handle drags turn the page too.
export interface AutoTurnControls {
  noteAutoTurnPoint: (point: Point | null) => void;
  cancelAutoTurn: () => void;
  onAutoTurn: (cb: (corner: Corner) => void) => () => void;
}

// The corner of the page a window point is held in, if any. `rtl` mirrors the
// horizontal axis: a right-to-left book (vertical-rl too, which viewSettings.rtl
// also covers) ends its page at the bottom-left. A point past the page's edges
// counts as on them, so a pointer pushed off the page at the corner is in it.
const cornerAt = (
  point: Point,
  page: DOMRect,
  margins: Insets,
  { rtl, vertical }: Pick<ViewSettings, 'rtl' | 'vertical'>,
): Corner | null => {
  const { width: w, height: h } = page;
  const x = Math.min(Math.max(point.x - page.left, 0), w);
  const y = Math.min(Math.max(point.y - page.top, 0), h);
  const rimX = vertical ? CORNER_MIN_MARGIN_PX : 0;
  const rimY = vertical ? 0 : CORNER_MIN_MARGIN_PX;
  const onText =
    x > Math.max(margins.left, rimX) &&
    x < w - Math.max(margins.right, rimX) &&
    y > Math.max(margins.top, rimY) &&
    y < h - Math.max(margins.bottom, rimY);
  if (onText) return null;
  const rx = Math.min(w * CORNER_FRACTION, CORNER_MAX_PX);
  const ry = Math.min(h * CORNER_FRACTION, CORNER_MAX_PX);
  const inEllipse = (dx: number, dy: number) => (dx / rx) ** 2 + (dy / ry) ** 2 <= 1;
  const fromStart = rtl ? w - x : x;
  if (inEllipse(w - fromStart, h - y)) return 'br';
  if (inEllipse(fromStart, y)) return 'tl';
  return null;
};

// The text area in window coordinates: the <foliate-view> element's rect (a
// stable element, so it has a sensible page-sized width — unlike the visible
// text range, whose box spans the whole multi-column iframe), inset by the page
// content margins; without insets, the whole page. Falls back to the reading
// container (gridcell).
export const getReadingAreaRect = (
  bookKey: string,
  insets: Insets = ZERO_INSETS,
): DOMRect | null => {
  const cell = document.querySelector(`#gridcell-${bookKey}`);
  if (!cell) return null;
  const frame = cell.querySelector('foliate-view') ?? cell;
  const r = frame.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return new DOMRect(
    r.left + insets.left,
    r.top + insets.top,
    Math.max(0, r.width - insets.left - insets.right),
    Math.max(0, r.height - insets.top - insets.bottom),
  );
};

// Which way to turn so a focus point that has left the visible reading page
// stays in view: past the trailing (right/bottom) edge turns to the next page,
// past the leading (left/top) edge turns back. `rtl` swaps left and right, as in
// cornerAt. Returns null while the point is on the page.
// Used by the keyboard selection-adjust path: a Shift+Arrow extension that pushes
// the caret into the next, off-screen column turns the page immediately (no
// dwell), unlike the corner-dwell used for drags.
export const turnForFocusBeyondPage = (
  point: Point,
  area: DOMRect | null,
  rtl = false,
): 'next' | 'prev' | null => {
  if (!area || area.width <= 0 || area.height <= 0) return null;
  if (point.x > area.right) return rtl ? 'prev' : 'next';
  if (point.x < area.left) return rtl ? 'next' : 'prev';
  if (point.y > area.bottom) return 'next';
  if (point.y < area.top) return 'prev';
  return null;
};

// The page to turn to so a keyboard-extended selection's focus stays visible, or
// null. Reads the focus caret of the first content with a live selection and maps
// it through turnForFocusBeyondPage against the page shown, or against `area` in a
// fixed-layout book.
export const keyboardTurnDirection = (
  contents: { doc: Document }[],
  area: DOMRect | null,
  rtl = false,
): 'next' | 'prev' | null => {
  for (const { doc } of contents) {
    const sel = doc.defaultView?.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) continue;
    const pos = focusCaretWindowPos(doc, sel);
    // A single column in a wide window leaves room on both sides, where the pages
    // before and after are hidden (#10068): only the paginator's page is on screen.
    const page = doc.defaultView?.frameElement?.closest('#container');
    return pos ? turnForFocusBeyondPage(pos, page?.getBoundingClientRect() ?? area, rtl) : null;
  }
  return null;
};

// The corner-dwell auto page-turn (#1354), decoupled from the DOM selection so
// any drag gesture can drive it: native selection, instant highlight, the range
// editors. A drag held in the page corner for AUTO_TURN_DWELL_MS turns one page
// (logical next/prev so RTL turns the correct way). One turn per engagement: the
// point must leave the corner and return to turn another page.
export const useAutoPageTurn = (bookKey: string, contentInsets: Insets = ZERO_INSETS) => {
  const { getView, getViewSettings } = useReaderStore();

  const autoTurnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The corner the drag is held in. Stays set after a turn so the dwell can't
  // re-arm while held.
  const engagedCorner = useRef<Corner | null>(null);
  const isAutoTurning = useRef(false);
  const [turnHint, setTurnHint] = useState<TurnHint | null>(null);
  const lastPointRef = useRef<Point | null>(null);
  const afterTurnSubs = useRef<Set<(corner: Corner) => void>>(new Set());

  const cornerAtPoint = (point: Point | null): Corner | null => {
    const page = point && getReadingAreaRect(bookKey);
    const viewSettings = getViewSettings(bookKey);
    return page && viewSettings ? cornerAt(point, page, contentInsets, viewSettings) : null;
  };

  const clearTimer = () => {
    if (autoTurnTimer.current) {
      clearTimeout(autoTurnTimer.current);
      autoTurnTimer.current = null;
    }
  };

  const armDwell = (corner: Corner) => {
    if (autoTurnTimer.current) return;
    autoTurnTimer.current = setTimeout(() => {
      autoTurnTimer.current = null;
      if (isAutoTurning.current || cornerAtPoint(lastPointRef.current) !== corner) return;
      isAutoTurning.current = true;
      setTurnHint({ corner, turned: true });
      const view = getView(bookKey);
      // Logical next()/prev() so RTL books turn the correct way.
      const turning = corner === 'br' ? view?.next() : view?.prev();
      Promise.resolve(turning).finally(() => {
        afterTurnSubs.current.forEach((cb) => cb(corner));
        isAutoTurning.current = false;
      });
    }, AUTO_TURN_DWELL_MS);
  };

  // Feed the point a drag is at, or null when it can't turn the page. Entering a
  // corner arms the dwell; leaving it disengages so a re-entry can turn again.
  const noteAutoTurnPoint = (point: Point | null) => {
    lastPointRef.current = point;
    if (isAutoTurning.current) return;
    const corner = cornerAtPoint(point);
    if (corner === engagedCorner.current) return;
    clearTimer();
    engagedCorner.current = corner;
    setTurnHint(corner && { corner, turned: false });
    if (corner) armDwell(corner);
  };

  // Disengage and drop any pending corner page-turn.
  const cancel = () => {
    engagedCorner.current = null;
    lastPointRef.current = null;
    setTurnHint(null);
    clearTimer();
  };

  // Subscribe to "a turn settled" (fired with the turned corner). Returns an
  // unsubscribe. The active gesture uses it to rebuild its range from the last
  // point so the selection extends onto the new page immediately.
  const onAfterTurn = (cb: (corner: Corner) => void): (() => void) => {
    afterTurnSubs.current.add(cb);
    return () => {
      afterTurnSubs.current.delete(cb);
    };
  };

  useEffect(() => {
    return () => clearTimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    isAutoTurning,
    turnHint,
    noteAutoTurnPoint,
    cancel,
    onAfterTurn,
  };
};
