import { ViewSettings } from '@/types/book';
import { FoliateView } from '@/types/view';

// Text the book hides is still read aloud: a display:none long description
// next to a figure, or screen-reader text off the left edge. It has no box on
// the page, and foliate settles a box-less anchor on the section start (#7153),
// so the view holds still until the voice reaches text that is shown. Same
// test as the rect foliate's scrollToAnchor picks.
export const isRendered = (range: Range) =>
  Array.from(range.getClientRects()).some(
    (r) => r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0,
  );

// In scrolled mode, the text the view follows lands this many lines below the
// top, so the lines just read stay on screen above it (#7895).
const SCROLLED_FOLLOW_CONTEXT_LINES = 3;

const lineHeightAt = (range: Range) => {
  const node = range.startContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const style = el && el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!style) return 0;
  // A 'normal' line height has no px value; browsers draw it at about 1.2em.
  return parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
};

// Whether the scrolled view places followed text itself. Vertical text scrolls
// sideways: foliate places it, as before.
export const placesScrolledFollow = (view: FoliateView) =>
  view.renderer.scrolled && view.renderer.sideProp === 'height';

// A vertically scrolled fixed-layout view shows the pages around the one under
// its middle, which foliate names as shown: the page being read can be another
// one on screen.
export const showsPagesAround = (view: FoliateView) =>
  placesScrolledFollow(view) && view.book.rendition?.layout === 'pre-paginated';

// The loaded section the view follows the voice on: the one foliate names as
// shown, or a page the reader has scrolled past, which can still be on screen:
// the voice is followed there, not turned back to its top. A page ahead is
// turned to.
export const followedContent = <T extends { index?: number }>(
  view: FoliateView,
  contents: T[],
  ttsIndex: number,
) =>
  (showsPagesAround(view) &&
    ttsIndex < view.renderer.primaryIndex &&
    contents.find((x) => x.index === ttsIndex)) ||
  contents.find((x) => x.index === view.renderer.primaryIndex) ||
  contents[0];

// A fixed-layout page is a frame of its own, placed along the scrolled strip
// and drawn at the zoom's scale, so its text is measured from the page while
// the renderer counts from the book's start. Where the frame sits, and its
// scale, map the one onto the other.
export const pagePlacement = (view: FoliateView, range: Range) => {
  const frame = range.startContainer.ownerDocument?.defaultView?.frameElement as
    | HTMLElement
    | null
    | undefined;
  if (
    view.book.rendition?.layout !== 'pre-paginated' ||
    view.renderer.sideProp !== 'height' ||
    !frame?.offsetHeight
  ) {
    return { offset: 0, scale: 1, pageEnd: Infinity };
  }
  const rect = frame.getBoundingClientRect();
  const offset = view.renderer.start + rect.y - view.renderer.getBoundingClientRect().y;
  return {
    offset,
    // offsetHeight is the frame's layout height, before a transform scales it.
    scale: rect.height / frame.offsetHeight,
    pageEnd: offset + rect.height,
  };
};

// Scroll once the text reaches an edge of the view. Measured, not compared
// with the last relocate's visible range: a scroll relocates only after a
// debounce, and a word spoken meanwhile must not scroll again.
export const followInScrolledView = (
  view: FoliateView,
  range: Range,
  viewSettings: ViewSettings,
) => {
  const rect = range.getBoundingClientRect();
  const { start, end, sideProp } = view.renderer;
  const { offset, scale, pageEnd } = pagePlacement(view, range);
  const rangeTop = offset + rect[sideProp === 'height' ? 'y' : 'x'] * scale;
  const rangeBottom = rangeTop + rect[sideProp === 'height' ? 'height' : 'width'] * scale;

  const headerScrollOverlap = viewSettings.showHeader ? viewSettings.marginTopPx : 0;
  const footerScrollOverlap = viewSettings.showFooter ? viewSettings.marginBottomPx : 0;
  // Overlap only applies to fixed-layout scrolling (see viewPagination).
  const scrollingOverlap =
    view.book.rendition?.layout === 'pre-paginated' ? viewSettings.scrollingOverlap : 0;
  const outOfView =
    rangeBottom > end - footerScrollOverlap - scrollingOverlap ||
    rangeTop < start + headerScrollOverlap + scrollingOverlap;
  if (!outOfView) return;
  if (!placesScrolledFollow(view)) {
    view.renderer.scrollToAnchor?.(range);
    return;
  }
  // At most halfway down, or in a short view the text would stay below it.
  // Never inside the band the check above counts as hidden: text landing
  // there would be followed again on every line.
  const context = Math.max(
    Math.min(SCROLLED_FOLLOW_CONTEXT_LINES * lineHeightAt(range) * scale, (end - start) / 2),
    headerScrollOverlap + scrollingOverlap,
  );
  // foliate names the page under the middle of the view as the one shown.
  // Past it, the voice's page reads as left behind: Read Aloud offers "Back to
  // Read Aloud" and stops following. A pixel short, as scroll positions round.
  view.renderer.containerPosition += Math.min(
    rangeTop - start - context,
    pageEnd - start - (end - start) / 2 - 1,
  );
};
