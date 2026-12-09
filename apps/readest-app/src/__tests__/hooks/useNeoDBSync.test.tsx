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
    pushProgress: vi.fn(),
    syncNotes: vi.fn(),
    recordFlow: vi.fn(),
    listeners: new Map<string, Set<(e: CustomEvent) => void>>(),
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: h.makeStore(h.store) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getConfig: () => h.config,
    getBookData: () => ({ book: { hash: 'h1', title: 'Book' } }),
    setConfig: vi.fn(),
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
    dispatch: () => {},
  },
}));

import { useNeoDBSync } from '@/app/reader/hooks/useNeoDBSync';

const fire = (name: string) =>
  h.listeners.get(name)?.forEach((fn) => fn(new CustomEvent(name, { detail: { bookKey: 'b' } })));

const LINK = { server: 'https://neodb.social', uuid: 'u', title: 'T' };
const NOTES_RESULT = { link: LINK, posted: 1, updated: 0, deleted: 0 };

beforeEach(() => {
  h.pushProgress.mockReset();
  h.syncNotes.mockReset();
  h.recordFlow.mockReset();
  h.saveConfig.mockClear();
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
