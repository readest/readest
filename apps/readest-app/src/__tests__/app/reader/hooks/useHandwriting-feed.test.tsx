// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';

import { useHandwriting } from '@/app/reader/hooks/useHandwriting';
import { HandwritingService } from '@/services/handwriting/handwritingService';
import { slotForArticleId } from '@/services/rss/feedManifest';

const section = (guid: string) => {
  const slot = slotForArticleId(guid);
  return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
};
const monday = section('monday');
const tuesday = section('tuesday');
const wednesday = section('wednesday');

const h = vi.hoisted(() => ({
  place: vi.fn(),
  bookDoc: { sections: [] as object[], resolveCFI: (_cfi: string) => ({ index: 0 }) },
  booknotes: [] as object[],
  reader: {
    viewStates: { 'feed-1': { drawingEnabled: false } },
    setDrawingEnabled: () => {},
    getView: (): unknown => null,
    getViewSettings: () => ({ scrolled: false }),
  },
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (select?: (state: typeof h.reader) => unknown) => (select ? select(h.reader) : h.reader),
    { getState: () => h.reader },
  ),
}));
vi.mock('@/store/settingsStore', () => {
  const state = { settings: { globalReadSettings: { handwritingTool: 'pen' } } };
  return { useSettingsStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ isFixedLayout: false, bookDoc: h.bookDoc }),
    getConfig: () => ({ booknotes: h.booknotes }),
    setConfig: vi.fn(),
    saveConfig: vi.fn(),
  })),
}));
vi.mock('@/store/readerProgressStore', () => {
  const progress = { location: 'here', section: { current: 2 } };
  return {
    useBookProgressValue: (key: string | null, select: (p: typeof progress) => unknown) =>
      key ? select(progress) : undefined,
  };
});
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/app/reader/utils/inkAnchoring', () => ({
  createInkAnchoring: (_view: unknown, index: number) => ({
    place: (stroke: { id: string }) => h.place(index, stroke.id),
    noteFrameOf: () => null,
    screenOf: () => null,
  }),
}));
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  },
);

afterEach(cleanup);

// Drawn on another device, in an article this feed takes in while it is open.
it('shows ink once its article is in the open feed (#9348)', async () => {
  // Another editor has no undo history and no stroke under the pen.
  const setEditor = vi.spyOn(HandwritingService.prototype, 'setEditor');
  const contentAt = (index: number) => ({
    index,
    doc: {
      documentElement: { lang: 'en', dir: 'ltr' },
      defaultView: { frameElement: document.createElement('div') },
    },
  });
  const contents = [contentAt(1), contentAt(2)];
  const renderer = Object.assign(document.createElement('div'), { getContents: () => contents });
  const view = Object.assign(document.createElement('div'), { renderer });
  h.reader.getView = () => view;
  h.bookDoc.sections = [monday];
  const points = [
    [0.1, 0.1],
    [0.2, 0.2],
  ];
  const stroke = { id: 's1', points, color: '#000', width: 0.004, anchor: tuesday.cfi };
  h.booknotes = [{ id: 'ink-1', type: 'ink', cfi: tuesday.cfi, ink: [stroke], updatedAt: 1 }];
  h.bookDoc.resolveCFI = () => ({ index: -1 });

  const { result, rerender } = renderHook(() => useHandwriting('feed-1'));
  const cell = document.createElement('div');
  cell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800 }) as DOMRect;
  act(() => result.current.containerRef(cell));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(h.place).not.toHaveBeenCalled();

  h.bookDoc.sections = [monday, wednesday];
  rerender();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(setEditor).not.toHaveBeenCalled();
  expect(h.place).not.toHaveBeenCalled();

  h.bookDoc.sections = [monday, wednesday, tuesday];
  h.bookDoc.resolveCFI = () => ({ index: 2 });
  rerender();
  expect(setEditor).toHaveBeenCalledOnce();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  // Only in Tuesday's document, not in Wednesday's, which is rendered too.
  expect(new Set(h.place.mock.calls.map(([index, id]) => `${id} in ${index}`))).toEqual(
    new Set(['s1 in 2']),
  );
});
