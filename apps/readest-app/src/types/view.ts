import { BookDoc, SectionItem, TOCItem } from '@/libs/document';
import { BookNote, BookSearchConfig, BookSearchResult } from '@/types/book';
import { TTSGranularity } from '@/services/tts';
import { TTS } from 'foliate-js/tts.js';
import type { MediaOverlayTTS } from '@/services/tts/mediaOverlay/MediaOverlayTTS';
import type { PageCache } from '@/services/pageCache';
import { LocaleWithTextInfo } from './misc';

// The mark source driving Read Aloud: foliate's text segmentation for
// synthesized speech, or the book's own Media Overlay pars when playing its
// recorded narration. Both expose the same navigation surface.
export type ViewTTS = TTS | MediaOverlayTTS;

export const NOTE_PREFIX = 'foliate-note:';

type RangeAnchor = (doc: Document) => Range;

export interface Renderer extends HTMLElement {
  getSpreadOf?: (
    section: SectionItem,
  ) => { index: number; side: 'left' | 'right' | 'center' } | undefined;
  scrolled?: boolean;
  scrollLocked: boolean;
  size: number; // current page height
  viewSize: number; // whole document view height
  start: number;
  end: number;
  page: number; // section page index (0-based)
  pages: number; // section page count
  atStart: boolean;
  // Nothing comes after this. The page after the last one (`end-page`) counts.
  atEnd: boolean;
  // The last page of the book is on screen, or the page after it.
  atLastPage: boolean;
  containerPosition: number;
  getPageTurnKey?: (delta?: number) => string | null;
  /** Retained fixed-layout views: prepare, scrub and settle without snapshots. */
  preparePageTurn?: (forward: boolean) => Promise<boolean>;
  beginPageTurn?: (forward: boolean) => Promise<boolean>;
  movePageTurn?: (progress: number) => void;
  endPageTurn?: (commit: boolean, duration?: number) => Promise<boolean>;
  cancelPageTurn?: () => void;
  previewShift?: number; // how far a page preview has scrolled the view, in px
  previewPage?: <T>(
    forward: boolean,
    capture: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<{ key: string; value: T } | null>;
  /** For a turn drawn before `next` or `prev` makes it: a new layout makes it first.
   * Returns a function that ends this and tells whether that happened. */
  holdTurn?: (forward: boolean) => () => boolean;
  // Sub-pixel remainder of the scroll position, rendered as a transform on the
  // scrollport because scroll offsets themselves quantize to whole CSS pixels.
  subpixelOffset: number;
  // A layer that moves with the pages and shows only beside them, for what
  // belongs there; the paginator has one, fixed layout doesn't.
  outerLayer?: HTMLElement;
  scrollProp: 'scrollLeft' | 'scrollTop';
  sideProp: 'width' | 'height';
  pageColors?: {
    background?: string;
    foreground?: string;
    keepImages?: boolean;
  };
  columnCount?: number;
  open: (book: BookDoc) => Promise<void>;
  extend: (book: BookDoc) => void;
  setAttribute: (name: string, value: string | number) => void;
  removeAttribute: (name: string) => void;
  // `discrete`: a tap or key, which may turn again once the last turn's page is shown
  next: (distance?: number, options?: { discrete?: boolean }) => Promise<void>;
  prev: (distance?: number, options?: { discrete?: boolean }) => Promise<void>;
  // Fixed layout: turns a two-page view by one page
  turnOnePage?: (forward: boolean) => Promise<void>;
  nextSection?: () => Promise<void>;
  prevSection?: () => Promise<void>;
  render?: () => Promise<void>;
  goTo: (params: {
    index: number;
    anchor?: number | RangeAnchor;
    focus?: boolean;
  }) => Promise<void>;
  setStyles?: (css: string) => void;
  setPageCache?: (cache: PageCache | null) => void;
  primaryIndex: number;
  getContents: () => {
    doc: Document;
    index?: number;
    overlayer?: unknown;
    // readest/foliate-js#133: measured column count of the rendered view;
    // absent on foliate builds older than the #133 squash (1a1cf1d).
    contentPages?: number;
  }[];
  scrollToAnchor?: (anchor: number | Range | Element, reason?: string, smooth?: boolean) => void;
  focusView?: () => void;
  addEventListener: (
    type: string,
    listener: EventListener,
    option?: AddEventListenerOptions,
  ) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
  showLoupe?: (
    x: number,
    y: number,
    options: {
      isVertical: boolean;
      color: string;
      gap: number;
      margin: number;
      radius: number;
      magnification: number;
    },
  ) => void;
  hideLoupe?: () => void;
  // `point`: the middle of the fingers, or the mouse pointer, in the main
  // window. What it was on when the pinch began stays under it. `glide`: ease
  // into this zoom instead of jumping to it.
  pinchZoom?: (ratio: number, point?: { x: number; y: number }, glide?: boolean) => void;
  // Fixed layout: horizontal pan as a fraction of the page's horizontal overflow.
  panX?: number | null;
  // Fixed layout: the view box the zoom applies to (BookConfig.zoomBox).
  zoomBox?: { width: number; height: number } | null;
  // Fixed layout: the scale factor in use, in percent. A resize can move it
  // off the 'scale-factor' attribute (#8379).
  scaleFactor?: number;
  // `commit` false: no zoom change follows, so keep no position for one.
  pinchEnd?: (commit?: boolean) => void;
  destroy: () => void;
}

// A CFI, an href, a section index, or a fraction of the book.
type GoToTarget = string | number | { fraction: number };

// The list a step walks through. Steps through one list in a row make a run.
export type StepKind = 'search' | 'booknotes' | 'slider' | 'xray';

export interface FoliateView extends HTMLElement {
  open: (book: BookDoc) => Promise<void>;
  // Takes in the sections the open book got after its last one.
  extend: () => Promise<void>;
  close: () => void;
  init: (options: { lastLocation: string }) => void;
  // `focus` moves focus to the destination: only for a navigation the user
  // asked for (a TOC entry, a bookmark, a search result), never for one that
  // runs on its own (restoring the position, sync, read aloud).
  // `step`: one jump in a run the reader makes in a row through one list
  // (search results, annotations, X-Ray quotes, the progress slider). A run
  // keeps one history entry, so Back returns to where it started (see wrappedFoliateView).
  goTo: (target: GoToTarget, options?: { focus?: boolean; step?: StepKind }) => void;
  goToFraction: (fraction: number) => void;
  // Back and Forward go here (foliate's popstate), without a history push.
  goToHistoryState: (state: GoToTarget) => Promise<void>;
  getSectionFractions: () => number[];
  prev: (distance?: number, options?: { discrete?: boolean }) => Promise<void>;
  next: (distance?: number, options?: { discrete?: boolean }) => Promise<void>;
  pan: (dx: number, dy: number) => void;
  isOverflowX: () => boolean;
  isOverflowY: () => boolean;
  goLeft: () => void;
  goRight: () => void;
  getCFI: (index: number, range?: Range) => string;
  // The TOC entry and the book's printed page (page-list) a range is in.
  getProgressOf: (
    index: number,
    range: Range,
  ) => { tocItem?: TOCItem | null; pageItem?: TOCItem | null };
  getCFIProgress: (cfi: string) => Promise<{
    fraction: number;
    section: { current: number; total: number };
    location: { current: number; next: number; total: number };
    time: { section: number; total: number };
  } | null>;
  resolveCFI: (cfi: string) => { index: number; anchor: RangeAnchor };
  resolveNavigation: (cfiOrHrefOrIndex: GoToTarget) => { index: number; anchor?: RangeAnchor };
  addAnnotation: (
    note: BookNote & { value?: string },
    remove?: boolean,
  ) => { index: number; label: string };
  search: (config: BookSearchConfig) => AsyncGenerator<BookSearchResult | string, void, void>;
  clearSearch: () => void;
  select: (target: string | number | { fraction: number }) => void;
  deselect: () => void;
  // Whether the mouse is over a highlight; `hover-annotation` tells when it changes.
  annotationHovered: boolean;
  initTTS: (
    granularity?: TTSGranularity,
    nodeFilter?: (node: Node) => number,
    highlight?: (range: Range) => void,
  ) => Promise<void>;
  book: BookDoc;
  tts: ViewTTS | null;
  // The most recent relocate location, set synchronously by foliate on every
  // relocate — fresher than the rAF-debounced readerStore progress.
  lastLocation?: { cfi?: string; range?: Range | null; tocItem?: TOCItem | null };
  isFixedLayout: boolean;
  language: {
    locale?: LocaleWithTextInfo;
    isCJK?: boolean;
    canonical?: string;
    direction?: string;
  };
  history: EventTarget & {
    canGoBack: boolean;
    canGoForward: boolean;
    back: () => void;
    forward: () => void;
    clear: () => void;
    replaceState: (state: GoToTarget) => void;
  };
  renderer: Renderer;
}

export const wrappedFoliateView = (originalView: FoliateView): FoliateView => {
  const originalAddAnnotation = originalView.addAnnotation.bind(originalView);
  originalView.addAnnotation = (note: BookNote, remove = false) => {
    // transform BookNote to foliate annotation
    const annotation = {
      value: note.cfi,
      ...note,
    };
    return originalAddAnnotation(annotation, remove);
  };

  const originalGoTo = originalView.goTo.bind(originalView);
  // A run of steps (search hits, annotations, slider moves) moves the entry its
  // first step pushed instead of pushing one per step, so Back returns to where
  // reading was, not to the previous step. The run goes on only while the
  // reader stays where its last step landed and walks the same list: a page
  // turn, any other navigation or a step through another list starts a new
  // one. A step made while the last one still loads (a slider drag that pauses
  // twice) goes on with that run too.
  let runCfi: string | undefined;
  let runFrom: string | undefined;
  let runKind: StepKind | undefined;
  let loadingStep: Promise<unknown> | undefined;
  // The CFI can change with the reader still where the step landed: a page laid
  // out again (a font that arrives, a resize) has other edges, and the second
  // look at a spread names the section in its first column. Focus moved to
  // another page (Tab) is reported the same way, so the page the step landed on
  // must still be on screen.
  let landedOn: Range | null | undefined;
  const isLandingInView = () => {
    const frame = landedOn?.startContainer.ownerDocument?.defaultView?.frameElement;
    if (!landedOn || !frame) return false;
    const { left, top } = frame.getBoundingClientRect();
    const view = originalView.renderer.getBoundingClientRect();
    return Array.from(landedOn.getClientRects()).some(
      (rect) =>
        left + rect.right > view.left &&
        left + rect.left < view.right &&
        top + rect.bottom > view.top &&
        top + rect.top < view.bottom,
    );
  };
  let watched: Renderer | undefined;
  const followLayout = () => {
    if (watched === originalView.renderer) return;
    watched = originalView.renderer;
    let lastCfi = originalView.lastLocation?.cfi;
    watched.addEventListener('relocate', (event) => {
      const cfi = originalView.lastLocation?.cfi;
      const { reason } = (event as CustomEvent<{ reason?: string }>).detail;
      const settled = reason === 'anchor' || reason === 'container-scroll';
      if (settled && lastCfi && lastCfi === runCfi && isLandingInView()) runCfi = cfi;
      lastCfi = cfi;
    });
  };
  const stepTo = async (target: GoToTarget, focus?: boolean, previous?: Promise<unknown>) => {
    try {
      const resolved = await originalView.resolveNavigation(target);
      await originalView.renderer.goTo(focus ? { ...resolved, focus } : resolved);
      // The step this one cut short pushes the run's entry when it ends.
      await previous?.catch(() => {});
      originalView.history.replaceState(target);
      return resolved;
    } catch (e) {
      console.error(`Could not go to ${target}`, e);
      return undefined;
    }
  };
  // navigate-start and navigate-end drive the viewer's loading indicator. A
  // jump made while another loads cuts it short, and the earlier one can end
  // first, so only the last one started ends the indicator.
  let lastNavigation = 0;
  const startNavigation = () => {
    originalView.dispatchEvent(new CustomEvent('navigate-start'));
    return ++lastNavigation;
  };
  const endNavigation = (id: number) => {
    if (id === lastNavigation) originalView.dispatchEvent(new CustomEvent('navigate-end'));
  };
  // The FoliateView interface declares goTo as (href: string) => void, but
  // Foliate's runtime implementation returns a Promise. Returning a Promise
  // here is compatible with the void return type in TypeScript and lets callers
  // that know about the promise (e.g. tests, async handlers) await completion.
  originalView.goTo = (
    target: GoToTarget,
    options?: { focus?: boolean; step?: StepKind },
  ): Promise<unknown> => {
    // Cross-section jumps can take seconds (the target section's images block
    // its iframe load); surface start/end so the viewer can show a spinner.
    const navigationId = startNavigation();
    if (options?.step) followLayout();
    const from = originalView.lastLocation;
    const sameRun = !!options?.step && options.step === runKind;
    const previous = sameRun ? loadingStep : undefined;
    const continues = sameRun && (!!previous || (!!from?.cfi && from.cfi === runCfi));
    if (options?.step && !continues) {
      runFrom = from?.tocItem?.label;
      runKind = options.step;
    }
    const navigation = Promise.resolve(
      continues ? stepTo(target, options.focus, previous) : originalGoTo(target, options),
    )
      .then((resolved) => {
        const to = originalView.lastLocation;
        const asked = options?.focus || options?.step;
        if (asked && from?.cfi && to?.cfi && from.cfi !== to.cfi) {
          runCfi = options.step ? to.cfi : undefined;
          landedOn = to.range;
          originalView.dispatchEvent(
            new CustomEvent('reader-jump', {
              detail: {
                from: options.step ? runFrom : from.tocItem?.label,
                to: to.tocItem?.label,
              },
            }),
          );
        }
        return resolved;
      })
      .finally(() => {
        if (loadingStep === navigation) loadingStep = undefined;
        endNavigation(navigationId);
      });
    loadingStep = options?.step ? navigation : undefined;
    return navigation;
  };

  // Back and Forward can load another section as slowly as any other jump.
  const originalGoToHistoryState = originalView.goToHistoryState;
  originalView.goToHistoryState = (state: GoToTarget) => {
    const navigationId = startNavigation();
    return originalGoToHistoryState
      .call(originalView, state)
      .finally(() => endNavigation(navigationId));
  };

  return originalView;
};
