import {
  getPdfCaretPosition,
  getPdfTextFromRange,
  getPdfTextLayer,
  isPdfRangeReversed,
  type PdfDrag,
} from '@/utils/pdfText';
import { findZhWord, isJiebaReady } from '@/utils/jieba';
import { isCJKStr } from '@/utils/lang';
import { getOSPlatform } from '@/utils/misc';

export interface Frame {
  top: number;
  left: number;
}

export interface Rect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Point {
  x: number;
  y: number;
}

export type PositionDir = 'up' | 'down' | 'left' | 'right';

export interface Position {
  point: Point;
  dir?: PositionDir;
}

// One section's part of a selection that runs across section documents (a PDF
// selection continued onto the next page, #5809).
export interface SelectionSegment {
  range: Range;
  index: number;
  text: string;
}

export interface TextSelection {
  key: string;
  text: string;
  page: number;
  range: Range;
  index: number;
  cfi?: string;
  href?: string;
  annotated?: boolean;
  rect?: Rect;
  // Present when the selection spans several section documents, in reading
  // order. `range`/`index`/`cfi` are the first segment's and `text` is all
  // segments' text joined, so single-range consumers keep working.
  segments?: SelectionSegment[];
  // Native Android selection handles were suppressed for this selection
  // (Blink hyphen bounds bug, issue #1553) — the app draws its own handles.
  handlesSuppressed?: boolean;
  // Made from its end to its start: Shift+arrows move the start.
  backward?: boolean;
  // The instant quick action has already run on this selection (#6213): the
  // dictionary lookup consumed it and handed it back when it closed. Set so the
  // republishes that follow — a highlight stamping `annotated`, say — are not
  // read as a fresh selection and answered with the quick action all over again.
  quickActionHandled?: boolean;
  // Selection made inside the footnote/annotation popup window rather than a
  // main book document. `cfi` (when present) already points into the pristine
  // section document; tools that need a live main-document range or that
  // cannot work without a CFI must be disabled accordingly.
  popup?: boolean;
  // Maps a range in the popup's document to a CFI in the pristine section, so
  // a popup highlight can be re-anchored when its range handles move (#6390).
  getPopupCfi?: (range: Range) => string | undefined;
}

const frameRect = (frame: Frame, rect?: Rect, sx = 1, sy = 1) => {
  if (!rect) return { left: 0, right: 0, top: 0, bottom: 0 };
  const left = sx * rect.left + frame.left;
  const right = sx * rect.right + frame.left;
  const top = sy * rect.top + frame.top;
  const bottom = sy * rect.bottom + frame.top;
  return { left, right, top, bottom };
};

const pointIsInView = ({ x, y }: Point) =>
  x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight;

const getIframeElement = (nodeElement: Range | Element): HTMLIFrameElement | null => {
  let node: Node | null;
  if (nodeElement && typeof nodeElement === 'object' && 'tagName' in nodeElement) {
    node = nodeElement as Element;
  } else if (nodeElement && typeof nodeElement === 'object' && 'collapse' in nodeElement) {
    node = nodeElement.commonAncestorContainer;
  } else {
    node = nodeElement;
  }
  while (node) {
    if (node.nodeType === Node.DOCUMENT_NODE) {
      const doc = node as Document;
      if (doc.defaultView && doc.defaultView.frameElement) {
        return doc.defaultView.frameElement as HTMLIFrameElement;
      }
    }
    node = node.parentNode;
  }

  return null;
};

const constrainPointWithinRect = (point: Point, rect: Rect, padding: number) => {
  return {
    x: Math.max(padding, Math.min(point.x, rect.right - rect.left - padding)),
    y: Math.max(padding, Math.min(point.y, rect.bottom - rect.top - padding)),
  };
};

export const isPointInRect = (point: Point, rect: Rect, padding: number = 1): boolean => {
  return (
    point.x >= rect.left + padding &&
    point.x <= rect.right - padding &&
    point.y >= rect.top + padding &&
    point.y <= rect.bottom - padding
  );
};

/**
 * Resolve the bounding rect of a {@link Range} in the OUTER webview's
 * viewport coordinate system (CSS pixels, top-down).
 *
 * Foliate renders book pages inside an iframe with a CSS transform
 * (its column-pagination layout uses non-identity `matrix(...)` to
 * shift columns). A naive `range.getBoundingClientRect()` returns
 * coordinates in the iframe's local viewport, which won't line up
 * with anything outside the iframe. This helper applies the iframe's
 * transform scale and offset, mirroring the math in {@link getPosition}.
 *
 * Returns `null` when the range is detached (no iframe ancestor) or
 * has no client rects (collapsed / off-screen).
 */
export const getRangeRectInWebview = (range: Range): Rect | null => {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const frameElement = getIframeElement(range);
  // No iframe ancestor — range lives directly in the host document
  // (e.g. fixed-layout PDF). Pass through the rect as-is.
  if (!frameElement) {
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
  }
  const transform = getComputedStyle(frameElement).transform;
  const match = transform.match(/matrix\((.+)\)/);
  const [sx, , , sy] = match?.[1]?.split(/\s*,\s*/)?.map((x) => parseFloat(x)) ?? [];
  const scaleX = Number.isFinite(sx) ? sx! : 1;
  const scaleY = Number.isFinite(sy) ? sy! : 1;
  const frame = frameElement.getBoundingClientRect();
  return {
    top: scaleY * rect.top + frame.top,
    bottom: scaleY * rect.bottom + frame.top,
    left: scaleX * rect.left + frame.left,
    right: scaleX * rect.right + frame.left,
  };
};

/**
 * Sample the visual style (font size / family / color) of the text
 * underneath a {@link Range}. Used by the macOS system-dictionary
 * bridge so the inline HUD label matches the original paragraph's
 * typography — `-[NSView showDefinitionForAttributedString:atPoint:]`
 * re-draws the word using whatever attributes we hand in, and a plain
 * unattributed string falls back to AppKit's small system font.
 *
 * The font-size is scaled by the iframe's vertical transform so the
 * value is in **outer webview** CSS pixels (matching what AppKit
 * receives via the contentView, which itself reports its bounds in
 * CSS pixels on standard Tauri/macOS).
 *
 * Returns `null` when the range has no element parent we can sample.
 */
export interface RangeTextStyle {
  fontSize: number;
  fontFamily: string;
  color: string;
}

export const getRangeTextStyleInWebview = (range: Range): RangeTextStyle | null => {
  const node: Node | null =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer
      : range.startContainer.parentElement;
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
  const element = node as Element;
  const style = element.ownerDocument?.defaultView?.getComputedStyle(element);
  if (!style) return null;

  const frameElement = getIframeElement(range);
  let scaleY = 1;
  if (frameElement) {
    const transform = getComputedStyle(frameElement).transform;
    const match = transform.match(/matrix\((.+)\)/);
    const parts = match?.[1]?.split(/\s*,\s*/)?.map((x) => parseFloat(x));
    const sy = parts?.[3];
    if (Number.isFinite(sy)) scaleY = sy!;
  }

  // Cross-check the declared font-size against the range's actual
  // visual height. In typical EPUB layout the inline box is roughly
  // `font-size × line-height` tall (≈1.2× by default), so a declared
  // font-size noticeably *larger* than the rendered height means the
  // value isn't a real CSS pixel measurement we can hand to NSFont —
  // pdf.js's text layer is the canonical offender: each glyph span
  // can carry an intrinsic `font-size` that reflects the document's
  // unit-em size before `transform: scale(...)` shrinks it back to
  // page-coordinate pixels, leaving `getComputedStyle(...).fontSize`
  // many times bigger than the on-screen glyph. Without compensation
  // the macOS HUD lays out a giant attributed string and the yellow
  // highlight rectangle behind it engulfs neighbouring paragraphs.
  //
  // Fix: when the declared size exceeds the inline box height by
  // more than 30 %, treat the inline box height as the source of
  // truth and back out a plausible font-size. 0.85 is the typical
  // ratio of cap-height-ish font-size to a 1.2 line-height box; it
  // matches normal EPUB body text (the common case) within a few
  // percent and converges PDF text layers onto something AppKit can
  // render at a sensible scale. Below the threshold (the common
  // EPUB case) we leave the declared value alone.
  const declaredFontSize = (parseFloat(style.fontSize) || 0) * scaleY;
  let fontSize = declaredFontSize;
  const renderedHeight = range.getBoundingClientRect().height;
  if (renderedHeight > 0 && declaredFontSize > renderedHeight * 1.3) {
    fontSize = renderedHeight * 0.85;
  }

  return {
    fontSize,
    fontFamily: style.fontFamily,
    color: style.color,
  };
};

export const isPointerInsideSelection = (selection: Selection, ev: PointerEvent, padding = 50) => {
  if (selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  const rects = range.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i]!;
    if (
      ev.clientX >= rect.left - padding &&
      ev.clientX <= rect.right + padding &&
      ev.clientY >= rect.top - padding &&
      ev.clientY <= rect.bottom + padding
    ) {
      return true;
    }
  }
  return false;
};

// The iframe rect and CSS transform scale that map a target's client rects
// into the outer webview's coordinate system.
const getFrameTransform = (target: Range | Element) => {
  const frameElement = getIframeElement(target);
  const transform = frameElement ? getComputedStyle(frameElement).transform : '';
  const match = transform.match(/matrix\((.+)\)/);
  const [sx, , , sy] = match?.[1]?.split(/\s*,\s*/)?.map((x) => parseFloat(x)) ?? [];
  const frame = frameElement?.getBoundingClientRect() ?? { top: 0, left: 0 };
  return { frame, sx, sy };
};

// The boxes of ruby text (furigana) around a range, in webview coordinates.
const getRubyTextRects = (target: Range | Element): Rect[] => {
  if ('nodeType' in target) return [];
  const root = target.commonAncestorContainer;
  if (root.nodeType !== Node.ELEMENT_NODE) return [];
  const { frame, sx, sy } = getFrameTransform(target);
  return Array.from((root as Element).querySelectorAll('rt, rtc')).flatMap((el) =>
    Array.from(el.getClientRects()).map((rect) => frameRect(frame, rect, sx, sy)),
  );
};

// A target's line rects in webview coordinates (an element's padding excluded).
const getWebviewRects = (target: Range | Element): Rect[] => {
  const { frame, sx, sy } = getFrameTransform(target);
  let padding = { top: 0, right: 0, bottom: 0, left: 0 };
  if ('nodeType' in target && target.nodeType === 1) {
    const computedStyle = window.getComputedStyle(target);
    padding = {
      top: parseInt(computedStyle.paddingTop, 10) || 0,
      right: parseInt(computedStyle.paddingRight, 10) || 0,
      bottom: parseInt(computedStyle.paddingBottom, 10) || 0,
      left: parseInt(computedStyle.paddingLeft, 10) || 0,
    };
  }
  return Array.from(target.getClientRects()).map((rect) =>
    frameRect(
      frame,
      {
        top: rect.top + padding.top,
        right: rect.right - padding.right,
        bottom: rect.bottom - padding.bottom,
        left: rect.left + padding.left,
      },
      sx,
      sy,
    ),
  );
};

export const getPosition = (
  targetElement: Range | Element | TextSelection,
  rect: Rect,
  paddingPx: number,
  isVertical: boolean = false,
  // A side already taken by another popup at the same spot (#6390): the
  // footnote popup a tap on a highlighted link opens along with the toolbar.
  avoidDir: Position['dir'] | null = null,
) => {
  const {
    range: target,
    rect: targetRect,
    segments,
  } = targetElement && 'range' in targetElement
    ? targetElement
    : { range: targetElement, rect: undefined, segments: undefined };
  // A selection across section documents: its rects span several iframes, so
  // gather them per segment (each in its own frame) in reading order.
  const ranges = segments && segments.length > 1 ? segments.map((s) => s.range) : [target];
  let rects: Rect[];
  if (targetRect) {
    const { frame, sx, sy } = getFrameTransform(target);
    rects = [frameRect(frame, targetRect, sx, sy)];
  } else {
    rects = ranges.flatMap(getWebviewRects);
  }
  const midX = (r: Rect) => (r.left + r.right) / 2;
  const midY = (r: Rect) => (r.top + r.bottom) / 2;
  // Furigana has boxes of its own beside the line, and a selection dragged past
  // a ruby word can start or end with one: anchor to the text it belongs to
  // (#9388). Tested only on the boxes looked at, as a chapter has thousands.
  const rubyText = targetRect ? [] : ranges.flatMap(getRubyTextRects);
  const isBaseText = (r: Rect) =>
    !rubyText.some((box) => isPointInRect({ x: midX(r), y: midY(r) }, box, 0));
  const zero = { left: 0, right: 0, top: 0, bottom: 0 };
  const first = rects.find(isBaseText) ?? rects[0] ?? zero;
  const fromEnd = [...rects].reverse();
  const last = fromEnd.find(isBaseText) ?? fromEnd[0] ?? zero;
  // Decide which selection end is on-screen by testing its UNCLAMPED line-rect
  // midpoint against the READING FRAME (`rect`) — not the window. A cross-page
  // selection's off-screen start maps to a negative/sidebar x that is still
  // inside the window, so a window-based check would wrongly read it "in view"
  // and pin the popup off the visible page (#1354).
  const inFrame = (px: number, py: number) =>
    px > rect.left && px < rect.right && py > rect.top && py < rect.bottom;
  const startInView = inFrame(midX(first), midY(first));
  const endInView = inFrame(midX(last), midY(last));
  // Multi-page selection: both ends are off the visible page, but the middle
  // may cross it. Anchor to the last on-screen line so the popup tracks the
  // visible part of the selection.
  const visible = fromEnd.find((r) => inFrame(midX(r), midY(r)) && isBaseText(r));

  if (isVertical) {
    // The start of the selection, or the visible part of one that starts on
    // another page (#9388).
    const anchor = startInView ? first : endInView ? last : (visible ?? first);
    const leftSpace = anchor.left - rect.left;
    const rightSpace = rect.right - anchor.right;
    const roomier = leftSpace > rightSpace ? 'left' : 'right';
    const dir = roomier === avoidDir ? (roomier === 'left' ? 'right' : 'left') : roomier;
    const position = {
      point: constrainPointWithinRect(
        {
          x: dir === 'left' ? anchor.left - rect.left - 6 : anchor.right - rect.left + 6,
          y: midY(anchor) - rect.top,
        },
        rect,
        paddingPx,
      ),
      dir,
    } as Position;
    const inView = pointIsInView(position.point);
    return inView ? position : ({ point: { x: 0, y: 0 }, dir } as Position);
  }

  const start = {
    point: constrainPointWithinRect(
      { x: (first.left + first.right) / 2 - rect.left, y: first.top - rect.top - 12 },
      rect,
      paddingPx,
    ),
    dir: 'up',
  } as Position;
  const end = {
    point: constrainPointWithinRect(
      { x: (last.left + last.right) / 2 - rect.left, y: last.bottom - rect.top + 6 },
      rect,
      paddingPx,
    ),
    dir: 'down',
  } as Position;
  if (!startInView && !endInView && visible) {
    return {
      point: constrainPointWithinRect(
        { x: midX(visible) - rect.left, y: visible.bottom - rect.top + 6 },
        rect,
        paddingPx,
      ),
      dir: 'down',
    } as Position;
  }
  // With nothing on-screen, anchor to an end so the popup still shows (the
  // constrained points are always within the frame, never {0,0}).
  if (!startInView) return end;
  if (!endInView) return start;
  if (avoidDir === 'down') return start;
  if (avoidDir === 'up') return end;
  return start.point.y > window.innerHeight - end.point.y ? start : end;
};

// Whether a popup `sizePx` deep fits beyond the triangle on its side, within
// the book cell (`rect`) and its padding.
export const hasRoomFor = (position: Position, rect: Rect, sizePx: number, paddingPx: number) => {
  const { point, dir } = position;
  const room =
    dir === 'up'
      ? point.y
      : dir === 'down'
        ? rect.bottom - rect.top - point.y
        : dir === 'left'
          ? point.x
          : rect.right - rect.left - point.x;
  return room >= sizePx + paddingPx;
};

// Where the highlight toolbar goes when the footnote popup has taken
// `avoidDir` at the same word (#6390): the free side when it lands there with
// room to spare, otherwise the popup's side (`shared`), where the popup is to
// open beyond it. `place` anchors the toolbar, avoiding the side it is given.
export const placeToolbar = (
  place: (avoidDir: Position['dir'] | null) => Position,
  avoidDir: Position['dir'] | null,
  rect: Rect,
  sizePx: number,
  paddingPx: number,
) => {
  if (!avoidDir) return { position: place(null), shared: false };
  const free = place(avoidDir);
  if (free.dir !== avoidDir && hasRoomFor(free, rect, sizePx, paddingPx)) {
    return { position: free, shared: false };
  }
  return { position: free.dir === avoidDir ? free : place(null), shared: true };
};

// The popup will be positioned based on the triangle position and the direction
// up: above the triangle
// down: below the triangle
// left: to the left of the triangle
// right: to the right of the triangle
export const getPopupPosition = (
  position: Position,
  boundingReact: Rect,
  popupWidthPx: number,
  popupHeightPx: number,
  popupPaddingPx: number,
) => {
  const popupPoint = { x: 0, y: 0 };
  if (position.dir === 'up') {
    popupPoint.x = position.point.x - popupWidthPx / 2;
    popupPoint.y = position.point.y - popupHeightPx;
  } else if (position.dir === 'down') {
    popupPoint.x = position.point.x - popupWidthPx / 2;
    popupPoint.y = position.point.y + 6;
  } else if (position.dir === 'left') {
    popupPoint.x = position.point.x - popupWidthPx;
    popupPoint.y = position.point.y - popupHeightPx / 2;
  } else if (position.dir === 'right') {
    popupPoint.x = position.point.x + 6;
    popupPoint.y = position.point.y - popupHeightPx / 2;
  }

  if (popupPoint.x < popupPaddingPx) {
    popupPoint.x = popupPaddingPx;
  }
  if (popupPoint.y < popupPaddingPx) {
    popupPoint.y = popupPaddingPx;
  }
  if (popupPoint.x + popupWidthPx > boundingReact.right - boundingReact.left - popupPaddingPx) {
    popupPoint.x = boundingReact.right - boundingReact.left - popupPaddingPx - popupWidthPx;
  }
  if (popupPoint.y + popupHeightPx > boundingReact.bottom - boundingReact.top - popupPaddingPx) {
    popupPoint.y = boundingReact.bottom - boundingReact.top - popupPaddingPx - popupHeightPx;
  }

  return { point: popupPoint, dir: position.dir } as Position;
};

// Standard desktop text-selection shortcuts (#4728): extend the active
// selection with the keyboard. Pure key→intent mapping so it stays testable.
//
// - Shift+←/→            → extend by character
// - Ctrl/Alt+Shift+←/→   → extend by word (Ctrl on Windows/Linux, Option on macOS)
//
// `direction` is visual ('left'/'right') so it matches the arrow key pressed and
// reads correctly in RTL text. Meta/Cmd is left alone so the browser's native
// line-boundary selection (Cmd+Shift+←/→ on macOS) still works.
export interface KeyModifiers {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface SelectionAdjustment {
  direction: 'left' | 'right';
  granularity: 'character' | 'word';
}

export const getKeyboardSelectionAdjustment = (ev: KeyModifiers): SelectionAdjustment | null => {
  if (!ev.shiftKey || ev.metaKey) return null;
  const direction = ev.key === 'ArrowLeft' ? 'left' : ev.key === 'ArrowRight' ? 'right' : null;
  if (!direction) return null;
  const granularity = ev.ctrlKey || ev.altKey ? 'word' : 'character';
  return { direction, granularity };
};

/** Whether the moving end of a selection is its start, as after a drag backwards. */
export const isBackwardSelection = (sel: Selection): boolean => {
  const { collapsed, endContainer, endOffset } = sel.getRangeAt(0);
  return !collapsed && sel.anchorNode === endContainer && sel.anchorOffset === endOffset;
};

/**
 * Select a range again. `addRange` alone puts the moving end at the range's end, except
 * on macOS and iOS outside Firefox: there Shift+Left moves the start and Shift+Right the
 * end, until a direction is set.
 */
export const reselectRange = (sel: Selection, range: Range, backward: boolean) => {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const directed =
    !['macos', 'ios'].includes(getOSPlatform()) || navigator.userAgent.includes('Firefox/');
  sel.removeAllRanges();
  if (backward && directed)
    sel.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
  else sel.addRange(range);
};

// Step the moving end of a selection. A step that would empty it goes on past the
// anchor: the next key would find no selection, and turn the page.
const stepSelection = (sel: Selection, direction: string, granularity: string) => {
  sel.modify('extend', direction, granularity);
  if (sel.isCollapsed) sel.modify('extend', direction, granularity);
};

// The selection each document had when Shift+arrows last moved it.
const steppedSelections = new WeakMap<Document, Range>();

/** Whether Shift+arrows left the selection as it is now. */
export const isSteppedSelection = (sel: Selection | null): boolean => {
  if (!sel?.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const stepped = steppedSelections.get(range.startContainer.ownerDocument!);
  return (
    range.startContainer === stepped?.startContainer &&
    range.startOffset === stepped.startOffset &&
    range.endContainer === stepped.endContainer &&
    range.endOffset === stepped.endOffset
  );
};

// Locate the active (non-collapsed) selection across the rendered section
// documents (foliate's `renderer.getContents()`) and, in `extend` mode, grow or
// shrink it per the keyboard adjustment (#4728). Returns whether a selection was
// found, so the caller can suppress page-turn navigation. With `extend` false it
// only reports presence — used when the iframe itself held focus and the browser
// already extended the selection natively.
export const extendSelectionFromContents = (
  contents: { doc: Document }[],
  ev: KeyModifiers,
  extend: boolean,
): boolean => {
  const adjustment = getKeyboardSelectionAdjustment(ev);
  if (!adjustment) return false;
  for (const { doc } of contents) {
    const sel = doc.defaultView?.getSelection();
    if (sel && !sel.isCollapsed) {
      if (extend) {
        stepSelection(sel, adjustment.direction, adjustment.granularity);
        steppedSelections.set(doc, sel.getRangeAt(0).cloneRange());
      }
      return true;
    }
  }
  return false;
};

// Vim visual-mode motions (#7281): move the selection's moving end (its focus)
// the way vim moves the cursor. Directions are logical, so RTL text follows.
type Direction = 'forward' | 'backward';
const VIM_MOTIONS: Record<string, [Direction, string]> = {
  h: ['backward', 'character'],
  l: ['forward', 'character'],
  b: ['backward', 'word'],
  j: ['forward', 'line'],
  k: ['backward', 'line'],
  $: ['forward', 'lineboundary'],
  '(': ['backward', 'sentence'],
  ')': ['forward', 'sentence'],
};

const isSpaceAtFocus = (sel: Selection, dir: Direction) => {
  const node = sel.focusNode;
  if (node?.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent ?? '';
  const ch = dir === 'forward' ? text[sel.focusOffset] : text[sel.focusOffset - 1];
  return !!ch && /\s/.test(ch);
};

const skipSpaces = (sel: Selection, dir: Direction) => {
  while (isSpaceAtFocus(sel, dir)) {
    const { focusNode, focusOffset } = sel;
    sel.modify('extend', dir, 'character');
    if (sel.focusNode === focusNode && sel.focusOffset === focusOffset) return;
  }
};

export const applyVimMotion = (sel: Selection, key: string): boolean => {
  if (key === 'o') {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = sel;
    if (!anchorNode || !focusNode) return false;
    sel.setBaseAndExtent(focusNode, focusOffset, anchorNode, anchorOffset);
  } else if (key === 'w') {
    // Start of the next word. A forward word step lands on the word's end on
    // macOS and past the next space on Windows; skipping spaces evens them out.
    if (!isSpaceAtFocus(sel, 'forward')) sel.modify('extend', 'forward', 'word');
    skipSpaces(sel, 'forward');
  } else if (key === 'e') {
    // End of the next word, without the space Windows' word step takes along.
    skipSpaces(sel, 'forward');
    sel.modify('extend', 'forward', 'word');
    skipSpaces(sel, 'backward');
  } else if (key === '}') {
    // End of the paragraph, then the next one on a repeat. Chromium's
    // `paragraph` step keeps the caret's x like a line step, so step over the
    // edge and go to the boundary instead.
    sel.modify('extend', 'forward', 'character');
    sel.modify('extend', 'forward', 'paragraphboundary');
  } else if (key === '0' || key === '{') {
    // Start of the line, or of the paragraph (the one before on a repeat).
    // Chromium won't extend a forward selection back to a boundary, so move a
    // collapsed caret there and re-extend from the anchor.
    const { anchorNode, anchorOffset, focusNode } = sel;
    if (!anchorNode || !focusNode) return false;
    sel.collapse(focusNode, sel.focusOffset);
    if (key === '{') sel.modify('move', 'backward', 'character');
    sel.modify('move', 'backward', key === '0' ? 'lineboundary' : 'paragraphboundary');
    if (!sel.focusNode) return false;
    sel.setBaseAndExtent(anchorNode, anchorOffset, sel.focusNode, sel.focusOffset);
  } else {
    const motion = VIM_MOTIONS[key];
    if (!motion) return false;
    stepSelection(sel, motion[0], motion[1]);
  }
  return true;
};

export const snapRangeToWords = (range: Range): void => {
  if (typeof Intl === 'undefined' || !Intl.Segmenter) return;

  const isPunctuation = (ch: string) => /^\p{P}|\p{S}$/u.test(ch);

  // The start or the end of the word that an end of the range is in
  const snap = (node: Node, offset: number, toEnd: boolean): number => {
    if (node.nodeType !== Node.TEXT_NODE) return offset;
    const text = node.textContent ?? '';
    if (offset === 0 || offset >= text.length) return offset;
    if (isPunctuation(text[toEnd ? offset - 1 : offset] ?? '')) return offset;

    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    for (const seg of segmenter.segment(text)) {
      const end = seg.index + seg.segment.length;
      if (seg.isWordLike && seg.index < offset && end > offset) return toEnd ? end : seg.index;
    }
    return offset;
  };

  const { startContainer, startOffset, endContainer, endOffset } = range;
  const isReversed = isPdfRangeReversed(range);
  range.setStart(startContainer, snap(startContainer, startOffset, isReversed));
  range.setEnd(endContainer, snap(endContainer, endOffset, !isReversed));
};

type Caret = { node: Node; offset: number };

// The page on screen in the coordinates of `doc`, or null in scrolled mode and in
// fixed-layout books, where no text lies on a hidden page.
const getPageRect = (doc: Document): DOMRect | null => {
  const frame = doc.defaultView?.frameElement;
  const root = frame?.getRootNode();
  const paginator = root instanceof ShadowRoot ? root.host : null;
  if (!frame || paginator?.localName !== 'foliate-paginator') return null;
  if (paginator.getAttribute('flow') === 'scrolled') return null;
  const { left, top } = frame.getBoundingClientRect();
  // Not the paginator itself: a single column in a wide window leaves room on both
  // sides, where the pages before and after are hidden (#10068).
  const page = frame.closest('#container')!.getBoundingClientRect();
  return new DOMRect(page.left - left, page.top - top, page.width, page.height);
};

// Where a drag from `anchor` to `focus` ends on the page on screen. Beside a line,
// or just past the last one, the browser finds text of the next page, which would
// be selected unseen (#9750). A word that the end of the page cuts stays whole,
// except in Chinese and Japanese, where characters are picked one by one.
const endDragOnPage = (doc: Document, anchor: Caret, focus: Caret): Caret => {
  const page = getPageRect(doc);
  if (!page) return focus;
  const char = doc.createRange();
  const isShown = (text: Text, at: number) => {
    char.setStart(text, at);
    char.setEnd(text, at + 1);
    const rect = char.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    return x > page.left && x < page.right && y > page.top && y < page.bottom;
  };

  const range = doc.createRange();
  range.setStart(anchor.node, anchor.offset);
  const forward = range.comparePoint(focus.node, focus.offset) >= 0;
  if (forward) range.setEnd(focus.node, focus.offset);
  else range.setStart(focus.node, focus.offset);
  // Nearly always; spares a drag the walk below on every move
  const last = forward ? focus.offset - 1 : focus.offset;
  if (focus.node.nodeType === Node.TEXT_NODE && focus.node.textContent![last]?.trim()) {
    if (isShown(focus.node as Text, last)) return focus;
  }

  const texts: Text[] = [];
  const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE && range.intersectsNode(node)) texts.push(node as Text);
  }
  if (forward) texts.reverse();
  // From the end of the drag back to the first character on the page
  let passed = false;
  for (const text of texts) {
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    for (let i = from; i < to; i++) {
      const at = forward ? to - 1 - (i - from) : i;
      if (!text.data[at]!.trim()) continue;
      if (!isShown(text, at)) {
        passed = true;
        continue;
      }
      if (!passed) return focus;
      const end = forward ? at + 1 : at;
      if (isCJKStr(text.data[at]!)) return { node: text, offset: end };
      const word = doc.createRange();
      word.selectNodeContents(text);
      if (forward) word.setEnd(text, end);
      else word.setStart(text, end);
      snapRangeToWords(word);
      return { node: text, offset: forward ? word.endOffset : word.startOffset };
    }
  }
  return focus;
};

// End a dragged selection on the page on screen. Returns whether it was cut.
export const trimSelectionToPage = (sel: Selection): boolean => {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel;
  const doc = anchorNode?.ownerDocument;
  if (!doc || !focusNode) return false;
  const focus = { node: focusNode, offset: focusOffset };
  const { node, offset } = endDragOnPage(doc, { node: anchorNode, offset: anchorOffset }, focus);
  if (node === focusNode && offset === focusOffset) return false;
  sel.setBaseAndExtent(anchorNode, anchorOffset, node, offset);
  return true;
};

// Snap the range of one of Readest's own drags to words, and end it on the page on
// screen. `forward`: the drag's end is the end of the range.
export const snapDragToWords = (range: Range, forward: boolean): void => {
  snapRangeToWords(range);
  const start = { node: range.startContainer, offset: range.startOffset };
  const end = { node: range.endContainer, offset: range.endOffset };
  const doc = range.startContainer.ownerDocument!;
  const { node, offset } = endDragOnPage(doc, forward ? start : end, forward ? end : start);
  if (forward) range.setEnd(node, offset);
  else range.setStart(node, offset);
};

// Android ships ICU without its Chinese dictionary, so Intl.Segmenter and the
// WebView's own long-press split Chinese into single characters (#8018).
export const splitsChineseByCharacter = (): boolean =>
  typeof Intl !== 'undefined' &&
  !!Intl.Segmenter &&
  [...new Intl.Segmenter('zh', { granularity: 'word' }).segment('思考')].length > 1;

// Widen a range on Chinese text to the word around it, where the platform
// splits Chinese by character. Null when there is nothing to widen.
export const widenToChineseWord = (range: Range, lang?: string): Range | null => {
  if (!lang?.startsWith('zh') || !isJiebaReady() || !splitsChineseByCharacter()) return null;
  const node = range.startContainer;
  if (node !== range.endContainer || node.nodeType !== Node.TEXT_NODE) return null;
  const text = node.textContent ?? '';
  const { startOffset, endOffset } = range;
  if (!/^\p{Script=Han}+$/u.test(text.slice(startOffset, endOffset))) return null;
  const word = findZhWord(text, startOffset, endOffset);
  if (!word || (word[0] === startOffset && word[1] === endOffset)) return null;
  const widened = range.cloneRange();
  widened.setStart(node, word[0]);
  widened.setEnd(node, word[1]);
  return widened;
};

// Expand a caret position (a text node + offset) to the word-like segment that
// contains it — the same word a native double-click would select. Returns null
// when the position isn't inside word-like text (whitespace, punctuation, a
// non-text node). CJK is segmented via Intl.Segmenter, matching snapRangeToWords,
// and in a Chinese book (`lang`) widened where that splits it by character.
export const getWordRangeAt = (node: Node, offset: number, lang?: string): Range | null => {
  if (node.nodeType !== Node.TEXT_NODE) return null;
  if (typeof Intl === 'undefined' || !Intl.Segmenter) return null;
  const text = node.textContent ?? '';
  if (!text) return null;
  const doc = node.ownerDocument;
  if (!doc) return null;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const seg of segmenter.segment(text)) {
    if (!seg.isWordLike) continue;
    const start = seg.index;
    const end = seg.index + seg.segment.length;
    // The caret falls inside this word, or sits exactly on either edge (a
    // caret-from-point at a word boundary should still select the adjacent word).
    if (offset >= start && offset <= end) {
      const range = doc.createRange();
      try {
        range.setStart(node, start);
        range.setEnd(node, end);
      } catch {
        return null;
      }
      if (range.collapsed) return null;
      return widenToChineseWord(range, lang) ?? range;
    }
  }
  return null;
};

// The word range under a point (in `doc` viewport coordinates), like a native
// double-click. Returns null when the point isn't on word-like text.
export const getCaretPointFromPoint = (
  doc: Document,
  x: number,
  y: number,
): { node: Node; offset: number } | null => {
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node) return null;
  return { node, offset };
};

export const getWordRangeFromPoint = (
  doc: Document,
  x: number,
  y: number,
  lang?: string,
): Range | null => {
  const point = getCaretPointFromPoint(doc, x, y);
  return point ? getWordRangeAt(point.node, point.offset, lang) : null;
};

interface SelectedTextSlice {
  node: Text;
  start: number;
  end: number;
}

const getSelectedTextSlices = (range: Range): SelectedTextSlice[] => {
  const root = range.commonAncestorContainer;
  const textNodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) {
    textNodes.push(root as Text);
  } else {
    const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    if (!walker) return [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (range.intersectsNode(node)) textNodes.push(node as Text);
    }
  }

  return textNodes
    .map((node) => ({
      node,
      start: node === range.startContainer ? range.startOffset : 0,
      end: node === range.endContainer ? range.endOffset : node.data.length,
    }))
    .filter(({ start, end }) => end > start);
};

// Restrict a captured Range snapshot to the non-whitespace segment under the
// click. This corrects engines that treat NBSP-like separators as part of one
// word while preserving their punctuation, hyphen, and language rules. Do not
// pass the live Range associated with Selection: changing it rewrites the
// browser selection and can disturb native touch handles. The selected segment
// may span inline DOM nodes.
export const trimRangeWhitespaceAroundPoint = (
  range: Range,
  pointNode: Node,
  pointOffset: number,
): boolean => {
  const slices = getSelectedTextSlices(range);
  const text = slices.map(({ node, start, end }) => node.data.slice(start, end)).join('');
  if (!text || text !== range.toString() || !/\s/u.test(text)) return false;

  let caretOffset: number | null = null;
  let consumed = 0;
  for (const slice of slices) {
    const length = slice.end - slice.start;
    if (slice.node === pointNode && pointOffset >= slice.start && pointOffset <= slice.end) {
      caretOffset = consumed + pointOffset - slice.start;
      break;
    }
    consumed += length;
  }
  if (caretOffset === null) return false;

  const isWhitespace = (char: string): boolean => /\s/u.test(char);
  let pivot: number;
  if (caretOffset < text.length && !isWhitespace(text[caretOffset]!)) {
    pivot = caretOffset;
  } else if (caretOffset > 0 && !isWhitespace(text[caretOffset - 1]!)) {
    pivot = caretOffset - 1;
  } else {
    return false;
  }

  let segmentStart = pivot;
  while (segmentStart > 0 && !isWhitespace(text[segmentStart - 1]!)) segmentStart--;
  let segmentEnd = pivot + 1;
  while (segmentEnd < text.length && !isWhitespace(text[segmentEnd]!)) segmentEnd++;
  if (segmentStart === 0 && segmentEnd === text.length) return false;

  const boundaryAt = (target: number, side: 'start' | 'end') => {
    let offset = 0;
    for (const slice of slices) {
      const length = slice.end - slice.start;
      const nextOffset = offset + length;
      if (target < nextOffset || (side === 'end' && target === nextOffset)) {
        return { node: slice.node, offset: slice.start + target - offset };
      }
      offset = nextOffset;
    }
    return null;
  };

  const start = boundaryAt(segmentStart, 'start');
  const end = boundaryAt(segmentEnd, 'end');
  if (!start || !end) return false;
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return true;
};

// A footnote marker right after a word joins it in a native word selection
// (letters followed by digits make one word), so a double-click or long-press
// on "fox¹" picked "fox1" (#6803). Markers are a noteref link or a superscript
// or link holding only a marker, as Read Aloud skips them.
const NOTE_MARKER_TEXT = /^\s*[[(]?[*\d\u2020\u2021\u00a7]+[)\]]?\s*$/;

const isNoteMarker = (el: Element): boolean => {
  if (!NOTE_MARKER_TEXT.test(el.textContent ?? '')) return false;
  const type = el.getAttribute('epub:type') ?? '';
  return (
    el.localName === 'sup' ||
    (el.localName === 'a' && el.hasAttribute('href')) ||
    /\bnoteref\b/.test(type) ||
    el.getAttribute('role') === 'doc-noteref'
  );
};

const outermostNoteMarker = (node: Node): Element | null => {
  let marker: Element | null = null;
  for (
    let el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    el;
    el = el.parentElement
  ) {
    if (isNoteMarker(el)) marker = el;
    else if (marker) break;
  }
  return marker;
};

const markerAtBoundary = (container: Node, offset: number, side: 'start' | 'end') => {
  if (container.nodeType === Node.ELEMENT_NODE) {
    const child = container.childNodes[side === 'end' ? offset - 1 : offset];
    return child?.nodeType === Node.ELEMENT_NODE && isNoteMarker(child as Element)
      ? (child as Element)
      : null;
  }
  return outermostNoteMarker(container);
};

// Drop a footnote marker from either end of a word selection. Only for a
// captured Range snapshot (see trimRangeWhitespaceAroundPoint); a selection
// that is nothing but the marker is left as it is.
export const trimNoteMarkersFromWordRange = (range: Range): boolean => {
  const trimmed = range.cloneRange();
  let changed = false;
  const endMarker = markerAtBoundary(range.endContainer, range.endOffset, 'end');
  if (endMarker && !endMarker.contains(range.startContainer)) {
    trimmed.setEndBefore(endMarker);
    changed = true;
  }
  const startMarker = markerAtBoundary(range.startContainer, range.startOffset, 'start');
  if (startMarker && !startMarker.contains(range.endContainer)) {
    trimmed.setStartAfter(startMarker);
    changed = true;
  }
  if (!changed || trimmed.collapsed || !trimmed.toString().trim()) return false;
  range.setStart(trimmed.startContainer, trimmed.startOffset);
  range.setEnd(trimmed.endContainer, trimmed.endOffset);
  return true;
};

// --- Android hyphenation selection-bounds bug (issue #1553) -----------------
//
// Blink's `LayoutSelection::ComputePaintingSelectionStateForCursor` compares
// the selection's paragraph text-content offsets against each fragment's
// `TextOffset()`. Auto/soft-hyphen fragments are layout-generated text whose
// offsets are self-relative ({0,1}), so a touch selection starting at the
// first character of a paragraph marks EVERY hyphen fragment in it as a
// selection start: the native start handle is painted on the paragraph's last
// hyphen and drag gestures re-anchor the selection base there. The helpers
// below detect that condition so the app can repair the range and suppress
// the broken native handles (touch handles are the only consumer of the bogus
// bounds, so mouse/desktop selections are unaffected).

const isInlineDisplay = (el: Element): boolean => {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display ?? '';
  return display === 'inline' || display.startsWith('ruby');
};

// The element establishing the inline formatting context the range starts in.
const getBlockAncestor = (node: Node): Element | null => {
  let el: Element | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (el && isInlineDisplay(el)) {
    el = el.parentElement;
  }
  return el;
};

// Whether the range starts at the first character of its paragraph's inline
// content (leading collapsed whitespace does not count: it never reaches the
// paragraph's laid-out text, so the selection still maps to offset 0).
export const isRangeStartAtBlockStart = (range: Range): boolean => {
  const block = getBlockAncestor(range.startContainer);
  if (!block) return false;
  const probe = (block.ownerDocument ?? document).createRange();
  try {
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
  } catch {
    return false;
  }
  return probe.toString().trim().length === 0;
};

// A generated hyphen is the only way a single text node produces two adjacent
// boxes on the same line where the trailing one is sub-glyph narrow.
const HYPHEN_MAX_EM = 0.6;
const HYPHEN_ADJACENCY_PX = 2;

interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const hasTrailingHyphenRectPattern = (
  rects: RectLike[],
  emPx: number,
  vertical: boolean,
): boolean => {
  for (let i = 1; i < rects.length; i++) {
    const a = rects[i - 1]!;
    const b = rects[i]!;
    const sameLine = vertical
      ? Math.abs(a.left - b.left) < Math.max(a.width, b.width) / 2
      : Math.abs(a.top - b.top) < Math.max(a.height, b.height) / 2;
    if (!sameLine) continue;
    const adjacent = vertical
      ? Math.abs(b.top - (a.top + a.height)) <= HYPHEN_ADJACENCY_PX
      : Math.abs(b.left - (a.left + a.width)) <= HYPHEN_ADJACENCY_PX ||
        Math.abs(a.left - (b.left + b.width)) <= HYPHEN_ADJACENCY_PX;
    if (!adjacent) continue;
    const size = vertical ? b.height : b.width;
    if (size > 0 && size <= emPx * HYPHEN_MAX_EM) return true;
  }
  return false;
};

const blockHasGeneratedHyphens = (block: Element, vertical: boolean): boolean => {
  const doc = block.ownerDocument;
  const win = doc.defaultView;
  if (!win) return false;
  const emPx = parseFloat(win.getComputedStyle(block).fontSize) || 16;
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const probe = doc.createRange();
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!(node as Text).data.trim()) continue;
    let rects: RectLike[];
    try {
      probe.selectNodeContents(node);
      rects = Array.from(probe.getClientRects());
    } catch {
      return false;
    }
    if (hasTrailingHyphenRectPattern(rects, emPx, vertical)) return true;
  }
  return false;
};

// Whether painting this selection hits the Blink generated-hyphen bounds bug:
// it starts at the first character of a paragraph that renders hyphens.
export const isHyphenHandleBugProneRange = (range: Range, vertical = false): boolean => {
  const block = getBlockAncestor(range.startContainer);
  if (!block) return false;
  const win = block.ownerDocument.defaultView;
  if (!win) return false;
  const style = win.getComputedStyle(block);
  const mayHyphenate =
    style.getPropertyValue('hyphens') === 'auto' ||
    style.getPropertyValue('-webkit-hyphens') === 'auto' ||
    (block.textContent ?? '').includes('­');
  if (!mayHyphenate) return false;
  if (!isRangeStartAtBlockStart(range)) return false;
  return blockHasGeneratedHyphens(block, vertical);
};

// Window-coordinate position of the caret at a DOM point, or null. The book
// content lives in a (possibly very wide, multi-column) iframe translated by the
// pagination offset, so map the caret from iframe space via the iframe element's
// on-screen rect.
export const caretWindowPos = (
  doc: Document,
  node: Node | null,
  caretOffset: number,
): Point | null => {
  const win = doc.defaultView;
  if (!node || !win) return null;
  let rect: DOMRect;
  try {
    const range = doc.createRange();
    const offset =
      node.nodeType === Node.TEXT_NODE
        ? Math.min(caretOffset, (node.textContent ?? '').length)
        : caretOffset;
    range.setStart(node, offset);
    range.collapse(true);
    rect = range.getBoundingClientRect();
  } catch {
    return null;
  }
  // An unmeasurable range (e.g. focus on an empty element) collapses to 0,0,0,0.
  if (rect.top === 0 && rect.bottom === 0 && rect.left === 0 && rect.right === 0) return null;
  const feRect = win.frameElement?.getBoundingClientRect();
  return {
    x: (rect.left + rect.right) / 2 + (feRect?.left ?? 0),
    y: (rect.top + rect.bottom) / 2 + (feRect?.top ?? 0),
  };
};

// The same for the selection focus, for the keyboard turn-on-cross check.
export const focusCaretWindowPos = (doc: Document, sel: Selection): Point | null =>
  caretWindowPos(doc, sel.focusNode, sel.focusOffset);

// Rebuild a selection range between a known-good anchor and the caret at a
// point (in `doc` viewport coordinates) — used to restore the range a
// corrupted long-press drag was meant to produce: anchored at the
// gesture-initial position, ending where the finger was. Snapped to word
// boundaries like the native word-granularity drag.
export const rangeFromAnchorToPoint = (
  doc: Document,
  anchorNode: Node,
  anchorOffset: number,
  x: number,
  y: number,
  drag: PdfDrag = { node: anchorNode },
): Range | null => {
  let pointNode: Node | null = null;
  let pointOffset = 0;
  const pdfCaret = getPdfCaretPosition(doc, x, y, drag);
  if (pdfCaret) {
    pointNode = pdfCaret.node;
    pointOffset = pdfCaret.offset;
  } else if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      pointNode = pos.offsetNode;
      pointOffset = pos.offset;
    }
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      pointNode = range.startContainer;
      pointOffset = range.startOffset;
    }
  }
  if (!pointNode) return null;
  const range = doc.createRange();
  let forward: boolean;
  try {
    const anchorPoint = doc.createRange();
    anchorPoint.setStart(anchorNode, anchorOffset);
    anchorPoint.collapse(true);
    const caretPoint = doc.createRange();
    caretPoint.setStart(pointNode, pointOffset);
    caretPoint.collapse(true);
    forward = anchorPoint.compareBoundaryPoints(Range.START_TO_START, caretPoint) <= 0;
    if (forward) {
      range.setStart(anchorNode, anchorOffset);
      range.setEnd(pointNode, pointOffset);
    } else {
      range.setStart(pointNode, pointOffset);
      range.setEnd(anchorNode, anchorOffset);
    }
  } catch {
    return null;
  }
  if (range.collapsed) return null;
  snapDragToWords(range, forward);
  return range;
};

// During a long-press drag the bug re-anchors the selection base at the last
// hyphen, dropping the word the gesture started on. If the gesture-initial
// anchor fell out of the final range, rebuild [initial anchor → focus] (the
// focus is where the finger actually went) and snap it to word boundaries
// like the native word-granularity drag would.
export const repairJumpedSelectionRange = (
  sel: Selection,
  initialNode: Node,
  initialOffset: number,
): Range | null => {
  if (sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const { focusNode, focusOffset } = sel;
  const doc = range.startContainer.ownerDocument;
  if (!focusNode || !doc) return null;
  try {
    if (range.comparePoint(initialNode, initialOffset) === 0) return null;
  } catch {
    return null;
  }
  const repaired = doc.createRange();
  try {
    const initialPoint = doc.createRange();
    initialPoint.setStart(initialNode, initialOffset);
    initialPoint.collapse(true);
    const focusPoint = doc.createRange();
    focusPoint.setStart(focusNode, focusOffset);
    focusPoint.collapse(true);
    if (initialPoint.compareBoundaryPoints(Range.START_TO_START, focusPoint) <= 0) {
      repaired.setStart(initialNode, initialOffset);
      repaired.setEnd(focusNode, focusOffset);
    } else {
      repaired.setStart(focusNode, focusOffset);
      repaired.setEnd(initialNode, initialOffset);
    }
  } catch {
    return null;
  }
  if (repaired.collapsed) return null;
  snapRangeToWords(repaired);
  return repaired;
};

export const getTextFromRange = (range: Range, rejectTags: string[] = []): string => {
  // pdf.js breaks every printed line with a <br>; rebuild paragraphs from the
  // page geometry instead of emitting one line per line (#5814).
  const textLayer = getPdfTextLayer(range);
  if (textLayer) return getPdfTextFromRange(range, textLayer);

  const clonedRange = range.cloneRange();
  const fragment = clonedRange.cloneContents();
  const walker = document.createTreeWalker(
    fragment,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      // Rejecting the element skips all of it: markup nested in an <rt>, or
      // the <rt>s inside an <rtc>.
      acceptNode: (node) =>
        node.nodeType === Node.ELEMENT_NODE &&
        rejectTags.includes((node as Element).tagName.toLowerCase())
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    },
  );

  // Preserve explicit line and paragraph boundaries. Without this, adjacent
  // PDF lines or HTML paragraphs collapse into a single token.
  let text = '';
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node as Text).nodeValue ?? '';
    } else {
      const tagName = (node as Element).tagName.toLowerCase();
      if (tagName === 'p' && text && !text.endsWith('\n')) {
        text += '\n';
      } else if (tagName === 'br') {
        text += '\n';
      }
    }
  }

  return text;
};

const BLOCK_DISPLAY = /^(block|flex|grid|flow-root|list-item|table)/;

export interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

const isBoldWeight = (weight: string) =>
  weight === 'bold' || weight === 'bolder' || Number.parseInt(weight, 10) >= 600;

// The selection as the reader sees it, for quote cards (#5830), as runs of
// bold / italic text: whitespace collapsed the way CSS does, nodes hidden with
// display: none (a toggled-off translation) and ruby annotations skipped, and a
// line break at each block boundary or <br>. getTextFromRange keeps raw
// text-node values, whose source-formatting newlines would read as paragraph
// breaks.
export const getRenderedRunsFromRange = (range: Range, excludeSelector?: string): TextRun[] => {
  const doc = range.startContainer.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || getPdfTextLayer(range)) {
    return [{ text: getTextFromRange(range, ['rt', 'rp', 'rtc']), bold: false, italic: false }];
  }

  const styleOf = (el: Element) => win.getComputedStyle(el);
  const blockOf = (node: Node) => {
    let el = node.parentElement;
    while (el && !BLOCK_DISPLAY.test(styleOf(el).display)) el = el.parentElement;
    return el;
  };

  const runs: TextRun[] = [];
  let text = '';
  const append = (value: string, bold: boolean, italic: boolean) => {
    if (!value) return;
    text += value;
    const last = runs.at(-1);
    if (last && last.bold === bold && last.italic === italic) last.text += value;
    else runs.push({ text: value, bold, italic });
  };
  const lineBreak = () => {
    const last = runs.at(-1);
    if (!last) return;
    const trimmed = last.text.trimEnd();
    text = text.slice(0, text.length - (last.text.length - trimmed.length)) + '\n';
    last.text = `${trimmed}\n`;
  };

  let lastBlock: Element | null | undefined;
  const addText = (node: Text) => {
    const parent = node.parentElement;
    const style = parent ? styleOf(parent) : null;
    if (style?.visibility === 'hidden') return;
    const raw = node.nodeValue ?? '';
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : raw.length;
    let value = raw.slice(start, end);
    const block = blockOf(node);
    if (lastBlock !== undefined && block !== lastBlock && text && !text.endsWith('\n')) {
      lineBreak();
    }
    lastBlock = block;
    if (!parent?.closest('pre') && !style?.whiteSpace.startsWith('pre')) {
      value = value.replace(/[\t\n\r ]+/g, ' ');
      if (!text || /[ \n]$/.test(text)) value = value.replace(/^ /, '');
    }
    append(
      value,
      !!style && isBoldWeight(style.fontWeight),
      !!style && /italic|oblique/.test(style.fontStyle),
    );
  };

  const root = range.commonAncestorContainer;
  const rootElement = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : root.parentElement;
  if (excludeSelector && rootElement?.closest(excludeSelector)) return runs;
  if (root.nodeType === Node.TEXT_NODE) {
    addText(root as Text);
    return runs;
  }
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (
          (excludeSelector && el.matches(excludeSelector)) ||
          /^(rt|rp|rtc)$/i.test(el.tagName) ||
          styleOf(el).display === 'none'
        ) {
          return NodeFilter.FILTER_REJECT;
        }
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) addText(node as Text);
    else if ((node as Element).tagName.toLowerCase() === 'br') {
      const last = runs.at(-1);
      append('\n', last?.bold ?? false, last?.italic ?? false);
    }
  }
  return runs;
};

export const getRenderedTextFromRange = (range: Range, excludeSelector?: string): string =>
  getRenderedRunsFromRange(range, excludeSelector)
    .map((run) => run.text)
    .join('');
