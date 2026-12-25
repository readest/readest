// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import type { FoliateView } from '@/types/view';
import type { ViewSettings } from '@/types/book';

vi.mock('@/utils/bridge', () => ({
  interceptKeys: vi.fn(),
  getScreenBrightness: vi.fn(),
  setScreenBrightness: vi.fn(),
  refreshEinkScreen: vi.fn(() => Promise.resolve({ success: true })),
  getCachedEinkRefreshSupported: vi.fn(() => false),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(() => ({}), { getState: () => ({}) }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => ({}) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({}), { getState: () => ({}) }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(() => ({}), { getState: () => ({}) }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {} }),
}));

import { viewPagination } from '@/app/reader/hooks/usePagination';

const SIZE = 800;

// A scrolled view with no rendered contents, so the reflowable line snap falls
// back to the raw distance and the test sees exactly what viewPagination asks for.
const makeView = (layout: 'pre-paginated' | 'reflowable') => ({
  book: { rendition: { layout } },
  renderer: { scrolled: true, size: SIZE, getContents: () => [] },
  next: vi.fn(() => Promise.resolve()),
  prev: vi.fn(() => Promise.resolve()),
});

const viewSettings = { scrollingOverlap: 100 } as ViewSettings;

describe('viewPagination scrolling overlap', () => {
  test('fixed layout scrolls a viewport minus the overlap', () => {
    const view = makeView('pre-paginated');
    viewPagination(view as unknown as FoliateView, viewSettings, 'down');
    expect(view.next).toHaveBeenCalledWith(SIZE - 100, { discrete: false });
    viewPagination(view as unknown as FoliateView, viewSettings, 'up');
    expect(view.prev).toHaveBeenCalledWith(SIZE - 100, { discrete: false });
  });

  test('reflowable ignores the overlap (line snapping keeps the lines whole)', () => {
    const view = makeView('reflowable');
    viewPagination(view as unknown as FoliateView, viewSettings, 'down');
    expect(view.next).toHaveBeenCalledWith(SIZE, { discrete: false });
    viewPagination(view as unknown as FoliateView, viewSettings, 'up');
    expect(view.prev).toHaveBeenCalledWith(SIZE, { discrete: false });
  });

  describe('on e-ink with no overlap set', () => {
    // A page 600 px wide on screen, in a frame of its own.
    const frameElement = { getBoundingClientRect: () => ({ width: 600 }) };
    const contents = [{ index: 3, doc: { defaultView: { frameElement } } }];
    const turn = (settings: Partial<ViewSettings>, sideProp = 'height') => {
      const view = makeView('pre-paginated');
      Object.assign(view.renderer, { sideProp, primaryIndex: 3, getContents: () => contents });
      viewPagination(
        view as unknown as FoliateView,
        { scrollingOverlap: 0, isEink: true, ...settings } as ViewSettings,
        'down',
      );
      return view.next.mock.calls[0]?.at(0 as never);
    };

    test('a line of the page, by its size on screen, shows again', () => {
      expect(turn({})).toBe(SIZE - 20);
    });

    test('an overlap that is set, other screens and sideways scrolling stay as they are', () => {
      expect(turn({ scrollingOverlap: 5 })).toBe(SIZE - 5);
      expect(turn({ isEink: false })).toBe(SIZE);
      expect(turn({}, 'width')).toBe(SIZE);
    });
  });
});
