// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useHandwriting } from '@/app/reader/hooks/useHandwriting';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';
import type { BookNote } from '@/types/book';

// Two pages of a PDF side by side shared one rectangle, and its ink was stored
// for the left one: what was drawn on page 3 showed squashed on page 2 when that
// page was alone, and ink drawn on page 3 alone didn't show beside page 2.

const h = vi.hoisted(() => ({
  config: { booknotes: [] as unknown[] },
  viewSettings: { scrolled: false, rtl: false },
  readerState: {
    viewStates: { 'book-1': { drawingEnabled: true } },
    setDrawingEnabled: () => {},
    getView: (): unknown => null,
    getViewSettings: () => h.viewSettings,
  },
  settingsState: {
    settings: {
      globalReadSettings: {
        handwritingTool: 'pen',
        handwritingColor: '#1a1a1a',
        handwritingWidth: 0.01,
        handwritingMarkerColor: '#ffeb3b',
        handwritingMarkerWidth: 0.02,
      },
    },
  },
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (selector?: (state: typeof h.readerState) => unknown) =>
      selector ? selector(h.readerState) : h.readerState,
    { getState: () => h.readerState },
  ),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => h.settingsState, { getState: () => h.settingsState }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ isFixedLayout: true }),
    getConfig: () => h.config,
    setConfig: (_key: string, partial: object) => {
      h.config = { ...h.config, ...partial };
    },
    saveConfig: vi.fn(),
  })),
}));
vi.mock('@/store/readerProgressStore', () => {
  const progress = { location: 'page-2', section: { current: 1 } };
  return {
    useBookProgressValue: (key: string | null, select: (p: typeof progress) => unknown) =>
      key ? select(progress) : undefined,
  };
});
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  },
);

/** Pages 2 and 3, 400 px wide and side by side from the window's left. */
const PAGE = { width: 400, height: 600 };
const LEFT = 1;
const RIGHT = 2;

const mountView = (shown: number[]) => {
  const view = document.createElement('foliate-view') as HTMLElement & { renderer: HTMLElement };
  const renderer = document.createElement('div');
  const root = renderer.attachShadow({ mode: 'open' });
  const contents = shown.map((index, i) => {
    const frame = document.createElement('iframe');
    root.appendChild(document.createElement('div')).appendChild(frame);
    const left = i * PAGE.width;
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({
      ...{ ...PAGE, left, top: 0 },
      right: left + PAGE.width,
      bottom: PAGE.height,
    } as DOMRect);
    return { doc: { defaultView: { frameElement: frame } }, index };
  });
  Object.assign(renderer, { getContents: () => contents });
  Object.assign(view, { renderer, getCFI: (index: number) => `epubcfi(/6/${2 * index + 2}!)` });
  view.appendChild(renderer);
  document.body.appendChild(view);
  h.readerState.getView = () => view;
};

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

const openBook = async (shown: number[]) => {
  mountView(shown);
  const { result } = renderHook(() => useHandwriting('book-1'));
  const cell = document.createElement('div');
  vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue({
    ...{ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 },
  } as DOMRect);
  act(() => result.current.containerRef(cell));
  await settle();
  const canvas = document.createElement('div');
  canvas.setPointerCapture = vi.fn();
  await act(() => result.current.attach(canvas));
  const draw = async (points: [number, number][]) => {
    const pen = (type: string, [clientX, clientY]: [number, number]) => {
      const event = new Event(type);
      const buttons = type === 'pointerup' ? 0 : 1;
      Object.assign(event, { pointerId: 1, pointerType: 'pen', pressure: 0.5, buttons });
      Object.assign(event, { clientX, clientY });
      canvas.dispatchEvent(event);
    };
    act(() => {
      pen('pointerdown', points[0]!);
      for (const point of points.slice(1)) pen('pointermove', point);
      pen('pointerup', points.at(-1)!);
    });
    await settle();
  };
  return { result, draw };
};

const inkNotes = () => (h.config.booknotes as BookNote[]).filter((n) => n.type === 'ink');
/** Which page each stored stroke is on, and where it starts there. */
const stored = () =>
  inkNotes().flatMap(({ ink }) =>
    (ink as InkStroke[]).map(({ page, points }) => [page, points[0]!.slice(0, 2)]),
  );

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  h.config = { booknotes: [] };
  h.viewSettings = { scrolled: false, rtl: false };
});

describe('ink in two-page view', () => {
  it('is stored for the page it is drawn on, one drawing a page', async () => {
    const { result, draw } = await openBook([LEFT, RIGHT]);
    await draw([
      [100, 300],
      [200, 330],
      [120, 360],
    ]);
    await draw([
      [500, 150],
      [600, 180],
      [520, 210],
    ]);
    expect(stored()).toEqual([
      [LEFT, [0.25, 0.5]],
      [RIGHT, [0.25, 0.25]],
    ]);
    expect(inkNotes().map(({ cfi }) => cfi)).toEqual(['epubcfi(/6/4!)', 'epubcfi(/6/6!)']);
    const layers = result.current.layers
      .filter(({ strokes }) => strokes.length)
      .map(({ rect, strokes }) => [rect.left, strokes.length]);
    expect(layers).toEqual([
      [0, 1],
      [400, 1],
    ]);
  });

  // The editor takes up pulled ink a render after the book does. A stroke that
  // ends in between is written by an editor that never had that ink.
  it('keeps what sync brought in just before a stroke ended', async () => {
    const { draw } = await openBook([LEFT, RIGHT]);
    await draw([
      [100, 300],
      [200, 330],
    ]);
    const [drawn] = inkNotes();
    const pulled: InkStroke = { ...drawn!.ink![0]!, id: 'pulled', t: 5 };
    h.config = { booknotes: [{ ...drawn!, ink: [...drawn!.ink!, pulled] }] };
    await draw([
      [100, 400],
      [200, 430],
    ]);
    const [merged] = inkNotes();
    expect(merged!.ink).toHaveLength(3);
    expect(merged!.ink!.map(({ id }) => id)).toContain('pulled');
    expect(merged!.inkMeta!.erased).toBeUndefined();
    // The editor has it from then on.
    await draw([
      [100, 500],
      [200, 530],
    ]);
    expect(inkNotes()[0]!.ink).toHaveLength(4);
  });

  const line = (u: number): InkPoint[] => [
    [u, 0.5, 0.5],
    [u + 0.05, 0.5, 0.5],
  ];
  /** Ink over both pages, as it was stored for the left one. */
  const old = (): BookNote[] => [
    {
      id: 'old',
      type: 'ink',
      cfi: 'epubcfi(/6/4!)',
      note: '',
      ink: [
        { id: 'a', color: '#000', width: 0.01, points: line(0.25), page: LEFT },
        { id: 'b', color: '#000', width: 0.01, points: line(0.75), page: LEFT },
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  it('is converted from the old way, to where it shows', async () => {
    h.config = { booknotes: old() };
    await openBook([LEFT, RIGHT]);
    expect(stored()).toEqual([
      [LEFT, [0.5, 0.5]],
      [RIGHT, [0.5, 0.5]],
    ]);
  });

  it('is left alone while one page is shown', async () => {
    h.config = { booknotes: old() };
    await openBook([LEFT]);
    expect(h.config.booknotes).toEqual(old());
  });
});

describe('the page arrows while drawing', () => {
  // The reader's own buttons do this; in scrolled mode the left one went back.
  it.each([
    false,
    true,
  ])('go on at the left of a right-to-left book, scrolled: %s', async (scrolled) => {
    h.viewSettings = { scrolled, rtl: true };
    const { result } = await openBook([LEFT]);
    const [next, prev] = [vi.fn(async () => {}), vi.fn(async () => {})];
    const view = h.readerState.getView() as { renderer: object };
    Object.assign(view, { next, prev, goLeft: next, goRight: prev, book: {} });
    Object.assign(view.renderer, { scrolled, size: 600 });
    result.current.turnPage('left');
    expect([next.mock.calls.length, prev.mock.calls.length]).toEqual([1, 0]);
    result.current.turnPage('right');
    expect([next.mock.calls.length, prev.mock.calls.length]).toEqual([1, 1]);
  });
});
