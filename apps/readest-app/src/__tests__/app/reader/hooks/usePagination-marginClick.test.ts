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

const makeRect = (left: number, width: number) =>
  ({
    left,
    right: left + width,
    width,
    top: 0,
    bottom: 0,
    height: 0,
    x: left,
    y: 0,
    toJSON: () => ({}),
  }) as DOMRect;

// A click beside or below the page (a reflowable book's side margins, the space
// around a PDF page, the empty lower viewport of a short section in Single
// Section Scroll) lands on the reader's container, not in a page iframe. It must
// give the same single-click consumers the first chance a click on the page gets,
// so it dismisses the selection toolbar instead of turning the page under it
// (#6958), and it resolves through the same left/centre/right zones (#8116).
const setup = (options: { rect?: { left: number; width: number } } = {}) => {
  const view = {
    renderer: { scrolled: false, getAttribute: () => null },
    book: { dir: 'ltr' as const, rendition: {} },
    next: vi.fn(),
    prev: vi.fn(),
  };
  const container = document.createElement('div');
  if (options.rect) {
    const { left, width } = options.rect;
    container.getBoundingClientRect = () => makeRect(left, width);
  }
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
  return { view, click };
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

describe('usePagination click zones outside the page iframes', () => {
  // happy-dom reports a zero-sized container, so the zones fall back to the
  // window width (1024): centre band 384..640.
  test('the middle band toggles the bars instead of turning the page', async () => {
    const { view, click } = setup();
    await click(500);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.prev).not.toHaveBeenCalled();
    expect(view.next).not.toHaveBeenCalled();
  });

  test('the exact window centre toggles instead of being swallowed', async () => {
    const { view, click } = setup();
    await click(512);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.prev).not.toHaveBeenCalled();
    expect(view.next).not.toHaveBeenCalled();
  });

  test('the outer bands still turn the page', async () => {
    const left = setup();
    await left.click(100);
    expect(left.view.prev).toHaveBeenCalledOnce();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();

    const right = setup();
    await right.click(900);
    expect(right.view.next).toHaveBeenCalledOnce();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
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

  test('the zones follow the container, not the window', async () => {
    // Container 120..920: centre band 420..620, while the window band is
    // 384..640. At 630 the two disagree — the container wins.
    const { view, click } = setup({ rect: { left: 120, width: 800 } });
    await click(630);
    expect(view.next).toHaveBeenCalledOnce();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('a click on the side margin outside the container still turns back', async () => {
    // 40 sits in the container's left margin, outside its rect.
    const { view, click } = setup({ rect: { left: 120, width: 800 } });
    await click(40);
    expect(view.prev).toHaveBeenCalledOnce();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });
});
