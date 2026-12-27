// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { buildRemotePayload } from '@/services/sync/file/wire';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { slotForArticleId } from '@/services/rss/feedManifest';

const h = vi.hoisted(() => {
  const settings = { webdav: { enabled: true, serverUrl: 'https://dav', strategy: 'silent' } };
  const book = { hash: 'h1', title: 'Weekly', format: 'EPUB', url: '' };
  const bookDoc = { sections: [] as { id: string }[] };
  const data = {
    config: { booknotes: [] as { cfi: string }[], location: '' },
    getConfig: () => data.config,
    setConfig: (_key: string, next: object) => void (data.config = { ...data.config, ...next }),
    getBookData: () => ({ book, bookDoc }),
    saveConfig: vi.fn(async () => {}),
  };
  const store = { settings, setSettings: vi.fn(), saveSettings: vi.fn(async () => {}) };
  return {
    env: { appService: {}, envConfig: {} },
    translate: (s: string) => s,
    data,
    book,
    bookDoc,
    showFeedUpdate: vi.fn(async () => true),
    awaitsFeedUpdate: vi.fn(() => false),
    view: { goTo: vi.fn(async () => {}), addAnnotation: vi.fn() },
    shown: undefined as string | undefined,
    viewState: { previewMode: false, isPrimary: true },
    store,
    pushBookConfig: vi.fn(),
    readBookConfig: vi.fn(),
    pushBookFile: vi.fn(),
    pushBookCover: vi.fn(),
  };
});

vi.mock('@/app/reader/utils/feedUpdate', () => ({
  showFeedUpdate: h.showFeedUpdate,
  awaitsFeedUpdate: h.awaitsFeedUpdate,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => h.translate }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'pro' }) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: typeof h.data) => unknown) => selector(h.data),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    getViewsById: () => [],
    getView: () => h.view,
    getViewState: () => h.viewState,
    getViewSettings: () => null,
  };
  return {
    useReaderStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ location: h.data.config.location }),
  getBookProgress: () => ({ location: h.shown }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => h.store, { getState: () => h.store }),
}));
vi.mock('@/services/sync/file/providerRegistry', () => ({
  createFileSyncProvider: vi.fn(async () => ({})),
}));
vi.mock('@/services/sync/file/appLocalStore', () => ({ createAppLocalStore: () => ({}) }));
vi.mock('@/services/sync/file/runLibrarySync', () => ({ canBackendRun: () => true }));
vi.mock('@/services/sync/file/engine', () => ({
  FileSyncEngine: class {
    pushBookConfig = h.pushBookConfig;
    readBookConfig = h.readBookConfig;
    pushBookFile = h.pushBookFile;
    pushBookCover = h.pushBookCover;
  },
}));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

import { useFileSync } from '@/app/reader/hooks/useFileSync';
import { eventDispatcher } from '@/utils/event';

const remoteConfig = (location: string) =>
  buildRemotePayload(
    {
      hash: 'h1',
      title: 'Weekly',
      format: 'EPUB',
      sourceTitle: 'Weekly',
      author: '',
      createdAt: 0,
      updatedAt: 0,
    },
    { location, updatedAt: 2000 },
    'remote',
  );

const article = (guid: string) => {
  const slot = slotForArticleId(guid);
  return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
};
const monday = article('monday');
const tuesday = article('tuesday');

// The file-sync side of the same rule as useProgressSync's.
describe('a feed article another device read first (#9348)', () => {
  beforeEach(() => {
    localStorage.clear();
    h.book.url = buildFeedBookUrl('https://example.org/feed.xml');
    h.data.config = { booknotes: [], location: monday.cfi };
    h.shown = monday.cfi;
    h.viewState.isPrimary = true;
    h.bookDoc.sections = [monday];
    h.pushBookConfig.mockReset().mockResolvedValue(undefined);
    h.readBookConfig.mockReset().mockResolvedValue(remoteConfig(tuesday.cfi));
    h.pushBookFile.mockReset().mockResolvedValue({ uploaded: false });
    h.pushBookCover.mockReset().mockResolvedValue(undefined);
    h.showFeedUpdate.mockReset().mockResolvedValue(true);
    h.awaitsFeedUpdate.mockReset().mockReturnValue(false);
    h.view.goTo.mockClear();
    h.data.saveConfig.mockClear();
  });

  afterEach(cleanup);

  const arrive = async () => {
    h.bookDoc.sections = [monday, tuesday];
    return true;
  };

  // A slow feed must not move a reader who has gone back to an article since.
  test('pulls at once, while the feed is still answering', async () => {
    h.showFeedUpdate.mockReturnValue(new Promise(() => {}));
    h.bookDoc.sections = [monday, tuesday];
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi));
  });

  test('waits for the article of the position', async () => {
    h.showFeedUpdate.mockImplementation(arrive);
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi));
    expect(h.data.config.location).toBe(tuesday.cfi);
  });

  test('keeps the position from the start of the wait, whatever is pushed meanwhile', async () => {
    let finish!: (shown: boolean) => void;
    h.showFeedUpdate.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.awaitsFeedUpdate).toHaveBeenCalled());
    await eventDispatcher.dispatch('push-file-sync', { bookKey: 'h1-view1' });
    await waitFor(() => expect(h.pushBookConfig).toHaveBeenCalled());
    expect(h.pushBookConfig.mock.lastCall![1].location).toBe(tuesday.cfi);
    expect(h.view.goTo).not.toHaveBeenCalled();

    finish(await arrive());
    await waitFor(() => expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi));
  });

  test('leaves a reader alone who turned a page during the wait', async () => {
    const own = monday.cfi.replace(')', '!/4,/6,/8)');
    h.showFeedUpdate.mockImplementation(async () => {
      h.data.config.location = own;
      return arrive();
    });
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.data.saveConfig).toHaveBeenCalled());
    expect(h.view.goTo).not.toHaveBeenCalled();
    expect(h.data.config.location).toBe(own);
  });

  test('leaves the rest to the new viewer when the book loads again', async () => {
    h.showFeedUpdate.mockResolvedValue(false);
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.pushBookCover).toHaveBeenCalled());
    // It opens there.
    expect(h.data.config.location).toBe(tuesday.cfi);
    expect(h.view.goTo).not.toHaveBeenCalled();
    expect(h.pushBookConfig).not.toHaveBeenCalled();
  });

  // Opening the book here is no reading: the last save wins in file sync.
  test('stays put for an article this device cannot get, and keeps the position', async () => {
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.data.saveConfig).toHaveBeenCalled());
    expect(h.view.goTo).not.toHaveBeenCalled();
    expect(h.data.config.location).toBe(tuesday.cfi);
    await eventDispatcher.dispatch('push-file-sync', { bookKey: 'h1-view1' });
    await waitFor(() => expect(h.pushBookConfig).toHaveBeenCalled());
    expect(h.pushBookConfig.mock.lastCall![1].location).toBe(tuesday.cfi);
  });

  // Its page is never the book's place.
  test('leaves a second pane where it is when nothing is new', async () => {
    h.viewState.isPrimary = false;
    h.bookDoc.sections = [monday, tuesday];
    h.shown = tuesday.cfi;
    h.readBookConfig.mockResolvedValue(remoteConfig(monday.cfi));
    renderHook(() => useFileSync('h1-view2'));
    await waitFor(() => expect(h.data.saveConfig).toHaveBeenCalled());
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('goes to the kept position once a later update brings its article', async () => {
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(h.data.saveConfig).toHaveBeenCalled());
    // Another sync of this book had it brought in.
    await arrive();
    await eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' });
    await waitFor(() => expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi));
  });
});
