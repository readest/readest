// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({
  viewSettings: { scrolled: false } as Record<string, unknown>,
  bookData: {} as Record<string, unknown>,
  hoveredBookKey: null as string | null,
  setHoveredBookKey: vi.fn(),
}));

vi.mock('@/utils/bridge', () => ({
  interceptKeys: vi.fn(),
  getScreenBrightness: vi.fn(),
  setScreenBrightness: vi.fn(),
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobileApp: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    () => ({
      getViewSettings: () => h.viewSettings,
      getViewState: () => ({ inited: true }),
      hoveredBookKey: h.hoveredBookKey,
      setHoveredBookKey: h.setHoveredBookKey,
    }),
    { getState: () => ({ hoveredBookKey: h.hoveredBookKey }) },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => h.bookData })),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector?: (s: { settings: Record<string, unknown> }) => unknown) => {
      const state = { settings: {} };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ settings: {} }) },
  ),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(() => ({}), { getState: () => ({ sideBarBookKey: 'book-1' }) }),
}));

import { usePagination } from '@/app/reader/hooks/usePagination';
import type { FoliateView } from '@/types/view';
import { eventDispatcher } from '@/utils/event';

const BOOK_KEY = 'book-1';

// A click beside or below the page (a reflowable book's side margins, the space
// around a PDF page, the empty lower viewport of a short section in Single
// Section Scroll) lands on the reader's container, not in a page iframe. It must
// give the same single-click consumers the first chance a click on the page gets,
// so it dismisses the selection toolbar instead of turning the page under it
// (#6958), and it resolves through the same left/centre/right zones (#8116).
const setup = ({ left = 0, width = 1000 } = {}) => {
  const view = {
    renderer: { scrolled: false, getAttribute: () => null },
    book: { dir: 'ltr' as const, rendition: {} },
    next: vi.fn(),
    prev: vi.fn(),
  };
  const container = document.createElement('div');
  container.getBoundingClientRect = () => ({ left, width }) as DOMRect;
  const { result } = renderHook(() =>
    usePagination(BOOK_KEY, { current: view as unknown as FoliateView }, { current: container }),
  );
  const click = async (clientX: number) => {
    await act(async () => {
      await result.current.handlePageFlip({
        type: 'click',
        clientX,
        clientY: 400,
      } as React.MouseEvent<HTMLDivElement, MouseEvent>);
    });
  };
  // A click on the page arrives from its iframe with the point in this window.
  const tap = async (tappedX: number, screenX: number, windowX = tappedX) => {
    await act(async () => {
      await result.current.handlePageFlip(
        new MessageEvent('message', {
          data: { bookKey: BOOK_KEY, type: 'iframe-single-click', tappedX, windowX, screenX },
        }),
      );
    });
  };
  return { view, click, tap };
};

const consume = vi.fn(() => true);

beforeEach(() => {
  h.viewSettings = { scrolled: false };
  h.hoveredBookKey = null;
  h.setHoveredBookKey.mockClear();
  consume.mockClear();
});

afterEach(() => {
  cleanup();
  eventDispatcher.offSync('iframe-single-click', consume);
});

describe('usePagination click beside the page', () => {
  test('a consumed click does not turn the page', async () => {
    eventDispatcher.onSync('iframe-single-click', consume);
    const { view, click } = setup();
    await click(window.innerWidth - 10);
    expect(consume).toHaveBeenCalledOnce();
    expect(view.next).not.toHaveBeenCalled();
  });

  test('an unconsumed click still turns the page', async () => {
    const { view, click } = setup();
    await click(window.innerWidth - 10);
    expect(view.next).toHaveBeenCalledOnce();
  });
});

describe('usePagination tap while the page before is still turning', () => {
  test('turns the way it was tapped, and tells the others where that point is now', async () => {
    eventDispatcher.onSync('iframe-single-click', consume);
    consume.mockReturnValueOnce(false);
    const { view, tap } = setup();
    // Tapped on the right; the page has since moved on by its width.
    await tap(900, 900, -100);
    expect(view.next).toHaveBeenCalledOnce();
    expect(view.prev).not.toHaveBeenCalled();
    expect(consume).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ windowX: -100 }) }),
    );
  });
});

describe('usePagination click zones outside the page iframes', () => {
  // Container 0..1000: center band 375..625.
  test('the middle band toggles the bars instead of turning the page', async () => {
    const { view, click } = setup();
    await click(400);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.prev).not.toHaveBeenCalled();
    expect(view.next).not.toHaveBeenCalled();
  });

  test('the exact center toggles instead of being swallowed', async () => {
    const { view, click } = setup();
    await click(500);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.prev).not.toHaveBeenCalled();
    expect(view.next).not.toHaveBeenCalled();
  });

  test('the outer bands still turn the page', async () => {
    const left = setup();
    await left.click(100);
    expect(left.view.prev).toHaveBeenCalledOnce();

    const right = setup();
    await right.click(900);
    expect(right.view.next).toHaveBeenCalledOnce();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('the middle band leaves the bars alone when it puts a card away (#9242)', async () => {
    const take = vi.fn((_event: CustomEvent) => true);
    eventDispatcher.onSync('reader-turn', take);
    try {
      const { view, click, tap } = setup();
      await click(500);
      await tap(500, 500);
      expect(take.mock.calls.map(([event]) => event.detail)).toEqual([
        { view, forward: false },
        { view, forward: false },
      ]);
      expect(h.setHoveredBookKey).not.toHaveBeenCalled();
    } finally {
      eventDispatcher.offSync('reader-turn', take);
    }
  });

  test('with click-to-paginate off, any click outside the page toggles', async () => {
    h.viewSettings = { scrolled: true, disableClick: true };
    const { view, click } = setup();
    await click(100);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.prev).not.toHaveBeenCalled();
  });

  test('a click with the bars showing only hides them', async () => {
    h.hoveredBookKey = BOOK_KEY;
    const { view, click } = setup();
    await click(100);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
    expect(view.prev).not.toHaveBeenCalled();
  });

  test('the zones follow the book view, not the window (parallel read)', async () => {
    // The right-hand book of two, 512..1024: center band 704..832.
    const center = setup({ left: 512, width: 512 });
    await center.click(768);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(center.view.next).not.toHaveBeenCalled();

    const left = setup({ left: 512, width: 512 });
    await left.click(560);
    expect(left.view.prev).toHaveBeenCalledOnce();
  });

  test('a click on the page resolves through the same zones as one beside it', async () => {
    // The screen point is 300px off the window point (a browser side panel, a
    // window frame): the point in the window picks the zone.
    const { view, tap } = setup();
    await tap(500, 800);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.next).not.toHaveBeenCalled();
  });
});
