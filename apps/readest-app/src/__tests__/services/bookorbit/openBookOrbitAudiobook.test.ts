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
  current: true,
  client: {
    getManifest: async () => ({ revision: 1, book: { title: 'T', authors: ['A'] } }),
    getPlaybackState: async () => null,
    putPlaybackState: vi.fn(async () => ({ revision: 2 })),
  },
}));

vi.mock('@/services/bookorbit/createClient', () => ({ createBookOrbitClient: () => h.client }));
vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: async () => h.streamUrl,
}));
vi.mock('@/services/bookorbit/manifest', () => ({
  manifestTracks: () => [
    { index: 1, startOffset: 0, duration: 3600, contentUrl: '/a/1', mimeType: 'audio/mpeg' },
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
    beginOpen: () => () => h.current,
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
  h.current = true;
});

// #9199: the listener left while this book was opening and has started
// something else since; claiming now would stop it.
describe('an open the listener has moved on from', () => {
  it('drops out without claiming the session', async () => {
    h.current = false;

    const res = await openBookOrbitAudiobookSession({ appService, book });

    expect(res).toBeNull();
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
});
