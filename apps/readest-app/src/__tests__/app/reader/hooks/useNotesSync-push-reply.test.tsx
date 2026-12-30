// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { BookNote } from '@/types/book';

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const stroke = (id: string) => ({ id, color: '#000', width: 0.004, points: [[0, 0]] });
  const drawing = (strokes: string[], updatedAt: number) => ({
    id: 'ink-1',
    type: 'ink',
    cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
    text: 'hello',
    note: '',
    ink: strokes.map(stroke),
    createdAt: 1000,
    updatedAt,
    bookHash: 'h1',
  });

  return {
    makeStore,
    drawing,
    state: {
      config: { location: 'epubcfi(/6/4!/4/2/1:0)', booknotes: [] as unknown[] },
      syncedNotes: null as unknown[] | null,
      view: null as {
        renderer: { getContents: () => unknown[]; primaryIndex: number };
        addAnnotation: ReturnType<typeof vi.fn>;
      } | null,
    },
    syncNotesMock: vi.fn(async () => {}),
    setConfigMock: vi.fn(),
  };
});

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedNotes: h.state.syncedNotes,
    syncNotes: h.syncNotesMock,
    lastSyncedAtNotes: 2000,
    useSyncInited: true,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.state.config,
      setConfig: h.setConfigMock,
      getBookData: () => ({ book: { hash: 'h1', format: 'EPUB', metaHash: 'm1' } }),
    }),
  ),
}));

// Push on every change, so two pushes of one drawing can be in flight at once.
vi.mock('@/services/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/constants')>()),
  SYNC_NOTES_INTERVAL_SEC: 0,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () => h.state.view,
    getViewsById: () => (h.state.view ? [h.state.view] : []),
  }),
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';

describe('useNotesSync push reply', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.syncedNotes = null;
    h.state.view = null;
  });

  afterEach(() => {
    cleanup();
  });

  const mergedDrawing = () => {
    const [, { booknotes }] = h.setConfigMock.mock.calls.at(-1) as [
      string,
      { booknotes: BookNote[] },
    ];
    return booknotes.find((n) => n.id === 'ink-1')!;
  };

  test('keeps strokes drawn while the first push of a drawing was in flight', async () => {
    // The first stroke goes out as soon as it is drawn.
    h.state.config = { ...h.state.config, booknotes: [h.drawing(['a'], 3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    // A second stroke lands before the reply, which carries the first version
    // under the server's insert stamp (edited in place, so no second push runs).
    h.state.config.booknotes[0] = h.drawing(['a', 'b'], 3500);
    h.state.syncedNotes = [h.drawing(['a'], 4000)];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    const merged = mergedDrawing();
    expect(merged.ink!.map((s) => s.id)).toEqual(['a', 'b']);
    // Stamped after the reply, so the next sync pushes it.
    expect(merged.updatedAt).toBeGreaterThan(4000);
  });

  test('keeps strokes drawn after the first of two pushes still in flight', async () => {
    h.state.config = { ...h.state.config, booknotes: [h.drawing(['a'], 3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalledTimes(1));

    // The second stroke goes out before the first push is answered.
    h.state.config = { ...h.state.config, booknotes: [h.drawing(['a', 'b'], 3500)] };
    rerender();
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalledTimes(2));

    // The first push's reply: its version, under the server's insert stamp.
    h.state.syncedNotes = [h.drawing(['a'], 4000)];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(mergedDrawing().ink!.map((s) => s.id)).toEqual(['a', 'b']);
  });

  test('applies a deletion from another device once the push reply is in', async () => {
    h.state.config = { ...h.state.config, booknotes: [h.drawing(['a'], 3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    h.state.syncedNotes = [h.drawing(['a'], 4000)];
    rerender();
    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));

    // A stroke drawn here, not pushed yet (the array is edited in place, so no
    // push runs), then a deletion made later on another device arrives.
    h.state.config.booknotes[0] = h.drawing(['a', 'b'], 5000);
    h.state.syncedNotes = [{ ...h.drawing([], 6000), deletedAt: 6000 }];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(2));
    expect(mergedDrawing().deletedAt).toBe(6000);
  });

  test('applies a deletion from another device that arrives before the push reply', async () => {
    h.state.config = { ...h.state.config, booknotes: [h.drawing(['a'], 3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    // A stroke drawn here, not pushed yet, then a newer deletion from another
    // device comes back in place of the reply.
    h.state.config.booknotes[0] = h.drawing(['a', 'b'], 3500);
    h.state.syncedNotes = [{ ...h.drawing([], 6000), deletedAt: 6000 }];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(mergedDrawing().deletedAt).toBe(6000);
  });

  test('merges a drawing changed here and on another device, and pushes the result', async () => {
    const pen = (id: string, t: number) => ({ ...h.drawing([id], 0).ink[0]!, t });
    const local = { ...h.drawing([], 3000), ink: [pen('a', 1000), pen('b', 3000)], inkMeta: {} };
    h.state.config = { ...h.state.config, booknotes: [local] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    // The other device erased the first stroke and drew one of its own.
    h.state.syncedNotes = [
      { ...h.drawing([], 4000), ink: [pen('c', 4000)], inkMeta: { erased: { a: 3900 } } },
    ];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    const merged = mergedDrawing();
    expect(merged.ink!.map((s) => s.id)).toEqual(['b', 'c']);
    expect(merged.updatedAt).toBeGreaterThan(4000);
  });

  test('keeps a drawing deleted while its push was in flight deleted', async () => {
    const pushed = { ...h.drawing(['a'], 3000), inkMeta: {} };
    h.state.config = { ...h.state.config, booknotes: [pushed] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    h.state.config.booknotes[0] = { ...pushed, deletedAt: 3500 };
    h.state.syncedNotes = [{ ...pushed, updatedAt: 4000 }];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(mergedDrawing().deletedAt).toBeTruthy();
  });

  const highlight = (updatedAt: number, deletedAt?: number): BookNote => ({
    id: 'hl-1',
    type: 'annotation',
    cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
    style: 'underline',
    color: 'green',
    text: 'hello',
    note: '',
    createdAt: 1000,
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
    bookHash: 'h1',
  });

  const mergedHighlight = () => {
    const [, { booknotes }] = h.setConfigMock.mock.calls.at(-1) as [
      string,
      { booknotes: BookNote[] },
    ];
    return booknotes.find((n) => n.id === 'hl-1')!;
  };

  // When a highlight is deleted locally while its create push is still in flight,
  // the server reply arrives without `deletedAt`. Merging keeps the local
  // tombstone in booknotes, so drawing the unmerged reply would leave an
  // unselectable ghost overlay on the page until the book is reopened.
  test('does not redraw a highlight deleted locally while its create push was in flight', async () => {
    const view = {
      renderer: { getContents: () => [{ index: 1 }], primaryIndex: 1 },
      addAnnotation: vi.fn().mockName('view.addAnnotation'),
    };
    h.state.view = view;
    h.state.config = { ...h.state.config, booknotes: [highlight(3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    // Deleted locally before the create push reply returns (Annotator sets
    // deletedAt without bumping updatedAt).
    h.state.config.booknotes[0] = highlight(3000, 3500);
    h.state.syncedNotes = [highlight(3100)];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(mergedHighlight().deletedAt).toBe(3500);
    expect(view.addAnnotation).not.toHaveBeenCalled();
  });
  // The server stamps a new row with its own clock, so a deletion made before
  // the push reached it is older than the reply. It is still this device's
  // latest change and must not be undone by the version it pushed.
  test('keeps a highlight deleted before the server stamped its create push', async () => {
    const view = {
      renderer: { getContents: () => [{ index: 1 }], primaryIndex: 1 },
      addAnnotation: vi.fn().mockName('view.addAnnotation'),
    };
    h.state.view = view;
    h.state.config = { ...h.state.config, booknotes: [highlight(3000)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    h.state.config.booknotes[0] = highlight(3000, 3500);
    h.state.syncedNotes = [highlight(4000)];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    const merged = mergedHighlight();
    expect(merged.deletedAt).toBe(3500);
    // Stamped after the reply, so the next sync pushes the deletion.
    expect(merged.updatedAt).toBeGreaterThan(4000);
    expect(view.addAnnotation).not.toHaveBeenCalled();
  });

  test('a pushed deletion still yields to a newer copy in the reply', async () => {
    h.state.config = { ...h.state.config, booknotes: [highlight(3000, 3500)] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());

    h.state.syncedNotes = [highlight(5000)];
    rerender();

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(mergedHighlight().deletedAt).toBeUndefined();
  });
});
