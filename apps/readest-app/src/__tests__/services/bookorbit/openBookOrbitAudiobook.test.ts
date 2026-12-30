// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { AudiobookSource } from '@/services/audiobook/AudiobookController';

// #8872: a session that never loaded a track has no position of its own, and
// must not save one over the listener's progress here or on the server.
const h = vi.hoisted(() => ({
  hooks: null as { onEnd?: (position: number | null) => void } | null,
  source: null as AudiobookSource | null,
  clock: null as unknown,
  streamUrl: null as ((contentPath: string) => string) | null,
  library: [] as Array<Record<string, unknown>>,
  claimed: 0,
  loaded: undefined as string | undefined,
  client: {
    getManifest: async () => ({ revision: 1, book: { title: 'T', authors: ['A'] } }),
    getPlaybackState: async () => null,
    putPlaybackState: vi.fn(async () => ({ revision: 2 })),
    serverUrl: 'https://home.example/books',
    downloadAsset: vi.fn(async (_path: string, _file: string, _onProgress: unknown) => ({})),
  },
  mimeType: 'audio/mpeg',
  native: false,
  revocations: 0,
}));

vi.mock('@/services/audiobook/trackDownload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/audiobook/trackDownload')>()),
  needsNativePlayer: ({ mimeType }: { mimeType: string }) => h.native && mimeType === 'audio/mp4',
}));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: async (_cmd: string, args?: { payload: { action: string; path?: string } }) => {
    if (args?.payload.action === 'load') h.loaded = args.payload.path;
    return { session: 1 };
  },
  addPluginListener: async () => ({ unregister: () => {} }),
}));

vi.mock('@/services/bookorbit/createClient', () => ({ createBookOrbitClient: () => h.client }));
vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: async (_client: unknown, since: number) =>
    since === h.revocations ? h.streamUrl : null,
  bookOrbitRevocations: () => h.revocations,
}));
vi.mock('@/services/bookorbit/manifest', () => ({
  manifestTracks: () => [
    { index: 1, startOffset: 0, duration: 3600, contentUrl: '/a/1', mimeType: h.mimeType },
  ],
  manifestChapters: () => [],
  manifestAssetIds: () => ['a1'],
  globalFromAssetPosition: () => 0,
  assetPositionFromGlobal: (_t: unknown, _a: unknown, sec: number) => ({
    assetId: 'a1',
    positionMs: sec * 1000,
  }),
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getSessionByHash: () => null,
    claim: () => {
      h.claimed += 1;
    },
  },
}));
vi.mock('@/services/audiobook/AudiobookClock', () => ({
  BlobAudioClock: class {},
  HtmlAudioClock: class {},
}));
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: class {
    constructor(source: AudiobookSource, clock: unknown, hooks: typeof h.hooks) {
      h.source = source;
      h.clock = clock;
      h.hooks = hooks;
    }
    getCurrentChapter() {
      return null;
    }
    setDownloadPercent() {}
  },
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      library: h.library,
      setLibrary: (next: unknown[]) => {
        h.library = next as typeof h.library;
      },
    }),
  },
}));

const { openBookOrbitAudiobookSession } = await import(
  '@/services/bookorbit/openBookOrbitAudiobook'
);
const { BlobAudioClock, HtmlAudioClock } = await import('@/services/audiobook/AudiobookClock');
const { NativeAudiobookClock } = await import('@/services/audiobook/NativeAudiobookClock');

const book = {
  hash: 'h1',
  format: 'BOOKORBIT',
  title: 'T',
  author: 'A',
  filePath: 'bookorbit://8',
  progress: [1800, 3600],
} as never;
const appService = { saveLibraryBooks: vi.fn() } as never;

beforeEach(() => {
  h.library = [{ hash: 'h1', title: 'T', duration: 3600, progress: [1800, 3600] }];
  h.client.putPlaybackState.mockClear();
  h.streamUrl = null;
  h.claimed = 0;
  h.native = false;
  h.mimeType = 'audio/mpeg';
});

// #9199: the listener left this book's player while it was opening, and may
// have started something else since; claiming now would stop it.
describe('an open the listener has left', () => {
  it('drops out without claiming the session', async () => {
    const res = await openBookOrbitAudiobookSession({ appService, book, isCurrent: () => false });

    expect(res).toBeNull();
    expect(h.claimed).toBe(0);
  });
});

// #10135: the open keeps the sign-in it started with.
describe('an open the server is disconnected during', () => {
  it.each([
    'getManifest',
    'getPlaybackState',
  ] as const)('drops out when that happens in %s', async (call) => {
    const answer = h.client[call];
    vi.spyOn(h.client, call).mockImplementationOnce(async () => {
      h.revocations += 1;
      return (await answer()) as never;
    });
    expect(await openBookOrbitAudiobookSession({ appService, book })).toBeNull();
    expect(h.claimed).toBe(0);
  });
});

describe('BookOrbit session end', () => {
  it('saves nothing here or on the server when the session ends with no position', async () => {
    await openBookOrbitAudiobookSession({ appService, book });

    h.hooks!.onEnd!(null);
    await Promise.resolve();

    expect(h.library[0]!['progress']).toEqual([1800, 3600]);
    expect(h.client.putPlaybackState).not.toHaveBeenCalled();
  });

  it('saves and pushes the position the session ends at', async () => {
    await openBookOrbitAudiobookSession({ appService, book });

    h.hooks!.onEnd!(1900);

    expect(h.library[0]!['progress']).toEqual([1900, 3600]);
    await vi.waitFor(() =>
      expect(h.client.putPlaybackState).toHaveBeenCalledWith(
        8,
        expect.objectContaining({ assetId: 'a1', positionMs: 1900_000 }),
      ),
    );
  });
});

describe('BookOrbit session clock', () => {
  const open = (isIOSApp: boolean) =>
    openBookOrbitAudiobookSession({
      appService: { saveLibraryBooks: vi.fn(), isIOSApp } as never,
      book,
    });

  // A whole-track blob of a several-hundred-MB M4B held the app in memory
  // until it was killed, and played through a WebKit element with no
  // lock-screen controls or background playback (#8870).
  it('streams through the app-process AVPlayer on iOS', async () => {
    h.streamUrl = (path) => `https://home.example${path}`;

    await open(true);

    expect(h.clock).toBeInstanceOf(NativeAudiobookClock);
    // And plays on into the next track with the phone locked (#8686).
    expect((h.clock as InstanceType<typeof NativeAudiobookClock>).queuesNext).toBe(true);
    expect(h.source!.resolveUrl('/a/1')).toBe('https://home.example/a/1');
  });

  it('streams through a media element where the loopback proxy is up', async () => {
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    await open(false);

    expect(h.clock).toBeInstanceOf(HtmlAudioClock);
  });

  it('fetches whole tracks when there is no stream URL, iOS included', async () => {
    await open(true);

    expect(h.clock).toBeInstanceOf(BlobAudioClock);
  });

  // #9490: the Linux app's web view has no AAC decoder, and its native player
  // plays files only.
  it('downloads an M4B for the native player in the Linux app', async () => {
    h.native = true;
    h.mimeType = 'audio/mp4';
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;
    await openBookOrbitAudiobookSession({
      appService: {
        saveLibraryBooks: vi.fn(),
        exists: async () => false,
        deleteDir: async () => {},
        createDir: async () => {},
        resolveFilePath: async (path: string) => `/cache/${path}`,
      } as never,
      book,
    });

    expect(h.clock).toBeInstanceOf(NativeAudiobookClock);
    await (h.clock as InstanceType<typeof NativeAudiobookClock>).load(
      h.source!.resolveUrl('/a/1'),
      0,
    );
    expect(h.loaded).toMatch(/^\/cache\/.+/);
    expect(h.client.downloadAsset).toHaveBeenCalledExactlyOnceWith(
      '/a/1',
      h.loaded,
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });
});
