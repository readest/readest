import { expandRangeOverRuby } from '@/utils/ruby';
import { ViewSettings } from '@/types/book';
import { FoliateView } from '@/types/view';

export const PACER_HIGHLIGHT_KEY = 'pacer-highlight';

// How long to wait for the next section to load before giving up.
const SECTION_LOAD_TIMEOUT_MS = 5000;

export type PacerFollowSettings = Pick<
  ViewSettings,
  'showHeader' | 'showFooter' | 'marginTopPx' | 'marginBottomPx' | 'scrollingOverlap'
>;

export type PacerHighlightDraw = (rects: DOMRectList, options: Record<string, unknown>) => unknown;

interface PacerOverlayer {
  remove: (key: string) => void;
  add: (key: string, range: Range, draw: PacerHighlightDraw, options: { color: string }) => void;
}

interface PacerContent {
  doc?: Document;
  index?: number;
  overlayer?: PacerOverlayer;
}

// Text the book hides has no box on the page. Foliate then settles the anchor
// on the section start, so the view holds still until a shown word arrives.
const isRendered = (range: Range) =>
  Array.from(range.getClientRects()).some(
    (r) => r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0,
  );

const contentsOf = (view: FoliateView) => view.renderer.getContents() as PacerContent[];

/**
 * Paint `range` in the section it belongs to and drop the previous pacer
 * highlight. The range is re-anchored through a CFI first, the same way
 * text-to-speech does, so a stale range cannot be painted. Returns the range
 * that was painted, or null when there is nothing to draw.
 */
export const showPacerHighlight = (
  view: FoliateView,
  range: Range,
  docIndex: number,
  draw: PacerHighlightDraw,
): Range | null => {
  const contents = contentsOf(view);
  const content = contents.find((c) => c.index === docIndex);
  if (!content?.doc || content.index === undefined || !content.overlayer) return null;
  try {
    const cfi = view.getCFI(content.index, expandRangeOverRuby(range));
    const visibleRange = view.resolveCFI(cfi).anchor(content.doc);
    if (!visibleRange) return null;
    for (const item of contents) item.overlayer?.remove(PACER_HIGHLIGHT_KEY);
    content.overlayer.add(PACER_HIGHLIGHT_KEY, visibleRange, draw, { color: 'gray' });
    return visibleRange;
  } catch (e) {
    console.error('Failed to highlight pacer range', e);
    return null;
  }
};

export const clearPacerHighlight = (view: FoliateView): void => {
  for (const { overlayer } of contentsOf(view)) {
    overlayer?.remove(PACER_HIGHLIGHT_KEY);
  }
};

/**
 * Turn the page or scroll when `range` is outside the visible page. On-page
 * words stay put. Returns whether the view was asked to move.
 */
export const followPacerHighlight = (
  view: FoliateView,
  range: Range,
  visibleRange: Range | null | undefined,
  settings: PacerFollowSettings,
): boolean => {
  if (!isRendered(range)) return false;

  if (view.renderer.scrolled) {
    const rect = range.getBoundingClientRect();
    const { start, end, sideProp } = view.renderer;
    const rangeTop = rect[sideProp === 'height' ? 'y' : 'x'];
    const rangeBottom = rangeTop + rect[sideProp === 'height' ? 'height' : 'width'];
    const headerOverlap = settings.showHeader ? settings.marginTopPx : 0;
    const footerOverlap = settings.showFooter ? settings.marginBottomPx : 0;
    const scrollingOverlap =
      view.book?.rendition?.layout === 'pre-paginated' ? settings.scrollingOverlap : 0;
    const outOfView =
      rangeBottom > end - footerOverlap - scrollingOverlap ||
      rangeTop < start + headerOverlap + scrollingOverlap;
    if (!outOfView) return false;
    view.renderer.scrollToAnchor?.(range);
    return true;
  }

  if (!visibleRange) return false;
  try {
    // comparePoint is -1 before the page, 0 on it, 1 after it. A word that
    // overlaps the page must not turn it. (compareBoundaryPoints is the wrong
    // tool here: jsdom swaps two of its modes, and the on-page case is easy
    // to get backwards.)
    const after = visibleRange.comparePoint(range.startContainer, range.startOffset) === 1;
    const before = visibleRange.comparePoint(range.endContainer, range.endOffset) === -1;
    if (!after && !before) return false;
    view.renderer.scrollToAnchor?.(range);
    return true;
  } catch {
    // The ranges belong to different documents while a section is loading.
    return false;
  }
};

/**
 * Load the next section and resolve once it is showing. Resolves false at the
 * end of the book, or when the section does not load.
 */
export const advancePacerSection = (view: FoliateView): Promise<boolean> => {
  if (view.renderer.atEnd || !view.renderer.nextSection) return Promise.resolve(false);
  const indexBefore = view.renderer.primaryIndex;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      view.removeEventListener('relocate', onRelocate);
      resolve(ok);
    };
    const timeout = setTimeout(() => finish(false), SECTION_LOAD_TIMEOUT_MS);
    const onRelocate = (event: Event) => {
      const detail = (event as CustomEvent<{ section?: { current?: number } }>).detail;
      const newIndex = detail?.section?.current ?? view.renderer.primaryIndex;
      if (newIndex === indexBefore) return;
      finish(true);
    };
    view.addEventListener('relocate', onRelocate);
    Promise.resolve(view.renderer.nextSection!()).catch(() => finish(false));
  });
};
