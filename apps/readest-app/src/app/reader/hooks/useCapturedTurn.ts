import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { FoliateView } from '@/types/view';
import { ViewSettings } from '@/types/book';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import {
  captureWebviewRegion,
  coverWebviewRegion,
  uncoverWebviewRegion,
  paperCurl,
} from '@/utils/bridge';
import { getInitializedAppService, isTauriAppPlatform } from '@/services/environment';
import { detectViewTransitionGroup } from '@/utils/viewTransition';
import { TURN_GESTURE_LEFT_INSET_ATTRIBUTE } from '../utils/brightnessGesture';
import { isLayeredTurnTouchActive, setLayeredTurnTouchClaimed } from '../utils/iframeEventHandlers';
import { CapturedPageTurn, CapturedTurnStyle, type CapturedTurnHost } from '../utils/capturedTurn';
import { NativePageTurn, type NativePaperResult } from '../utils/nativePageTurn';
import { RetainedPageTurn } from '../utils/retainedPageTurn';
import { PageTurnBuffer } from '../utils/pageTurnBuffer';
import { isTurnTaken } from '../utils/readerTurn';
import {
  createTurnGestureIntent as createArenaIntent,
  NATIVE_CAPTURED_TURN_ATTRIBUTE,
  NATIVE_PROGRAMMATIC_TURN_ATTRIBUTE,
  isDragPastPanEdge,
  shouldClaimTurnGesture as shouldClaimArenaGesture,
  TURN_EDGE_ZONE_RATIO,
  type TurnGestureIntent,
} from '../utils/turnGestureArena';
import { panelRenderers } from '../utils/pageOverflow';
import {
  setLayeredTurnGestureActive,
  TOUCH_SWIPE_THRESHOLD_PX,
  type TouchDetail,
  useTouchInterceptor,
} from './useTouchInterceptor';
import { setFixedLayoutZoom } from './usePagination';
import {
  hasReaderOverlay,
  hasTurnBlockingOverlay,
  subscribeReaderOverlays,
} from '../utils/readerOverlay';
import { eventDispatcher } from '@/utils/event';
import { getSpreadTurn } from '@/utils/pageSpread';
import type { NativeTouchEventType } from '@/types/system';

// Once the native snapshot fails (older webview, capture bug), stop trying
// for the rest of the session: the renderer's own `turn-style` animations
// take over where the engine supports them, push everywhere else.
let captureBroken = false;
// Native turns that failed in a row. One can be interrupted; three mean the
// device cannot draw them, and its swipes would never turn a page.
let nativeFailures = 0;
const MAX_NATIVE_FAILURES = 3;

/**
 * A fixed-layout view whose page does not fit the cell pans instead of
 * turning: a horizontal drag moves the page, which is why `usePagination`'s
 * swipe-flip refuses to flip there. The same predicate keeps the captured
 * pipeline off those views (readest#6239).
 */
const isPanningFixedLayout = (viewSettings: ViewSettings) =>
  viewSettings.zoomLevel > 100 || viewSettings.zoomMode !== 'fit-page';

// An Auto Scroll session turns the pages itself, without animation (#7575):
// a curl, flip or slide would play over its wipe.
const isAutoScrolling = (view: FoliateView) =>
  Object.values(useReaderStore.getState().viewStates).some(
    (state) => state?.view === view && state.autoScrollEnabled,
  );

const canCaptureTurn = (viewSettings: ViewSettings) =>
  isTauriAppPlatform() &&
  !captureBroken &&
  viewSettings.animated &&
  !viewSettings.scrolled &&
  !viewSettings.isEink;

/**
 * The turn style the captured-page pipeline should drive for this view, or
 * null when the renderer's own turns apply. The pipeline needs a native
 * webview snapshot (Tauri only) and only makes sense for animated, paginated
 * books. The curl always turns from a capture (a flat snapshot cannot
 * mesh-bend). Mobile Tauri also keeps slide on this path so a renderer-ready
 * surface can be prepared while the page is idle. Desktop and web builds
 * retain the browser View Transition implementation when it is available.
 *
 * Fixed-layout books also use this gesture pipeline for push. Their retained
 * backend moves the actual page views; curl/flip use captured textures. They
 * drop out while the view is panning.
 */
export const getCapturedTurnStyle = (
  viewSettings: ViewSettings,
  isFixedLayout: boolean,
  prepareNativeSlide = getInitializedAppService()?.isMobileApp === true,
): CapturedTurnStyle | null => {
  if (!canCaptureTurn(viewSettings)) return null;
  if (isFixedLayout && isPanningFixedLayout(viewSettings)) return null;
  if (viewSettings.pageTurnStyle === 'curl' || viewSettings.pageTurnStyle === 'flip') return 'curl';
  // Fixed-layout push uses retained page views. Reflowable books keep the
  // paginator's own push.
  if (viewSettings.pageTurnStyle === 'push') return isFixedLayout ? 'push' : null;
  if (
    viewSettings.pageTurnStyle === 'slide' &&
    (prepareNativeSlide || !detectViewTransitionGroup())
  ) {
    return 'slide';
  }
  return null;
};

/** Whether Page Curl turns these pages as the two sides of a leaf (see pageSpread.ts). */
export const isTwoSidedCurl = (
  viewSettings: ViewSettings,
  isFixedLayout: boolean,
  columnCount = 1,
) =>
  viewSettings.pageTurnStyle === 'curl' &&
  viewSettings.twoSidedPageCurl &&
  !viewSettings.vertical &&
  !isFixedLayout &&
  columnCount === 1;

/**
 * Single source of truth for the page-turn renderer attributes. When a
 * captured turn is active the paginator must stay out of the way: no
 * `turn-style` (the app animates the captured page itself) and `no-swipe`
 * (the touch interceptor scrubs the turn instead of the paginator's
 * finger-tracked View Transition). Outside the captured mobile path, layered
 * `turn-style` values are withheld from engines without full View Transitions
 * support — iOS 18 WebKit crashes on them — leaving those on push. An Auto
 * Scroll session has no turn style, and a swipe turns no page in its wipe.
 */
export const applyPageTurnAttributes = (
  view: FoliateView,
  viewSettings: ViewSettings,
  isFixedLayout: boolean,
  prepareNativeSlide = getInitializedAppService()?.isMobileApp === true,
) => {
  const animated = !isAutoScrolling(view);
  const captured = animated
    ? getCapturedTurnStyle(viewSettings, isFixedLayout, prepareNativeSlide)
    : null;
  const style = !animated
    ? null
    : viewSettings.pageTurnStyle === 'flip'
      ? 'curl'
      : viewSettings.pageTurnStyle;
  if (style && style !== 'push' && !captured && detectViewTransitionGroup()) {
    view.renderer.setAttribute('turn-style', style);
  } else {
    view.renderer.removeAttribute('turn-style');
  }
  // A page wipe's swipes don't turn pages: its page copy takes most of them.
  const wiping = !animated && !viewSettings.scrolled;
  if (viewSettings.disableSwipe || captured || wiping) {
    view.renderer.setAttribute('no-swipe', '');
  } else {
    view.renderer.removeAttribute('no-swipe');
  }
  if (captured && !viewSettings.disableSwipe) {
    view.renderer.setAttribute(NATIVE_CAPTURED_TURN_ATTRIBUTE, captured);
  } else {
    view.renderer.removeAttribute(NATIVE_CAPTURED_TURN_ATTRIBUTE);
  }
};

/** The zoomed page an edge drag turns away from (see isDragPastPanEdge). */
interface EdgeTurn {
  forward: boolean;
  zoomLevel: number;
  scrollLeft: number;
  scrollTop: number;
}

interface DragState {
  style: CapturedTurnStyle;
  forward: boolean;
  /** Set when the drag pulled a zoomed page past its edge. */
  edgeTurn: EdgeTurn | null;
  width: number;
  height: number;
  /** The width a release must cross half of to turn (see getPagesWidth). */
  releaseWidth: number;
  /** Finger distance already consumed when a Slide or a pan was claimed; 0 for a curl. */
  visualOriginDistance: number;
  progress: number;
  grabY: number;
  /** Where down the cell the finger took the page, 0 to 1. */
  row: number;
  releaseSamples: { distance: number; time: number }[];
  lastMovementTime: number;
  lastDomSampleAt: number;
  nativeStart: NativeTouchEventType | null;
}

const RELEASE_VELOCITY_WINDOW_MS = 90;
const RELEASE_PAUSE_THRESHOLD_MS = 80;
const SLIDE_RELEASE_PROJECTION_MS = 240;
const PREPARED_CAPTURE_DELAY_MS = 160;
const PREPARED_CAPTURE_CHROME_DELAY_MS = 360;
const NATIVE_LIFT_GRACE_MS = 250;
const DOM_MOVE_GRACE_MS = 50;

const CAPTURE_INVALIDATING_OVERLAY_SELECTOR = '[data-capture-invalidating-overlay="true"]';
const PIXEL_CAPTURE_FILTER_CLASS = 'captured-turn-filter-transient-overlays';
let pixelCaptureFilterDepth = 0;

const isCapturedSurfaceBlockedByOverlay = () =>
  useSettingsStore.getState().isSettingsDialogOpen || hasReaderOverlay();

// A desktop key or wheel turn captures the page as shown, selection toolbar
// included, so the reader cell's popups don't drop it to the paginator's
// slide (#8921). Gestures and warm-ups still wait for them.
const isDesktopTurnBlockedByOverlay = () =>
  useSettingsStore.getState().isSettingsDialogOpen || hasTurnBlockingOverlay();

// Transient, non-interactive chrome (for example Toast) must invalidate idle
// work but must not disable a Slide/Curl gesture while paginator no-swipe is
// active. Native capture temporarily filters it from the page texture, leaving
// the live transient above the turn without a moving duplicate.
const isPreparedSurfaceBlockedByOverlay = () =>
  isCapturedSurfaceBlockedByOverlay() ||
  (typeof document !== 'undefined' &&
    document.querySelector(CAPTURE_INVALIDATING_OVERLAY_SELECTOR) !== null);

const acquirePixelCaptureFilter = () => {
  pixelCaptureFilterDepth++;
  document.documentElement.classList.add(PIXEL_CAPTURE_FILTER_CLASS);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    pixelCaptureFilterDepth = Math.max(0, pixelCaptureFilterDepth - 1);
    if (pixelCaptureFilterDepth === 0) {
      document.documentElement.classList.remove(PIXEL_CAPTURE_FILTER_CLASS);
    }
  };
  // Do not leave all toasts hidden forever if a platform capture bridge stalls.
  const safetyTimer = setTimeout(release, 2000);
  return () => {
    clearTimeout(safetyTimer);
    release();
  };
};

/** Wait for a rezoomed PDF's overlayer, capped at one second if no event arrives. */
const waitForPdfRedraw = (renderer: EventTarget) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      renderer.removeEventListener('create-overlayer', done);
      resolve();
    };
    const timer = setTimeout(done, 1000);
    renderer.addEventListener('create-overlayer', done);
  });

// Whether text is selected, the condition the paginator's native swipe bows out
// on (#onTouchMove selection gate), mirrored for the captured-turn interceptor.
// Two chapters can share the page, each with a selection of its own (#9817).
export const hasActiveSelection = (view: FoliateView) =>
  view.renderer.getContents().some(({ doc }) => {
    const selection = doc?.getSelection();
    return !!selection && selection.rangeCount > 0 && !selection.isCollapsed;
  });

/**
 * Drives the captured page turns (readest#555) on Tauri platforms: wraps
 * the view's `prev`/`next` so programmatic turns (taps, keys, wheel) run
 * the capture→overlay→instant-turn→animate pipeline, and registers a touch
 * interceptor that scrubs the turn from the finger. Falls back to the
 * paginator's own animations when the native capture is unavailable.
 */
export const useCapturedTurn = (bookKey: string, viewRef: React.RefObject<FoliateView | null>) => {
  const { getViewSettings, setHoveredBookKey } = useReaderStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const controllerRef = useRef<CapturedPageTurn | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const nativeTouchStartRef = useRef<NativeTouchEventType | null>(null);
  const gestureIntentRef = useRef<TurnGestureIntent | null>(null);
  // Horizontal pan fraction of a panning fixed-layout page when the touch
  // began (null: no sideways overflow); undefined when the page fits.
  const panXAtStartRef = useRef<number | null | undefined>(undefined);
  // An edge drag whose turn has not yet navigated off its zoomed page.
  const edgeTurnRef = useRef<EdgeTurn | null>(null);
  // The zoomed page an edge turn navigated off, kept until that drag settles
  // so a cancel returns to it even after the next drag has started.
  const leftZoomedPageRef = useRef<EdgeTurn | null>(null);
  const programmaticTurnsInFlightRef = useRef(new Set<symbol>());
  // Swipes the finger has let go of that are still turning.
  const releasedDragsRef = useRef(0);
  const schedulePreparedCaptureRef = useRef<(() => void) | null>(null);
  const cancelPreparedCaptureScheduleRef = useRef<(() => void) | null>(null);
  // Whether the current touch gesture is claimed by another interaction and
  // must never morph into a page turn, even after the claim is released:
  // - it began with an active selection (a handle drag stays a selection
  //   gesture even if app code deselects mid-drag — the instant quick action
  //   dismisses on selectionchange and iOS re-confirms right after);
  // - it was ever blocked by the instant-highlight scroll lock (the unlock
  //   at release runs before the gesture's queued trailing touchmoves are
  //   delivered, and their full-stroke deltas would read as a swipe);
  // - a layered turn already recognized it (including at a book boundary),
  //   or a programmatic turn took ownership while the finger was still down.
  const gestureClaimed = useRef(false);
  const turnOwnsTouch = useRef(false);
  const restoreToolbarOnCancelRef = useRef(false);
  const view = viewRef.current;

  const isFixedLayout = () => !!getBookData(bookKey)?.isFixedLayout;

  const markCaptureBroken = (error: unknown, style: CapturedTurnStyle) => {
    const viewSettings = getViewSettings(bookKey);
    if (
      controllerRef.current instanceof NativePageTurn &&
      ++nativeFailures < MAX_NATIVE_FAILURES &&
      ((controllerRef.current instanceof RetainedPageTurn && style === 'push') ||
        controllerRef.current.canQueueNativeTurn(style))
    ) {
      // The native controller releases the failed scene and recreates its
      // texture bank. A transient interruption must not disable future turns.
      console.warn('Native page turn interrupted; retrying on the next gesture:', error);
      controllerRef.current.invalidateNativePages();
      return;
    }
    if (captureBroken) return;
    captureBroken = true;
    console.warn('Captured page turn unavailable, falling back:', error);
    const currentView = viewRef.current;
    if (currentView && viewSettings) {
      applyPageTurnAttributes(currentView, viewSettings, isFixedLayout());
    }
  };

  useEffect(() => {
    if (!view) return;

    let toolbarSyncEpoch = 0;
    const waitForPaint = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    const setToolbarVisibilityNow = (visible: boolean) => {
      const epoch = ++toolbarSyncEpoch;
      const gridCell = document.getElementById(`gridcell-${bookKey}`);
      if (!gridCell) return null;

      gridCell.classList.add('captured-turn-sync-chrome');
      flushSync(() => setHoveredBookKey(visible ? bookKey : null));
      return { gridCell, epoch };
    };
    const clearToolbarSyncClass = (sync?: { gridCell: HTMLElement; epoch: number } | null) => {
      if (sync && sync.epoch !== toolbarSyncEpoch) return;
      toolbarSyncEpoch++;
      (sync?.gridCell ?? document.getElementById(`gridcell-${bookKey}`))?.classList.remove(
        'captured-turn-sync-chrome',
      );
    };
    const syncToolbarVisibility = async (visible: boolean) => {
      // The page snapshot covers this state change. Suppress the normal
      // 300ms toolbar transition, commit the matching live state underneath,
      // and keep the override through one painted frame before removing it.
      const sync = setToolbarVisibilityNow(visible);
      if (!sync) return;
      try {
        await waitForPaint();
      } finally {
        clearToolbarSyncClass(sync);
      }
    };
    const handleLayeredTurnState = (event: Event) => {
      const detail = (event as CustomEvent<{ phase?: string }>).detail;
      if (detail.phase === 'before-capture') {
        setLayeredTurnGestureActive(bookKey, true);
        restoreToolbarOnCancelRef.current = useReaderStore.getState().hoveredBookKey === bookKey;
      } else if (detail.phase === 'covered') {
        if (restoreToolbarOnCancelRef.current) setToolbarVisibilityNow(false);
      } else if (detail.phase === 'ready') {
        clearToolbarSyncClass();
      } else if (detail.phase === 'cancelled') {
        const shouldRestore = restoreToolbarOnCancelRef.current;
        restoreToolbarOnCancelRef.current = false;
        if (shouldRestore) void syncToolbarVisibility(true);
      } else if (detail.phase === 'finished') {
        setLayeredTurnGestureActive(bookKey, false);
        // Keep per-touch ownership latched until iframe touchend/cancel clears
        // it. A synchronous View Transition failure can finish while the
        // finger is still down; clearing here would let its release become a
        // synthesized toolbar click.
        restoreToolbarOnCancelRef.current = false;
        clearToolbarSyncClass();
      }
    };
    const handleLayeredTurnGestureClaimed = () => {
      setLayeredTurnTouchClaimed(bookKey, true);
    };
    const cleanupLayeredTurn = () => {
      view.renderer.removeEventListener('layered-turn-state', handleLayeredTurnState);
      view.renderer.removeEventListener(
        'layered-turn-gesture-claimed',
        handleLayeredTurnGestureClaimed,
      );
      setLayeredTurnGestureActive(bookKey, false);
      setLayeredTurnTouchClaimed(bookKey, false);
      restoreToolbarOnCancelRef.current = false;
      clearToolbarSyncClass();
    };
    view.renderer.addEventListener('layered-turn-state', handleLayeredTurnState);
    view.renderer.addEventListener('layered-turn-gesture-claimed', handleLayeredTurnGestureClaimed);

    // Browser View Transitions emit the same lifecycle as Tauri layered
    // turns, so toolbar/snapshot synchronization is shared. Only the native
    // platform needs the captured-canvas controller and prev/next wrappers.
    if (!isTauriAppPlatform()) return cleanupLayeredTurn;

    // The foliate view.prev/next return the turn's promise; navigate() awaits
    // it so the overlay only starts animating once the instant jump underneath
    // has landed.
    type TurnOptions = { discrete?: boolean };
    type TurnFn = (distance?: number, options?: TurnOptions) => Promise<void>;
    const originals: { prev: TurnFn; next: TurnFn } = {
      prev: view.prev.bind(view),
      next: view.next.bind(view),
    };
    // The paginator keeps its lock for 100ms after a non-animated page is
    // already in place. Rendering can start at relocation, but another
    // navigation (including a cancelled drag) must still wait for unlock.
    let navigationPending = Promise.resolve();
    const nativePaper =
      getInitializedAppService()?.isAndroidApp || getInitializedAppService()?.isIOSApp;
    // Native paper keeps captured pages as textures, which would show the
    // toolbar again after it closes, so it keeps the full gate.
    const isProgrammaticTurnBlockedByOverlay = nativePaper
      ? isCapturedSurfaceBlockedByOverlay
      : isDesktopTurnBlockedByOverlay;
    const bufferedPagesEnabled = () =>
      nativePaper &&
      ['curl', 'flip', 'slide'].includes(getViewSettings(bookKey)?.pageTurnStyle ?? '') &&
      !getViewSettings(bookKey)?.vertical &&
      // A panned page is named the same wherever it is panned to.
      !(isFixedLayout() && isPanningFixedLayout(getViewSettings(bookKey)!)) &&
      // The native paper also turns a two-column spread as one leaf, and
      // fixed layouts, which name their pages but cannot preview them.
      (view.renderer.columnCount ?? 1) <= 2 &&
      !!view.renderer.getPageTurnKey;
    const isTwoSided = () => {
      const viewSettings = getViewSettings(bookKey);
      return (
        !!viewSettings && isTwoSidedCurl(viewSettings, isFixedLayout(), view.renderer.columnCount)
      );
    };
    const coverRegion: NonNullable<CapturedTurnHost['coverRegion']> = async (rect) => {
      const { token } = await coverWebviewRegion(rect);
      return () => uncoverWebviewRegion({ token });
    };
    const pageBuffer = new PageTurnBuffer({
      renderer: view.renderer,
      capture: async (rect) => {
        const release = acquirePixelCaptureFilter();
        try {
          return await captureWebviewRegion(rect);
        } finally {
          release();
        }
      },
      cover: coverRegion,
      allowed: () => !isPreparedSurfaceBlockedByOverlay(),
    });
    const turnHost: CapturedTurnHost = {
      getHostElement: () => document.getElementById(`gridcell-${bookKey}`),
      // The whole reader cell turns — running header, footer, and page
      // margins ride the turning page like a physical sheet (and like
      // Apple Books), so the capture spans the full cell, not just the
      // text content box.
      getContentRect: () =>
        // Buffered EPUB sheets take the renderer box. The running header and
        // footer paint inside it, so while a neighbour is captured they show
        // that page (the page preview in FoliateViewer, #8068).
        bufferedPagesEnabled()
          ? view.renderer.getBoundingClientRect()
          : (document.getElementById(`gridcell-${bookKey}`)?.getBoundingClientRect() ?? null),
      // A push translates the live reader view in beside the outgoing capture.
      // The cell clips it, and the header/footer stay put like the paginator's
      // native push, which scrolls only the page strip.
      getPushTarget: () =>
        document
          .getElementById(`gridcell-${bookKey}`)
          ?.querySelector<HTMLElement>('foliate-view') ?? null,
      onBeforeCapture: () => {
        restoreToolbarOnCancelRef.current = useReaderStore.getState().hoveredBookKey === bookKey;
      },
      capture: (rect) =>
        bufferedPagesEnabled() ? pageBuffer.capture(rect) : captureWebviewRegion(rect),
      prepareAdjacent: (rect, signal) =>
        bufferedPagesEnabled() ? pageBuffer.prepare(rect, signal) : Promise.resolve([null, null]),
      // A two-column spread turns only its outer column, hinged at the spine
      // (readest#6106). Vertical writing stacks its columns instead, which
      // the leaf model does not describe.
      getColumnCount: () =>
        getViewSettings(bookKey)?.vertical ? 1 : (view.renderer.columnCount ?? 1),
      // The leaf's back shows the incoming column, captured under the overlay
      // behind a native cover. The same cover protects the full previous-page
      // capture for a backward turn, which otherwise shows that page before
      // the sheet arrives.
      coverRegion,
      preparePixelCapture: async () => {
        const transientVisible =
          document.querySelector(CAPTURE_INVALIDATING_OVERLAY_SELECTOR) !== null;
        const release = acquirePixelCaptureFilter();
        // Adding the class is free when no transient exists. If one is already
        // painted, wait until its hidden state reaches the compositor before
        // asking the native webview for pixels.
        if (transientVisible) await waitForPaint();
        return release;
      },
      // A modal can open while the native snapshot promise is in flight. The
      // controller rechecks this gate before mounting or navigating so those
      // pixels can never be replayed by a later turn. A programmatic turn
      // checks the narrower gate it started under.
      isCaptureAllowed: () =>
        programmaticTurnsInFlightRef.current.size > 0
          ? !isProgrammaticTurnBlockedByOverlay()
          : !isCapturedSurfaceBlockedByOverlay(),
      isPreviewAllowed: () => {
        const state = useReaderStore.getState().viewStates[bookKey];
        return !state?.ttsEnabled && !state?.autoScrollEnabled;
      },
      onCovered: async (_style, surfaceAlreadyPainted) => {
        // A warm low-alpha surface has already survived a compositor paint.
        // Cold surfaces retain the conservative wait before touching live UI.
        if (!surfaceAlreadyPainted) await waitForPaint();
        if (restoreToolbarOnCancelRef.current) {
          // Keep transition:none until the hidden live chrome has painted, but
          // do not hold navigation and the first finger-driven frame behind
          // another pair of RAFs. The epoch prevents a rapid cancellation's
          // restoration sync from being cleared by this older background job.
          const sync = setToolbarVisibilityNow(false);
          if (sync) void waitForPaint().finally(() => clearToolbarSyncClass(sync));
        }
      },
      onCancelled: async () => {
        const shouldRestore = restoreToolbarOnCancelRef.current;
        restoreToolbarOnCancelRef.current = false;
        if (shouldRestore) await syncToolbarVisibility(true);
      },
      isTwoSided,
      getSpreadTurn: (forward) => (isTwoSided() ? getSpreadTurn(view.renderer, forward) : null),
      previewPage: async (forward, capture, pages) => {
        // The paginator shows no other page until it has settled on this one.
        await navigationPending;
        const preview = view.renderer.previewPage?.(forward, capture, undefined, pages);
        return (await preview)?.value ?? null;
      },
      isPageFlip: () => getViewSettings(bookKey)?.pageTurnStyle === 'flip',
      navigate: async (forward: boolean) => {
        if (pageBuffer.preparing) await pageBuffer.preparing;
        await navigationPending;
        // A zoomed page dragged past its edge turns to a page at 100% zoom,
        // like Photos. The reset happens here, under the captured outgoing
        // page, so the incoming one slides in already fitted.
        const leftPage = leftZoomedPageRef.current;
        const edgeTurn = edgeTurnRef.current;
        if (edgeTurn?.forward === forward) {
          edgeTurnRef.current = null;
          leftZoomedPageRef.current = edgeTurn;
          setFixedLayoutZoom(bookKey, view, 100);
        }
        // The paginator's animated paths (push slide and the layered VT
        // turns) all gate on the `animated` attribute; dropping it makes
        // the underlying turn an instant jump hidden by the overlay.
        const renderer = view.renderer;
        const nativeCommit = renderer.hasAttribute('data-native-paper-commit');
        const hadAnimated = renderer.hasAttribute('animated');
        const previousCfi = view.lastLocation?.cfi;
        let pageReady!: () => void;
        const relocated = new Promise<void>((resolve) => {
          pageReady = resolve;
        });
        const onRelocate = (event: Event) => {
          const cfi = view.lastLocation?.cfi;
          // A duplicate or clamped relocation can leave the visible position
          // unchanged. That event is not proof that the destination is ready
          // and must not select the old frame as the returning sheet.
          if (
            (event as CustomEvent<{ reason?: string }>).detail?.reason === 'page' &&
            previousCfi &&
            cfi &&
            cfi !== previousCfi
          )
            pageReady();
        };
        renderer.addEventListener('relocate', onRelocate);
        renderer.removeAttribute('animated');
        const navigation = (async () => {
          try {
            await (forward ? originals.next() : originals.prev());
          } finally {
            renderer.removeEventListener('relocate', onRelocate);
            if (hadAnimated) renderer.setAttribute('animated', '');
          }
        })();
        navigationPending = navigation.catch(() => {});
        // Fixed-layout renderers and section changes may not emit a page
        // relocation. Their completed navigation remains the fallback.
        if (nativeCommit) await navigation;
        else await Promise.race([relocated, navigation]);
        // A cancelled edge turn returns to the zoomed page as it was left.
        if (leftPage && leftPage.forward !== forward) {
          leftZoomedPageRef.current = null;
          await navigation;
          // Hold the overlay until the page is drawn at its zoom again, or
          // the page flashes at the old scale before it zooms back in.
          const redrawn =
            getBookData(bookKey)?.book?.format === 'PDF' &&
            getViewSettings(bookKey)?.zoomLevel !== leftPage.zoomLevel
              ? waitForPdfRedraw(view.renderer)
              : undefined;
          setFixedLayoutZoom(bookKey, view, leftPage.zoomLevel);
          view.renderer.scrollLeft = leftPage.scrollLeft;
          view.renderer.scrollTop = leftPage.scrollTop;
          await redrawn;
        }
      },
    };
    const nativeOptions = {
      renderer: view.renderer,
      enabled: () =>
        !!nativePaper &&
        !getViewSettings(bookKey)?.vertical &&
        (view.renderer.columnCount ?? 1) <= 2,
      call: (command: Parameters<typeof paperCurl<NativePaperResult>>[0]) =>
        paperCurl<NativePaperResult>(command),
    };
    /** Persist the fit-page reset after a panning edge turn; retain ordinary selected zoom. */
    const onRetainedCommit = () => {
      const settings = getViewSettings(bookKey);
      if (settings && settings.zoomLevel !== 100 && isPanningFixedLayout(settings)) {
        settings.zoomLevel = 100;
        useReaderStore.getState().setViewSettings(bookKey, settings);
      }
    };
    const controller =
      // Withheld from a comic page read in parts, which can be the first one shown.
      isFixedLayout() && 'beginPageTurn' in view.renderer
        ? new RetainedPageTurn(turnHost, nativeOptions, onRetainedCommit)
        : nativePaper
          ? new NativePageTurn(turnHost, nativeOptions)
          : new CapturedPageTurn(turnHost);
    const invalidatePagePixels = () => {
      pageBuffer.clear();
      if (controller instanceof NativePageTurn) controller.invalidateNativePages();
    };
    controllerRef.current = controller;

    let prepareTimer: ReturnType<typeof setTimeout> | null = null;
    let prepareRaf = 0;
    let preparePaintRaf = 0;
    let prepareNotBefore = 0;
    let cleanedUp = false;
    let pixelsChangedMidTurn = false;
    const isTurnInFlight = () =>
      programmaticTurnsInFlightRef.current.size > 0 || releasedDragsRef.current > 0;
    const cancelPreparedCaptureSchedule = () => {
      if (prepareTimer !== null) clearTimeout(prepareTimer);
      if (prepareRaf) cancelAnimationFrame(prepareRaf);
      if (preparePaintRaf) cancelAnimationFrame(preparePaintRaf);
      prepareTimer = null;
      prepareRaf = 0;
      preparePaintRaf = 0;
    };
    function runPreparedCapture() {
      if (cleanedUp) return;
      const remaining = prepareNotBefore - performance.now();
      if (remaining > 0) {
        prepareTimer = setTimeout(runPreparedCapture, remaining);
        return;
      }
      prepareTimer = null;
      prepareNotBefore = 0;
      prepareRaf = requestAnimationFrame(() => {
        prepareRaf = 0;
        preparePaintRaf = requestAnimationFrame(() => {
          preparePaintRaf = 0;
          if (cleanedUp || document.hidden) return;
          const currentViewState = useReaderStore.getState().viewStates[bookKey];
          if (!currentViewState?.inited || currentViewState.ttsEnabled) return;
          // An Auto Scroll page wipe turns the pages itself (#7575). A warm-up
          // parks the live view on a neighbouring page under a native cover,
          // which flashed a stale page in the middle of the wipe.
          if (currentViewState.autoScrollEnabled) return;
          // The observer below schedules a fresh post-paint surface after the
          // last covering dialog or popup has left the composited page.
          if (isPreparedSurfaceBlockedByOverlay()) return;
          if (hasActiveSelection(view!)) {
            schedulePreparedCapture(PREPARED_CAPTURE_CHROME_DELAY_MS);
            return;
          }
          // Do not ask the native webview to capture while a tap, selection,
          // brightness drag, or still-unclaimed turn gesture is in flight.
          if (isLayeredTurnTouchActive(bookKey)) {
            schedulePreparedCapture(PREPARED_CAPTURE_DELAY_MS);
            return;
          }
          if (pixelsChangedMidTurn && !isTurnInFlight()) {
            pixelsChangedMidTurn = false;
            invalidatePagePixels();
            controller.invalidatePreparedCapture();
          }
          const currentSettings = getViewSettings(bookKey);
          const style = currentSettings
            ? getCapturedTurnStyle(currentSettings, isFixedLayout())
            : null;
          // A warm surface is a photo of one page, and nothing refreshes it
          // while the pipeline is ineligible. Scrolled mode is the case that
          // bites: the surface outlives the whole scrolled session, and the
          // first turn after returning to paginated animates that stale page
          // over the current one. Drop it as soon as the pipeline turns off.
          if (!style) {
            controller.invalidatePreparedCapture();
            return;
          }
          void controller.prepareCapture(style);
        });
      });
    }
    const preparedCaptureDelay = () =>
      controller instanceof NativePageTurn && bufferedPagesEnabled()
        ? 0
        : PREPARED_CAPTURE_DELAY_MS;
    function schedulePreparedCapture(delay = preparedCaptureDelay()) {
      if (cleanedUp) return;
      prepareNotBefore = Math.max(prepareNotBefore, performance.now() + delay);
      cancelPreparedCaptureSchedule();
      prepareTimer = setTimeout(
        runPreparedCapture,
        Math.max(0, prepareNotBefore - performance.now()),
      );
    }
    const invalidateAndSchedulePreparedCapture = (delay = preparedCaptureDelay()) => {
      controller.invalidatePreparedCapture();
      schedulePreparedCapture(delay);
    };
    schedulePreparedCaptureRef.current = schedulePreparedCapture;
    cancelPreparedCaptureScheduleRef.current = cancelPreparedCaptureSchedule;

    // Whether a section can show on a captured page. Those are at most two pages
    // from the one in view, or three with a two-sided curl, which a preview
    // scrolls away from.
    const isInReach = (section: Element | null | undefined) => {
      const cell = document.getElementById(`gridcell-${bookKey}`)?.getBoundingClientRect();
      if (!section || !cell || isFixedLayout()) return true;
      const { left, right } = section.getBoundingClientRect();
      const { size, previewShift = 0 } = view.renderer;
      const reach = size * (isTwoSided() ? 3 : 2) - 1;
      return !(
        left + previewShift >= cell.right + reach || right + previewShift <= cell.left - reach
      );
    };

    // Each turn redraws every highlight on the new page unchanged, so compare
    // the overlay markup rather than react to each draw. This also catches a
    // deleted highlight, which emits no event. Order matters: later children
    // paint over earlier ones where highlights overlap.
    const overlayMarkup = new WeakMap<Element, string>();
    const markupOf = (overlay: Element) =>
      Array.from(overlay.children, (child) => child.outerHTML).join('');
    const overlayObserver = new MutationObserver((records) => {
      let changed = false;
      for (const overlay of new Set(records.map((record) => record.target as Element))) {
        const markup = markupOf(overlay);
        if (overlayMarkup.get(overlay) === markup) continue;
        overlayMarkup.set(overlay, markup);
        changed ||= isInReach(overlay);
      }
      if (!changed) return;
      invalidatePagePixels();
      invalidateAndSchedulePreparedCapture();
    });
    // An overlay is attached after foliate's create-overlay event, so pick up
    // new ones on the surface changes below instead. Reports whether a new
    // overlay already had highlights drawn before it was observed.
    // A PDF page draws its sharp layer only once on screen, after its native
    // sheet was taken under the cover of the turn that brought it there.
    const canvasDocs = new WeakSet<Document>();
    const canvasObserver = new MutationObserver((records) => {
      if (!(controller instanceof NativePageTurn)) return;
      const shown = records.some((record) =>
        Array.from(record.addedNodes).some((node) => {
          const frame = node.ownerDocument?.defaultView?.frameElement;
          return (
            node.nodeName === 'CANVAS' && !!frame && getComputedStyle(frame).visibility !== 'hidden'
          );
        }),
      );
      if (!shown) return;
      controller.refreshCurrentPage();
      schedulePreparedCapture();
    });
    // Under a finger, dropping the old sheets would take the surface its turn is
    // about to use and swallow the swipe, so the first capture after the touch
    // drops them instead.
    const handlePixelsChanged = (turning = isLayeredTurnTouchActive(bookKey)) => {
      if (turning) {
        pixelsChangedMidTurn = true;
        return;
      }
      invalidatePagePixels();
      invalidateAndSchedulePreparedCapture();
    };
    // An embedded font can change the page's pixels without changing its key,
    // capture rectangle, or current location. Drop the old sheet on settlement.
    // `loadingdone` also fires when a font fails to load.
    const fontObservers = new Map<FontFaceSet, AbortController>();
    const handleBookFontsSettled = (doc: Document) => {
      if (isInReach(doc.defaultView?.frameElement)) handlePixelsChanged();
    };
    const observeRenderedSurfaces = () => {
      let drawn = false;
      const renderedFonts = new Set<FontFaceSet>();
      for (const { doc, overlayer } of view.renderer.getContents()) {
        if (doc?.fonts) {
          const fonts = doc.fonts;
          renderedFonts.add(fonts);
          if (!fontObservers.has(fonts)) {
            const observer = new AbortController();
            const { signal } = observer;
            fonts.addEventListener('loadingdone', () => handleBookFontsSettled(doc), { signal });
            fontObservers.set(fonts, observer);
          }
        }
        if (controller instanceof NativePageTurn && doc?.body && !canvasDocs.has(doc)) {
          canvasDocs.add(doc);
          canvasObserver.observe(doc.body, { childList: true, subtree: true });
        }
        const overlay = (overlayer as { element?: Element } | undefined)?.element;
        if (!overlay || overlayMarkup.has(overlay)) continue;
        overlayMarkup.set(overlay, markupOf(overlay));
        overlayObserver.observe(overlay, { childList: true });
        drawn ||= isInReach(overlay) && overlay.querySelector(':scope > :not(defs)') !== null;
      }
      for (const [fonts, observer] of fontObservers) {
        if (renderedFonts.has(fonts)) continue;
        observer.abort();
        fontObservers.delete(fonts);
      }
      return drawn;
    };

    // A warm surface represents the pixels of one settled reader-cell state.
    // Coalesce the renderer's noisy lifecycle into one post-paint capture and
    // discard any result whose generation changed while native work ran.
    const handleCapturedSurfaceChange = (event: Event) => {
      const drawn = observeRenderedSurfaces();
      // A section loaded in the background, away from the captured pages
      if ((event as CustomEvent).detail?.samePages) {
        schedulePreparedCapture();
        return;
      }
      if (drawn || event.type !== 'relocate') invalidatePagePixels();
      invalidateAndSchedulePreparedCapture();
    };
    observeRenderedSurfaces();
    view.addEventListener('relocate', handleCapturedSurfaceChange);
    view.addEventListener('show-annotation', handleCapturedSurfaceChange);
    view.renderer.addEventListener('stabilized', handleCapturedSurfaceChange);

    const gridCell = document.getElementById(`gridcell-${bookKey}`);
    const resizeObserver =
      gridCell && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            invalidatePagePixels();
            invalidateAndSchedulePreparedCapture();
          })
        : null;
    if (gridCell) resizeObserver?.observe(gridCell);

    const unsubscribeReader = useReaderStore.subscribe((state, previous) => {
      const currentViewState = state.viewStates[bookKey];
      const previousViewState = previous.viewStates[bookKey];
      const toolbarChanged =
        (state.hoveredBookKey === bookKey) !== (previous.hoveredBookKey === bookKey);
      const toolbarContentChanged =
        state.bottomBarTab !== previous.bottomBarTab &&
        (state.hoveredBookKey === bookKey || previous.hoveredBookKey === bookKey);
      // The bookmark ribbon rewrites its unchanged visibility on every
      // relocation; only a changed field can change the reader's pixels.
      const viewStateChanged =
        currentViewState !== previousViewState &&
        (!currentViewState ||
          !previousViewState ||
          (Object.keys(currentViewState) as (keyof typeof currentViewState)[]).some(
            (field) => currentViewState[field] !== previousViewState[field],
          ));
      const readerPixelsChanged = toolbarChanged || toolbarContentChanged || viewStateChanged;
      if (readerPixelsChanged) {
        // Captured pages span the reader cell, so they hold the toolbars and
        // the open panel. A turn in progress keeps its own native sheets.
        invalidatePagePixels();
        invalidateAndSchedulePreparedCapture(
          toolbarChanged || toolbarContentChanged
            ? PREPARED_CAPTURE_CHROME_DELAY_MS
            : PREPARED_CAPTURE_DELAY_MS,
        );
      }
    });
    const unsubscribeTheme = useThemeStore.subscribe((state, previous) => {
      const systemChromeChanged = state.systemUIVisible !== previous.systemUIVisible;
      const themePixelsChanged =
        state.themeCode !== previous.themeCode ||
        state.isDarkMode !== previous.isDarkMode ||
        systemChromeChanged ||
        state.statusBarHeight !== previous.statusBarHeight ||
        state.safeAreaInsets !== previous.safeAreaInsets ||
        state.isRoundedWindow !== previous.isRoundedWindow;
      if (themePixelsChanged) {
        invalidatePagePixels();
        invalidateAndSchedulePreparedCapture(
          systemChromeChanged ? PREPARED_CAPTURE_CHROME_DELAY_MS : PREPARED_CAPTURE_DELAY_MS,
        );
      }
    });
    let captureBlockedByOverlay = isPreparedSurfaceBlockedByOverlay();
    let captureInteractivelyBlocked = isCapturedSurfaceBlockedByOverlay();
    const syncCaptureBlockingOverlay = () => {
      const blocked = isPreparedSurfaceBlockedByOverlay();
      const interactivelyBlocked = isCapturedSurfaceBlockedByOverlay();
      const wasBlocked = captureBlockedByOverlay;
      const wasInteractivelyBlocked = captureInteractivelyBlocked;
      if (blocked === wasBlocked && interactivelyBlocked === wasInteractivelyBlocked) return;
      captureBlockedByOverlay = blocked;
      captureInteractivelyBlocked = interactivelyBlocked;
      if (interactivelyBlocked && !wasInteractivelyBlocked) {
        invalidatePagePixels();
        // Discard the clean-page surface as soon as the first covering layer
        // opens, and invalidate any native work that was already in flight.
        cancelPreparedCaptureSchedule();
        prepareNotBefore = 0;
        controller.invalidatePreparedCapture();
      } else if (blocked && !wasBlocked) {
        // Toast-like chrome is non-interactive. Keep a completed clean surface
        // available for the next gesture, but cancel any native warm-up whose
        // pixels may overlap the newly mounted transient.
        cancelPreparedCaptureSchedule();
        prepareNotBefore = 0;
        controller.invalidatePendingPreparedCapture();
      }
      if (!blocked && wasBlocked) {
        // Wait for close animations plus reader updates triggered from the
        // overlay to paint before filling a missing prepared slot.
        schedulePreparedCapture(PREPARED_CAPTURE_CHROME_DELAY_MS);
      }
    };
    const unsubscribeSettings = useSettingsStore.subscribe((state, previous) => {
      if (state.isSettingsDialogOpen === previous.isSettingsDialogOpen) return;
      // The store fires before React commits Settings, giving its open path an
      // immediate invalidation. On close the still-mounted <dialog> keeps the
      // shared gate closed until the mutation observer sees it leave the DOM.
      syncCaptureBlockingOverlay();
    });
    const unsubscribeBlockingOverlay = subscribeReaderOverlays(syncCaptureBlockingOverlay);
    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelPreparedCaptureSchedule();
        prepareNotBefore = 0;
        invalidatePagePixels();
        controller.invalidatePreparedCapture();
      } else {
        schedulePreparedCapture();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    // The pinned image moved, zoomed or closed, and the kept pages show it (#9843).
    // It can still glide while the page turns, which would cut off that turn's
    // capture.
    const handlePinnedImageChanged = (event: CustomEvent) => {
      if (event.detail?.bookKey !== bookKey) return;
      handlePixelsChanged(isLayeredTurnTouchActive(bookKey) || isTurnInFlight());
    };
    eventDispatcher.on('pinned-image-changed', handlePinnedImageChanged);
    // So does the page after the last one, when the book is finished there.
    eventDispatcher.on('end-page-changed', handlePinnedImageChanged);
    schedulePreparedCapture();

    const capturedTurn = async (forward: boolean, distance?: number, options?: TurnOptions) => {
      const viewSettings = getViewSettings(bookKey);
      const boundary = forward ? view.renderer.atEnd : view.renderer.atStart;
      const autoScrolling = useReaderStore.getState().viewStates[bookKey]?.autoScrollEnabled;
      const style =
        viewSettings && distance === undefined && !boundary && !autoScrolling
          ? getCapturedTurnStyle(viewSettings, isFixedLayout())
          : null;
      // A zoom preview holds transforms on the page, and its commit would cancel
      // an animated turn.
      const zooming = view.renderer.hasAttribute('pinching');
      if (!viewSettings || !style || zooming || isProgrammaticTurnBlockedByOverlay()) {
        return forward ? originals.next(distance, options) : originals.prev(distance, options);
      }
      const programmaticTurn = Symbol('captured-turn');
      programmaticTurnsInFlightRef.current.add(programmaticTurn);
      if (!(controller instanceof NativePageTurn && controller.canQueueNativeTurn(style)))
        view.renderer.setAttribute(NATIVE_PROGRAMMATIC_TURN_ATTRIBUTE, '');
      // If another input starts a programmatic turn while a finger is still
      // pending, that navigation owns the rest of the touch sequence. Do not
      // let later samples reuse the old origin and launch a second turn after
      // the programmatic animation; the controller cancels any open drag.
      const rawTouchActive = isLayeredTurnTouchActive(bookKey);
      if (rawTouchActive || gestureIntentRef.current || dragRef.current) {
        dragRef.current = null;
        gestureIntentRef.current = null;
        gestureClaimed.current = true;
        turnOwnsTouch.current = true;
        if (rawTouchActive) setLayeredTurnTouchClaimed(bookKey, true);
      }
      try {
        await controller.turn(forward, viewSettings.rtl, style);
        nativeFailures = 0;
      } catch (error) {
        markCaptureBroken(error, style);
        return forward ? originals.next() : originals.prev();
      } finally {
        programmaticTurnsInFlightRef.current.delete(programmaticTurn);
        if (programmaticTurnsInFlightRef.current.size === 0) {
          view.renderer.removeAttribute(NATIVE_PROGRAMMATIC_TURN_ATTRIBUTE);
        }
        schedulePreparedCapture();
      }
    };

    // Redrawing/hiding the outgoing PDF can cost WebKit the rest of its DOM
    // touch sequence. Continue an already-claimed edge turn from UIKit, using
    // displacement from its own touchstart (device pixels, not screen CSS px).
    // Recent DOM samples remain authoritative; native lift waits briefly for
    // the DOM release before using the same release rules at the native point.
    let liftTimer: ReturnType<typeof setTimeout> | undefined;
    const handleNativeTouch = (event: CustomEvent) => {
      const touch = event.detail as NativeTouchEventType;
      if (touch.type === 'touchstart') {
        nativeTouchStartRef.current = touch;
        if (dragRef.current?.edgeTurn) {
          dragRef.current.nativeStart = touch;
        }
        return;
      }
      const state = dragRef.current;
      const start = state?.nativeStart;
      const canContinue =
        getInitializedAppService()?.isIOSApp &&
        state?.edgeTurn &&
        start &&
        start === nativeTouchStartRef.current &&
        start.pointerId === touch.pointerId &&
        touch.pointerCount === 1;
      let detail: TouchDetail | null = null;
      if (canContinue) {
        const dpr = window.devicePixelRatio || 1;
        detail = {
          phase: touch.type === 'touchmove' ? 'move' : touch.type === 'touchend' ? 'end' : 'cancel',
          touchStart: { screenX: start.x / dpr, screenY: start.y / dpr },
          touch: { screenX: touch.x / dpr, screenY: touch.y / dpr },
          deltaX: (touch.x - start.x) / dpr,
          deltaY: (touch.y - start.y) / dpr,
          deltaT: touch.timestamp - start.timestamp,
        };
      }
      if (touch.type === 'touchmove') {
        if (detail && state && performance.now() - state.lastDomSampleAt >= DOM_MOVE_GRACE_MS) {
          continueDrag(state, detail);
        }
        return;
      }
      nativeTouchStartRef.current = null;
      if (!state) return;
      clearTimeout(liftTimer);
      liftTimer = setTimeout(() => {
        if (dragRef.current !== state) return;
        if (detail) {
          continueDrag(state, detail);
        } else {
          dragRef.current = null;
          afterDrag(state, controller.endDrag(false));
        }
      }, NATIVE_LIFT_GRACE_MS);
    };
    eventDispatcher.on('native-touch', handleNativeTouch);

    // Return the turn's promise (the foliate originals do too, despite the
    // published void type): the corner auto-turn awaits it to hold its
    // isAutoTurning guard up until the turn settles — discarding it resolves
    // awaiters ~300ms early, and the #873 selection scroll-pin then snaps the
    // still-animating page straight back (nightly Android e2e regression).
    view.prev = (distance?: number, options?: TurnOptions) =>
      capturedTurn(false, distance, options);
    view.next = (distance?: number, options?: TurnOptions) => capturedTurn(true, distance, options);

    return () => {
      cleanedUp = true;
      eventDispatcher.off('native-touch', handleNativeTouch);
      eventDispatcher.off('pinned-image-changed', handlePinnedImageChanged);
      eventDispatcher.off('end-page-changed', handlePinnedImageChanged);
      clearTimeout(liftTimer);
      nativeTouchStartRef.current = null;
      cancelPreparedCaptureSchedule();
      prepareNotBefore = 0;
      if (schedulePreparedCaptureRef.current === schedulePreparedCapture) {
        schedulePreparedCaptureRef.current = null;
      }
      if (cancelPreparedCaptureScheduleRef.current === cancelPreparedCaptureSchedule) {
        cancelPreparedCaptureScheduleRef.current = null;
      }
      unsubscribeReader();
      unsubscribeTheme();
      unsubscribeSettings();
      unsubscribeBlockingOverlay();
      resizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      view.removeEventListener('relocate', handleCapturedSurfaceChange);
      for (const observer of fontObservers.values()) observer.abort();
      overlayObserver.disconnect();
      canvasObserver.disconnect();
      view.removeEventListener('show-annotation', handleCapturedSurfaceChange);
      view.renderer.removeEventListener('stabilized', handleCapturedSurfaceChange);
      view.prev = originals.prev;
      view.next = originals.next;
      controller.dispose();
      pageBuffer.dispose();
      cleanupLayeredTurn();
      programmaticTurnsInFlightRef.current.clear();
      view.renderer.removeAttribute(NATIVE_PROGRAMMATIC_TURN_ATTRIBUTE);
      dragRef.current = null;
      gestureIntentRef.current = null;
      gestureClaimed.current = false;
      turnOwnsTouch.current = false;
      controllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, bookKey]);

  // Forget a drag's edge turn once the drag has settled or failed to start.
  const forgetEdgeTurn = ({ edgeTurn }: DragState) => {
    if (!edgeTurn) return;
    if (edgeTurnRef.current === edgeTurn) edgeTurnRef.current = null;
    if (leftZoomedPageRef.current === edgeTurn) leftZoomedPageRef.current = null;
  };
  const afterDrag = (state: DragState, ending: Promise<void>) => {
    releasedDragsRef.current += 1;
    ending
      .finally(() => {
        releasedDragsRef.current -= 1;
        forgetEdgeTurn(state);
        schedulePreparedCaptureRef.current?.();
      })
      .catch(() => {});
  };

  const continueDrag = (state: DragState, detail: TouchDetail) => {
    const controller = controllerRef.current;
    if (!controller) return;
    const viewSettings = getViewSettings(bookKey);
    updateDragSample(state, detail, viewSettings?.rtl ?? false);
    // Store the release position before endDrag joins the controller's
    // serialized queue. This ordering also covers touchcancel.
    controller.moveDrag(state.progress, state.grabY, state.row);
    if (detail.phase === 'move') return;
    dragRef.current = null;
    if (detail.phase === 'cancel') {
      afterDrag(state, controller.endDrag(false));
      return;
    }
    const signed = dragDistance(state, detail.deltaX, viewSettings?.rtl ?? false);
    const fullGestureVelocity = signed / (detail.deltaT || 1);
    const releaseVelocity = getReleaseVelocity(state);
    // Slide and push project the release velocity forward over a short
    // horizon: distance and speed contribute continuously instead of
    // crossing two independent hard thresholds. Curl preserves the existing
    // whole-gesture 0.3px/ms-or-halfway rule.
    const releaseProgress = Math.max(0, Math.min(1, signed / state.releaseWidth));
    const projectedProgress =
      releaseProgress + (releaseVelocity * SLIDE_RELEASE_PROJECTION_MS) / state.releaseWidth;
    const commit =
      state.style !== 'curl'
        ? projectedProgress > 0.5
        : fullGestureVelocity > 0.3
          ? true
          : releaseProgress > 0.5;
    // CapturedPageTurn serializes endDrag behind an in-flight beginDrag, so
    // queue release immediately. This also keeps a following gesture behind
    // the complete begin/end pair instead of letting it supersede the turn.
    afterDrag(state, controller.endDrag(commit, releaseVelocity));
  };

  useTouchInterceptor(
    `captured-turn-${bookKey}`,
    (bk, detail) => {
      if (bk !== bookKey) return false;
      const currentView = viewRef.current;
      const controller = controllerRef.current;
      if (!currentView || !controller) return false;
      // A touch in an Auto Scroll session takes no capture: its native cover
      // showed a stale page over the wipe.
      if (useReaderStore.getState().viewStates[bookKey]?.autoScrollEnabled) return false;

      if (detail.phase === 'start') {
        cancelPreparedCaptureScheduleRef.current?.();
        // A replacement touch also releases a lease left behind by a WebView
        // that omitted the previous touchend.
        controller.releasePreparedCapture();
        // Some webviews can start a replacement touch sequence without
        // delivering the previous touchend. Cancel the old drag before its
        // state is replaced so it cannot remain over, or settle onto, the
        // following page.
        if (dragRef.current) afterDrag(dragRef.current, controller.endDrag(false));
        dragRef.current = null;
        const intent = createTurnGestureIntent(bookKey, currentView, detail);
        gestureIntentRef.current = intent;
        const selectionActive = hasActiveSelection(currentView);
        const overlayBlocksCapture = isCapturedSurfaceBlockedByOverlay();
        const preparedPixelsBlocked = isPreparedSurfaceBlockedByOverlay();
        const viewSettings = getViewSettings(bookKey);
        panXAtStartRef.current =
          viewSettings &&
          isFixedLayout() &&
          isPanningFixedLayout(viewSettings) &&
          !panelRenderers.has(currentView.renderer)
            ? (currentView.renderer.panX ?? null)
            : undefined;
        const programmaticInputBlocked =
          programmaticTurnsInFlightRef.current.size > 0 &&
          !(
            controller instanceof NativePageTurn &&
            controller.canQueueNativeTurn(
              viewSettings ? getCapturedTurnStyle(viewSettings, isFixedLayout()) : null,
            )
          );
        gestureClaimed.current =
          programmaticInputBlocked || selectionActive || overlayBlocksCapture;
        turnOwnsTouch.current = programmaticInputBlocked;

        // These interactions can change the live pixels while the finger is
        // down. Remove a low-alpha idle surface immediately rather than leave
        // a stale selection/brightness frame resident above the DOM.
        if (
          preparedPixelsBlocked ||
          selectionActive ||
          currentView.renderer.scrollLocked ||
          intent.earlyClaimBlocked
        ) {
          // A tap on the brightness strip leaves a programmatic turn's capture
          // alone: it would discard the turn the tap before it started (#7831).
          if (
            overlayBlocksCapture ||
            selectionActive ||
            currentView.renderer.scrollLocked ||
            (intent.earlyClaimBlocked && !programmaticInputBlocked)
          ) {
            controller.invalidatePreparedCapture();
          } else {
            controller.invalidatePendingPreparedCapture();
          }
        }
        if (
          overlayBlocksCapture ||
          selectionActive ||
          currentView.renderer.scrollLocked ||
          programmaticInputBlocked
        ) {
          gestureIntentRef.current = null;
        }

        // The idle warm-up normally leaves a mounted, texture-uploaded surface
        // ready before the next gesture. If it has not run yet (for example,
        // during rapid consecutive turns), start the same invisible work as
        // soon as the finger lands. A later beginDrag joins that promise.
        // Keep the brightness strip out of this speculative path because its
        // touch is reserved for changing the live page appearance.
        if (
          !gestureClaimed.current &&
          !preparedPixelsBlocked &&
          !currentView.renderer.scrollLocked &&
          !intent.earlyClaimBlocked &&
          viewSettings &&
          !viewSettings.disableSwipe
        ) {
          const style = getCapturedTurnStyle(viewSettings, isFixedLayout());
          if (style) {
            controller.retainPreparedCapture();
            void controller.prepareCapture(style);
          }
        }
        return false;
      }

      const viewSettings = getViewSettings(bookKey);
      if (dragRef.current) dragRef.current.lastDomSampleAt = performance.now();
      if (detail.phase === 'move') {
        const state = dragRef.current;
        if (!state) {
          // Instant highlight engaged (still-hold on text) locks scrolling so
          // the finger extends the highlight, not turns the page. The push
          // paginator honors the same lock in its native swipe (paginator's
          // #scrollLocked); mirror it here so slide/curl behaves identically —
          // and claim the whole gesture, so the trailing moves delivered
          // after the release's unlock cannot start a stray drag.
          if (currentView.renderer.scrollLocked) {
            const shouldInvalidate = gestureIntentRef.current !== null;
            gestureIntentRef.current = null;
            gestureClaimed.current = true;
            if (shouldInvalidate) controller.invalidatePreparedCapture();
            return false;
          }
          // A non-collapsed selection means the finger is creating or
          // adjusting a text selection (long-press select, handle drags);
          // the paginator's native swipe bows out then too (#onTouchMove
          // selection gate), so the captured turn must as well. The claim
          // latch keeps a handle drag from morphing into a turn during a
          // transient mid-drag deselect.
          const selectionActive = hasActiveSelection(currentView);
          if (gestureClaimed.current || selectionActive) {
            const shouldInvalidate = selectionActive && gestureIntentRef.current !== null;
            gestureIntentRef.current = null;
            if (shouldInvalidate) controller.invalidatePreparedCapture();
            return false;
          }
          if (!viewSettings || viewSettings.disableSwipe) {
            gestureIntentRef.current = null;
            controller.releasePreparedCapture();
            return false;
          }
          const panXAtStart = panXAtStartRef.current;
          // A zoomed page dragged past its edge always pushes: it slides out
          // with the next page beside it, the way Photos moves between photos.
          const style =
            panXAtStart === undefined
              ? getCapturedTurnStyle(viewSettings, isFixedLayout())
              : canCaptureTurn(viewSettings)
                ? 'push'
                : null;
          if (!style) {
            gestureIntentRef.current = null;
            controller.releasePreparedCapture();
            return false;
          }
          // Short of the edge the drag pans the zoomed page.
          if (panXAtStart !== undefined && !isDragPastPanEdge(panXAtStart, detail.deltaX)) {
            return false;
          }
          const intent =
            gestureIntentRef.current ?? createTurnGestureIntent(bookKey, currentView, detail);
          gestureIntentRef.current = intent;
          // Edge drags can engage on their first clear inward sample. Central
          // drags use two timely, coherent samples for a 6px fast path, while
          // ambiguous trajectories retain the established 15px fallback.
          // The brightness strip keeps the paginator-compatible 24px fallback
          // so it can reach its own 18px activation point first.
          if (!shouldClaimTurnGesture(intent, detail)) {
            return false;
          }
          gestureIntentRef.current = null;
          const { deltaX } = detail;
          const forward = viewSettings.rtl ? deltaX > 0 : deltaX < 0;
          // Recognition owns the touch even at a book boundary, where no
          // captured animation can start. Otherwise a 1–6px early claim can
          // be replayed as a synthesized toolbar click on release.
          setLayeredTurnTouchClaimed(bookKey, true);
          gestureClaimed.current = true;
          turnOwnsTouch.current = true;
          if (
            isTurnTaken(currentView, forward) ||
            (forward ? currentView.renderer.atEnd : currentView.renderer.atStart)
          ) {
            controller.releasePreparedCapture();
            return true;
          }
          const rect = document.getElementById(`gridcell-${bookKey}`)?.getBoundingClientRect();
          const width = rect?.width || window.innerWidth;
          const startedState: DragState = {
            style,
            forward,
            edgeTurn:
              panXAtStart === undefined
                ? null
                : {
                    forward,
                    zoomLevel: viewSettings.zoomLevel,
                    scrollLeft: currentView.renderer.scrollLeft,
                    scrollTop: currentView.renderer.scrollTop,
                  },
            width,
            height: rect?.height || window.innerHeight,
            releaseWidth: isFixedLayout() ? getPagesWidth(currentView, width) : width,
            visualOriginDistance: 0,
            progress: 0,
            grabY: 0.5,
            row: getGrabRow(rect, detail),
            releaseSamples: [{ distance: 0, time: 0 }],
            lastMovementTime: 0,
            lastDomSampleAt: performance.now(),
            nativeStart: nativeTouchStartRef.current,
          };
          // A two-sided curl pans across a spread, and the page then moves like a slide.
          const { renderer } = currentView;
          const pans =
            isTwoSidedCurl(viewSettings, isFixedLayout(), renderer.columnCount) &&
            getSpreadTurn(renderer, forward)?.kind === 'pan';
          if (style !== 'curl' || pans) {
            startedState.visualOriginDistance = Math.max(
              0,
              dragDistance(startedState, detail.deltaX, viewSettings.rtl),
            );
          }
          updateDragSample(startedState, detail, viewSettings.rtl);
          dragRef.current = startedState;
          if (startedState.edgeTurn) edgeTurnRef.current = startedState.edgeTurn;
          const beginning = controller.beginDrag(
            forward,
            viewSettings.rtl,
            style,
            startedState.visualOriginDistance / width,
          );
          // moveDrag buffers this initial sample even while native capture is
          // pending, then applies it before a queued release can settle.
          controller.moveDrag(startedState.progress, startedState.grabY, startedState.row);
          beginning
            .then((ok) => {
              if (ok) nativeFailures = 0;
              else {
                if (dragRef.current === startedState) dragRef.current = null;
                forgetEdgeTurn(startedState);
              }
            })
            .catch((error) => {
              if (dragRef.current === startedState) dragRef.current = null;
              forgetEdgeTurn(startedState);
              markCaptureBroken(error, style);
            });
          return true;
        }
        continueDrag(state, detail);
        return true;
      }

      // phase === 'end' | 'cancel'
      const state = dragRef.current;
      gestureIntentRef.current = null;
      if (!state) {
        controller.releasePreparedCapture();
        schedulePreparedCaptureRef.current?.();
        // Native tracking may have already released this claimed gesture.
        // Consume its late DOM release so the swipe fallback cannot turn again.
        return turnOwnsTouch.current;
      }
      continueDrag(state, detail);
      return true;
    },
    // Above the fixed-layout swipe-flip (0), below the reading ruler (10).
    5,
  );
};

/**
 * A fixed-layout page can be far narrower than the cell: one PDF page in a
 * landscape phone is a third of it, so a drag across the whole page never
 * reached half the cell. Judge the release against the pages on screen.
 */
const getPagesWidth = (view: FoliateView, cellWidth: number) => {
  const rects = view.renderer
    .getContents()
    .map(({ doc }) => doc.defaultView?.frameElement?.getBoundingClientRect())
    .filter((rect): rect is DOMRect => !!rect && rect.width > 0);
  if (!rects.length) return cellWidth;
  const left = Math.min(...rects.map((rect) => rect.left));
  const right = Math.max(...rects.map((rect) => rect.right));
  return Math.min(cellWidth, right - left);
};

const dragProgress = (state: DragState, deltaX: number, rtl: boolean) => {
  const signed = dragDistance(state, deltaX, rtl);
  // Slide and push start visually flat at the claim point, avoiding a
  // first-frame jump by the distance consumed during gesture recognition.
  // Release intent is calculated separately from the full touchstart-relative
  // distance.
  return Math.max(0, Math.min(1, (signed - state.visualOriginDistance) / state.width));
};

const createTurnGestureIntent = (
  bookKey: string,
  view: FoliateView,
  detail: TouchDetail,
): TurnGestureIntent => {
  const rect = document.getElementById(`gridcell-${bookKey}`)?.getBoundingClientRect();
  let edgeDirection: TurnGestureIntent['edgeDirection'] = 0;
  const inset = Number(view.renderer.getAttribute?.(TURN_GESTURE_LEFT_INSET_ATTRIBUTE));
  const reservedLeftRatio = Number.isFinite(inset) ? Math.max(0, Math.min(0.5, inset)) : 0;
  let earlyClaimBlocked = detail.touchStart.screenX <= window.innerWidth * reservedLeftRatio;
  if (rect && rect.width > 0) {
    const windowScreenX = Number.isFinite(window.screenX) ? window.screenX : 0;
    const localStartX = detail.touchStart.screenX - windowScreenX - rect.left;
    earlyClaimBlocked = localStartX <= rect.width * reservedLeftRatio;
    if (
      !earlyClaimBlocked &&
      localStartX >= 0 &&
      localStartX <= rect.width * TURN_EDGE_ZONE_RATIO
    ) {
      edgeDirection = 1;
    } else if (
      localStartX <= rect.width &&
      localStartX >= rect.width * (1 - TURN_EDGE_ZONE_RATIO)
    ) {
      edgeDirection = -1;
    }
  }
  return createArenaIntent(edgeDirection, earlyClaimBlocked, detail.deltaT);
};

const shouldClaimTurnGesture = (intent: TurnGestureIntent, detail: TouchDetail) =>
  shouldClaimArenaGesture(intent, detail, TOUCH_SWIPE_THRESHOLD_PX);

/** Where down the cell the touch began, 0 to 1. */
const getGrabRow = (rect: DOMRect | undefined, { touchStart }: TouchDetail) => {
  if (!rect || rect.height <= 0) return 0.5;
  const windowScreenY = Number.isFinite(window.screenY) ? window.screenY : 0;
  return Math.max(0, Math.min(1, (touchStart.screenY - windowScreenY - rect.top) / rect.height));
};

const dragDistance = (state: DragState, deltaX: number, rtl: boolean) => {
  const along = rtl ? -deltaX : deltaX;
  return state.forward ? -along : along;
};

const updateDragSample = (state: DragState, detail: TouchDetail, rtl: boolean) => {
  const distance = dragDistance(state, detail.deltaX, rtl);
  state.progress = dragProgress(state, detail.deltaX, rtl);
  // The fold tilts as the finger strays vertically, curling corners like a
  // real page pinch.
  state.grabY = Math.max(0.05, Math.min(0.95, 0.5 + detail.deltaY / state.height));

  const time = Math.max(0, detail.deltaT);
  const previous = state.releaseSamples.at(-1);
  if (!previous || distance !== previous.distance) state.lastMovementTime = time;
  if (previous?.time === time) {
    previous.distance = distance;
  } else {
    state.releaseSamples.push({ distance, time });
  }

  const cutoff = time - RELEASE_VELOCITY_WINDOW_MS;
  while (state.releaseSamples.length > 2 && state.releaseSamples[1]!.time < cutoff) {
    state.releaseSamples.shift();
  }
};

const getReleaseVelocity = (state: DragState) => {
  const latest = state.releaseSamples.at(-1);
  if (!latest || latest.time - state.lastMovementTime > RELEASE_PAUSE_THRESHOLD_MS) return 0;

  const cutoff = latest.time - RELEASE_VELOCITY_WINDOW_MS;
  const before = state.releaseSamples[0];
  const after = state.releaseSamples.find((sample) => sample.time >= cutoff);
  if (!before || !after) return 0;

  const startTime = Math.max(cutoff, before.time);
  if (latest.time <= startTime) return 0;
  const interval = after.time - before.time;
  const startDistance =
    interval > 0 && startTime > before.time
      ? before.distance +
        ((after.distance - before.distance) * (startTime - before.time)) / interval
      : after.distance;
  return (latest.distance - startDistance) / (latest.time - startTime);
};
