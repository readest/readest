// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService, OsPlatform } from '@/types/system';
import type { Book } from '@/types/book';
import type { AudiobookSource } from '@/services/audiobook/AudiobookController';
import type { ABSLibraryItem, ABSMediaProgress, ABSServer, ABSTrack } from '@/types/audiobookshelf';
import { makeAbsFilePath } from '@/utils/audiobook';
import i18n from '@/i18n/i18n';

// vi.mock factories are hoisted above const initializers, so shared spies
// referenced eagerly inside a factory MUST come from vi.hoisted() (mirrors
// abs-form.test.tsx).
const mocks = vi.hoisted(() => ({
  getItemExpanded: vi.fn(),
  getMe: vi.fn(async (): Promise<{ mediaProgress: ABSMediaProgress[] }> => ({ mediaProgress: [] })),
  syncerBegin: vi.fn(async () => 42),
  readLocalLastPlayedAt: vi.fn(() => 0),
  syncerHooksResult: { onPause: vi.fn(), onEnd: vi.fn() },
  claim: vi.fn(),
  getSessionByHash: vi.fn(() => null as { bookKey: string; controller: unknown } | null),
  controllerCtor: vi.fn(),
  setDownloadPercent: vi.fn(),
  getOSPlatform: vi.fn((): OsPlatform => 'macos'),
  isTauriAppPlatform: vi.fn(() => false),
  loadAbsOfflineManifest: vi.fn(async () => null as unknown),
  getMediaProxyBase: vi.fn(async (): Promise<string | null> => null),
  downloadFile: vi.fn(
    async (_: {
      url: string;
      dst: string;
      onProgress: (progress: { progress: number; total: number; transferSpeed: number }) => void;
      signal: AbortSignal;
    }): Promise<Record<string, string>> => ({}),
  ),
  refreshOrRelogin: vi.fn(async () => {}),
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => ({ session: 1 })),
}));

vi.mock('@/services/audiobookshelf/offline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/audiobookshelf/offline')>()),
  loadAbsOfflineManifest: mocks.loadAbsOfflineManifest,
}));

vi.mock('@/libs/storage', () => ({ downloadFile: mocks.downloadFile }));

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/core')>();
  return {
    ...actual,
    convertFileSrc: (path: string) => `asset://localhost${path}`,
    invoke: mocks.invoke,
    addPluginListener: async () => ({ unregister: () => {} }),
  };
});

vi.mock('@/services/audiobookshelf/client', () => ({
  ABSClient: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    server: ABSServer,
  ) {
    Object.assign(this, {
      server,
      getItemExpanded: mocks.getItemExpanded,
      getMe: mocks.getMe,
      refreshOrRelogin: mocks.refreshOrRelogin,
    });
  }),
}));

vi.mock('@/services/audiobookshelf/progressSync', () => ({
  AbsProgressSyncer: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, { begin: mocks.syncerBegin, hooks: vi.fn(() => mocks.syncerHooksResult) });
  }),
  readLocalLastPlayedAt: mocks.readLocalLastPlayedAt,
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getSessionByHash: mocks.getSessionByHash,
    claim: mocks.claim,
  },
}));

// The controller itself is fully covered by audiobook-controller.test.ts;
// here we only need to observe what openAudiobookSession constructs it
// with (source/clock/hooks) and hands to ttsSessionManager.claim.
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    source: unknown,
    clock: unknown,
    hooks: unknown,
  ) {
    mocks.controllerCtor(source, clock, hooks);
    Object.assign(this, {
      kind: 'audiobook',
      getCurrentChapter: vi.fn(() => ({ title: 'Chapter One' })),
      setDownloadPercent: mocks.setDownloadPercent,
    });
  }),
}));

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: mocks.getOSPlatform };
});

vi.mock('@/services/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/environment')>();
  return { ...actual, isTauriAppPlatform: mocks.isTauriAppPlatform };
});

vi.mock('@/services/audiobook/mediaProxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/audiobook/mediaProxy')>();
  return { ...actual, getMediaProxyBase: mocks.getMediaProxyBase };
});

import { loadAbsEpisodes, openAudiobookSession } from '@/services/audiobook/openAudiobook';
import { AudiobookController } from '@/services/audiobook/AudiobookController';
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { NativeAudiobookClock } from '@/services/audiobook/NativeAudiobookClock';
import { AbsProgressSyncer } from '@/services/audiobookshelf/progressSync';
import { useABSServerStore } from '@/store/absServerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import type { SystemSettings } from '@/types/settings';

const server: ABSServer = {
  id: 'srv1',
  name: 'Home',
  url: 'http://abs.local:13378',
  accessToken: 'token-1',
};

const item: ABSLibraryItem = {
  id: 'item1',
  mediaType: 'book',
  media: {
    metadata: { title: 'Pride and Prejudice', authorName: 'Jane Austen' },
    duration: 36000,
    tracks: [
      {
        index: 1,
        startOffset: 0,
        duration: 18000,
        contentUrl: '/api/items/item1/file/1',
        mimeType: 'audio/mpeg',
      },
    ],
    chapters: [{ id: 0, start: 0, end: 100, title: 'Chapter One' }],
  },
};

const book: Book = {
  hash: 'h1',
  format: 'ABS',
  filePath: makeAbsFilePath('srv1', 'item1'),
  title: 'Pride and Prejudice',
  author: 'Jane Austen',
  coverImageUrl: 'https://cover.example/pp.jpg',
  createdAt: 0,
  updatedAt: 0,
};

const appService = {} as AppService;
const iosAppService = { isIOSApp: true } as AppService;

describe('openAudiobookSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionByHash.mockReturnValue(null);
    mocks.getItemExpanded.mockResolvedValue(item);
    mocks.getMe.mockResolvedValue({ mediaProgress: [] });
    mocks.syncerBegin.mockResolvedValue(42);
    mocks.getOSPlatform.mockReturnValue('macos');
    mocks.isTauriAppPlatform.mockReturnValue(false);
    mocks.getMediaProxyBase.mockResolvedValue(null);
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  afterEach(() => {
    useABSServerStore.setState({ servers: [] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  it('toasts and returns null when the server config is gone', async () => {
    useABSServerStore.setState({ servers: [] });
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await openAudiobookSession({ appService, book });

    expect(result).toBeNull();
    // Not the book title - there's no server to name in this branch.
    expect(toastSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Audiobookshelf server not found' }),
    );
    expect(mocks.getItemExpanded).not.toHaveBeenCalled();
  });

  // For a caller that leaves the page on a failure: its toasts go with it (#9411).
  it('hands the error to showError instead of toasting', async () => {
    mocks.getItemExpanded.mockRejectedValue(new Error('network down'));
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch').mockClear();
    const showError = vi.fn();

    expect(await openAudiobookSession({ appService, book, showError })).toBeNull();

    expect(showError).toHaveBeenCalledExactlyOnceWith('Unable to connect to Home');
    expect(toastSpy).not.toHaveBeenCalledWith('toast', expect.anything());
  });

  it("names the server in the listener's language", async () => {
    mocks.getItemExpanded.mockRejectedValue(new Error('network down'));
    const showError = vi.fn();
    const t = vi
      .spyOn(i18n, 't')
      .mockImplementation(
        ((_key: string, { server }: { server: string }) =>
          `${server} ist nicht erreichbar`) as never,
      );
    await openAudiobookSession({ appService, book, showError });
    t.mockRestore();
    expect(showError).toHaveBeenCalledExactlyOnceWith('Home ist nicht erreichbar');
  });

  it('names the server in English while the translations are not set up yet', async () => {
    mocks.getItemExpanded.mockRejectedValue(new Error('network down'));
    const showError = vi.fn();
    const t = vi.spyOn(i18n, 't').mockReturnValue('' as never);
    await openAudiobookSession({ appService, book, showError });
    t.mockRestore();
    expect(showError).toHaveBeenCalledExactlyOnceWith('Unable to connect to Home');
  });

  it('resolves the server from settings when the in-memory store has not been hydrated yet', async () => {
    // Reproduces the fresh-boot bug: useABSServerStore is still empty (no
    // IntegrationsPanel mount, no replica pull), but the server is already
    // in persisted settings.
    useABSServerStore.setState({ servers: [] });
    useSettingsStore.setState({ settings: { absServers: [server] } as unknown as SystemSettings });

    const result = await openAudiobookSession({ appService, book });

    expect(result).not.toBeNull();
    expect(mocks.getItemExpanded).toHaveBeenCalledWith('item1');
  });

  // #9199: the listener left this book's player while it was opening, and may
  // have started something else since; claiming now would stop it.
  it('drops an open the listener has left, closing its server session', async () => {
    const result = await openAudiobookSession({ appService, book, isCurrent: () => false });

    expect(result).toBeNull();
    expect(mocks.claim).not.toHaveBeenCalled();
    // Closed without a position, so the listener's progress stays as it was.
    await vi.waitFor(() => expect(mocks.syncerHooksResult.onEnd).toHaveBeenCalledWith(null));
  });

  // The media proxy can still be starting when the listener leaves.
  it('drops an open the listener leaves while the media proxy starts', async () => {
    let current = true;
    mocks.getMediaProxyBase.mockImplementation(async () => {
      current = false;
      return null;
    });

    const result = await openAudiobookSession({ appService, book, isCurrent: () => current });

    expect(result).toBeNull();
    expect(mocks.claim).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.syncerHooksResult.onEnd).toHaveBeenCalledWith(null));
  });

  it('fetches the expanded item, resumes at the syncer position, and claims the session', async () => {
    const result = await openAudiobookSession({ appService, book });

    expect(mocks.getItemExpanded).toHaveBeenCalledWith('item1');
    expect(mocks.syncerBegin).toHaveBeenCalledWith(0, 0);
    expect(result).not.toBeNull();
    expect(result!.bookKey.startsWith('h1-')).toBe(true);
    expect(result!.controller).toBeInstanceOf(AudiobookController);

    // The controller was built with startAt = the syncer's begin() result,
    // and the progress hooks handed straight through.
    const [source, , hooks] = mocks.controllerCtor.mock.calls[0]!;
    expect((source as AudiobookSource).startAt).toBe(42);
    expect(hooks).toBe(mocks.syncerHooksResult);

    expect(mocks.claim).toHaveBeenCalledTimes(1);
    const [claimedKey, claimedController, meta] = mocks.claim.mock.calls[0]!;
    expect(claimedKey).toBe(result!.bookKey);
    expect(claimedController).toBe(result!.controller);
    expect(meta).toMatchObject({
      bookKey: result!.bookKey,
      title: 'Pride and Prejudice',
      author: 'Jane Austen',
      coverImageUrl: 'https://cover.example/pp.jpg',
      metadataMode: 'chapter',
    });
    expect(meta.getSectionLabel()).toBe('Chapter One');
  });

  it('reuses the live session for the same book hash instead of claiming a second one', async () => {
    const fakeController = {
      kind: 'audiobook',
      getEpisodeId: () => undefined,
    } as unknown as AudiobookController;
    mocks.getSessionByHash.mockReturnValue({ bookKey: 'h1-existing', controller: fakeController });

    const result = await openAudiobookSession({ appService, book });

    expect(result).toEqual({ bookKey: 'h1-existing', controller: fakeController });
    expect(mocks.getItemExpanded).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('uses HtmlAudioClock when not on iOS Tauri', async () => {
    const result = await openAudiobookSession({ appService, book });
    expect(result).not.toBeNull();

    const [, clock] = mocks.controllerCtor.mock.calls[0]!;
    expect(clock).toBeInstanceOf(HtmlAudioClock);
  });

  it('uses NativeAudiobookClock on iOS Tauri', async () => {
    mocks.getOSPlatform.mockReturnValue('ios');
    mocks.isTauriAppPlatform.mockReturnValue(true);

    const result = await openAudiobookSession({ appService: iosAppService, book });
    expect(result).not.toBeNull();

    const [, clock] = mocks.controllerCtor.mock.calls[0]!;
    expect(clock).toBeInstanceOf(NativeAudiobookClock);
    // The WebView sleeps under the iOS screen lock (#8686).
    expect((clock as NativeAudiobookClock).queuesNext).toBe(true);
  });

  // iPadOS sends a desktop user agent, so the OS reads as macOS there (#6974).
  it('uses NativeAudiobookClock on an iPad in the iOS app', async () => {
    mocks.isTauriAppPlatform.mockReturnValue(true);

    const result = await openAudiobookSession({ appService: iosAppService, book });
    expect(result).not.toBeNull();

    const [, clock] = mocks.controllerCtor.mock.calls[0]!;
    expect(clock).toBeInstanceOf(NativeAudiobookClock);
  });

  // The HTML clock is a WebView <audio> element, and Chromium requests Android
  // audio focus for it under the app's own uid. The media service requesting
  // focus too is preempted by it and gets AUDIOFOCUS_LOSS, which the service
  // relays as media-session-pause - stopping the audiobook ~300ms after it
  // auto-started.
  it('hands the session over as not owning audio focus when the clock is the WebView element', async () => {
    await openAudiobookSession({ appService, book });

    const [, , meta] = mocks.claim.mock.calls[0]!;
    expect(meta.ownsAudioFocus).toBe(false);
  });

  it('keeps audio focus with the media session when the clock is native', async () => {
    mocks.getOSPlatform.mockReturnValue('ios');
    mocks.isTauriAppPlatform.mockReturnValue(true);

    await openAudiobookSession({ appService: iosAppService, book });

    const [, , meta] = mocks.claim.mock.calls[0]!;
    expect(meta.ownsAudioFocus).toBe(true);
  });

  it('uses HtmlAudioClock on iOS web (Tauri check must gate, not OS alone)', async () => {
    mocks.getOSPlatform.mockReturnValue('ios');
    mocks.isTauriAppPlatform.mockReturnValue(false);

    const result = await openAudiobookSession({ appService, book });
    expect(result).not.toBeNull();

    const [, clock] = mocks.controllerCtor.mock.calls[0]!;
    expect(clock).toBeInstanceOf(HtmlAudioClock);
  });

  it("resolveUrl reads the server's current access token on every call, never a captured copy", async () => {
    const result = await openAudiobookSession({ appService, book });
    expect(result).not.toBeNull();

    const [source] = mocks.controllerCtor.mock.calls[0]!;
    const resolveUrl = (source as AudiobookSource).resolveUrl;
    expect(resolveUrl('/api/items/item1/file/1')).toContain('token=token-1');

    // Simulates a 401-triggered refresh landing (by this client or another,
    // e.g. the periodic library sync's own ABSClient instance) between the
    // session starting and a later track load.
    useABSServerStore.getState().updateServer('srv1', { accessToken: 'token-rotated' });
    expect(resolveUrl('/api/items/item1/file/1')).toContain('token=token-rotated');
  });

  // #6216: the API client accepts a self-signed server certificate, but the
  // WebView <audio> element enforces normal TLS trust and aborted the track
  // request before a byte was sent. On native the track streams through the
  // loopback media proxy, which fetches with the same lenient TLS policy.
  describe('loopback media proxy (#6216)', () => {
    const proxyBase = 'http://127.0.0.1:41234/s3cret';
    const directUrl = 'http://abs.local:13378/api/items/item1/file/1?token=token-1';

    it('routes the WebView clock through the proxy on native, with the current token inside', async () => {
      mocks.getOSPlatform.mockReturnValue('android');
      mocks.isTauriAppPlatform.mockReturnValue(true);
      mocks.getMediaProxyBase.mockResolvedValue(proxyBase);

      const result = await openAudiobookSession({ appService, book });
      expect(result).not.toBeNull();

      const [source] = mocks.controllerCtor.mock.calls[0]!;
      const resolveUrl = (source as AudiobookSource).resolveUrl;
      expect(resolveUrl('/api/items/item1/file/1')).toBe(
        `${proxyBase}/media?u=${encodeURIComponent(directUrl)}`,
      );

      useABSServerStore.getState().updateServer('srv1', { accessToken: 'token-rotated' });
      expect(resolveUrl('/api/items/item1/file/1')).toBe(
        `${proxyBase}/media?u=${encodeURIComponent(directUrl.replace('token-1', 'token-rotated'))}`,
      );
    });

    // getMediaProxyBase itself answers null on iOS (media-proxy.test.ts), so
    // the native AVPlayer clock keeps direct URLs.
    it('leaves the clock on direct URLs when the proxy declines the platform', async () => {
      mocks.getOSPlatform.mockReturnValue('ios');
      mocks.isTauriAppPlatform.mockReturnValue(true);
      mocks.getMediaProxyBase.mockResolvedValue(null);

      await openAudiobookSession({ appService: iosAppService, book });

      const [source] = mocks.controllerCtor.mock.calls[0]!;
      expect((source as AudiobookSource).resolveUrl('/api/items/item1/file/1')).toBe(directUrl);
    });

    it('falls back to direct URLs when the proxy is unavailable', async () => {
      mocks.getOSPlatform.mockReturnValue('windows');
      mocks.isTauriAppPlatform.mockReturnValue(true);
      mocks.getMediaProxyBase.mockResolvedValue(null);

      await openAudiobookSession({ appService, book });

      const [source] = mocks.controllerCtor.mock.calls[0]!;
      expect((source as AudiobookSource).resolveUrl('/api/items/item1/file/1')).toBe(directUrl);
    });
  });
});

const podcastItem: ABSLibraryItem = {
  id: 'item1',
  mediaType: 'podcast',
  media: {
    metadata: { title: 'The Big Show', author: 'Some Network' },
    episodes: [
      {
        id: 'ep1',
        title: 'Episode One',
        publishedAt: 1000,
        duration: 1800,
        chapters: [{ id: 0, start: 0, end: 900, title: 'Intro' }],
        audioTrack: {
          index: 1,
          startOffset: 0,
          duration: 1800,
          contentUrl: '/api/items/item1/file/ep1',
          mimeType: 'audio/mpeg',
        },
      },
      {
        id: 'ep2',
        title: 'Episode Two',
        publishedAt: 2000,
        duration: 1200,
        audioTrack: {
          index: 1,
          startOffset: 0,
          duration: 1200,
          contentUrl: '/api/items/item1/file/ep2',
          mimeType: 'audio/mpeg',
        },
      },
      {
        id: 'ep3',
        title: 'Episode Three (no audio track)',
        publishedAt: 500,
      },
    ],
  },
};

const podcastBook: Book = {
  hash: 'p1',
  format: 'ABS',
  filePath: makeAbsFilePath('srv1', 'item1'),
  title: 'The Big Show',
  author: 'Some Network',
  createdAt: 0,
  updatedAt: 0,
  absMediaType: 'podcast',
};

describe('openAudiobookSession - podcast episodes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionByHash.mockReturnValue(null);
    mocks.getItemExpanded.mockResolvedValue(podcastItem);
    mocks.getMe.mockResolvedValue({ mediaProgress: [] });
    mocks.syncerBegin.mockResolvedValue(42);
    mocks.readLocalLastPlayedAt.mockReturnValue(0);
    mocks.getOSPlatform.mockReturnValue('macos');
    mocks.isTauriAppPlatform.mockReturnValue(false);
    mocks.getMediaProxyBase.mockResolvedValue(null);
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  afterEach(() => {
    useABSServerStore.setState({ servers: [] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  it('returns null without claiming, opening a session, or toasting when a podcast has no episodeId', async () => {
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await openAudiobookSession({ appService, book: podcastBook });

    expect(result).toBeNull();
    expect(mocks.getItemExpanded).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('claims a single-track source built from the episode when episodeId is given', async () => {
    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'ep1',
    });

    expect(result).not.toBeNull();
    expect(result!.bookKey.startsWith('p1-')).toBe(true);
    expect(mocks.getItemExpanded).toHaveBeenCalledWith('item1');
    // No per-episode position cache exists, so there is no local stamp
    // worth reading either - see the "always resumes... " test below for
    // why readLocalLastPlayedAt must stay uncalled for an episode.
    expect(mocks.readLocalLastPlayedAt).not.toHaveBeenCalled();
    // Episode progress is 0 at open, never fed from the show-level
    // Book.progress (which podcast shows never populate anyway).
    expect(mocks.syncerBegin).toHaveBeenCalledWith(0, 0);

    const [source] = mocks.controllerCtor.mock.calls[0]!;
    const src = source as AudiobookSource;
    expect(src.tracks).toEqual([podcastItem.media.episodes![0]!.audioTrack]);
    expect(src.chapters).toEqual(podcastItem.media.episodes![0]!.chapters);
    expect(src.title).toBe('Episode One');
    expect(src.author).toBe('The Big Show');

    expect(AbsProgressSyncer).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: 'ep1', bookHash: 'p1', itemId: 'item1' }),
    );
    expect(mocks.claim).toHaveBeenCalledTimes(1);
  });

  it('always resumes an episode from the server position, even when a fresher local stamp exists', async () => {
    // No per-episode position CACHE exists - only readLocalLastPlayedAt's
    // "last played" timestamp, written by AbsProgressSyncer#cacheLocally on
    // every pause/tick/seek/end. A fresher local stamp than the server's
    // mediaProgress.lastUpdate can happen legitimately (app killed right
    // after a pause, before the close-session call landed; or the server's
    // clock running behind the device's) - resolveResumePosition must not
    // be allowed to pick the hardcoded localCurrentTime=0 in that case, or
    // the episode silently restarts from 0 instead of the server's real,
    // at-worst-15s-stale position.
    mocks.readLocalLastPlayedAt.mockReturnValue(Date.now());
    mocks.syncerBegin.mockResolvedValue(900);

    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'ep1',
    });

    expect(result).not.toBeNull();
    expect(mocks.syncerBegin).toHaveBeenCalledWith(0, 0);
  });

  it('toasts "Episode not found" and returns null when the episode id does not match any episode', async () => {
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'missing',
    });

    expect(result).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Episode not found' }),
    );
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('toasts "Episode not found" and returns null when the matched episode has no audio track', async () => {
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'ep3',
    });

    expect(result).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Episode not found' }),
    );
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('reuses the live session when reopening the SAME episode', async () => {
    const fakeController = {
      kind: 'audiobook',
      getEpisodeId: () => 'ep1',
    } as unknown as AudiobookController;
    mocks.getSessionByHash.mockReturnValue({ bookKey: 'p1-existing', controller: fakeController });

    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'ep1',
    });

    expect(result).toEqual({ bookKey: 'p1-existing', controller: fakeController });
    expect(mocks.getItemExpanded).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('replaces the session when reopening a DIFFERENT episode of the same show', async () => {
    const fakeController = {
      kind: 'audiobook',
      getEpisodeId: () => 'ep1',
    } as unknown as AudiobookController;
    mocks.getSessionByHash.mockReturnValue({ bookKey: 'p1-existing', controller: fakeController });

    const result = await openAudiobookSession({
      appService,
      book: podcastBook,
      episodeId: 'ep2',
    });

    expect(result).not.toBeNull();
    expect(result!.bookKey).not.toBe('p1-existing');
    expect(mocks.getItemExpanded).toHaveBeenCalledWith('item1');
    expect(mocks.claim).toHaveBeenCalledTimes(1);
  });
});

describe('loadAbsEpisodes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getItemExpanded.mockResolvedValue(podcastItem);
    mocks.getMe.mockResolvedValue({ mediaProgress: [] });
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  afterEach(() => {
    useABSServerStore.setState({ servers: [] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  it('returns episodes newest-first and a progress map keyed by episodeId', async () => {
    mocks.getMe.mockResolvedValue({
      mediaProgress: [
        {
          libraryItemId: 'item1',
          episodeId: 'ep1',
          currentTime: 300,
          duration: 1800,
          isFinished: false,
          lastUpdate: 111,
        },
        // Show-level progress entry (falsy episodeId) - must be excluded.
        {
          libraryItemId: 'item1',
          episodeId: null,
          currentTime: 0,
          duration: 0,
          isFinished: false,
          lastUpdate: 111,
        },
        // A different library item's episode progress - must be excluded.
        {
          libraryItemId: 'other-item',
          episodeId: 'ep9',
          currentTime: 10,
          duration: 20,
          isFinished: false,
          lastUpdate: 111,
        },
      ],
    });

    const result = await loadAbsEpisodes(appService, podcastBook);

    expect(result).not.toBeNull();
    expect(result!.episodes.map((e) => e.id)).toEqual(['ep2', 'ep1', 'ep3']);
    expect(result!.progressByEpisodeId.size).toBe(1);
    expect(result!.progressByEpisodeId.get('ep1')?.currentTime).toBe(300);
  });

  it('does not claim a session', async () => {
    await loadAbsEpisodes(appService, podcastBook);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('toasts and returns null when the server config is gone', async () => {
    useABSServerStore.setState({ servers: [] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await loadAbsEpisodes(appService, podcastBook);

    expect(result).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Audiobookshelf server not found' }),
    );
  });

  it('toasts a connection error and returns null when the item fetch fails', async () => {
    mocks.getItemExpanded.mockRejectedValue(new Error('network down'));
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await loadAbsEpisodes(appService, podcastBook);

    expect(result).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Unable to connect to Home' }),
    );
  });

  it('hands the error to showError instead of toasting (#9411)', async () => {
    mocks.getItemExpanded.mockRejectedValue(new Error('network down'));
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch').mockClear();
    const showError = vi.fn();

    expect(await loadAbsEpisodes(appService, podcastBook, showError)).toBeNull();

    expect(showError).toHaveBeenCalledExactlyOnceWith('Unable to connect to Home');
    expect(toastSpy).not.toHaveBeenCalledWith('toast', expect.anything());
  });
});

describe('openAudiobookSession — offline download (#6256)', () => {
  const offlineBook: Book = { ...book, absDownloadedAt: 1, progress: [120, 36000] };
  const manifest = {
    itemId: 'item1',
    duration: 36000,
    chapters: [{ id: 0, start: 0, end: 100, title: 'Chapter One' }],
    tracks: [
      {
        index: 1,
        startOffset: 0,
        duration: 18000,
        contentUrl: 'h1/abs-offline/1-01.mp3',
        mimeType: 'audio/mpeg',
      },
    ],
  };
  const localAppService = {
    resolveFilePath: vi.fn(async (path: string) => `/data/Books/${path}`),
  } as unknown as AppService;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionByHash.mockReturnValue(null);
    mocks.getItemExpanded.mockResolvedValue(item);
    mocks.syncerBegin.mockResolvedValue(42);
    mocks.getOSPlatform.mockReturnValue('macos');
    mocks.isTauriAppPlatform.mockReturnValue(true);
    mocks.loadAbsOfflineManifest.mockResolvedValue(manifest);
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
  });

  afterEach(() => {
    vi.useRealTimers();
    useABSServerStore.setState({ servers: [] });
  });

  const openedSource = () => mocks.controllerCtor.mock.calls[0]![0] as AudiobookSource;

  it('plays the downloaded tracks without asking the server for the item', async () => {
    const result = await openAudiobookSession({ appService: localAppService, book: offlineBook });

    expect(result).not.toBeNull();
    expect(mocks.loadAbsOfflineManifest).toHaveBeenCalledWith(localAppService, 'h1');
    expect(mocks.getItemExpanded).not.toHaveBeenCalled();
    const source = openedSource();
    expect(source.chapters).toEqual(manifest.chapters);
    expect(source.tracks[0]!.contentUrl).toBe('/data/Books/h1/abs-offline/1-01.mp3');
    // Desktop plays through the WebView element, which needs an asset URL.
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      'asset://localhost/data/Books/h1/abs-offline/1-01.mp3',
    );
    expect(mocks.controllerCtor.mock.calls[0]![1]).toBeInstanceOf(HtmlAudioClock);
    // Still opens the ABS session so listening progress keeps syncing.
    expect(source.startAt).toBe(42);
  });

  it('hands Android the plain file path through the native player, which owns audio focus', async () => {
    mocks.getOSPlatform.mockReturnValue('android');

    await openAudiobookSession({ appService: localAppService, book: offlineBook });

    const source = openedSource();
    const clock = mocks.controllerCtor.mock.calls[0]![1] as NativeAudiobookClock;
    expect(clock).toBeInstanceOf(NativeAudiobookClock);
    // Android still loads the next track from JS.
    expect(clock.queuesNext).toBe(false);
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      '/data/Books/h1/abs-offline/1-01.mp3',
    );
    const [, , meta] = mocks.claim.mock.calls[0]!;
    expect(meta.ownsAudioFocus).toBe(true);
  });

  it('plays from memory on Linux, whose CEF runtime cannot seek asset:// media', async () => {
    mocks.getOSPlatform.mockReturnValue('linux');

    await openAudiobookSession({ appService: localAppService, book: offlineBook });

    const source = openedSource();
    expect(mocks.controllerCtor.mock.calls[0]![1]).toBeInstanceOf(BlobAudioClock);
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      '/data/Books/h1/abs-offline/1-01.mp3',
    );
  });

  it('resumes from the local position when the server is unreachable', async () => {
    mocks.syncerBegin.mockRejectedValue(new Error('offline'));
    const toastSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const result = await openAudiobookSession({ appService: localAppService, book: offlineBook });

    expect(result).not.toBeNull();
    expect(openedSource().startAt).toBe(120);
    expect(toastSpy).not.toHaveBeenCalledWith('toast', expect.anything());
  });

  it('does not wait on a server that never answers', async () => {
    vi.useFakeTimers();
    mocks.syncerBegin.mockReturnValue(new Promise<number>(() => {}));

    const opening = openAudiobookSession({ appService: localAppService, book: offlineBook });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await opening).not.toBeNull();
    expect(openedSource().startAt).toBe(120);
  });

  it('streams as before when the download is gone', async () => {
    mocks.loadAbsOfflineManifest.mockResolvedValue(null);

    await openAudiobookSession({ appService: localAppService, book: offlineBook });

    expect(mocks.getItemExpanded).toHaveBeenCalledWith('item1');
    expect(openedSource().tracks[0]!.contentUrl).toBe('/api/items/item1/file/1');
  });

  it('does not look for a download the book never had', async () => {
    await openAudiobookSession({ appService: localAppService, book });

    expect(mocks.loadAbsOfflineManifest).not.toHaveBeenCalled();
  });
});

// #9490: the web view of the Linux app has no AAC decoder. Its native player
// has one, but plays files only.
describe('openAudiobookSession — AAC in the Linux app', () => {
  const aac = (contentUrl: string, codec: string | undefined = 'aac') => ({
    index: 1,
    startOffset: 0,
    duration: 18000,
    contentUrl,
    mimeType: 'audio/mp4',
    codec,
  });
  const mp3 = { ...aac('/api/items/item1/file/2', 'mp3'), index: 2, mimeType: 'audio/mpeg' };
  const m4bItem = (tracks: ABSTrack[]) => ({ ...item, media: { ...item.media, tracks } });
  const files = new Set<string>();
  const localAppService = {
    exists: async (path: string) => files.has(`/cache/${path}`),
    deleteDir: async () => files.clear(),
    createDir: async () => {},
    resolveFilePath: async (path: string, base: string) =>
      base === 'Cache' ? `/cache/${path}` : `/data/Books/${path}`,
  } as unknown as AppService;

  const open = async (tracks: ABSTrack[], overrides: Partial<Book> = {}) => {
    mocks.getItemExpanded.mockResolvedValue(m4bItem(tracks));
    await openAudiobookSession({ appService: localAppService, book: { ...book, ...overrides } });
    const [source, clock] = mocks.controllerCtor.mock.calls[0]! as [AudiobookSource, unknown];
    return { source, clock };
  };
  /** The file the native player is told to play for the first track. */
  const playedFile = async ({ source, clock }: Awaited<ReturnType<typeof open>>) => {
    await (clock as NativeAudiobookClock).load(source.resolveUrl(source.tracks[0]!.contentUrl), 5);
    const payloads = mocks.invoke.mock.calls.map(
      ([, args]) => (args as { payload: { action: string; path?: string } }).payload,
    );
    return payloads.find(({ action }) => action === 'load')?.path;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    files.clear();
    mocks.getSessionByHash.mockReturnValue(null);
    mocks.syncerBegin.mockResolvedValue(42);
    mocks.getOSPlatform.mockReturnValue('linux');
    mocks.isTauriAppPlatform.mockReturnValue(true);
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:9/secret');
    mocks.downloadFile.mockImplementation(async ({ dst }) => {
      files.add(dst);
      return {};
    });
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({ settings: { absServers: [] } as unknown as SystemSettings });
    vi.stubGlobal(
      'Audio',
      class {
        canPlayType = (type: string) => (/mp4a|alac/.test(type) ? '' : 'probably');
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useABSServerStore.setState({ servers: [] });
  });

  it('downloads a streamed track for the native player, with the current token', async () => {
    const opened = await open([aac('/api/items/item1/file/1')]);
    expect(opened.clock).toBeInstanceOf(NativeAudiobookClock);
    useABSServerStore.setState({ servers: [{ ...server, accessToken: 'token-2' }] });

    const file = await playedFile(opened);

    expect(file).toMatch(/^\/cache\/.+/);
    expect(mocks.downloadFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: 'http://abs.local:13378/api/items/item1/file/1',
        dst: file,
        headers: { Authorization: 'Bearer token-2' },
        // Parts requested after the token expired would be refused.
        singleThreaded: true,
      }),
    );
  });

  it('says how much of the track is downloaded', async () => {
    mocks.downloadFile.mockImplementation(async ({ onProgress }) => {
      onProgress({ progress: 30, total: 120, transferSpeed: 1 });
      return {};
    });
    await playedFile(await open([aac('/api/items/item1/file/1')]));

    expect(mocks.setDownloadPercent.mock.calls).toEqual([[-1], [25], [null]]);
  });

  // #9484
  it('cancels the download when the book is stopped', async () => {
    const signals: AbortSignal[] = [];
    mocks.downloadFile.mockImplementation(({ signal }) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    const opened = await open([aac('/api/items/item1/file/1')]);
    void playedFile(opened);
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    (opened.clock as NativeAudiobookClock).destroy();
    expect(signals[0]!.aborted).toBe(true);
  });

  // A listener who paused for hours and then went to another track.
  it('signs in again when the token has expired', async () => {
    mocks.downloadFile.mockRejectedValueOnce(new Error('request failed with status code 401: '));

    expect(await playedFile(await open([aac('/api/items/item1/file/1')]))).toBeDefined();
    expect(mocks.refreshOrRelogin).toHaveBeenCalledTimes(1);
    expect(mocks.downloadFile).toHaveBeenCalledTimes(2);
  });

  it('plays a book downloaded for offline use from its own file', async () => {
    mocks.loadAbsOfflineManifest.mockResolvedValue({
      itemId: 'item1',
      duration: 18000,
      chapters: [],
      tracks: [aac('h1/abs-offline/1-Book.m4b')],
    });
    const opened = await open([], { absDownloadedAt: 1 });

    expect(await playedFile(opened)).toBe('/data/Books/h1/abs-offline/1-Book.m4b');
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it('plays a podcast episode in AAC the same way', async () => {
    const episode = { id: 'ep1', title: 'One', audioTrack: aac('/api/items/item1/file/7') };
    mocks.getItemExpanded.mockResolvedValue({
      ...item,
      media: { ...item.media, episodes: [episode] },
    });
    await openAudiobookSession({
      appService: localAppService,
      book: { ...book, absMediaType: 'podcast' },
      episodeId: 'ep1',
    });

    expect(mocks.controllerCtor.mock.calls[0]![1]).toBeInstanceOf(NativeAudiobookClock);
  });

  // One player plays the whole book, and the native one decodes MP3 as well.
  it('plays a book of AAC and MP3 files with the native player', async () => {
    expect((await open([mp3, aac('/api/items/item1/file/1')])).clock).toBeInstanceOf(
      NativeAudiobookClock,
    );
  });

  it.each([
    ['MP3', [mp3], 'linux'],
    ['Opus in an MP4 file', [aac('/api/items/item1/file/1', 'opus')], 'linux'],
    ['AAC on Windows', [aac('/api/items/item1/file/1')], 'windows'],
  ] as const)('streams %s through the web view as before', async (_, tracks, os) => {
    mocks.getOSPlatform.mockReturnValue(os);
    const { source, clock } = await open([...tracks]);

    expect(clock).toBeInstanceOf(HtmlAudioClock);
    expect(source.resolveUrl('/x')).toContain('http://127.0.0.1:9/secret/media?u=');
  });
});
