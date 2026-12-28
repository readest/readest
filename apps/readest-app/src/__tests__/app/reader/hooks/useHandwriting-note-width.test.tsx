// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useHandwriting } from '@/app/reader/hooks/useHandwriting';
import type { BookNote } from '@/types/book';

const h = vi.hoisted(() => ({
  config: { booknotes: [] as unknown[] },
  /** Where the margin ends, and the size of a line. */
  frame: { limit: 800, unit: 20 },
  readerState: {
    viewStates: { 'book-1': { drawingEnabled: true } },
    setDrawingEnabled: () => {},
    getView: (): unknown => null,
    getViewSettings: () => ({ scrolled: false }),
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
    getBookData: () => ({ isFixedLayout: false }),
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
// Text to 500 px, and a margin at its right.
vi.mock('@/app/reader/utils/inkAnchoring', () => ({
  createInkAnchoring: () => ({
    noteFrameOf: () => ({
      ...{ side: 'R', column: 0, edge: 500, top: 100, pageTop: 0, bottom: 600 },
      ...h.frame,
    }),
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

const CELL = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  h.readerState.viewStates['book-1'].drawingEnabled = true;
  h.frame = { limit: 800, unit: 20 };
});

/** The words of a margin note, five in a row or placed otherwise, and the note selected. */
const selectNote = async (places: [number, number][] = [0, 2, 4, 6, 8].map((x) => [x, 0])) => {
  const words = places.map(([x, y], i) => ({
    ...{
      id: `s${i}`,
      color: '#000',
      width: 0.002,
      shape: 'noteR',
      edge: 5,
      anchor: 'epubcfi(/6/4!/4/2/1:3)',
    },
    points: [
      [6 + x, y + 0.2],
      [6.5 + x, y + 0.8],
      [7 + x, y + 0.2],
    ],
  }));
  const note = { id: 'ink-1', type: 'ink', cfi: 'epubcfi(/6/4!/4/2)', note: '', ink: words };
  h.config = { booknotes: [{ ...note, inkMeta: {}, createdAt: 1, updatedAt: 1 }] };

  const view = document.createElement('foliate-view');
  const renderer = view.appendChild(document.createElement('div'));
  const root = renderer.attachShadow({ mode: 'open' });
  const frame = document.createElement('iframe');
  const page = root.appendChild(document.createElement('div'));
  page.appendChild(frame);
  vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(CELL as DOMRect);
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(doc, 'defaultView', { value: { frameElement: frame } });
  Object.assign(renderer, { getContents: () => [{ doc, index: 1 }] });
  Object.assign(view, { renderer, getCFI: () => 'epubcfi(/6/4!)' });
  document.body.appendChild(view);
  h.readerState.getView = () => view;

  const hook = renderHook(() => useHandwriting('book-1'));
  const cell = document.createElement('div');
  vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(CELL as DOMRect);
  act(() => hook.result.current.containerRef(cell));
  await settle();
  const canvas = document.createElement('div');
  canvas.setPointerCapture = vi.fn();
  await act(() => hook.result.current.attach(canvas));
  act(() => hook.result.current.setSelecting(true));
  act(() => {
    for (const [type, clientX, clientY] of [
      ['pointerdown', 510, 60],
      ['pointermove', 790, 300],
      ['pointerup', 790, 300],
    ] as const) {
      const event = new Event(type);
      Object.assign(event, { pointerId: 1, pointerType: 'pen', pressure: 0.5, clientX, clientY });
      canvas.dispatchEvent(Object.assign(event, { buttons: type === 'pointerup' ? 0 : 1 }));
    }
  });
  await settle();
  return hook;
};

const widthOf = ({ result }: Awaited<ReturnType<typeof selectNote>>) => {
  const xs = result.current.layers.flatMap(({ strokes }) =>
    strokes.flatMap(({ points }) => points.map(([x]) => x * 800)),
  );
  return Math.round(Math.max(...xs) - Math.min(...xs));
};

describe('the width of a margin note', () => {
  // Taken for the notes the editor has, the pulled stroke never showed, and the
  // next edit of the drawing recorded it as erased.
  it('leaves ink pulled just before for the editor to take up', async () => {
    const hook = await selectNote();
    const [note] = h.config.booknotes as BookNote[];
    const pulled = { ...note!.ink![0]!, id: 'pulled', t: 5 };
    h.config = { booknotes: [{ ...note!, ink: [...note!.ink!, pulled] }] };
    act(() => hook.result.current.setNoteWidth(90, true));
    hook.rerender();
    await settle();
    const shown = hook.result.current.layers.flatMap(({ strokes }) => strokes.map(({ id }) => id));
    expect(shown).toContain('pulled');
    expect((h.config.booknotes[0] as BookNote).inkMeta!.wrap!.width).toBe(4.5);
  });

  it.each([
    [300, { side: 'R', min: 80, max: 280 }],
    [101, { side: 'R', min: 80, max: 81 }],
    // The narrowest a note can be set to is all there is room for, or more.
    [100, null],
    [70, null],
  ])('of a small one in a margin of %i px: %j', async (margin, width) => {
    h.frame = { limit: 500 + margin, unit: 5 };
    const { result } = await selectNote();
    expect(result.current.selection?.ids).toHaveLength(5);
    const { noteWidth } = result.current;
    expect(noteWidth).toEqual(width && { ...width, value: noteWidth?.value });
  });

  // As when the device is turned: the handle goes, so the drag cannot end. A
  // note that fits the margin as it was written does not fold there.
  it('goes back when the margin gets too narrow in the middle of dragging it', async () => {
    h.frame = { limit: 800, unit: 12 };
    const rows = [0, 1.5].flatMap((y) => [0, 2, 4].map((x): [number, number] => [x, y]));
    const hook = await selectNote(rows);
    const before = widthOf(hook);
    act(() => hook.result.current.setNoteWidth(200, false));
    expect(widthOf(hook), 'its rows join').toBeGreaterThan(before);

    const layOut = async (margin: number) => {
      h.frame = { limit: 500 + margin, unit: 12 };
      document.querySelector('foliate-view > div')!.dispatchEvent(new Event('scroll'));
      await settle();
    };
    await layOut(90);
    expect(hook.result.current.selection?.ids).toHaveLength(6);
    expect(hook.result.current.noteWidth).toBeNull();
    await layOut(300);
    expect(widthOf(hook)).toBe(before);
    expect((h.config.booknotes[0] as BookNote).inkMeta).toEqual({});
  });

  it('goes back when drawing ends in the middle of dragging it', async () => {
    const hook = await selectNote();
    const before = widthOf(hook);
    act(() => hook.result.current.setNoteWidth(90, false));
    expect(widthOf(hook), 'it follows the drag').toBeLessThan(before);

    h.readerState.viewStates['book-1'].drawingEnabled = false;
    hook.rerender();
    await settle();
    expect(widthOf(hook)).toBe(before);
    expect((h.config.booknotes[0] as BookNote).inkMeta).toEqual({});
  });
});
