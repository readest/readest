import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { FoliateView, Renderer } from '@/types/view';
import type { ViewSettings } from '@/types/book';
import type { TouchDetail } from '@/app/reader/hooks/useTouchInterceptor';
import type { CapturedTurnHost } from '@/app/reader/utils/capturedTurn';

// The captured page-turn (slide/curl) swipe is handled by an app-side touch
// interceptor because `no-swipe` disables the paginator's own swipe. Push mode
// stays on the paginator's native swipe, which bows out while `scrollLocked`
// is set (instant highlight engaged). This test pins the captured turn to the
// same gate so a hold-then-swipe extends the highlight instead of paginating.
const h = vi.hoisted(() => ({
  readerListeners: new Set<
    (
      state: {
        hoveredBookKey: string | null;
        bottomBarTab: string;
        viewStates: Record<string, { inited: boolean; ttsEnabled: boolean; syncing?: boolean }>;
      },
      previous: {
        hoveredBookKey: string | null;
        bottomBarTab: string;
        viewStates: Record<string, { inited: boolean; ttsEnabled: boolean; syncing?: boolean }>;
      },
    ) => void
  >(),
  android: false,
  macos: false,
  ios: false,
  mobile: true,
  autoScrollEnabled: false,
  nativeCommit: false,
  retainedCommit: null as (() => void) | null,
  controllerHost: null as null | {
    navigate: (forward: boolean) => Promise<void>;
    onBeforeCapture?: (style: 'curl' | 'slide') => Promise<void> | void;
    onCovered?: (style: 'curl' | 'slide', surfaceAlreadyPainted?: boolean) => Promise<void> | void;
    onCancelled?: (style: 'curl' | 'slide') => Promise<void> | void;
    isCaptureAllowed?: () => boolean;
    coverRegion?: (rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => Promise<() => Promise<void>>;
    preparePixelCapture?: () =>
      | void
      | (() => void | Promise<void>)
      | Promise<void | (() => void | Promise<void>)>;
  },
  hoveredBookKey: 'book-1' as string | null,
  isFixedLayout: false,
  format: 'EPUB',
  pageRect: null as DOMRect | null,
  overlay: null as SVGSVGElement | null,
  bookFonts: undefined as FontFaceSet | undefined,
  setHoveredBookKey: vi.fn(),
  setViewSettings: vi.fn(),
  settingsDialogOpen: false,
  settingsListeners: new Set<
    (state: { isSettingsDialogOpen: boolean }, previous: { isSettingsDialogOpen: boolean }) => void
  >(),
  controller: {
    turn: vi.fn(async () => {}),
    beginDrag: vi.fn(async () => true),
    moveDrag: vi.fn(),
    endDrag: vi.fn(async () => {}),
    prepareCapture: vi.fn(async () => true),
    retainPreparedCapture: vi.fn(),
    releasePreparedCapture: vi.fn(),
    invalidatePreparedCapture: vi.fn(),
    invalidatePendingPreparedCapture: vi.fn(),
    dispose: vi.fn(),
  },
  viewListeners: new Map<string, Set<EventListener>>(),
  selection: null as { rangeCount: number; isCollapsed: boolean } | null,
  renderer: {
    getPageTurnKey: undefined as Renderer['getPageTurnKey'],
    beginPageTurn: undefined as Renderer['beginPageTurn'],
    previewPage: undefined as Renderer['previewPage'],
    listeners: new Map<string, Set<EventListener>>(),
    scrollLocked: false,
    panX: null as number | null,
    scrollLeft: 0,
    scrollTop: 0,
    atEnd: false,
    atStart: false,
    primaryIndex: 0,
    getContents() {
      const frameElement = h.pageRect && { getBoundingClientRect: () => h.pageRect };
      return [
        {
          index: 0,
          doc: {
            getSelection: () => h.selection,
            defaultView: { frameElement },
            fonts: h.bookFonts,
          },
          overlayer: h.overlay && { element: h.overlay },
        },
      ];
    },
    getAttribute: vi.fn(() => null as string | null),
    hasAttribute: (name: string) => name === 'data-native-paper-commit' && h.nativeCommit,
    setAttribute: vi.fn(),
    removeAttribute: () => {},
    addEventListener(type: string, listener: EventListener) {
      const listeners = this.listeners.get(type) ?? new Set<EventListener>();
      listeners.add(listener);
      this.listeners.set(type, listeners);
    },
    removeEventListener(type: string, listener: EventListener) {
      this.listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: Event) {
      for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    },
  },
  viewSettings: {
    pageTurnStyle: 'curl',
    animated: true,
    scrolled: false,
    disableSwipe: false,
    isEink: false,
    rtl: false,
  } as ViewSettings,
}));

vi.mock('@/store/readerStore', () => {
  const useReaderStore = () => ({
    getViewSettings: () => h.viewSettings,
    setHoveredBookKey: h.setHoveredBookKey,
  });
  useReaderStore.getState = () => ({
    getViewSettings: () => h.viewSettings,
    setViewSettings: h.setViewSettings,
    hoveredBookKey: h.hoveredBookKey,
    bottomBarTab: '',
    viewStates: {
      'book-1': { inited: true, ttsEnabled: false, autoScrollEnabled: h.autoScrollEnabled },
    },
  });
  useReaderStore.subscribe = (listener: Parameters<typeof h.readerListeners.add>[0]) => {
    h.readerListeners.add(listener);
    return () => h.readerListeners.delete(listener);
  };
  return { useReaderStore };
});
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ isFixedLayout: h.isFixedLayout, book: { format: h.format } }),
  })),
}));
vi.mock('@/store/settingsStore', () => {
  const useSettingsStore = () => ({ isSettingsDialogOpen: h.settingsDialogOpen });
  useSettingsStore.getState = () => ({ isSettingsDialogOpen: h.settingsDialogOpen });
  useSettingsStore.subscribe = (
    listener: (
      state: { isSettingsDialogOpen: boolean },
      previous: { isSettingsDialogOpen: boolean },
    ) => void,
  ) => {
    h.settingsListeners.add(listener);
    return () => h.settingsListeners.delete(listener);
  };
  return { useSettingsStore };
});
vi.mock('@/utils/bridge', () => ({
  captureWebviewRegion: vi.fn(),
  coverWebviewRegion: vi.fn(async () => ({ token: 7 })),
  uncoverWebviewRegion: vi.fn(async () => {}),
  paperCurl: vi.fn(async () => ({})),
}));
vi.mock('@/utils/viewTransition', () => ({ detectViewTransitionGroup: () => false }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => process.env['NEXT_PUBLIC_APP_PLATFORM'] === 'tauri',
  getInitializedAppService: () => ({
    isMobileApp: process.env['NEXT_PUBLIC_APP_PLATFORM'] === 'tauri' && !h.macos && h.mobile,
    isMacOSApp: h.macos,
    isAndroidApp: h.android,
    isIOSApp: h.ios,
  }),
}));
vi.mock('@/app/reader/utils/capturedTurn', () => ({
  CapturedPageTurn: class {
    constructor(host: NonNullable<typeof h.controllerHost>) {
      h.controllerHost = host;
      Object.assign(this, h.controller);
    }
  },
}));

import { coverWebviewRegion, uncoverWebviewRegion } from '@/utils/bridge';
import { useCapturedTurn } from '@/app/reader/hooks/useCapturedTurn';
import { dispatchTouchInterceptors } from '@/app/reader/hooks/useTouchInterceptor';
import {
  beginLayeredTurnTouch,
  cancelLayeredTurnTouch,
  endLayeredTurnTouch,
} from '@/app/reader/utils/iframeEventHandlers';
import { eventDispatcher } from '@/utils/event';

const makeView = () =>
  ({
    renderer: h.renderer,
    lastLocation: { cfi: 'current-page' },
    prev: vi.fn(),
    next: vi.fn(),
    addEventListener(type: string, listener: EventListener) {
      const listeners = h.viewListeners.get(type) ?? new Set<EventListener>();
      listeners.add(listener);
      h.viewListeners.set(type, listeners);
    },
    removeEventListener(type: string, listener: EventListener) {
      h.viewListeners.get(type)?.delete(listener);
    },
  }) as unknown as FoliateView;

const detail = (
  phase: TouchDetail['phase'],
  deltaX = 0,
  deltaY = 0,
  deltaT = 16,
  startX = 0,
): TouchDetail => ({
  phase,
  touch: { screenX: startX + deltaX, screenY: deltaY },
  touchStart: { screenX: startX, screenY: 0 },
  deltaX,
  deltaY,
  deltaT,
});

const setSettingsDialogOpen = (open: boolean) => {
  const previous = { isSettingsDialogOpen: h.settingsDialogOpen };
  h.settingsDialogOpen = open;
  const state = { isSettingsDialogOpen: open };
  for (const listener of h.settingsListeners) listener(state, previous);
};

beforeEach(() => {
  h.android = false;
  h.macos = false;
  h.ios = false;
  h.mobile = true;
  h.nativeCommit = false;
  h.renderer.previewPage = undefined;
  h.renderer.beginPageTurn = undefined;
  h.renderer.getPageTurnKey = undefined;
  h.readerListeners.clear();
  vi.clearAllMocks();
  h.controller.beginDrag.mockResolvedValue(true);
  h.setHoveredBookKey.mockReset();
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  h.renderer.scrollLocked = false;
  h.renderer.panX = null;
  h.renderer.scrollLeft = 0;
  h.renderer.scrollTop = 0;
  h.renderer.atEnd = false;
  h.renderer.atStart = false;
  h.renderer.getAttribute.mockReset().mockReturnValue(null);
  h.selection = null;
  h.viewListeners.clear();
  h.renderer.listeners.clear();
  h.controllerHost = null;
  h.retainedCommit = null;
  h.hoveredBookKey = 'book-1';
  h.settingsDialogOpen = false;
  h.settingsListeners.clear();
  h.viewSettings.pageTurnStyle = 'curl';
  h.viewSettings.twoSidedPageCurl = false;
  h.viewSettings.vertical = false;
  h.isFixedLayout = false;
  h.format = 'EPUB';
  h.viewSettings.zoomLevel = 100;
  h.viewSettings.zoomMode = 'fit-page';
  h.pageRect = null;
  h.overlay = null;
  h.bookFonts = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  document.documentElement.classList.remove('captured-turn-filter-transient-overlays');
  document.getElementById('gridcell-book-1')?.remove();
  document.querySelectorAll('[data-capture-blocking-test]').forEach((element) => element.remove());
  cleanup();
});

describe('useCapturedTurn scroll-lock gate', () => {
  test('covers the page for a capture on Windows and Linux (#9819)', async () => {
    h.mobile = false;
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    const rect = { x: 0, y: 0, width: 300, height: 400 };

    const uncover = await h.controllerHost!.coverRegion!(rect);
    expect(coverWebviewRegion).toHaveBeenCalledWith(rect);
    expect(uncoverWebviewRegion).not.toHaveBeenCalled();
    await uncover();
    expect(uncoverWebviewRegion).toHaveBeenCalledWith({ token: 7 });
  });

  test('invalidates native sheets when fonts settle without a relocation', async () => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => 'same-page';
    const fonts = new EventTarget() as FontFaceSet;
    h.bookFonts = fonts;
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      invalidate.mockClear();
      act(() => fonts.dispatchEvent(new Event('loadingdone')));
      expect(invalidate).toHaveBeenCalledOnce();
    } finally {
      unmount();
      invalidate.mockRestore();
    }
  });

  // A flicked image glides on after the finger has left it. Dropping the sheets
  // then would cut off the capture of a turn that has just begun.
  test('lets a turn finish before the pinned image drops its pages', async () => {
    vi.useFakeTimers();
    const view = makeView();
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: view }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      let finish = () => {};
      h.controller.turn.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
      const turned = view.next();
      h.controller.invalidatePreparedCapture.mockClear();
      eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-1' });
      expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();

      finish();
      await act(async () => {
        await turned;
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  test('lets a turn finish when the pinned image was gliding as it began', async () => {
    vi.useFakeTimers();
    const view = makeView();
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: view }));
    const glide = () => eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-1' });
    try {
      let finish = () => {};
      h.controller.turn.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
      glide();
      const turned = view.next();
      h.controller.invalidatePreparedCapture.mockClear();
      glide();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();

      finish();
      await act(async () => {
        await turned;
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  // A quick swipe is over before its pages are captured, so the finger no
  // longer holds the glide back.
  test('lets a released swipe finish while the pinned image glides', async () => {
    vi.useFakeTimers();
    const view = makeView();
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: view }));
    const glide = () => eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-1' });
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      let finish = () => {};
      h.controller.endDrag.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 500));
      dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 500));
      dispatchTouchInterceptors('book-1', detail('end', -240, 0, 32, 500));
      endLayeredTurnTouch('book-1');
      expect(h.controller.endDrag).toHaveBeenCalledOnce();
      h.controller.invalidatePreparedCapture.mockClear();
      glide();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();

      finish();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  test("takes the pages' pictures again when this book's pinned image changed (#9843)", () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    h.controller.invalidatePreparedCapture.mockClear();

    eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-2' });
    expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();

    eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-1' });
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalled();
  });

  test('keeps the captured pages when a section loads away from them (#9719)', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.hoveredBookKey = null;
    h.renderer.getPageTurnKey = () => 'same-page';
    const drop = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    try {
      await settle();
      for (const samePages of [true, false]) {
        drop.mockClear();
        h.controller.prepareCapture.mockClear();
        h.renderer.dispatchEvent(new CustomEvent('stabilized', { detail: { samePages } }));
        await settle();
        expect(drop).toHaveBeenCalledTimes(samePages ? 0 : 1);
        // A load stops the warm-up it comes in on, so the rest is captured now
        expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      }
    } finally {
      unmount();
      drop.mockRestore();
    }
  });

  // Pages of 300 px, with the one on screen at 0. A preview moves the views.
  test.each([
    ['three pages ahead', 900, 0, 0],
    ['two pages ahead', 600, 0, 1],
    ['just before the page', -900, 0, 1],
    ['far before the page', -2400, 0, 0],
    ['three pages ahead, previewing the next page', 600, 300, 0],
    ['two pages ahead, previewing the page before', 900, -300, 1],
  ])('looks at fonts and highlights of a section %s (#9719)', async (_, left, shift, drops) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => 'same-page';
    Object.assign(h.renderer, { size: 300, previewShift: shift });
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    cell.getBoundingClientRect = () => new DOMRect(0, 0, 300, 500);
    document.body.append(cell);
    h.pageRect = new DOMRect(left, 0, 900, 500);
    const fonts = new EventTarget() as FontFaceSet;
    h.bookFonts = fonts;
    const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.getBoundingClientRect = () => h.pageRect!;
    h.overlay = overlay;
    const drop = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      drop.mockClear();
      act(() => fonts.dispatchEvent(new Event('loadingdone')));
      expect(drop, 'font').toHaveBeenCalledTimes(drops);
      drop.mockClear();
      await act(async () => overlay.append(document.createElementNS(overlay.namespaceURI, 'rect')));
      expect(drop, 'highlight').toHaveBeenCalledTimes(drops);
    } finally {
      unmount();
      drop.mockRestore();
      Object.assign(h.renderer, { size: undefined, previewShift: undefined });
    }
  });

  test('drops a prepared capture on font reflow only for still-rendered documents', () => {
    const firstFonts = new EventTarget() as FontFaceSet;
    const nextFonts = new EventTarget() as FontFaceSet;
    h.bookFonts = firstFonts;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    act(() => firstFonts.dispatchEvent(new Event('loadingdone')));
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();

    h.bookFonts = nextFonts;
    act(() => h.renderer.dispatchEvent(new Event('stabilized')));
    h.controller.invalidatePreparedCapture.mockClear();
    act(() => firstFonts.dispatchEvent(new Event('loadingdone')));
    expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();
    act(() => nextFonts.dispatchEvent(new Event('loadingdone')));
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();

    unmount();
    h.controller.invalidatePreparedCapture.mockClear();
    act(() => nextFonts.dispatchEvent(new Event('loadingdone')));
    expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();
  });

  // A font that settled between touch-down and the native turn start took the
  // prepared surface from the gesture, and the swipe turned no page.
  test.each([
    ['a font', () => h.bookFonts!.dispatchEvent(new Event('loadingdone'))],
    [
      'the pinned image',
      () => void eventDispatcher.dispatch('pinned-image-changed', { bookKey: 'book-1' }),
    ],
  ])('defers what %s changed under a finger until the touch ends', async (_, change) => {
    vi.useFakeTimers();
    h.bookFonts = new EventTarget() as FontFaceSet;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      beginLayeredTurnTouch('book-1');
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      h.controller.invalidatePreparedCapture.mockClear();
      h.controller.prepareCapture.mockClear();

      act(() => void change());
      expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();

      endLayeredTurnTouch('book-1');
      dispatchTouchInterceptors('book-1', detail('end', 0, 0, 16, 150));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
      expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      expect(h.controller.invalidatePreparedCapture.mock.invocationCallOrder[0]).toBeLessThan(
        h.controller.prepareCapture.mock.invocationCallOrder[0]!,
      );
    } finally {
      cancelLayeredTurnTouch('book-1');
      unmount();
    }
  });

  test.each(
    (['Android', 'iOS'] as const).flatMap((platform) =>
      (
        [
          'native curl',
          'native slide',
          'vertical slide',
          'fixed curl',
          'fixed slide',
          'curl without preview',
        ] as const
      ).map((mode) => [platform, mode] as const),
    ),
  )('uses the matching recovery path after a failed %s %s', async (platform, mode) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = platform === 'Android';
    h.ios = platform === 'iOS';
    h.renderer.getPageTurnKey = () => '1';
    h.renderer.previewPage = mode === 'curl without preview' ? undefined : async () => null;
    h.viewSettings.pageTurnStyle = mode.endsWith('slide') ? 'slide' : 'curl';
    h.viewSettings.vertical = mode === 'vertical slide';
    h.isFixedLayout = mode.startsWith('fixed');
    h.viewSettings.zoomLevel = 100;
    h.viewSettings.zoomMode = 'fit-page';
    // Fixed layouts and renderers without previews turn natively too. Vertical
    // text names no pages, so it still turns from a page image.
    const native = mode !== 'vertical slide';
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = makeView();
    const originalNext = vi.mocked(view.next);
    h.controller.turn.mockRejectedValueOnce(new Error('capture failed'));
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: view }));
    try {
      invalidate.mockClear();
      await act(async () => {
        await view.next();
      });
      expect(originalNext).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledTimes(native ? 1 : 0);
      await act(async () => {
        await view.next();
      });
      expect(h.controller.turn).toHaveBeenCalledTimes(native ? 2 : 1);
      expect(originalNext).toHaveBeenCalledTimes(native ? 1 : 2);
    } finally {
      unmount();
      invalidate.mockRestore();
      warn.mockRestore();
    }
  });

  // Half of a wide comic page has no retained turn, so its edge drag is captured.
  // The page is named the same wherever it is panned.
  test.each([
    'curl',
    'slide',
  ] as const)('captures a zoomed page afresh for each edge drag with %s', async (style) => {
    const { captureWebviewRegion } = await import('@/utils/bridge');
    const captureRegion = vi.mocked(captureWebviewRegion);
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: () => {} })),
    );
    h.android = true;
    h.isFixedLayout = true;
    h.renderer.getPageTurnKey = () => '3/1';
    h.viewSettings.pageTurnStyle = style;
    h.viewSettings.zoomLevel = 200;
    captureRegion.mockClear();
    captureRegion.mockImplementation(async () => new ArrayBuffer(8));
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      const host = h.controllerHost as unknown as {
        capture: (rect: { x: number; y: number; width: number; height: number }) => unknown;
      };
      await host.capture({ x: 0, y: 0, width: 300, height: 500 });
      await host.capture({ x: 0, y: 0, width: 300, height: 500 });
      expect(captureRegion).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      captureRegion.mockReset();
      vi.unstubAllGlobals();
    }
  });

  test.each([
    'curl',
    'slide',
  ] as const)('falls back after a desktop fixed-layout %s capture fails', async (style) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    h.isFixedLayout = true;
    h.macos = true;
    h.renderer.beginPageTurn = async () => true;
    h.renderer.getPageTurnKey = () => '1';
    h.renderer.previewPage = async () => null;
    h.viewSettings.pageTurnStyle = style;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = makeView();
    const originalNext = vi.mocked(view.next);
    h.controller.turn.mockRejectedValueOnce(new Error('capture failed'));
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: view }));
    try {
      await act(async () => {
        await view.next();
        await view.next();
      });
      expect(h.controller.turn).toHaveBeenCalledOnce();
      expect(originalNext).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      warn.mockRestore();
    }
  });

  test('retries an edge push when the configured curl style is disabled by zoom', async () => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { dispatchTouchInterceptors: dispatch } = await import(
      '@/app/reader/hooks/useTouchInterceptor'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.isFixedLayout = true;
    h.renderer.beginPageTurn = async () => true;
    h.renderer.panX = 1;
    h.viewSettings.zoomLevel = 200;
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.controller.beginDrag.mockRejectedValueOnce(new Error('interrupted turn'));
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      invalidate.mockClear();
      dispatch('book-1', detail('start', 0, 0, 0, 150));
      await act(async () => {
        dispatch('book-1', detail('move', -60, 0, 16, 150));
      });
      expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'push', expect.any(Number));
      expect(invalidate).toHaveBeenCalledOnce();
    } finally {
      unmount();
      invalidate.mockRestore();
      warn.mockRestore();
    }
  });

  // An interrupted turn is tried again, but a device that cannot draw one must
  // get its swipes back.
  test.each([
    'curl',
    'slide',
  ] as const)('gives swipes back to the renderer once native %s turns keep failing', async (style) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { dispatchTouchInterceptors: dispatch } = await import(
      '@/app/reader/hooks/useTouchInterceptor'
    );
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    h.viewSettings.pageTurnStyle = style;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    const swipe = async () => {
      dispatch('book-1', detail('start', 0, 0, 0, 150));
      await act(async () => {
        dispatch('book-1', detail('move', -60, 0, 16, 150));
      });
      dispatch('book-1', detail('end', -60, 0, 32, 150));
    };
    const fail = () => h.controller.beginDrag.mockRejectedValueOnce(new Error('no scene'));
    try {
      h.controller.beginDrag.mockClear();
      // Two failures, a turn that works, and the count starts over.
      for (const works of [false, false, true, false, false, false]) {
        if (!works) fail();
        await swipe();
      }
      expect(h.controller.beginDrag).toHaveBeenCalledTimes(6);
      await swipe();
      expect(h.controller.beginDrag).toHaveBeenCalledTimes(6);
    } finally {
      unmount();
      warn.mockRestore();
    }
  });

  test.each([
    { zoom: 50, mode: 'fit-page', expected: 50 },
    { zoom: 80, mode: 'fit-page', expected: 80 },
    { zoom: 50, mode: 'fit-width', expected: 100 },
    { zoom: 200, mode: 'fit-page', expected: 100 },
  ] as const)('stores $expected% after a retained $zoom% $mode turn', async ({
    zoom,
    mode,
    expected,
  }) => {
    vi.resetModules();
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    vi.doMock('@/app/reader/utils/retainedPageTurn', () => ({
      RetainedPageTurn: class extends NativePageTurn {
        constructor(
          host: ConstructorParameters<typeof NativePageTurn>[0],
          native: ConstructorParameters<typeof NativePageTurn>[1],
          committed: () => void,
        ) {
          super(host, native);
          h.retainedCommit = committed;
        }
      },
    }));
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    h.isFixedLayout = true;
    h.renderer.beginPageTurn = async () => true;
    h.viewSettings.zoomLevel = zoom;
    h.viewSettings.zoomMode = mode;
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      expect(h.retainedCommit).not.toBeNull();
      act(() => h.retainedCommit!());
      expect(h.viewSettings.zoomLevel).toBe(expected);
      expect(h.setViewSettings).toHaveBeenCalledTimes(zoom === expected ? 0 : 1);
    } finally {
      unmount();
      vi.doUnmock('@/app/reader/utils/retainedPageTurn');
      vi.resetModules();
    }
  });

  test('accepts a new native curl swipe while a previous tap is settling', async () => {
    h.android = true;
    h.renderer.previewPage = async () => null;
    h.renderer.getPageTurnKey = () => '1';
    let resolveTurn!: () => void;
    h.controller.turn.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveTurn = resolve;
        }),
    );
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    const turning = view.next() as unknown as Promise<void>;
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150));
    resolveTurn();
    await act(async () => turning);
    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledExactlyOnceWith(true, false, 'curl', 0);
  });

  // Native sheets span the whole reader cell, so they hold the toolbars and the
  // open panel. A warm-up would raise a kept sheet over the changed chrome.
  test.each([
    ['the toolbars hide', { hoveredBookKey: null, bottomBarTab: 'progress' }],
    ['the open panel changes', { hoveredBookKey: 'book-1', bottomBarTab: 'color' }],
  ])('drops native pages when %s', async (_change, next) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    h.renderer.previewPage = async () => null;
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      const viewStates = { 'book-1': { inited: true, ttsEnabled: false } };
      act(() => {
        for (const listener of h.readerListeners)
          listener(
            { ...next, viewStates },
            { hoveredBookKey: 'book-1', bottomBarTab: 'progress', viewStates },
          );
      });
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      invalidate.mockRestore();
    }
  });
  // The bookmark ribbon rewrites its unchanged visibility on every relocation.
  // A cold native turn navigates between capturing its sheets and starting,
  // so dropping the current sheet there aborted every PDF curl.
  test('keeps native book textures when a view state is rewritten unchanged', async () => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    try {
      const state = { inited: true, ttsEnabled: false };
      act(() => {
        for (const listener of h.readerListeners)
          listener(
            { hoveredBookKey: null, bottomBarTab: '', viewStates: { 'book-1': { ...state } } },
            { hoveredBookKey: null, bottomBarTab: '', viewStates: { 'book-1': state } },
          );
      });
      expect(invalidate).not.toHaveBeenCalled();
      act(() => {
        for (const listener of h.readerListeners)
          listener(
            {
              hoveredBookKey: null,
              bottomBarTab: '',
              viewStates: { 'book-1': { ...state, ttsEnabled: true } },
            },
            { hoveredBookKey: null, bottomBarTab: '', viewStates: { 'book-1': state } },
          );
      });
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      invalidate.mockRestore();
    }
  });
  // Each turn redraws every highlight on the new page unchanged: foliate
  // removes and re-adds it. Dropping the native pages there made the next
  // turn capture both sheets again in any book with highlights.
  test('keeps native book textures when a highlight is redrawn unchanged', async () => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    const svgNs = 'http://www.w3.org/2000/svg';
    h.overlay = document.createElementNS(svgNs, 'svg');
    const drawHighlight = (fill: string) => {
      const rect = document.createElementNS(svgNs, 'rect');
      rect.setAttribute('fill', fill);
      h.overlay!.append(rect);
      return rect;
    };
    let highlight = drawHighlight('yellow');
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    const redraw = (fill: string) =>
      act(async () => {
        highlight.remove();
        for (const listener of h.viewListeners.get('draw-annotation') ?? [])
          listener(new CustomEvent('draw-annotation'));
        highlight = drawHighlight(fill);
      });
    try {
      invalidate.mockClear();
      await redraw('yellow');
      expect(invalidate).not.toHaveBeenCalled();
      await redraw('red');
      expect(invalidate).toHaveBeenCalledTimes(1);
      // Deleting a highlight emits no event.
      await act(async () => highlight.remove());
      expect(invalidate).toHaveBeenCalledTimes(2);
      // Where highlights overlap, the later one paints on top.
      const below = drawHighlight('blue');
      highlight = drawHighlight('green');
      await act(async () => {});
      invalidate.mockClear();
      await act(async () => h.overlay!.append(below));
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      invalidate.mockRestore();
    }
  });
  test('drops native book textures for highlights drawn before their overlay was observed', async () => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    const { NativePageTurn } = await import('@/app/reader/utils/nativePageTurn');
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    const svgNs = 'http://www.w3.org/2000/svg';
    const invalidate = vi.spyOn(NativePageTurn.prototype, 'invalidateNativePages');
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: makeView() }));
    const relocate = () =>
      act(() => {
        for (const listener of h.viewListeners.get('relocate') ?? [])
          listener(new CustomEvent('relocate'));
      });
    try {
      invalidate.mockClear();
      h.overlay = document.createElementNS(svgNs, 'svg');
      h.overlay.append(document.createElementNS(svgNs, 'defs'));
      relocate();
      expect(invalidate).not.toHaveBeenCalled();
      h.overlay = document.createElementNS(svgNs, 'svg');
      h.overlay.append(document.createElementNS(svgNs, 'rect'));
      relocate();
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      invalidate.mockRestore();
    }
  });
  test('keeps a native cover until navigation completes after an early relocation', async () => {
    h.nativeCommit = true;
    const view = makeView();
    let finish!: () => void;
    vi.mocked(view.next).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    let ready = false;
    const turn = h.controllerHost!.navigate(true).then(() => {
      ready = true;
    });
    await Promise.resolve();
    view.lastLocation = { cfi: 'next-page' };
    h.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'page' } }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const revealedBeforeCompletion = ready;
    finish();
    await turn;
    expect(revealedBeforeCompletion).toBe(false);
  });

  test('retries native animation after a transient failure instead of disabling every later turn', async () => {
    h.android = true;
    h.renderer.getPageTurnKey = () => '1';
    h.renderer.previewPage = async () => null;
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    h.controller.turn.mockRejectedValueOnce(new Error('Native page textures are not ready'));
    await act(async () => {
      await view.next();
    });
    await act(async () => {
      await view.next();
    });
    expect(h.controller.turn).toHaveBeenCalledTimes(2);
  });
  test('does not treat a same-page relocation as the previous page being ready', async () => {
    const view = makeView();
    view.lastLocation = { cfi: 'current-page' };
    let finish!: () => void;
    vi.mocked(view.prev).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    let ready = false;
    const turn = h.controllerHost!.navigate(false).then(() => {
      ready = true;
    });
    await Promise.resolve();
    h.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'page' } }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const acceptedOldPage = ready;
    finish();
    await turn;
    expect(acceptedOldPage).toBe(false);
  });

  test('starts the captured turn on page relocation before the paginator unlock delay', async () => {
    const view = makeView();
    let unlock!: () => void;
    const navigation = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    vi.mocked(view.next).mockImplementation(() => navigation);
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    let ready = false;
    const turn = h.controllerHost!.navigate(true).then(() => {
      ready = true;
    });
    await Promise.resolve();
    view.lastLocation = { cfi: 'next-page' };
    h.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'page' } }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const respondedBeforeUnlock = ready;
    unlock();
    await turn;
    expect(respondedBeforeUnlock).toBe(true);
  });

  test('waits for unlock before reversing a page whose animation already started', async () => {
    const view = makeView();
    const previous = view.prev;
    let unlock!: () => void;
    vi.mocked(view.next).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          unlock = resolve;
        }),
    );
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    const first = h.controllerHost!.navigate(true);
    await Promise.resolve();
    view.lastLocation = { cfi: 'next-page' };
    h.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'page' } }));
    await first;
    const reversed = h.controllerHost!.navigate(false);
    await Promise.resolve();
    expect(previous).not.toHaveBeenCalled();
    unlock();
    await reversed;
    expect(previous).toHaveBeenCalledOnce();
    expect(h.renderer.listeners.get('relocate')?.size ?? 0).toBe(0);
  });

  test('ignores unrelated relocations and falls back to navigation completion', async () => {
    const view = makeView();
    let finish!: () => void;
    vi.mocked(view.next).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    let ready = false;
    const turn = h.controllerHost!.navigate(true).then(() => {
      ready = true;
    });
    await Promise.resolve();
    h.renderer.dispatchEvent(
      new CustomEvent('relocate', { detail: { reason: 'container-scroll' } }),
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(ready).toBe(false);
    finish();
    await turn;
    expect(ready).toBe(true);
    expect(h.renderer.listeners.get('relocate')?.size ?? 0).toBe(0);
  });

  test('propagates navigation errors and removes the readiness listener', async () => {
    const view = makeView();
    vi.mocked(view.next).mockRejectedValue(new Error('page unavailable'));
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    await expect(h.controllerHost!.navigate(true)).rejects.toThrow('page unavailable');
    expect(h.renderer.listeners.get('relocate')?.size ?? 0).toBe(0);
  });

  test('starts an eligible snapshot warm-up immediately on touchstart', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));

    expect(h.controller.retainPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledWith('slide');
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(h.controller.releasePreparedCapture.mock.invocationCallOrder[0]).toBeLessThan(
      h.controller.retainPreparedCapture.mock.invocationCallOrder[0]!,
    );
    expect(h.controller.retainPreparedCapture.mock.invocationCallOrder[0]).toBeLessThan(
      h.controller.prepareCapture.mock.invocationCallOrder[0]!,
    );
  });

  test('invalidates around Settings and never prepares a modal-covered snapshot', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    setSettingsDialogOpen(true);
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.retainPreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.prepareCapture).not.toHaveBeenCalled();

    setSettingsDialogOpen(false);
    // Opening invalidates immediately and the blocked touch defensively clears
    // any surface that raced the overlay observer. Closing keeps the empty
    // slot and schedules a post-paint replacement without another epoch bump.
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledTimes(2);

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.retainPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
  });

  // Without a picture of the page taken ahead, every turn there starts late.
  test('prepares the page while idle on Windows and Linux', async () => {
    vi.useFakeTimers();
    h.mobile = false;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).toHaveBeenCalledExactlyOnceWith('curl');
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  test('pauses idle preparation until Settings has closed and repainted', async () => {
    vi.useFakeTimers();
    h.settingsDialogOpen = true;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).not.toHaveBeenCalled();

      act(() => setSettingsDialogOpen(false));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      expect(h.controller.prepareCapture).toHaveBeenCalledWith('curl');
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  // #7575: an Auto Scroll page wipe turns the pages itself. A warm-up parks
  // the live view on a neighbouring page under a native cover, which showed
  // as a frame of a stale page at each wipe turn, pause and play on Android.
  test('does not warm a surface during an Auto Scroll session', async () => {
    vi.useFakeTimers();
    h.autoScrollEnabled = true;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).not.toHaveBeenCalled();
    } finally {
      h.autoScrollEnabled = false;
      unmount();
      vi.useRealTimers();
    }
  });

  // #7575: an Auto Scroll session turns the pages itself. A curl, flip or
  // slide would play over its wipe.
  test('turns a page without a curl during an Auto Scroll session', async () => {
    h.android = true;
    h.autoScrollEnabled = true;
    const view = makeView();
    const originalNext = vi.mocked(view.next);
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: view }));
    try {
      await act(async () => {
        await view.next();
      });
      expect(h.controller.turn).not.toHaveBeenCalled();
      expect(originalNext).toHaveBeenCalledOnce();
    } finally {
      h.autoScrollEnabled = false;
      unmount();
    }
  });

  // A tap pauses or plays the session: it must not take a native capture,
  // whose cover showed a stale page over the wipe.
  test('takes no capture for a touch during an Auto Scroll session', () => {
    h.android = true;
    h.renderer.previewPage = async () => null;
    h.renderer.getPageTurnKey = () => '1';
    h.autoScrollEnabled = true;
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      const consumed = [
        dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150)),
        dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150)),
      ];
      expect(consumed).toEqual([false, false]);
      expect(h.controller.prepareCapture).not.toHaveBeenCalled();
      expect(h.controller.beginDrag).not.toHaveBeenCalled();
    } finally {
      h.autoScrollEnabled = false;
      unmount();
    }
  });

  test('invalidates and pauses preparation for a semantic modal outside Settings', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    const dialog = document.createElement('div');
    dialog.setAttribute('data-capture-blocking-test', '');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    try {
      await act(async () => {
        document.body.appendChild(dialog);
        await Promise.resolve();
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).not.toHaveBeenCalled();

      await act(async () => {
        dialog.remove();
        await Promise.resolve();
      });
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      expect(h.controller.prepareCapture).toHaveBeenCalledWith('curl');
    } finally {
      dialog.remove();
      unmount();
      vi.useRealTimers();
    }
  });

  test('does not warm a surface while a host popup is expanded', async () => {
    const popupTrigger = document.createElement('button');
    popupTrigger.setAttribute('data-capture-blocking-test', '');
    popupTrigger.setAttribute('aria-haspopup', 'menu');
    popupTrigger.setAttribute('aria-expanded', 'true');
    document.body.appendChild(popupTrigger);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.retainPreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.prepareCapture).not.toHaveBeenCalled();
    expect(dispatchTouchInterceptors('book-1', detail('move', -30, 0, 16, 150))).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();

    await act(async () => {
      popupTrigger.setAttribute('aria-expanded', 'false');
      await Promise.resolve();
    });
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.retainPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
  });

  test('does not treat a closed offscreen popup container as a blocking overlay', () => {
    const closedPopup = document.createElement('div');
    closedPopup.setAttribute('data-capture-blocking-test', '');
    closedPopup.className = 'popup-container';
    closedPopup.setAttribute('aria-hidden', 'true');
    document.body.appendChild(closedPopup);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));

    expect(h.controller.retainPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
  });

  test('blocks explicit capture overlays until their visible marker is removed', async () => {
    const viewer = document.createElement('div');
    viewer.setAttribute('data-capture-blocking-test', '');
    viewer.setAttribute('data-capture-blocking-overlay', 'true');
    document.body.appendChild(viewer);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.prepareCapture).not.toHaveBeenCalled();

    await act(async () => {
      viewer.removeAttribute('data-capture-blocking-overlay');
      await Promise.resolve();
    });
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));

    expect(h.controller.retainPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
  });

  test('invalidates for a transient toast without swallowing the page-turn gesture', () => {
    const toast = document.createElement('div');
    toast.setAttribute('data-capture-blocking-test', '');
    toast.setAttribute('data-capture-invalidating-overlay', 'true');
    document.body.appendChild(toast);
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(h.controller.invalidatePendingPreparedCapture).toHaveBeenCalledOnce();
    expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.retainPreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.prepareCapture).not.toHaveBeenCalled();

    expect(dispatchTouchInterceptors('book-1', detail('move', -30, 0, 16, 150))).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0);
  });

  test('reference-counts overlapping native pixel filters', async () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    const releaseA = await h.controllerHost!.preparePixelCapture!();
    const releaseB = await h.controllerHost!.preparePixelCapture!();
    expect(
      document.documentElement.classList.contains('captured-turn-filter-transient-overlays'),
    ).toBe(true);

    await releaseA?.();
    expect(
      document.documentElement.classList.contains('captured-turn-filter-transient-overlays'),
    ).toBe(true);

    await releaseB?.();
    expect(
      document.documentElement.classList.contains('captured-turn-filter-transient-overlays'),
    ).toBe(false);
  });

  test('removes a stalled native pixel filter after its safety timeout', async () => {
    vi.useFakeTimers();
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    await h.controllerHost!.preparePixelCapture!();
    expect(
      document.documentElement.classList.contains('captured-turn-filter-transient-overlays'),
    ).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(
      document.documentElement.classList.contains('captured-turn-filter-transient-overlays'),
    ).toBe(false);
  });

  test('falls back without a captured surface for a programmatic turn under an overlay', async () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-capture-blocking-test', '');
    dialog.setAttribute('open', '');
    document.body.appendChild(dialog);
    const view = makeView();
    const originalNext = view.next as ReturnType<typeof vi.fn>;
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    await view.next();

    expect(originalNext).toHaveBeenCalledOnce();
    expect(h.controller.turn).not.toHaveBeenCalled();
  });

  // The selection toolbar sits inside the reader cell, under the turn's
  // overlay. A key or wheel turn with text selected keeps the chosen Page
  // Flip instead of dropping to the paginator's slide (#8921).
  test('runs the captured turn for a programmatic turn under the selection toolbar', async () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    const toolbar = document.createElement('div');
    toolbar.className = 'popup-container';
    toolbar.setAttribute('data-capture-blocking-overlay', 'true');
    cell.appendChild(toolbar);
    document.body.appendChild(cell);
    h.selection = { rangeCount: 1, isCollapsed: false };
    const view = makeView();
    const originalNext = view.next as ReturnType<typeof vi.fn>;
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    let allowedDuringTurn: boolean | undefined;
    h.controller.turn.mockImplementationOnce(async () => {
      allowedDuringTurn = h.controllerHost?.isCaptureAllowed?.();
    });

    await view.next();

    expect(originalNext).not.toHaveBeenCalled();
    expect(h.controller.turn).toHaveBeenCalledWith(true, false, 'curl');
    expect(allowedDuringTurn).toBe(true);
    // Outside a programmatic turn the toolbar still blocks capture work.
    expect(h.controllerHost?.isCaptureAllowed?.()).toBe(false);
  });

  // Native paper keeps captured pages as textures, which would show the
  // toolbar again after it closes.
  test.each([
    'Android',
    'iOS',
  ] as const)('keeps a programmatic turn under the selection toolbar on the paginator on %s', async (platform) => {
    vi.resetModules();
    const { useCapturedTurn: useFreshCapturedTurn } = await import(
      '@/app/reader/hooks/useCapturedTurn'
    );
    h.android = platform === 'Android';
    h.ios = platform === 'iOS';
    h.renderer.getPageTurnKey = () => '1';
    h.renderer.previewPage = async () => null;
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    const toolbar = document.createElement('div');
    toolbar.className = 'popup-container';
    toolbar.setAttribute('data-capture-blocking-overlay', 'true');
    cell.appendChild(toolbar);
    document.body.appendChild(cell);
    h.selection = { rangeCount: 1, isCollapsed: false };
    const view = makeView();
    const originalNext = vi.mocked(view.next);
    const { unmount } = renderHook(() => useFreshCapturedTurn('book-1', { current: view }));
    try {
      await act(async () => {
        await view.next();
      });
      expect(h.controller.turn).not.toHaveBeenCalled();
      expect(originalNext).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  test('turns without an animation while a zoom is previewed', async () => {
    const view = makeView();
    const originalNext = view.next as ReturnType<typeof vi.fn>;
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    const pinching = vi
      .spyOn(h.renderer, 'hasAttribute')
      .mockImplementation((name) => name === 'pinching');
    await view.next();
    expect(originalNext).toHaveBeenCalledOnce();
    expect(h.controller.turn).not.toHaveBeenCalled();

    pinching.mockRestore();
    await view.next();
    expect(h.controller.turn).toHaveBeenCalledOnce();
  });

  test.each(['end', 'cancel'] as const)('releases an unclaimed touch lease on %s', (phase) => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail(phase, 2, 0, 16, 150));

    // Once before acquiring the new lease, once when the unclaimed touch
    // ends. No drag controller lifecycle was started.
    expect(h.controller.releasePreparedCapture).toHaveBeenCalledTimes(2);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(h.controller.endDrag).not.toHaveBeenCalled();
  });

  test('a replacement touch releases the previous lease before retaining the next one', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));

    expect(h.controller.releasePreparedCapture).toHaveBeenCalledTimes(2);
    expect(h.controller.retainPreparedCapture).toHaveBeenCalledTimes(2);
    expect(h.controller.releasePreparedCapture.mock.invocationCallOrder[1]).toBeLessThan(
      h.controller.retainPreparedCapture.mock.invocationCallOrder[1]!,
    );
  });

  test('does not speculatively capture a touch reserved for the brightness strip', () => {
    h.renderer.getAttribute.mockReturnValue('0.1');
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 10));

    expect(h.controller.retainPreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.prepareCapture).not.toHaveBeenCalled();
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
  });

  // #7831: an RTL book turns forward from the left edge, inside the strip.
  // Each rapid tap there discarded the capture of the turn the tap before it
  // had started, so nothing turned until the taps stopped.
  test('keeps the capture of a programmatic turn when a tap lands in the brightness strip', async () => {
    let resolveTurn!: () => void;
    h.controller.turn.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveTurn = resolve;
        }),
    );
    h.renderer.getAttribute.mockReturnValue('0.1');
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    const turning = view.next() as unknown as Promise<void>;
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 10));

    expect(h.controller.invalidatePreparedCapture).not.toHaveBeenCalled();
    expect(h.controller.invalidatePendingPreparedCapture).toHaveBeenCalledOnce();
    resolveTurn();
    await act(async () => turning);
  });

  test('claims the first inward sample from the right edge', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 285));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -1, 0, 16, 285));

    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0);
  });

  // readest#10040: pages 0 and 1 are the two of a spread.
  describe('with the two-sided page curl on', () => {
    type SpreadHost = Pick<CapturedTurnHost, 'isTwoSided' | 'getSpreadTurn'>;
    const openAt = (page: number, twoSided = true) => {
      h.viewSettings.twoSidedPageCurl = twoSided;
      h.renderer.getPageTurnKey = (delta = 0) => `1:${page + delta}`;
      const cell = document.createElement('div');
      cell.id = 'gridcell-book-1';
      vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
      document.body.appendChild(cell);
      renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
      return h.controllerHost as unknown as SpreadHost;
    };
    const drag = () => {
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 285));
      dispatchTouchInterceptors('book-1', detail('move', -6, 0, 16, 285));
    };

    test('pans from where the finger took the page', () => {
      expect(openAt(0).getSpreadTurn!(true)).toEqual({ kind: 'pan', facing: null });
      drag();
      expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0.02);
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(0, 0.5, expect.any(Number));
    });

    test("lets a leaf's edge catch up with the finger, as a curl does", () => {
      expect(openAt(1).getSpreadTurn!(true)).toEqual({ kind: 'leaf', facing: '1:3' });
      drag();
      expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0);
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(0.02, 0.5, expect.any(Number));
    });

    test('turns the pages one-sided once it is off', () => {
      const host = openAt(0, false);
      expect(host.isTwoSided!()).toBe(false);
      expect(host.getSpreadTurn!(true)).toBeNull();
      drag();
      expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0);
    });
  });

  test('an edge claim at a boundary cannot reverse into a second turn', () => {
    h.renderer.atEnd = true;
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 285));
    expect(dispatchTouchInterceptors('book-1', detail('move', -1, 0, 16, 285))).toBe(true);
    expect(dispatchTouchInterceptors('book-1', detail('move', 30, 0, 32, 285))).toBe(false);

    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(h.controller.releasePreparedCapture).toHaveBeenCalledTimes(2);
    expect(dispatchTouchInterceptors('book-1', detail('end', -1, 0, 100, 285))).toBe(true);
  });

  test('hands a drag past the last page to what takes the turn, once (#9242)', () => {
    h.renderer.atEnd = true;
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));
    const take = vi.fn((_event: CustomEvent) => true);
    eventDispatcher.onSync('reader-turn', take);
    try {
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      for (const deltaX of [-3, -6, -40]) {
        dispatchTouchInterceptors('book-1', detail('move', deltaX, 0, 16, 150));
      }
      dispatchTouchInterceptors('book-1', detail('end', -40, 0, 100, 150));
      expect(take.mock.calls.map(([event]) => event.detail)).toEqual([{ view, forward: true }]);

      // Back from there closes the card, though the page before could be turned to.
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      for (const deltaX of [3, 6, 40]) {
        dispatchTouchInterceptors('book-1', detail('move', deltaX, 0, 16, 150));
      }
      expect(take.mock.lastCall![0].detail).toEqual({ view, forward: false });
      expect(h.controller.beginDrag).not.toHaveBeenCalled();
    } finally {
      eventDispatcher.offSync('reader-turn', take);
    }
  });

  test('claims a central drag after two coherent samples at 6px', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -3, 0, 16, 150))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -6, 0, 32, 150))).toBe(true);

    expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'curl', 0);
  });

  test('tells the turn where down the page the finger took it', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    const touchStart = { screenX: 150, screenY: 450 };
    for (const [phase, deltaX, deltaT] of [
      ['start', 0, 0],
      ['move', -3, 16],
      ['move', -6, 32],
      ['move', -60, 48],
    ] as const) {
      dispatchTouchInterceptors('book-1', { ...detail(phase, deltaX, 0, deltaT, 150), touchStart });
    }

    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(60 / 300, 0.5, 0.7);
  });

  test('starts a claimed Slide flat and follows only post-claim finger travel', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail('move', -3, 0, 16, 150));
    dispatchTouchInterceptors('book-1', detail('move', -6, 0, 32, 150));

    expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'slide', 6 / 300);
    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(0, 0.5, expect.any(Number));

    dispatchTouchInterceptors('book-1', detail('move', -36, 0, 48, 150));
    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(30 / 300, 0.5, expect.any(Number));
  });

  test('keeps a short Slide flick visually flat at claim but uses its full release intent', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -30, 0, 16, 150))).toBe(true);

    expect(h.controller.beginDrag).toHaveBeenCalledWith(true, false, 'slide', 30 / 300);
    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(0, 0.5, expect.any(Number));

    expect(dispatchTouchInterceptors('book-1', detail('end', -30, 0, 16, 150))).toBe(true);
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, expect.any(Number));
  });

  test('does not use the central fast path for an outward edge drag', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 45));
    expect(dispatchTouchInterceptors('book-1', detail('move', -3, 0, 16, 45))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -6, 0, 32, 45))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -15, 0, 48, 45))).toBe(true);

    expect(h.controller.beginDrag).toHaveBeenCalledTimes(1);
  });

  test('does not combine coherent samples separated by more than 80ms', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -3, 0, 16, 150))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -6, 0, 120, 150))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -9, 0, 136, 150))).toBe(true);

    expect(h.controller.beginDrag).toHaveBeenCalledTimes(1);
  });

  test('does not early-claim inside the left brightness strip', () => {
    h.renderer.getAttribute.mockReturnValue('0.1');
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 10));
    expect(dispatchTouchInterceptors('book-1', detail('move', 3, 0, 16, 10))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', 6, 0, 32, 10))).toBe(false);

    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('uses the 24px fallback inside the left brightness strip', () => {
    h.renderer.getAttribute.mockReturnValue('0.1');
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 10));
    expect(dispatchTouchInterceptors('book-1', detail('move', 15, 0, 16, 10))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', 23, 0, 32, 10))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', 24, 0, 48, 10))).toBe(true);

    expect(h.controller.beginDrag).toHaveBeenCalledTimes(1);
  });

  test('does not claim after a central gesture locks vertically', () => {
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -4, 0, 16, 150))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -4, -10, 32, 150))).toBe(false);
    expect(dispatchTouchInterceptors('book-1', detail('move', -30, -10, 48, 150))).toBe(false);

    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('a horizontal swipe starts the captured turn when scroll is not locked', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalled();
  });

  test('catches the captured drag up to the activation-threshold distance', async () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail('move', -15, 0, 16, 150));
    await act(async () => {
      await Promise.resolve();
    });

    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
      15 / window.innerWidth,
      0.5,
      expect.any(Number),
    );
  });

  test('preserves total travel when horizontal intent is recognized later', async () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail('move', -4, 6, 16, 150));
    expect(h.controller.beginDrag).not.toHaveBeenCalled();

    dispatchTouchInterceptors('book-1', detail('move', -100, 80, 32, 150));
    await act(async () => {
      await Promise.resolve();
    });

    expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
      100 / window.innerWidth,
      expect.any(Number),
      expect.any(Number),
    );
  });

  test('forwards the latest sample before queueing release while capture is pending', async () => {
    let finishCapture!: (ok: boolean) => void;
    h.controller.beginDrag.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (finishCapture = resolve)),
    );
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -15, 0, 16));
    dispatchTouchInterceptors('book-1', detail('move', -240, 10, 32));
    const released = dispatchTouchInterceptors('book-1', detail('end', -240, 10, 48));

    expect(released).toBe(true);
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 5);
    const lastSample = h.controller.moveDrag.mock.calls.at(-1)!;
    // 240px of total travel across the 300px captured reader cell.
    expect(lastSample[0]).toBeCloseTo(0.8);
    expect(lastSample[1]).toBeCloseTo(0.52);
    expect(h.controller.moveDrag.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      h.controller.endDrag.mock.invocationCallOrder[0]!,
    );

    await act(async () => {
      finishCapture(true);
      await Promise.resolve();
    });
  });

  test('commits a short fast flick before halfway', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    dispatchTouchInterceptors('book-1', detail('move', -20, 0, 16, 150));
    dispatchTouchInterceptors('book-1', detail('end', -20, 0, 50, 150));

    // 20px / 50ms = 0.4px/ms, above the 0.3 flick threshold.
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 0.4);
  });

  test('lets distance and sub-flick release speed combine to commit a Slide', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -102, 0, 310));
    dispatchTouchInterceptors('book-1', detail('move', -102, 0, 410));
    dispatchTouchInterceptors('book-1', detail('end', -120, 0, 500));

    // Neither 40% distance nor 0.2px/ms speed passes the old independent
    // threshold. Together they project to 56%, so the Slide commits.
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 0.2);
  });

  test('cancels a rested Slide below halfway', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -108, 0, 500));
    dispatchTouchInterceptors('book-1', detail('end', -108, 0, 600));

    expect(h.controller.endDrag).toHaveBeenCalledWith(false, 0);
  });

  test('lets a sub-flick reverse release pull projected Slide progress back', () => {
    h.viewSettings.pageTurnStyle = 'slide';
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 500));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -174, 0, 410));
    dispatchTouchInterceptors('book-1', detail('move', -174, 0, 510));
    dispatchTouchInterceptors('book-1', detail('end', -165, 0, 600));

    // Distance alone is 55%, but projecting the -0.1px/ms release returns it
    // to 47%, so the Slide cancels.
    expect(h.controller.endDrag).toHaveBeenCalledWith(false, -0.1);
  });

  test.each([
    'push',
    'curl',
  ] as const)('turns a %s drag across a fixed-layout page narrower than half the cell', (style) => {
    // One PDF page in a landscape phone: the page is a third of the cell.
    h.isFixedLayout = true;
    h.viewSettings.pageTurnStyle = style;
    h.viewSettings.zoomLevel = 100;
    h.viewSettings.zoomMode = 'fit-page';
    h.pageRect = new DOMRect(298, 0, 318, 412);
    const cell = document.createElement('div');
    cell.id = 'gridcell-book-1';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 915, 412));
    document.body.appendChild(cell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 596));
    dispatchTouchInterceptors('book-1', detail('move', -278, 0, 1200, 596));
    dispatchTouchInterceptors('book-1', detail('end', -278, 0, 1330, 596));

    // 278px is 87% of the page but 30% of the cell; the finger rested
    // before lifting, so distance alone decides.
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 0);
  });

  test("uses recent release velocity without changing Curl's full-gesture commit rule", () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -40, 0, 200));
    dispatchTouchInterceptors('book-1', detail('move', -40, 0, 300));
    dispatchTouchInterceptors('book-1', detail('end', -120, 0, 340));

    // Commit still uses 120px / 340ms; settle momentum uses the latest
    // 80px of movement inside the interpolated 90ms release window.
    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 80 / 90);
  });

  test('drops release momentum after the finger pauses for more than 80ms', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -120, 0, 40));
    dispatchTouchInterceptors('book-1', detail('end', -120, 0, 130));

    expect(h.controller.endDrag).toHaveBeenCalledWith(true, 0);
  });

  test('passes a reverse release velocity to a cancelling settle', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -120, 0, 40));
    dispatchTouchInterceptors('book-1', detail('move', -120, 0, 100));
    dispatchTouchInterceptors('book-1', detail('end', -40, 0, 140));

    expect(h.controller.endDrag).toHaveBeenCalledWith(false, -80 / 90);
  });

  test('cancels an unfinished drag before accepting a replacement touch sequence', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -60, 0));
    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -60, 0));

    expect(h.controller.beginDrag).toHaveBeenCalledTimes(2);
    expect(h.controller.endDrag).toHaveBeenCalledWith(false);
    expect(h.controller.endDrag.mock.invocationCallOrder[0]!).toBeLessThan(
      h.controller.beginDrag.mock.invocationCallOrder[1]!,
    );
  });

  test('an accepted programmatic turn permanently rejects a pending touch sequence', () => {
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    void view.next();
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150));

    expect(h.controller.turn).toHaveBeenCalledWith(true, false, 'curl');
    expect(consumed).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(dispatchTouchInterceptors('book-1', detail('end', -60, 0, 100, 150))).toBe(true);
  });

  test('a touch that starts during a programmatic turn stays rejected until its release', async () => {
    let resolveTurn!: () => void;
    h.controller.turn.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveTurn = resolve;
        }),
    );
    const view = makeView();
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    const turning = view.next() as unknown as Promise<void>;
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150))).toBe(false);

    resolveTurn();
    await act(async () => turning);
    expect(dispatchTouchInterceptors('book-1', detail('move', -90, 0, 32, 150))).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();

    dispatchTouchInterceptors('book-1', detail('end', -90, 0, 48, 150));
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150))).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledOnce();
  });

  test('touch cancellation always reverses an active captured drag', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    dispatchTouchInterceptors('book-1', detail('move', -60, 3));
    const consumed = dispatchTouchInterceptors('book-1', detail('cancel', -60, 3));

    expect(consumed).toBe(true);
    expect(h.controller.endDrag).toHaveBeenCalledWith(false);
  });

  test('scroll lock (instant highlight engaged) leaves the swipe to the highlight', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    // Instant highlight has engaged after the still-hold: it locks scrolling.
    h.renderer.scrollLocked = true;
    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
  });

  // Non-instant selection: a long-press selection (or a drag of its handles)
  // moves the finger horizontally without engaging scrollLocked. The push
  // paginator's native swipe bows out when the primary document holds a
  // non-collapsed selection (#onTouchMove); the captured slide/curl
  // interceptor must honor the same gate or it turns the page mid-selection
  // (iOS 18.7, where slide/curl always take the captured path).
  test('an active text selection leaves the swipe to the selection', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    h.selection = { rangeCount: 1, isCollapsed: false };
    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
    expect(h.controller.invalidatePreparedCapture).toHaveBeenCalledOnce();
  });

  test.each([
    false,
    true,
  ])('leaves a selection-blocked tap release unconsumed (deselected=%s)', (deselected) => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    h.selection = { rangeCount: 1, isCollapsed: false };
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    if (deselected) h.selection = null;
    expect(dispatchTouchInterceptors('book-1', detail('end', 0, 0, 100, 150))).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('a collapsed selection does not block the captured turn', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    h.selection = { rangeCount: 1, isCollapsed: true };
    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalled();
  });

  // A drag of the system selection handles adjusts the selection; app code can
  // deselect mid-drag (the instant quick action dismisses on selectionchange),
  // and on iOS WebKit the native handle drag re-confirms the selection right
  // after. The collapsed-selection window between the two must not let the
  // handle drag morph into a page turn: a gesture that began with an active
  // selection is a selection gesture for its whole lifetime.
  test('a gesture that starts with a selection never turns, even if deselected mid-drag', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    h.selection = { rangeCount: 1, isCollapsed: false };
    dispatchTouchInterceptors('book-1', detail('start'));
    // Mid-gesture deselect (e.g. the quick action's dismiss).
    h.selection = null;
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('the selection latch clears on the next gesture', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    h.selection = { rangeCount: 1, isCollapsed: false };
    dispatchTouchInterceptors('book-1', detail('start'));
    h.selection = null;
    dispatchTouchInterceptors('book-1', detail('end', -60, 3));

    // A fresh gesture with no selection swipes normally.
    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalled();
  });

  // Instant highlighting locks scrolling for the drag and unlocks at release —
  // but the unlock runs before the gesture's queued trailing touchmoves are
  // delivered, and their deltas span the whole highlight stroke. A gesture
  // that was ever blocked by the lock must stay claimed to its end, or those
  // trailing moves read as a full swipe and start a stray captured drag whose
  // endDrag races the capture (the stranded-overlay bug).
  test('a gesture ever blocked by scroll lock never turns, even after unlock', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    h.renderer.scrollLocked = true;
    dispatchTouchInterceptors('book-1', detail('move', -30, 3));
    // Instant highlight released: unlocked before the queued moves arrive.
    h.renderer.scrollLocked = false;
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -70, 3));

    expect(consumed).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('the scroll-lock claim clears on the next gesture', () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    dispatchTouchInterceptors('book-1', detail('start'));
    h.renderer.scrollLocked = true;
    dispatchTouchInterceptors('book-1', detail('move', -30, 3));
    h.renderer.scrollLocked = false;
    dispatchTouchInterceptors('book-1', detail('end', -70, 3));

    dispatchTouchInterceptors('book-1', detail('start'));
    const consumed = dispatchTouchInterceptors('book-1', detail('move', -60, 3));

    expect(consumed).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalled();
  });

  test.each([
    'curl',
    'slide',
  ] as const)('hides live toolbar without transitions once the %s snapshot covers it', async (style) => {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    h.setHoveredBookKey.mockImplementationOnce(() => {
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);
    });
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    await act(async () => {
      await h.controllerHost?.onBeforeCapture?.(style);
      await h.controllerHost?.onCovered?.(style);
    });

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);
    await act(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);
  });

  test.each([
    'curl',
    'slide',
  ] as const)('restores a previously visible toolbar when a %s turn is cancelled', async (style) => {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    await act(async () => {
      await h.controllerHost?.onBeforeCapture?.(style);
      await h.controllerHost?.onCovered?.(style);
      await h.controllerHost?.onCancelled?.(style);
    });

    expect(h.setHoveredBookKey.mock.calls).toEqual([[null], ['book-1']]);
  });

  test('does not show the toolbar after cancellation when it started hidden', async () => {
    h.hoveredBookKey = null;
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    await act(async () => {
      await h.controllerHost?.onBeforeCapture?.('curl');
      await h.controllerHost?.onCovered?.('curl');
      await h.controllerHost?.onCancelled?.('curl');
    });

    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('restores the toolbar state captured before the snapshot starts', async () => {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    await act(async () => {
      await h.controllerHost?.onBeforeCapture?.('curl');
      // A later event must not overwrite the gesture's original UI state.
      h.hoveredBookKey = null;
      await h.controllerHost?.onCovered?.('curl');
      await h.controllerHost?.onCancelled?.('curl');
    });

    expect(h.setHoveredBookKey.mock.calls).toEqual([[null], ['book-1']]);
  });

  test('paints the snapshot before hiding chrome and keeps transitions disabled for a painted frame', async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    try {
      await h.controllerHost?.onBeforeCapture?.('curl');
      const covered = Promise.resolve(h.controllerHost?.onCovered?.('curl'));

      // The live toolbar must remain untouched until the flat snapshot has
      // survived a rendering opportunity.
      expect(h.setHoveredBookKey).not.toHaveBeenCalled();
      frames.shift()?.(16);
      await Promise.resolve();
      expect(h.setHoveredBookKey).not.toHaveBeenCalled();
      frames.shift()?.(32);
      await Promise.resolve();

      expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);

      // Keep transition:none through another painted frame before restoring
      // the normal CSS transition declaration.
      frames.shift()?.(48);
      await Promise.resolve();
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);
      frames.shift()?.(64);
      await covered;
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);
    } finally {
      raf.mockRestore();
    }
  });

  test('a pre-painted surface hides live chrome without another cover wait', async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    try {
      await h.controllerHost?.onBeforeCapture?.('slide');
      await h.controllerHost?.onCovered?.('slide', true);

      expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);
      // Only the non-blocking transition-class cleanup is queued; there was
      // no leading pair of cover RAFs.
      expect(frames).toHaveLength(1);

      frames.shift()?.(16);
      await Promise.resolve();
      frames.shift()?.(32);
      await Promise.resolve();
      expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);
    } finally {
      raf.mockRestore();
    }
  });

  test('synchronizes toolbar state with a native layered slide lifecycle', async () => {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    const dispatch = (phase: string) =>
      h.renderer.dispatchEvent(
        new CustomEvent('layered-turn-state', {
          detail: { phase, style: 'slide', forward: true },
        }),
      );

    act(() => {
      dispatch('before-capture');
      dispatch('covered');
    });
    expect(h.setHoveredBookKey).toHaveBeenLastCalledWith(null);
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);

    act(() => dispatch('ready'));
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);

    act(() => dispatch('cancelled'));
    expect(h.setHoveredBookKey).toHaveBeenLastCalledWith('book-1');
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);

    act(() => dispatch('finished'));
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);
  });

  test.each([
    'curl',
    'slide',
  ] as const)('synchronizes toolbar state with a web layered %s lifecycle', (style) => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.appendChild(gridCell);
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));

    const dispatch = (phase: string) =>
      h.renderer.dispatchEvent(
        new CustomEvent('layered-turn-state', {
          detail: { phase, style, forward: true },
        }),
      );

    act(() => {
      dispatch('before-capture');
      dispatch('covered');
    });
    expect(h.controllerHost).toBeNull();
    expect(h.setHoveredBookKey).toHaveBeenLastCalledWith(null);
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);

    act(() => dispatch('ready'));
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);

    act(() => dispatch('cancelled'));
    expect(h.setHoveredBookKey).toHaveBeenLastCalledWith('book-1');
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(true);

    act(() => dispatch('finished'));
    expect(gridCell.classList.contains('captured-turn-sync-chrome')).toBe(false);
  });

  // A warm surface is a photo of one page. Scrolled mode makes the pipeline
  // ineligible (getCapturedTurnStyle returns null), so nothing prepares a new
  // one -- but nothing dropped the old one either, and it outlived the whole
  // scrolled session. The first turn after returning to paginated then
  // animated a snapshot of wherever the reader had been before scrolling, over
  // the page they are on now: two different pages of the same book composited
  // with an offset, which reads as torn text spliced mid-word.
  //
  // Device-traced on a Xiaomi 13: that turn reused a cached surface 24,958 ms
  // old, from before the mode switch; every later turn reused a ~1,075 ms one.
  test('drops the warm surface when scrolled mode makes the pipeline ineligible', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      h.controller.invalidatePreparedCapture.mockClear();

      h.viewSettings.scrolled = true;
      // Schedule an idle run WITHOUT invalidating first (the Settings close
      // path only schedules), so the assertion below can only be satisfied by
      // the run itself dropping the now-ineligible surface.
      act(() => setSettingsDialogOpen(true));
      act(() => setSettingsDialogOpen(false));
      h.controller.invalidatePreparedCapture.mockClear();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(h.controller.prepareCapture).toHaveBeenCalledOnce();
      expect(h.controller.invalidatePreparedCapture).toHaveBeenCalled();
    } finally {
      h.viewSettings.scrolled = false;
      unmount();
      vi.useRealTimers();
    }
  });
});

describe('useCapturedTurn view.next replacement', () => {
  // The corner auto-turn awaits view.next() to keep its isAutoTurning guard up
  // (and the #873 selection scroll-pin suspended) until the turn settles. The
  // replaced view.next must return the turn's promise — discarding it resolves
  // awaiters while the page is still animating, and the pin snaps the turn back.
  test('the replaced view.next resolves only when the underlying turn settles', async () => {
    const savedStyle = h.viewSettings.pageTurnStyle;
    // push is never captured, so the wrapper takes the originals fallback path.
    h.viewSettings.pageTurnStyle = 'push';
    let resolveTurn!: () => void;
    const originalNext = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolveTurn = r;
        }),
    );
    const view = makeView();
    view.next = originalNext;
    renderHook(() => useCapturedTurn('book-1', { current: view }));

    const settled = vi.fn();
    Promise.resolve(view.next() as unknown as Promise<void>).then(settled);
    await new Promise((r) => setTimeout(r, 0));
    expect(originalNext).toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();

    resolveTurn();
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toHaveBeenCalled();
    h.viewSettings.pageTurnStyle = savedStyle;
  });
});

// A zoomed page pans under a drag. Pulled past its left or right edge it turns
// instead, with the push the way Photos slides to the next photo.
describe('useCapturedTurn on a zoomed fixed-layout page', () => {
  beforeEach(() => {
    h.isFixedLayout = true;
    h.viewSettings.zoomLevel = 200;
  });

  const drag = (deltaX: number) => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    return dispatchTouchInterceptors('book-1', detail('move', deltaX, 0, 16, 150));
  };

  test('a drag past the right edge pushes in the next page', () => {
    h.renderer.panX = 1;
    expect(drag(-60)).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledExactlyOnceWith(
      true,
      false,
      'push',
      expect.any(Number),
    );
  });

  test('a drag past the left edge pushes in the previous page', () => {
    h.renderer.panX = 0;
    expect(drag(60)).toBe(true);
    expect(h.controller.beginDrag).toHaveBeenCalledExactlyOnceWith(
      false,
      false,
      'push',
      expect.any(Number),
    );
  });

  test('pushes whatever page turn style is chosen', () => {
    h.viewSettings.pageTurnStyle = 'curl';
    h.renderer.panX = 1;
    drag(-60);
    expect(h.controller.beginDrag).toHaveBeenCalledExactlyOnceWith(
      true,
      false,
      'push',
      expect.any(Number),
    );
  });

  test('a drag away from the edge pans', () => {
    h.renderer.panX = 1;
    expect(drag(60)).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('a drag starting mid-page pans', () => {
    h.renderer.panX = 0.5;
    expect(drag(-60)).toBe(false);
    expect(h.controller.beginDrag).not.toHaveBeenCalled();
  });

  test('opens the page turned to at 100% zoom', async () => {
    h.renderer.panX = 1;
    drag(-60);
    await act(async () => h.controllerHost!.navigate(true));
    expect(h.renderer.setAttribute).toHaveBeenCalledWith('scale-factor', 100);
    expect(h.setViewSettings).toHaveBeenLastCalledWith(
      'book-1',
      expect.objectContaining({ zoomLevel: 100 }),
    );
  });

  // The mocked next/prev leave the scroll alone, so zero it as the page
  // turned to would, and see the cancel put the zoomed page's position back.
  const turnToNextPage = async () => {
    await act(async () => h.controllerHost!.navigate(true));
    h.renderer.scrollLeft = 0;
    h.renderer.scrollTop = 0;
  };

  test('a cancelled turn keeps the zoom and position it started with', async () => {
    h.renderer.panX = 1;
    h.renderer.scrollLeft = 120;
    h.renderer.scrollTop = 40;
    drag(-60);
    await turnToNextPage();
    await act(async () => h.controllerHost!.navigate(false));
    expect(h.renderer.setAttribute).toHaveBeenLastCalledWith('scale-factor', 200);
    expect(h.viewSettings.zoomLevel).toBe(200);
    expect(h.renderer.scrollLeft).toBe(120);
    expect(h.renderer.scrollTop).toBe(40);
  });

  // pdf.js redraws the restored zoom asynchronously, and foliate re-emits
  // create-overlayer when it has. Until then the page shows at the old scale.
  test('a cancelled turn on a PDF settles only once the zoomed page has redrawn', async () => {
    h.format = 'PDF';
    h.renderer.panX = 1;
    drag(-60);
    await turnToNextPage();
    const settled = vi.fn();
    const cancel = h.controllerHost!.navigate(false).then(settled);
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(h.viewSettings.zoomLevel).toBe(200);
    expect(settled).not.toHaveBeenCalled();
    h.renderer.dispatchEvent(new Event('create-overlayer'));
    await act(async () => cancel);
    expect(settled).toHaveBeenCalled();
  });

  test('a cancelled turn on a PDF stops waiting for a redraw that never reports', async () => {
    h.format = 'PDF';
    h.renderer.panX = 1;
    drag(-60);
    await turnToNextPage();
    vi.useFakeTimers();
    try {
      const settled = vi.fn();
      const cancel = h.controllerHost!.navigate(false).then(settled);
      await act(async () => vi.advanceTimersByTimeAsync(999));
      expect(settled).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      await act(async () => cancel);
      expect(settled).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a cancelled turn still restores its page when the next drag starts first', async () => {
    h.renderer.panX = 1;
    h.renderer.scrollLeft = 120;
    h.renderer.scrollTop = 40;
    drag(-60);
    await turnToNextPage();
    // The release is still settling when the next touch lands and claims.
    h.controller.endDrag.mockReturnValueOnce(new Promise<void>(() => {}));
    dispatchTouchInterceptors('book-1', detail('end', -60, 0, 32, 150));
    dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
    expect(dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150))).toBe(true);
    await act(async () => h.controllerHost!.navigate(false));
    expect(h.viewSettings.zoomLevel).toBe(200);
    expect(h.renderer.scrollLeft).toBe(120);
    expect(h.renderer.scrollTop).toBe(40);
  });

  test('a page turn that is not an edge drag keeps the zoom', async () => {
    renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
    await act(async () => h.controllerHost!.navigate(true));
    expect(h.renderer.setAttribute).not.toHaveBeenCalledWith('scale-factor', 100);
  });

  test('stays instant with page animations off', () => {
    h.viewSettings.animated = false;
    h.renderer.panX = 1;
    try {
      expect(drag(-60)).toBe(false);
      expect(h.controller.beginDrag).not.toHaveBeenCalled();
    } finally {
      h.viewSettings.animated = true;
    }
  });

  describe('native continuation of a lost iOS edge drag', () => {
    const nativeTouch = (
      type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
      x: number,
      y: number,
      timestamp: number,
    ) =>
      eventDispatcher.dispatch('native-touch', {
        type,
        x,
        y,
        timestamp,
        pointerId: 0,
        pointerCount: 1,
        pressure: 1,
      });

    beforeEach(() => {
      h.ios = true;
      h.renderer.panX = 1;
      vi.useFakeTimers();
      vi.stubGlobal('devicePixelRatio', 3);
    });

    afterEach(() => vi.unstubAllGlobals());

    const start = async () => {
      renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
      await nativeTouch('touchstart', 1200, 900, 1000);
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150));
      h.controller.moveDrag.mockClear();
    };

    test('keeps following the native finger when the page stops sending moves', async () => {
      await start();
      await act(async () => vi.advanceTimersByTimeAsync(60));
      await nativeTouch('touchmove', 750, 1020, 1100);
      // Native coordinates are physical pixels in the webview; only their
      // displacement belongs to the DOM gesture, whose screen origin differs.
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
        90 / window.innerWidth,
        0.5 + 40 / window.innerHeight,
        expect.any(Number),
      );
    });

    test('uses the native release position to finish a lost swipe', async () => {
      await start();
      await nativeTouch('touchend', -900, 900, 1400);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
        640 / window.innerWidth,
        0.5,
        expect.any(Number),
      );
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number));
    });

    test('lets the finger return to the original page before releasing', async () => {
      await start();
      await act(async () => vi.advanceTimersByTimeAsync(60));
      await nativeTouch('touchmove', -900, 900, 1400);
      await nativeTouch('touchend', 1170, 900, 1600);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(0, 0.5, expect.any(Number));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(false, expect.any(Number));
    });

    test('keeps recent DOM samples and their release authoritative', async () => {
      await start();
      await nativeTouch('touchmove', 750, 900, 1100);
      expect(h.controller.moveDrag).not.toHaveBeenCalled();
      await nativeTouch('touchend', -900, 900, 1400);
      dispatchTouchInterceptors('book-1', detail('end', -20, 0, 400, 150));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(false, expect.any(Number));
    });

    test('cancels a lost drag when a second finger interrupts it', async () => {
      await start();
      await nativeTouch('touchcancel', -900, 900, 1400);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(false);
    });

    test('consumes a DOM release that arrives after native settlement', async () => {
      await start();
      await nativeTouch('touchend', -900, 900, 1400);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      // Otherwise the lower-priority fixed-layout swipe fallback can turn
      // another page using this same late release.
      expect(dispatchTouchInterceptors('book-1', detail('end', -700, 0, 400, 150))).toBe(true);
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number));
    });

    test('accepts the native start when the DOM claim arrives first', async () => {
      renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150));
      await nativeTouch('touchstart', 1200, 900, 1000);
      await act(async () => vi.advanceTimersByTimeAsync(60));
      await nativeTouch('touchmove', 750, 900, 1100);
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
        90 / window.innerWidth,
        0.5,
        expect.any(Number),
      );
    });

    test('continues a rightward next-page swipe in RTL', async () => {
      h.viewSettings.rtl = true;
      h.renderer.panX = 0;
      renderHook(() => useCapturedTurn('book-1', { current: makeView() }));
      await nativeTouch('touchstart', 0, 900, 1000);
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      dispatchTouchInterceptors('book-1', detail('move', 60, 0, 16, 150));
      await act(async () => vi.advanceTimersByTimeAsync(60));
      await nativeTouch('touchmove', 450, 900, 1100);
      expect(h.controller.moveDrag).toHaveBeenLastCalledWith(
        90 / window.innerWidth,
        0.5,
        expect.any(Number),
      );
      await nativeTouch('touchend', 2100, 900, 1400);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number));
    });

    test('does not apply a queued native release to the following drag', async () => {
      await start();
      await nativeTouch('touchend', -900, 900, 1400);
      await nativeTouch('touchstart', 1200, 900, 1500);
      dispatchTouchInterceptors('book-1', detail('start', 0, 0, 0, 150));
      dispatchTouchInterceptors('book-1', detail('move', -60, 0, 16, 150));
      await act(async () => vi.advanceTimersByTimeAsync(250));
      // The replacement DOM start cancels the old drag once. Its queued
      // native lift must neither commit it nor release the replacement.
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(false);
    });

    test('does not drive a pan that has not claimed a page turn', async () => {
      h.renderer.panX = 0.5;
      await start();
      await act(async () => vi.advanceTimersByTimeAsync(60));
      await nativeTouch('touchmove', -900, 900, 1400);
      await nativeTouch('touchend', -900, 900, 1450);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(h.controller.beginDrag).not.toHaveBeenCalled();
      expect(h.controller.moveDrag).not.toHaveBeenCalled();
      expect(h.controller.endDrag).not.toHaveBeenCalled();
    });
  });

  // WebKit can stop delivering a touch's DOM events partway through a drag, so
  // its release never arrives. The native touch stream still sees the lift.
  const lift = () => eventDispatcher.dispatch('native-touch', { type: 'touchend' });

  test('a drag whose release never reaches the page settles back once the finger lifts', async () => {
    h.renderer.panX = 1;
    vi.useFakeTimers();
    try {
      drag(-60);
      await act(async () => {
        await lift();
        await vi.advanceTimersByTimeAsync(249);
      });
      expect(h.controller.endDrag).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a release that reaches the page after the lift still decides the turn', async () => {
    h.renderer.panX = 1;
    vi.useFakeTimers();
    try {
      drag(-60);
      await act(async () => lift());
      dispatchTouchInterceptors('book-1', detail('end', -900, 0, 400, 150));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(h.controller.endDrag).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number));
    } finally {
      vi.useRealTimers();
    }
  });
});
