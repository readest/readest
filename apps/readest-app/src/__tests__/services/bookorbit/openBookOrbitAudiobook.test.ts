// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';

// #8872: a session that never loaded a track has no position of its own, and
// must not save one over the listener's progress here or on the server.
const h = vi.hoisted(() => ({
  hooks: null as { onEnd?: (position: number | null) => void } | null,
  library: [] as Array<Record<string, unknown>>,
  client: {
    getManifest: async () => ({ revision: 1, book: { title: 'T', authors: ['A'] } }),
    getPlaybackState: async () => null,
    putPlaybackState: vi.fn(async () => ({ revision: 2 })),
  },
}));

vi.mock('@/services/bookorbit/createClient', () => ({ createBookOrbitClient: () => h.client }));
vi.mock('@/services/bookorbit/mediaProxy', () => ({ openBookOrbitMediaProxy: async () => null }));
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
  ttsSessionManager: { getSessionByHash: () => null, claim: () => {} },
}));
vi.mock('@/services/audiobook/AudiobookClock', () => ({
  BlobAudioClock: class {},
  HtmlAudioClock: class {},
}));
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: class {
    constructor(_source: unknown, _clock: unknown, hooks: typeof h.hooks) {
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
