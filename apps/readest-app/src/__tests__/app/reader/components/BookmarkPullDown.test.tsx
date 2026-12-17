// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import BookmarkPullDown from '@/app/reader/components/BookmarkPullDown';
import {
  registerBookmarkPullDoc,
  setBookmarkPullHandlers,
  BOOKMARK_PULL_TRIGGER_PX,
} from '@/app/reader/utils/bookmarkPullGesture';
import { setLayeredTurnTouchClaimed } from '@/app/reader/utils/iframeEventHandlers';
import { eventDispatcher } from '@/utils/event';
import { setPagePreview, type PagePreview } from '@/store/readerProgressStore';
import type { BookNote } from '@/types/book';

const BOOK_KEY = 'book-1';

let currentViewSettings: Record<string, unknown>;
let currentRibbonVisible: boolean;
let currentHoveredBookKey: string | null = null;
let hoverCalls: (string | null)[] = [];
let currentLayout: string;
let currentOverflowY: boolean;
let currentScrollLocked: boolean;
let selectionCollapsed: boolean;
let currentBooknotes: BookNote[];

vi.mock('@/store/readerStore', () => {
  const buildState = () => ({
    viewStates: { [BOOK_KEY]: { ribbonVisible: currentRibbonVisible } },
    hoveredBookKey: currentHoveredBookKey,
    getViewSettings: () => currentViewSettings,
    getView: () => ({
      book: { rendition: { layout: currentLayout } },
      isOverflowY: () => currentOverflowY,
      renderer: { scrollLocked: currentScrollLocked },
    }),
    setHoveredBookKey: (key: string | null) => {
      hoverCalls.push(key);
      currentHoveredBookKey = key;
    },
  });
  const useReaderStore = <R,>(selector?: (s: ReturnType<typeof buildState>) => R) => {
    const state = buildState();
    return selector ? selector(state) : state;
  };
  useReaderStore.getState = buildState;
  return { useReaderStore };
});

vi.mock('@/store/bookDataStore', () => ({
  useBookConfig: () => ({ booknotes: currentBooknotes }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 48, right: 0, bottom: 0, left: 0 } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/app/reader/utils/iframeEventHandlers', () => ({
  setLayeredTurnTouchClaimed: vi.fn(),
}));

// Deterministic rAF: callbacks queue up and run only when the test flushes
// them with an explicit timestamp, so the release spring can be stepped.
let rafQueue: FrameRequestCallback[] = [];
const flushRaf = (now: number) => {
  const cbs = rafQueue;
  rafQueue = [];
  cbs.forEach((cb) => cb(now));
};

const touchEvent = (type: string, y: number, x = 200): Event => {
  const event = new Event(type, { cancelable: true, bubbles: true });
  const point = { screenX: x, screenY: y, clientX: x, clientY: y };
  Object.assign(event, {
    touches: type === 'touchend' || type === 'touchcancel' ? [] : [point],
    changedTouches: [point],
  });
  return event;
};

// A fresh document per test: the gesture's listeners can't be removed, and
// stacked registrations would run every handler once per earlier test.
let doc: Document;

const dispatchTouch = (type: string, y: number, x = 200) => {
  act(() => {
    doc.dispatchEvent(touchEvent(type, y, x));
  });
};

describe('BookmarkPullDown', () => {
  let slide: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    rafQueue = [];
    currentViewSettings = { scrolled: false, vertical: false, isEink: false };
    currentRibbonVisible = false;
    currentHoveredBookKey = null;
    hoverCalls = [];
    currentLayout = 'reflowable';
    currentOverflowY = false;
    currentScrollLocked = false;
    selectionCollapsed = true;
    currentBooknotes = [];
    doc = document.implementation.createHTMLDocument();
    vi.spyOn(doc, 'getSelection').mockImplementation(
      () => ({ isCollapsed: selectionCollapsed }) as Selection,
    );
    slide = document.createElement('div');
    vi.mocked(setLayeredTurnTouchClaimed).mockClear();
    registerBookmarkPullDoc(BOOK_KEY, doc);
  });

  afterEach(() => {
    setPagePreview(BOOK_KEY, null);
    setBookmarkPullHandlers(BOOK_KEY, null);
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderComponent = (ribbonHidden = false) =>
    render(
      <BookmarkPullDown
        bookKey={BOOK_KEY}
        ribbonHidden={ribbonHidden}
        slideRef={{ current: slide }}
      />,
    );

  it('shows nothing at rest without a bookmark, and the resting ribbon with one', () => {
    const { container, rerender } = renderComponent();
    expect(container.querySelector('.ribbon')).toBeNull();
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();

    currentRibbonVisible = true;
    rerender(
      <BookmarkPullDown bookKey={BOOK_KEY} ribbonHidden={false} slideRef={{ current: slide }} />,
    );
    expect(container.querySelector('.ribbon')).not.toBeNull();
  });

  it('does not engage in scrolled mode', () => {
    const { container } = renderComponent();
    currentViewSettings = { scrolled: true, vertical: false, isEink: false };
    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 400);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
  });

  it('ignores pulls when disabled, preserves the ribbon, and can be re-enabled live', () => {
    currentRibbonVisible = true;
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    currentViewSettings['disablePullDownToBookmark'] = true;

    dispatchTouch('touchstart', 300);
    const move = touchEvent('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    act(() => {
      doc.dispatchEvent(move);
    });
    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);

    expect(move.defaultPrevented).toBe(false);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
    expect(container.querySelector('.ribbon')).not.toBeNull();
    expect(slide.style.transform).toBe('');
    expect(dispatchSpy).not.toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });

    currentViewSettings['disablePullDownToBookmark'] = false;
    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(dispatchSpy).toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
  });

  it('activates on a downward drag, flips at the threshold, and previews the release state', () => {
    const { container, getByText } = renderComponent();

    dispatchTouch('touchstart', 300);
    // below activation: still nothing
    dispatchTouch('touchmove', 310);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();

    // past activation: band + "pull down" hint; outline ribbon previews "still no bookmark"
    dispatchTouch('touchmove', 330);
    expect(container.querySelector('.bookmark-pull-band')).not.toBeNull();
    expect(getByText('Pull down to add bookmark')).toBeTruthy();
    const polygon = container.querySelector('.bookmark-pull-ribbon polygon') as SVGElement;
    expect(polygon.getAttribute('fill')).toBe('none');

    // past the trigger: "release" hint; filled ribbon previews "will be bookmarked"
    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 10);
    expect(getByText('Release to add bookmark')).toBeTruthy();
    expect(polygon.getAttribute('fill')).toBe('#F44336');

    // offset applied to the slide wrapper on the next frame (1:1 in the linear range)
    act(() => flushRaf(0));
    expect(slide.style.transform).toBe(`translate3d(0, ${BOOKMARK_PULL_TRIGGER_PX + 10}px, 0)`);
  });

  it('toggles the bookmark on release past the threshold and springs back', () => {
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 330);
    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);

    expect(dispatchSpy).toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
    expect(setLayeredTurnTouchClaimed).toHaveBeenCalledWith(BOOK_KEY, false);

    // spring back: first frame seeds the clock, a +400ms frame finishes it
    act(() => flushRaf(1000));
    act(() => flushRaf(1400));
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
    expect(slide.style.transform).toBe('');
    dispatchSpy.mockRestore();
  });

  it('does not toggle when released below the threshold', () => {
    renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 350);
    dispatchTouch('touchend', 350);

    expect(dispatchSpy).not.toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
    dispatchSpy.mockRestore();
  });

  it.each([
    'touchstart',
    'touchmove',
  ])('springs back without toggling when a second finger joins, seen by %s', (type) => {
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    flushRaf(0);
    expect(slide.style.transform).not.toBe('');

    const joined = touchEvent(type, 300 + BOOKMARK_PULL_TRIGGER_PX + 20) as TouchEvent;
    Object.assign(joined, { touches: [joined.touches[0], joined.touches[0]] });
    act(() => {
      doc.dispatchEvent(joined);
    });
    act(() => flushRaf(0));
    act(() => flushRaf(300));
    expect(slide.style.transform).toBe('');
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();

    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('does not toggle on a tap while the page springs back from a second finger', () => {
    renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const y = 300 + BOOKMARK_PULL_TRIGGER_PX + 20;
    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', y);
    act(() => flushRaf(0));
    const joined = touchEvent('touchstart', y) as TouchEvent;
    Object.assign(joined, { touches: [joined.touches[0], joined.touches[0]] });
    act(() => {
      doc.dispatchEvent(joined);
    });
    dispatchTouch('touchend', y);
    act(() => flushRaf(1000));
    act(() => flushRaf(1125)); // halfway back
    dispatchTouch('touchstart', 300);
    dispatchTouch('touchend', 300);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('dismisses the visible toolbars instead of engaging the pull', () => {
    currentHoveredBookKey = BOOK_KEY;
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 330);
    expect(hoverCalls).toEqual(['']); // bars dismissed by the pull
    expect(container.querySelector('.bookmark-pull-band')).toBeNull(); // gesture yields

    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(dispatchSpy).not.toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
    dispatchSpy.mockRestore();
  });

  it('yields to a long-press selection that appears mid-gesture (#5757)', () => {
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    dispatchTouch('touchstart', 300);
    // The OS long-press selects a word while the finger is still down, after
    // the touchstart guard has already armed the pull.
    selectionCollapsed = false;
    dispatchTouch('touchmove', 330);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();

    // Ownership is one-way: the rest of the drag cannot claim the pull either.
    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
    expect(dispatchSpy).not.toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
    dispatchSpy.mockRestore();
  });

  it('yields to the instant-highlight quick action drag', () => {
    const { container } = renderComponent();

    dispatchTouch('touchstart', 300);
    // The still-hold engaged instant annotating, which locks the renderer.
    currentScrollLocked = true;
    dispatchTouch('touchmove', 330);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
  });

  it('engages on a fixed-layout page that cannot pan vertically', () => {
    currentLayout = 'pre-paginated';
    currentViewSettings = {
      scrolled: false,
      vertical: false,
      isEink: false,
      zoomLevel: 100,
      zoomMode: 'fit-page',
    };
    const { container } = renderComponent();

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 330);
    expect(container.querySelector('.bookmark-pull-band')).not.toBeNull();
  });

  it('does not engage while a fixed-layout page pans vertically', () => {
    currentLayout = 'pre-paginated';
    currentOverflowY = true;
    currentViewSettings = {
      scrolled: false,
      vertical: false,
      isEink: false,
      zoomLevel: 100,
      zoomMode: 'fit-width',
    };
    const { container } = renderComponent();

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 330);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
  });

  it('leaves a pull that starts at the top screen edge to the system (#6599)', () => {
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    // A swipe from the top edge opens the Android notification shade.
    dispatchTouch('touchstart', 9);
    const move = touchEvent('touchmove', 9 + BOOKMARK_PULL_TRIGGER_PX + 20);
    act(() => {
      doc.dispatchEvent(move);
    });
    dispatchTouch('touchend', 9 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(move.defaultPrevented).toBe(false);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
    expect(dispatchSpy).not.toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });

    dispatchTouch('touchstart', 10);
    dispatchTouch('touchmove', 10 + BOOKMARK_PULL_TRIGGER_PX + 20);
    dispatchTouch('touchend', 10 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(dispatchSpy).toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
  });

  it('does not re-grab a springing pull from the top screen edge (#6599)', () => {
    renderComponent();

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 350);
    act(() => flushRaf(0)); // apply the 50px offset
    dispatchTouch('touchend', 350);
    act(() => flushRaf(1000)); // spring-back is now in flight

    dispatchTouch('touchstart', 9);
    const move = touchEvent('touchmove', 9 + BOOKMARK_PULL_TRIGGER_PX + 20);
    act(() => {
      doc.dispatchEvent(move);
    });
    expect(move.defaultPrevented).toBe(false);
  });

  it('toggles on e-ink without animating the pull (#6599)', () => {
    currentViewSettings = { scrolled: false, vertical: false, isEink: true };
    const { container } = renderComponent();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    dispatchTouch('touchstart', 300);
    const move = touchEvent('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    act(() => {
      doc.dispatchEvent(move);
    });
    act(() => flushRaf(0));
    // The gesture owns the drag, but nothing slides or draws.
    expect(move.defaultPrevented).toBe(true);
    expect(container.querySelector('.bookmark-pull-band')).toBeNull();
    expect(slide.style.transform).toBe('');

    dispatchTouch('touchend', 300 + BOOKMARK_PULL_TRIGGER_PX + 20);
    expect(dispatchSpy).toHaveBeenCalledWith('toggle-bookmark', { bookKey: BOOK_KEY });
  });

  it('shows remove wording while bookmarked', () => {
    currentRibbonVisible = true;
    const { getByText } = renderComponent();

    dispatchTouch('touchstart', 300);
    dispatchTouch('touchmove', 330);
    expect(getByText('Pull down to remove bookmark')).toBeTruthy();

    dispatchTouch('touchmove', 300 + BOOKMARK_PULL_TRIGGER_PX + 30);
    expect(getByText('Release to remove bookmark')).toBeTruthy();
  });

  // A native page turn (Curl, Page Flip) captures the next or previous page
  // with the ribbon over it (#8076).
  describe('while a page turn captures the next page', () => {
    const bookmarkedPage = 'epubcfi(/6/8!/4/2,/1:0,/3:10)';
    const plainPage = 'epubcfi(/6/10!/4/2,/1:0,/3:10)';
    const bookmark = (cfi: string, deletedAt: number | null = null) =>
      ({ id: cfi, type: 'bookmark', cfi, note: '', text: '', deletedAt }) as BookNote;
    const previewPage = (location: string) =>
      act(() => setPagePreview(BOOK_KEY, { progress: { location } } as PagePreview));
    const endPreview = () => act(() => setPagePreview(BOOK_KEY, null));

    it("shows the ribbon on a bookmarked page from a page that isn't", () => {
      currentBooknotes = [bookmark('epubcfi(/6/8!/4/2/1:5)')];
      const { container } = renderComponent();
      expect(container.querySelector('.ribbon')).toBeNull();

      previewPage(bookmarkedPage);
      expect(container.querySelector('.ribbon')).not.toBeNull();

      endPreview();
      expect(container.querySelector('.ribbon')).toBeNull();
    });

    it('hides the ribbon on a page without a bookmark, then brings it back', () => {
      currentRibbonVisible = true;
      currentBooknotes = [bookmark('epubcfi(/6/8!/4/2/1:5)')];
      const { container } = renderComponent();
      expect(container.querySelector('.ribbon')).not.toBeNull();

      previewPage(plainPage);
      expect(container.querySelector('.ribbon')).toBeNull();

      endPreview();
      expect(container.querySelector('.ribbon')).not.toBeNull();
    });

    it('ignores a removed bookmark on the captured page', () => {
      currentBooknotes = [bookmark('epubcfi(/6/8!/4/2/1:5)', 1)];
      const { container } = renderComponent();

      previewPage(bookmarkedPage);
      expect(container.querySelector('.ribbon')).toBeNull();
    });
  });
});
