// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as { (): T; <R>(selector: (s: T) => R): R; getState: () => T };
  };
  class UnmatchedError extends Error {}
  return {
    makeStore,
    UnmatchedError,
    store: {
      settings: {
        neodb: {
          enabled: true,
          server: 'https://neodb.social',
          accessToken: 'token',
          username: 'reader',
          lastSyncedAt: 0,
          autoSync: false,
        },
      },
      setSettings: vi.fn(),
      saveSettings: vi.fn(async () => {}),
    },
    config: { progress: [5, 100], neodb: undefined } as Record<string, unknown>,
    saveConfig: vi.fn(async () => {}),
    setConfig: vi.fn(),
    dispatch: vi.fn(),
    pushProgress: vi.fn(),
    syncNotes: vi.fn(),
    recordFlow: vi.fn(),
    listeners: new Map<string, Set<(e: CustomEvent) => void>>(),
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
// Marks what went through translation: ‹key› plus its parameters.
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, params?: Record<string, unknown>) =>
    params ? `‹${s}›${JSON.stringify(params)}` : `‹${s}›`,
}));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: h.makeStore(h.store) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getConfig: () => h.config,
    getBookData: () => ({ book: { hash: 'h1', title: 'Book' } }),
    setConfig: h.setConfig,
    saveConfig: h.saveConfig,
  }),
  useBookConfig: () => h.config,
}));
vi.mock('@/store/readerProgressStore', () => ({ useBookProgress: () => null }));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordFlow: h.recordFlow }));
vi.mock('@/services/neodb', () => ({
  NeoDBAuthError: class extends Error {},
  NeoDBUnmatchedError: h.UnmatchedError,
  NeoDBClient: class {
    pushProgress() {
      return h.pushProgress();
    }
    syncNotes() {
      return h.syncNotes();
    }
  },
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    on: (name: string, fn: (e: CustomEvent) => void) => {
      const set = h.listeners.get(name) ?? new Set();
      set.add(fn);
      h.listeners.set(name, set);
    },
    off: (name: string, fn: (e: CustomEvent) => void) => h.listeners.get(name)?.delete(fn),
    dispatch: h.dispatch,
  },
}));

import { recordNeoDBLinkChoice, useNeoDBSync } from '@/app/reader/hooks/useNeoDBSync';

const fire = (name: string, bookKey = 'b') =>
  h.listeners.get(name)?.forEach((fn) => fn(new CustomEvent(name, { detail: { bookKey } })));

const LINK = { server: 'https://neodb.social', uuid: 'u', title: 'T' };
const NOTES_RESULT = { link: LINK, posted: 1, updated: 0, deleted: 0 };

beforeEach(() => {
  h.pushProgress.mockReset();
  h.syncNotes.mockReset();
  h.recordFlow.mockReset();
  h.saveConfig.mockReset();
  h.saveConfig.mockResolvedValue(undefined);
  h.setConfig.mockReset();
  h.dispatch.mockReset();
  h.config = { progress: [5, 100], neodb: undefined };
});
afterEach(() => cleanup());

test('note syncs run one after another, so none posts what another is posting', async () => {
  let finish!: (result: typeof NOTES_RESULT) => void;
  h.syncNotes.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  h.syncNotes.mockResolvedValue(NOTES_RESULT);
  renderHook(() => useNeoDBSync('b'));

  await act(async () => {
    fire('neodb-push-notes');
    fire('neodb-push-notes');
  });
  expect(h.syncNotes).toHaveBeenCalledTimes(1);

  await act(async () => finish(NOTES_RESULT));
  expect(h.syncNotes).toHaveBeenCalledTimes(2);
});

test('remembers the matched book, but never over a link picked on the same server', async () => {
  h.pushProgress.mockResolvedValue(LINK);
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-progress'));
  expect(h.saveConfig).toHaveBeenCalledWith(
    {},
    'b',
    expect.objectContaining({ neodb: LINK }),
    h.store.settings,
  );

  h.saveConfig.mockClear();
  h.config = { ...h.config, neodb: { ...LINK, uuid: 'picked' } };
  await act(async () => fire('neodb-push-progress'));
  expect(h.saveConfig).not.toHaveBeenCalled();
});

test('a book NeoDB cannot match is not reported as a broken sync', async () => {
  h.pushProgress.mockRejectedValue(new h.UnmatchedError('no match'));
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-progress'));
  expect(h.recordFlow).not.toHaveBeenCalled();

  h.pushProgress.mockRejectedValue(new Error('HTTP 500'));
  await act(async () => fire('neodb-push-progress'));
  expect(h.recordFlow).toHaveBeenCalledWith(
    expect.objectContaining({ connector: 'neodb', kind: 'progress', error: 'HTTP 500' }),
  );
});

test('two panes on one book share its note queue', async () => {
  let finish!: (result: typeof NOTES_RESULT) => void;
  h.syncNotes.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  h.syncNotes.mockResolvedValue(NOTES_RESULT);
  renderHook(() => useNeoDBSync('h1-left'));
  renderHook(() => useNeoDBSync('h1-right'));

  await act(async () => {
    fire('neodb-push-notes', 'h1-left');
    fire('neodb-push-notes', 'h1-right');
  });
  expect(h.syncNotes).toHaveBeenCalledTimes(1);

  await act(async () => finish(NOTES_RESULT));
  expect(h.syncNotes).toHaveBeenCalledTimes(2);
});

test('keeps the notes it posted with the link, but not over a book linked meanwhile', async () => {
  const withNotes = { ...LINK, notes: { a: 'n1' } };
  h.syncNotes.mockResolvedValue({ ...NOTES_RESULT, link: withNotes });
  h.config = { ...h.config, neodb: LINK };
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-notes'));
  expect(h.saveConfig).toHaveBeenCalledWith(
    {},
    'b',
    expect.objectContaining({ neodb: withNotes }),
    h.store.settings,
  );

  // A progress push returns the link it read at its start: its note record may be stale.
  h.saveConfig.mockClear();
  h.config = { ...h.config, neodb: withNotes };
  h.pushProgress.mockResolvedValue({ ...LINK, notes: {} });
  await act(async () => fire('neodb-push-progress'));
  expect(h.saveConfig).not.toHaveBeenCalled();
});

test('leaves a book linked, relinked or unlinked during a sync as the reader left it', async () => {
  renderHook(() => useNeoDBSync('b'));
  for (const meanwhile of [undefined, { ...LINK, uuid: 'picked' }]) {
    for (const kind of ['notes', 'progress'] as const) {
      let finish!: (value: unknown) => void;
      const pending = new Promise((resolve) => (finish = resolve));
      (kind === 'notes' ? h.syncNotes : h.pushProgress).mockReturnValueOnce(pending);
      h.config = { ...h.config, neodb: LINK };

      await act(async () => fire(`neodb-push-${kind}`));
      // What Link Book does when the reader picks a book or unlinks.
      h.config = { ...h.config, neodb: meanwhile };
      recordNeoDBLinkChoice('b');
      await act(async () =>
        finish(
          kind === 'notes' ? { ...NOTES_RESULT, link: { ...LINK, notes: { a: 'n1' } } } : LINK,
        ),
      );

      expect(h.setConfig, `${kind}, then ${meanwhile?.uuid ?? 'unlinked'}`).not.toHaveBeenCalled();
      expect(h.saveConfig).not.toHaveBeenCalled();
    }
  }
});

test('keeps the notes it posted when a progress push links the same book first', async () => {
  h.setConfig.mockImplementation((_key: string, partial: Record<string, unknown>) => {
    h.config = { ...h.config, ...partial };
  });
  let finishNotes!: (value: unknown) => void;
  h.syncNotes.mockReturnValueOnce(new Promise((resolve) => (finishNotes = resolve)));
  h.pushProgress.mockResolvedValue(LINK);
  renderHook(() => useNeoDBSync('b'));

  // Both start with no link; progress matches the book first.
  await act(async () => {
    fire('neodb-push-notes');
    fire('neodb-push-progress');
  });
  expect(h.config['neodb']).toEqual(LINK);

  const withNotes = { ...LINK, notes: { a: 'n1' } };
  await act(async () => finishNotes({ ...NOTES_RESULT, link: withNotes }));
  expect(h.config['neodb']).toEqual(withNotes);
  expect(h.saveConfig).toHaveBeenLastCalledWith(
    {},
    'b',
    expect.objectContaining({ neodb: withNotes }),
    h.store.settings,
  );
});

test('an unlink after a progress push linked the book stays, though a notes sync started before both', async () => {
  h.setConfig.mockImplementation((_key: string, partial: Record<string, unknown>) => {
    h.config = { ...h.config, ...partial };
  });
  let finishNotes!: (value: unknown) => void;
  h.syncNotes.mockReturnValueOnce(new Promise((resolve) => (finishNotes = resolve)));
  h.pushProgress.mockResolvedValue(LINK);
  renderHook(() => useNeoDBSync('b'));

  await act(async () => {
    fire('neodb-push-notes');
    fire('neodb-push-progress');
  });
  expect(h.config['neodb']).toEqual(LINK);

  // The reader unlinks in Link Book while the notes sync still runs.
  h.config = { ...h.config, neodb: undefined };
  recordNeoDBLinkChoice('b');
  h.saveConfig.mockClear();
  await act(async () => finishNotes({ ...NOTES_RESULT, link: { ...LINK, notes: { a: 'n1' } } }));

  expect(h.config['neodb']).toBeUndefined();
  expect(h.saveConfig).not.toHaveBeenCalled();
});

test('keeps the notes it posted when the reader picks the same book again during the sync', async () => {
  let finish!: (value: unknown) => void;
  h.syncNotes.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  h.config = { ...h.config, neodb: LINK };
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-notes'));
  // Link Book, picking the linked book again.
  recordNeoDBLinkChoice('b');
  const withNotes = { ...LINK, notes: { a: 'n1' } };
  await act(async () => finish({ ...NOTES_RESULT, link: withNotes }));

  expect(h.saveConfig).toHaveBeenCalledWith(
    {},
    'b',
    expect.objectContaining({ neodb: withNotes }),
    h.store.settings,
  );
});

test('keeps the notes a sync posted before it failed, and reports the failure', async () => {
  const failure = new Error('HTTP 502');
  h.syncNotes.mockResolvedValue({
    ...NOTES_RESULT,
    link: { ...LINK, notes: { a: 'n1' } },
    failure,
  });
  h.config = { ...h.config, neodb: LINK };
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-notes'));
  expect(h.saveConfig).toHaveBeenCalledWith(
    {},
    'b',
    expect.objectContaining({ neodb: { ...LINK, notes: { a: 'n1' } } }),
    h.store.settings,
  );
  expect(h.recordFlow).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'notes', error: 'HTTP 502' }),
  );
  expect(h.dispatch).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
});

test('puts the link in the book config before saving it, so a book linked meanwhile wins', async () => {
  let saved!: () => void;
  h.saveConfig.mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)));
  h.pushProgress.mockResolvedValue(LINK);
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-progress'));
  expect(h.setConfig).toHaveBeenCalledWith('b', { neodb: LINK });

  await act(async () => saved());
});

test('shows why a sync failed in the reader’s language', async () => {
  h.pushProgress.mockRejectedValue(new h.UnmatchedError('Unable to find this book on NeoDB.'));
  renderHook(() => useNeoDBSync('b'));

  await act(async () => fire('neodb-push-progress'));
  expect(h.dispatch).toHaveBeenCalledWith(
    'toast',
    expect.objectContaining({
      message: `‹NeoDB progress sync failed: {{error}}›${JSON.stringify({
        error: '‹Unable to find this book on NeoDB.›',
      })}`,
    }),
  );
});
