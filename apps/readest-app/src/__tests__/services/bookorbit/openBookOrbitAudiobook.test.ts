// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
import type { BookOrbitTarget } from '@/services/bookorbit/client';
import { makeBookOrbitServerKey } from '@/services/bookorbit/audiobookId';

type MockClock = {
  loader?: (contentPath: string) => Promise<Blob>;
  destroy: ReturnType<typeof vi.fn>;
};

type MockControllerHooks = {
  onTick?: (position: number) => void;
  onSeek?: (position: number) => void;
  onPause?: (position: number) => void;
  onEnd?: (position: number) => void;
};

interface MockClient {
  serverUrl: string;
  allowSelfSignedCert: boolean;
  accessToken: string;
  server: BookOrbitTarget;
  getManifest: ReturnType<typeof vi.fn>;
  getPlaybackState: ReturnType<typeof vi.fn>;
  putPlaybackState: ReturnType<typeof vi.fn>;
  fetchAsset: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => {
  class FakeBlobAudioClock {
    loader: (contentPath: string) => Promise<Blob>;
    destroy = vi.fn();
    constructor(loader: (contentPath: string) => Promise<Blob>) {
      this.loader = loader;
    }
  }

  class FakeHtmlAudioClock {
    destroy = vi.fn();
  }

  class FakeAudiobookController {
    readonly kind = 'audiobook' as const;
    state: 'stopped' | 'playing' | 'paused' = 'stopped';
    terminated = false;
    source: unknown;
    clock: MockClock;
    hooks: MockControllerHooks;
    playbackPosition: number | null = null;
    getPlaybackInfo = vi.fn(() =>
      this.playbackPosition !== null
        ? { position: this.playbackPosition, duration: 1200, measuredFraction: 1 }
        : null,
    );
    shutdown = vi.fn(async () => {
      this.terminated = true;
    });

    constructor(source: unknown, clock: MockClock, hooks: MockControllerHooks = {}) {
      this.source = source;
      this.clock = clock;
      this.hooks = hooks;
    }
  }

  let activeSession: {
    bookHash: string;
    bookKey: string;
    controller: FakeAudiobookController;
  } | null = null;

  const stopController = vi.fn(async (bookHash: string, controller: FakeAudiobookController) => {
    if (activeSession?.bookHash === bookHash && activeSession.controller === controller) {
      activeSession = null;
    }
    await controller.shutdown();
  });

  const claim = vi.fn((bookKey: string, controller: FakeAudiobookController) => {
    const bookHash = bookKey.split('-')[0]!;
    if (activeSession && activeSession.controller !== controller) {
      void activeSession.controller.shutdown();
    }
    activeSession = { bookHash, bookKey, controller };
  });

  const getSessionByHash = vi.fn((bookHash: string) =>
    activeSession?.bookHash === bookHash ? activeSession : null,
  );

  return {
    FakeBlobAudioClock,
    FakeHtmlAudioClock,
    FakeAudiobookController,
    currentClient: null as MockClient | null,
    openBookOrbitMediaProxy: vi.fn<() => Promise<((path: string) => string) | null>>(),
    library: [] as Book[],
    claim,
    getSessionByHash,
    stopController,
    resetSession: () => {
      activeSession = null;
    },
    getActiveSession: () => activeSession,
  };
});

vi.mock('@/services/audiobook/AudiobookClock', () => ({
  BlobAudioClock: h.FakeBlobAudioClock,
  HtmlAudioClock: h.FakeHtmlAudioClock,
}));

vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: h.FakeAudiobookController,
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getSessionByHash: h.getSessionByHash,
    claim: h.claim,
    stopController: h.stopController,
  },
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      library: h.library,
      setLibrary: (next: Book[]) => {
        h.library = next;
      },
    }),
  },
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => h.currentClient,
}));

vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: h.openBookOrbitMediaProxy,
}));

const { openBookOrbitAudiobookSession } = await import(
  '@/services/bookorbit/openBookOrbitAudiobook'
);

const SERVER_URL = 'https://books.example.com';
const ASSET_CONTENT_PATH = '/api/v1/audiobooks/42/assets/asset-1/content';

const manifest: BookOrbitManifest = {
  schema: 'bookorbit.audiobook-manifest',
  schemaVersion: 2,
  revision: 'rev-1',
  book: {
    id: 42,
    title: 'Dune',
    authors: ['Frank Herbert'],
    narrators: ['Scott Brick'],
  },
  assets: [
    {
      assetId: 'asset-1',
      sequence: 1,
      format: 'mp3',
      durationMs: 120_000,
      sizeBytes: 1_024_000,
      etag: '"etag-1"',
    },
  ],
  chapters: [
    {
      id: 'ch_1',
      title: 'Chapter 1',
      assetId: 'asset-1',
      sequence: 1,
      startMs: 0,
      endMs: 120_000,
      assetOffsetMs: 0,
    },
  ],
};

const makeClient = (overrides: Partial<BookOrbitTarget> = {}): MockClient => {
  const server: BookOrbitTarget = {
    serverUrl: SERVER_URL,
    username: '',
    password: '',
    apiKey: 'bok_old_key',
    customHeaders: undefined,
    allowSelfSignedCert: false,
    ...overrides,
  };
  return {
    serverUrl: server.serverUrl,
    allowSelfSignedCert: server.allowSelfSignedCert,
    accessToken: server.apiKey ?? '',
    server,
    getManifest: vi.fn(async () => manifest),
    getPlaybackState: vi.fn(async () => ({ assetId: 'asset-1', positionMs: 15_000, revision: 1 })),
    putPlaybackState: vi.fn(async () => ({ revision: 2 })),
    fetchAsset: vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })),
  };
};

const makeBook = (): Book => {
  const serverKey = makeBookOrbitServerKey(SERVER_URL);
  return {
    hash: 'bookhash123',
    format: 'BOOKORBIT',
    title: 'Dune',
    author: 'Frank Herbert',
    filePath: `bookorbit://${serverKey}/42`,
    metadata: {
      bookOrbitServerUrl: SERVER_URL,
    },
  } as unknown as Book;
};

const makeAppService = (): AppService =>
  ({
    saveLibraryBooks: vi.fn(async () => {}),
  }) as unknown as AppService;

beforeEach(() => {
  h.resetSession();
  h.library = [makeBook()];
  h.claim.mockClear();
  h.getSessionByHash.mockClear();
  h.stopController.mockClear();
  h.openBookOrbitMediaProxy.mockReset();
  h.openBookOrbitMediaProxy.mockResolvedValue(null);
});

describe('openBookOrbitAudiobookSession', () => {
  it('reuses the cached controller for the same book when connection credentials are unchanged', async () => {
    const appService = makeAppService();
    const book = makeBook();
    const client1 = makeClient({ apiKey: 'bok_same_key' });
    h.currentClient = client1;

    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();
    expect(client1.getManifest).toHaveBeenCalledTimes(1);

    // Reopening with a fresh client carrying identical connection credentials reuses the controller.
    const client2 = makeClient({ apiKey: 'bok_same_key' });
    h.currentClient = client2;

    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).toEqual(first);
    expect(client2.getManifest).not.toHaveBeenCalled();
    expect(h.stopController).not.toHaveBeenCalled();
  });

  it('invalidates the cached controller and uses the new client when the API key changes', async () => {
    const appService = makeAppService();
    const book = makeBook();
    const oldClient = makeClient({ apiKey: 'bok_revoked_key' });
    h.currentClient = oldClient;

    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();
    const oldController = first!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;

    // User pauses, then reconnects to the same server with a replacement API key.
    const newClient = makeClient({ apiKey: 'bok_replacement_key' });
    h.currentClient = newClient;

    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).not.toBeNull();
    expect(second!.controller).not.toBe(first!.controller);
    expect(oldController.shutdown).toHaveBeenCalledTimes(1);
    expect(newClient.getManifest).toHaveBeenCalledWith(42);

    // Asset fetches and playback-state writes on the reopened session must use the new client.
    const newController = second!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    await newController.clock.loader?.(ASSET_CONTENT_PATH);
    expect(newClient.fetchAsset).toHaveBeenCalledWith(ASSET_CONTENT_PATH);
    expect(oldClient.fetchAsset).not.toHaveBeenCalled();

    newController.hooks.onPause?.(30);
    await vi.waitFor(() => expect(newClient.putPlaybackState).toHaveBeenCalledTimes(1));
    expect(oldClient.putPlaybackState).not.toHaveBeenCalled();

    // Subsequent reopen with the unchanged replacement key reuses the new controller.
    const thirdClient = makeClient({ apiKey: 'bok_replacement_key' });
    h.currentClient = thirdClient;
    const third = await openBookOrbitAudiobookSession({ appService, book });
    expect(third).toEqual(second);
    expect(thirdClient.getManifest).not.toHaveBeenCalled();
  });

  it('preserves live playback position across credential replacement while keeping server position for fresh opens', async () => {
    const appService = makeAppService();
    const book = makeBook();
    const longManifest: BookOrbitManifest = {
      ...manifest,
      assets: [
        {
          ...manifest.assets[0]!,
          durationMs: 1_200_000,
        },
      ],
      chapters: [
        {
          ...manifest.chapters[0]!,
          endMs: 1_200_000,
        },
      ],
    };

    const oldClient = makeClient({ apiKey: 'bok_revoked_key' });
    oldClient.getManifest.mockResolvedValue(longManifest);
    oldClient.getPlaybackState.mockResolvedValue({
      assetId: 'asset-1',
      positionMs: 300_000,
      revision: 1,
    });
    h.currentClient = oldClient;

    // Fresh open (no prior controller) still selects the server's 300s position over local progress.
    book.progress = [600, 1200];
    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();
    const oldController = first!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    expect((oldController.source as { startAt: number }).startAt).toBe(300);

    // Controller is paused at 600s, while server still holds 300s because the old key was revoked.
    oldController.playbackPosition = 600;

    const newClient = makeClient({ apiKey: 'bok_replacement_key' });
    newClient.getManifest.mockResolvedValue(longManifest);
    newClient.getPlaybackState.mockResolvedValue({
      assetId: 'asset-1',
      positionMs: 300_000,
      revision: 1,
    });
    h.currentClient = newClient;

    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).not.toBeNull();
    expect(second!.controller).not.toBe(first!.controller);
    const newController = second!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    expect((newController.source as { startAt: number }).startAt).toBe(600);
  });

  it('invalidates the cached controller when password, customHeaders, or TLS settings change', async () => {
    const appService = makeAppService();
    const book = makeBook();

    h.currentClient = makeClient({
      apiKey: undefined,
      username: 'alice',
      password: 'pw1',
      customHeaders: { 'X-Client': 'a' },
      allowSelfSignedCert: false,
    });
    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();

    // Password changes on the same server.
    h.currentClient = makeClient({
      apiKey: undefined,
      username: 'alice',
      password: 'pw2',
      customHeaders: { 'X-Client': 'a' },
      allowSelfSignedCert: false,
    });
    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).not.toBeNull();
    expect(second!.controller).not.toBe(first!.controller);

    // Custom headers change on the same server.
    h.currentClient = makeClient({
      apiKey: undefined,
      username: 'alice',
      password: 'pw2',
      customHeaders: { 'X-Client': 'b' },
      allowSelfSignedCert: false,
    });
    const third = await openBookOrbitAudiobookSession({ appService, book });
    expect(third).not.toBeNull();
    expect(third!.controller).not.toBe(second!.controller);

    // Self-signed cert setting changes on the same server.
    h.currentClient = makeClient({
      apiKey: undefined,
      username: 'alice',
      password: 'pw2',
      customHeaders: { 'X-Client': 'b' },
      allowSelfSignedCert: true,
    });
    const fourth = await openBookOrbitAudiobookSession({ appService, book });
    expect(fourth).not.toBeNull();
    expect(fourth!.controller).not.toBe(third!.controller);
  });

  it('stops the stale controller even if fetching with replacement credentials fails', async () => {
    const appService = makeAppService();
    const book = makeBook();
    h.currentClient = makeClient({ apiKey: 'bok_old_key' });

    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();

    const failingClient = makeClient({ apiKey: 'bok_bad_new_key' });
    failingClient.getManifest.mockRejectedValue(new Error('401 Unauthorized'));
    h.currentClient = failingClient;

    await expect(openBookOrbitAudiobookSession({ appService, book })).rejects.toThrow(
      '401 Unauthorized',
    );
    expect(h.stopController).toHaveBeenCalledTimes(1);
    expect(h.getActiveSession()).toBeNull();
  });

  it('retains the live position across a failed credential replacement when reopening with corrected credentials', async () => {
    const appService = makeAppService();
    const book = makeBook();
    const longManifest: BookOrbitManifest = {
      ...manifest,
      assets: [
        {
          ...manifest.assets[0]!,
          durationMs: 1_200_000,
        },
      ],
      chapters: [
        {
          ...manifest.chapters[0]!,
          endMs: 1_200_000,
        },
      ],
    };

    const oldClient = makeClient({ apiKey: 'bok_revoked_key' });
    oldClient.getManifest.mockResolvedValue(longManifest);
    oldClient.getPlaybackState.mockResolvedValue({
      assetId: 'asset-1',
      positionMs: 300_000,
      revision: 1,
    });
    h.currentClient = oldClient;

    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();
    const oldController = first!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    oldController.playbackPosition = 600;

    // Credential replacement fails after stopping the old controller.
    const failingClient = makeClient({ apiKey: 'bok_bad_key' });
    failingClient.getManifest.mockRejectedValue(new Error('401 Unauthorized'));
    h.currentClient = failingClient;

    await expect(openBookOrbitAudiobookSession({ appService, book })).rejects.toThrow(
      '401 Unauthorized',
    );
    expect(h.getActiveSession()).toBeNull();

    // User fixes credentials and reopens while the server still reports 300s.
    const correctedClient = makeClient({ apiKey: 'bok_good_key' });
    correctedClient.getManifest.mockResolvedValue(longManifest);
    correctedClient.getPlaybackState.mockResolvedValue({
      assetId: 'asset-1',
      positionMs: 300_000,
      revision: 1,
    });
    h.currentClient = correctedClient;

    const reopened = await openBookOrbitAudiobookSession({ appService, book });
    expect(reopened).not.toBeNull();
    const reopenedController = reopened!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    expect((reopenedController.source as { startAt: number }).startAt).toBe(600);

    // Once claimed, the pending replacement position is cleared for subsequent fresh opens.
    h.resetSession();
    const freshClient = makeClient({ apiKey: 'bok_good_key' });
    freshClient.getManifest.mockResolvedValue(longManifest);
    freshClient.getPlaybackState.mockResolvedValue({
      assetId: 'asset-1',
      positionMs: 400_000,
      revision: 2,
    });
    h.currentClient = freshClient;

    const fresh = await openBookOrbitAudiobookSession({ appService, book });
    expect(fresh).not.toBeNull();
    const freshController = fresh!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    expect((freshController.source as { startAt: number }).startAt).toBe(400);
  });

  it('does not let a superseded open clobber a newer session', async () => {
    const appService = makeAppService();
    const book = makeBook();

    let resolveFirstManifest!: (value: BookOrbitManifest) => void;
    const firstClient = makeClient({ apiKey: 'bok_first_key' });
    firstClient.getManifest.mockImplementation(
      () =>
        new Promise<BookOrbitManifest>((resolve) => {
          resolveFirstManifest = resolve;
        }),
    );
    h.currentClient = firstClient;
    const firstOpenPromise = openBookOrbitAudiobookSession({ appService, book });

    const secondClient = makeClient({ apiKey: 'bok_second_key' });
    h.currentClient = secondClient;
    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).not.toBeNull();
    expect(h.getActiveSession()?.controller).toBe(second!.controller);

    resolveFirstManifest(manifest);
    const first = await firstOpenPromise;
    expect(first).toBeNull();
    expect(h.getActiveSession()?.controller).toBe(second!.controller);
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.openBookOrbitMediaProxy).toHaveBeenCalledTimes(1);
    expect(h.openBookOrbitMediaProxy).toHaveBeenCalledWith(secondClient);
  });

  it('does not overwrite media proxy credentials when superseded while fetching playback state', async () => {
    const appService = makeAppService();
    const book = makeBook();

    let resolveFirstPlaybackState!: (value: {
      assetId: string;
      positionMs: number;
      revision: number;
    }) => void;
    const firstClient = makeClient({ apiKey: 'bok_old_proxy_key' });
    firstClient.getPlaybackState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirstPlaybackState = resolve;
        }),
    );
    h.currentClient = firstClient;
    const firstOpenPromise = openBookOrbitAudiobookSession({ appService, book });

    // Wait for firstClient to reach getPlaybackState before starting the newer open.
    await vi.waitFor(() => {
      expect(firstClient.getPlaybackState).toHaveBeenCalledTimes(1);
    });

    const secondClient = makeClient({ apiKey: 'bok_new_proxy_key' });
    h.currentClient = secondClient;
    const second = await openBookOrbitAudiobookSession({ appService, book });
    expect(second).not.toBeNull();
    expect(h.openBookOrbitMediaProxy).toHaveBeenCalledTimes(1);
    expect(h.openBookOrbitMediaProxy).toHaveBeenCalledWith(secondClient);

    resolveFirstPlaybackState({ assetId: 'asset-1', positionMs: 15_000, revision: 1 });
    const first = await firstOpenPromise;
    expect(first).toBeNull();
    expect(h.openBookOrbitMediaProxy).toHaveBeenCalledTimes(1);
    expect(h.openBookOrbitMediaProxy).not.toHaveBeenCalledWith(firstClient);
  });

  it('preserves paused intent across credential replacement and failed retry without disabling autoplay on fresh opens', async () => {
    const appService = makeAppService();
    const book = makeBook();

    const oldClient = makeClient({ apiKey: 'bok_old_paused_key' });
    h.currentClient = oldClient;
    const first = await openBookOrbitAudiobookSession({ appService, book });
    expect(first).not.toBeNull();
    expect(first!.preservePaused).toBeUndefined();

    const oldController = first!.controller as unknown as InstanceType<
      typeof h.FakeAudiobookController
    >;
    oldController.state = 'paused';
    oldController.playbackPosition = 600;

    // First replacement attempt fails after stopping the paused controller.
    const failingClient = makeClient({ apiKey: 'bok_bad_paused_key' });
    failingClient.getManifest.mockRejectedValue(new Error('401 Unauthorized'));
    h.currentClient = failingClient;
    await expect(openBookOrbitAudiobookSession({ appService, book })).rejects.toThrow(
      '401 Unauthorized',
    );

    // Retry with corrected credentials preserves paused intent and position.
    const goodClient = makeClient({ apiKey: 'bok_good_paused_key' });
    h.currentClient = goodClient;
    const replaced = await openBookOrbitAudiobookSession({ appService, book });
    expect(replaced).not.toBeNull();
    expect(replaced!.preservePaused).toBe(true);

    // Once claimed, a genuinely fresh open later does not set preservePaused.
    h.resetSession();
    const freshClient = makeClient({ apiKey: 'bok_good_paused_key' });
    h.currentClient = freshClient;
    const fresh = await openBookOrbitAudiobookSession({ appService, book });
    expect(fresh).not.toBeNull();
    expect(fresh!.preservePaused).toBeUndefined();
  });

  it('serializes media proxy registration so a superseded open cannot overwrite a newer grant', async () => {
    const appService = makeAppService();
    const book = makeBook();
    const events: string[] = [];

    let releaseFirstProxy!: () => void;
    const firstClient = makeClient({ apiKey: 'bok_stale_proxy_key' });
    const secondClient = makeClient({ apiKey: 'bok_fresh_proxy_key' });

    h.openBookOrbitMediaProxy.mockImplementation((async (client?: unknown) => {
      if (client === firstClient) {
        events.push('first:start');
        await new Promise<void>((resolve) => {
          releaseFirstProxy = resolve;
        });
        events.push('first:end');
        return (p: string) => `http://127.0.0.1/first/${p}`;
      }
      events.push('second:start');
      events.push('second:end');
      return (p: string) => `http://127.0.0.1/second/${p}`;
    }) as never);

    h.currentClient = firstClient;
    const firstPromise = openBookOrbitAudiobookSession({ appService, book });

    await vi.waitFor(() => {
      expect(events).toEqual(['first:start']);
    });

    // While firstClient is inside openBookOrbitMediaProxy, secondClient starts.
    h.currentClient = secondClient;
    const secondPromise = openBookOrbitAudiobookSession({ appService, book });

    // Let secondClient reach the serialized proxy queue; it must wait for firstClient to finish.
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['first:start']);

    releaseFirstProxy();
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);

    expect(firstResult).toBeNull();
    expect(secondResult).not.toBeNull();
    // Second registration ran strictly after first completed, so the newest credentials win.
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });
});
