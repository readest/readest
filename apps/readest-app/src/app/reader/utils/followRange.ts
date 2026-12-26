import { ViewSettings } from '@/types/book';
import { FoliateView, Renderer } from '@/types/view';
import { isOnSplitPage } from './splitWidePages';

// Text the book hides is still read aloud: a display:none long description
// next to a figure, or screen-reader text off the left edge. It has no box on
// the page, and foliate settles a box-less anchor on the section start (#7153),
// so the view holds still until the voice reaches text that is shown. Same
// test as the rect foliate's scrollToAnchor picks.
export const isRendered = (range: Range) => renderedRects(range).length > 0 || isOnSplitPage(range);

const renderedRects = (range: Range) =>
  Array.from(range.getClientRects()).filter(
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
// turned to, unless Read Aloud has just taken the view there: foliate names the
// page only once the view has stood still for a moment.
export const followedContent = <T extends { index?: number }>(
  view: FoliateView,
  contents: T[],
  ttsIndex: number,
) =>
  (showsPagesAround(view) &&
    (ttsIndex < view.renderer.primaryIndex || isFollowGliding(view) || isAtFollowPosition(view)) &&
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

// Vertical text in a scrolled view scrolls sideways, and foliate counts its
// start and end from the section's right edge (#8639).
const scrollsVerticalText = ({ renderer, book }: FoliateView) =>
  renderer.scrolled && renderer.sideProp === 'width' && book.rendition?.layout !== 'pre-paginated';

// Pages read right to left are laid out from the section's right edge, and
// foliate counts their start and end from it too (#8655). The paginator sets
// dir="rtl" on itself only for these pages.
const pagesRightToLeft = ({ renderer, book }: FoliateView) =>
  !renderer.scrolled &&
  renderer.sideProp === 'width' &&
  book.rendition?.layout !== 'pre-paginated' &&
  renderer.getAttribute('dir') === 'rtl';

// Where a rect of the text lies along the scroll axis, counted as the renderer
// counts its start and end, given where the text's page is placed. A rect
// counts from the left.
export const spanAlongScroll = (
  view: FoliateView,
  rect: { x: number; y: number; width: number; height: number },
  { offset, scale }: { offset: number; scale: number },
) => {
  const { sideProp, viewSize } = view.renderer;
  if (scrollsVerticalText(view) || pagesRightToLeft(view)) {
    return { from: viewSize - rect.x - rect.width, to: viewSize - rect.x };
  }
  const from = offset + rect[sideProp === 'height' ? 'y' : 'x'] * scale;
  return { from, to: from + rect[sideProp] * scale };
};

// The follow glides, easing out as foliate's animated scrolls do, only when
// page turns animate: Paging Animation on, never on e-ink (the renderer's
// `animated` attribute), and not when the system asks for reduced motion.
const SCROLLED_FOLLOW_GLIDE_MS = 250;
// Past two frames at 60 Hz, or one at 30 Hz.
const LATE_FRAME_MS = 40;
const glides = new WeakMap<Renderer, { target: number; stop: () => void }>();

// Whether the view is on its way to the voice: a relocate meanwhile sees it
// before it gets there.
export const isFollowGliding = (view: FoliateView) => glides.has(view.renderer);

// Where the follow last put the view. A scroll event for its own move arrives
// a frame later: after a glide's last frame, and with no glide for a jump.
const followPositions = new WeakMap<Renderer, number>();

// Whether the view is where the follow put it: the scroll that got it there
// was Read Aloud's, not the reader's (#8310).
export const isAtFollowPosition = ({ renderer }: FoliateView) => {
  const placed = followPositions.get(renderer);
  return placed !== undefined && Math.abs(renderer.containerPosition - placed) <= 0.5;
};

const scrollFollowTo = (renderer: Renderer, aim: number, jump: boolean) => {
  glides.get(renderer)?.stop();
  // Scroll positions stop at the top: aim there, so the glide eases into it
  // and text is judged where the view really ends up.
  const target = Math.max(0, aim);
  // A hidden WebView pauses animation frames while Read Aloud plays on, and
  // the reading position is saved from where the view is (FoliateViewer).
  if (
    jump ||
    !renderer.hasAttribute('animated') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.hidden
  ) {
    renderer.containerPosition = target;
    followPositions.set(renderer, renderer.containerPosition);
    return;
  }
  const from = renderer.containerPosition;
  let placed = from;
  let elapsed = 0;
  let lastFrame: number | undefined;
  let frame = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    glides.delete(renderer);
  };
  const step = (ms: number) => {
    // The reader scrolled or started selecting text meanwhile: the view is
    // theirs, as Read Aloud doesn't follow while text is selected.
    if (
      Math.abs(renderer.containerPosition - placed) > 0.5 ||
      renderer.getContents().some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)
    ) {
      return stop();
    }
    elapsed += ms;
    const t = Math.min(1, elapsed / SCROLLED_FOLLOW_GLIDE_MS);
    renderer.containerPosition = from + (target - from) * (1 - (1 - t) ** 2);
    // Read back: the scroll position rounds to whole pixels.
    placed = renderer.containerPosition;
    followPositions.set(renderer, placed);
    if (t < 1) frame = requestAnimationFrame(tick);
    else stop();
  };
  // Many glides start with a sentence, whose other work holds up the first
  // frames. The glide sets off once a frame comes on time, so it doesn't jump
  // and stall on the way, or after as long as it takes itself.
  //
  // A frame moves it on by at most two frames at 60 Hz, the first by one: a
  // glide held up later picks up where it paused instead of leaping ahead.
  let waited = 0;
  const tick = (now: number) => {
    const ms = now - (lastFrame ?? now);
    lastFrame = now;
    if (!elapsed && ms > LATE_FRAME_MS) {
      waited += ms;
      if (waited < SCROLLED_FOLLOW_GLIDE_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
    }
    step(Math.min(ms, 1000 / (elapsed ? 30 : 60)));
  };
  // Land when the glide would have if frames stop: the page was hidden
  // meanwhile, or a CarPlay-only WebView reports visible without running any.
  timeout = setTimeout(() => {
    if (lastFrame === undefined || document.hidden) step(SCROLLED_FOLLOW_GLIDE_MS);
  }, SCROLLED_FOLLOW_GLIDE_MS + 100);
  frame = requestAnimationFrame(tick);
  glides.set(renderer, { target, stop });
};

// Glide to the top of a loaded page in the scrolled strip, where foliate's goTo
// jumps to, or as near as the end of the book lets it.
export const glideToPage = ({ renderer }: FoliateView, doc: Document) => {
  const { y } = doc.defaultView!.frameElement!.getBoundingClientRect();
  const top = renderer.start + y - renderer.getBoundingClientRect().y;
  scrollFollowTo(
    renderer,
    Math.min(top, renderer.viewSize - (renderer.end - renderer.start)),
    false,
  );
};

// The text after a point in its document, a text node at a time. A
// fixed-layout page can be an SVG document, which has no body.
function* textFrom(container: Node, offset: number) {
  const doc = container.ownerDocument!;
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
  let node: Node | null =
    container.nodeType === Node.TEXT_NODE ? container : (container.childNodes[offset] ?? null);
  if (node) {
    walker.currentNode = node;
  } else {
    // Past the container's last child: the text after its last descendant.
    walker.currentNode = container;
    while (walker.currentNode.lastChild) walker.currentNode = walker.currentNode.lastChild;
    node = walker.nextNode();
  }
  for (; node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = doc.createRange();
    text.selectNodeContents(node);
    if (node === container) text.setStart(node, offset);
    yield text;
  }
}

// The first line after the range's last one, of the text read after it: the
// rest of its document or, at a fixed-layout page's end, the next page. None
// when that text goes on higher up, in the next column.
const lineAfter = (view: FoliateView, range: Range) => {
  const last = renderedRects(range).at(-1);
  if (!last) return null;
  for (const text of textFrom(range.endContainer, range.endOffset)) {
    for (const rect of renderedRects(text)) {
      // Higher up by a line or more: furigana sits right on top of its line.
      if (rect.y + rect.height <= last.y - last.height) return null;
      if (rect.y + rect.height / 2 > last.y + last.height)
        return spanAlongScroll(view, rect, pagePlacement(view, range));
    }
  }
  if (!showsPagesAround(view)) return null;
  const contents = view.renderer.getContents();
  const index = contents.find(({ doc }) => doc === range.endContainer.ownerDocument)?.index;
  const next = contents.find((x) => index !== undefined && x.index === index + 1)?.doc;
  const root = next && (next.body ?? next.documentElement);
  for (const text of root ? textFrom(root, 0) : []) {
    const rect = renderedRects(text)[0];
    if (rect) return spanAlongScroll(view, rect, pagePlacement(view, text));
  }
  return null;
};

// Scroll once the text reaches an edge of the view, or the line read after it
// is below the view, so it shows before the voice gets there. Measured, not
// compared with the last relocate's visible range: a scroll relocates only
// after a debounce, and a word spoken meanwhile must not scroll again.
//
// `jump`: Read Aloud has just moved the view itself (to the page it moves on
// to, or back to the voice), with no glide and often before the screen shows
// the move. A glide from there would drop the view to the new page's top and
// glide back up, so the follow after the move jumps, as before the glide.
//
// `wordsFollow`: the range is a sentence whose words are followed next, marked
// before its audio may be ready. One that goes on higher up the page, in the
// next column or after a page number drawn at its foot, has a box up to the
// top: placed by it, the view would go there until the first word brings it
// back. While a line of it is on screen the view holds still; otherwise it is
// placed by its lines from the first one down.
//
// `readsOn`: Read Aloud reads the text after the range next. Not while an A-B
// repeat goes back from its end to its start: the view follows as it did before.
export const followInScrolledView = (
  view: FoliateView,
  range: Range,
  viewSettings: ViewSettings,
  jump = false,
  wordsFollow = false,
  readsOn = false,
) => {
  const { start, end } = view.renderer;
  // Mid-glide, text is judged where the glide leaves the view, as the jump did.
  // Read Aloud's own move ends the glide: text is judged where the view is.
  const glide = jump ? undefined : glides.get(view.renderer);
  const ahead = glide ? glide.target - view.renderer.containerPosition : 0;
  const placement = pagePlacement(view, range);
  const { scale, pageEnd } = placement;
  const lines = (wordsFollow ? renderedRects(range) : [range.getBoundingClientRect()]).map((rect) =>
    spanAlongScroll(view, rect, placement),
  );
  const first = lines[0]!;
  // Higher up by a line or more: furigana sits right on top of its own line.
  const higherUp = first.from - (first.to - first.from);
  const fromFirst = lines.filter(({ to }) => to > higherUp);
  const rangeTop = Math.min(...fromFirst.map(({ from }) => from));
  const rangeBottom = Math.max(...fromFirst.map(({ to }) => to));

  // Vertical text passes under the header's strip at the right edge and the
  // footer's at the left, each as wide as its margin.
  const vertical = scrollsVerticalText(view);
  const headerScrollOverlap = viewSettings.showHeader
    ? vertical
      ? viewSettings.marginRightPx
      : viewSettings.marginTopPx
    : 0;
  const footerScrollOverlap = viewSettings.showFooter
    ? vertical
      ? viewSettings.marginLeftPx
      : viewSettings.marginBottomPx
    : 0;
  // Overlap only applies to fixed-layout scrolling (see viewPagination).
  const scrollingOverlap =
    view.book.rendition?.layout === 'pre-paginated' ? viewSettings.scrollingOverlap : 0;
  const top = start + ahead + headerScrollOverlap + scrollingOverlap;
  const bottom = end + ahead - footerScrollOverlap - scrollingOverlap;
  const goesUp = fromFirst.length < lines.length;
  if (goesUp && lines.some(({ from, to }) => from >= top && to <= bottom)) return;
  const outOfView = rangeBottom > bottom || rangeTop < top;
  if (!placesScrolledFollow(view)) {
    if (outOfView) view.renderer.scrollToAnchor?.(range);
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
  const shift = Math.min(rangeTop - start - context, pageEnd - start - (end - start) / 2 - 1);
  if (!outOfView) {
    // The line read next, below the view: the view moves on before the voice
    // gets there, if that brings it on screen.
    const next = readsOn && lineAfter(view, range);
    if (!next || next.to <= bottom || next.to > bottom - ahead + shift) return;
  }
  scrollFollowTo(view.renderer, view.renderer.containerPosition + shift, jump);
};
