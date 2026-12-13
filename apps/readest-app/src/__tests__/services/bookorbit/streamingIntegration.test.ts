// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    const payload = (args as { payload?: { action?: string } } | undefined)?.payload;
    if (cmd === 'plugin:native-tts|playout_control' && payload?.action === 'start-session') {
      return { session: 1 };
    }
    return {};
  }),
  playoutListener: null as ((event: unknown) => void) | null,
  addPluginListener: vi.fn(
    async (_plugin: string, _event: string, cb: (event: unknown) => void) => {
      mocks.playoutListener = cb;
      return { unregister: vi.fn() };
    },
  ),
  openBookOrbitMediaProxy: vi.fn(),
  refreshBookOrbitMediaProxy: vi.fn(async () => true),
  createBookOrbitClient: vi.fn(),
  ttsClaim: vi.fn(),
  ttsGetSessionByHash: vi.fn(() => null),
  libraryState: {
    library: [] as Book[],
    setLibrary: vi.fn(),
  },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  addPluginListener: mocks.addPluginListener,
}));

vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: mocks.openBookOrbitMediaProxy,
  refreshBookOrbitMediaProxy: mocks.refreshBookOrbitMediaProxy,
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: mocks.createBookOrbitClient,
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    claim: mocks.ttsClaim,
    getSessionByHash: mocks.ttsGetSessionByHash,
  },
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => mocks.libraryState,
  },
}));

import { MediaOverlayClient } from '@/services/tts/mediaOverlay/MediaOverlayClient';
import { openBookOrbitAudiobookSession } from '@/services/bookorbit/openBookOrbitAudiobook';

const iosAppService = {
  isIOSApp: true,
  isAndroidApp: false,
  isLinuxApp: false,
  saveLibraryBooks: vi.fn(async () => {}),
} as unknown as AppService;

const makeSection = () => {
  const par = {
    id: 'p1',
    markName: 'm1',
    text: 'Hello world',
    audioHref: 'bookorbit://8',
    clipBegin: 0,
    clipEnd: 2,
  };
  return {
    href: 'chapter1.xhtml',
    pars: [par],
    parByMark: (name: string) => (name === 'm1' ? par : undefined),
    duration: 2,
  };
};

describe('iOS streaming & MediaOverlayClient streamable precedence (#8673)', () => {
  beforeEach(() => {
    mocks.invoke.mockClear();
    mocks.playoutListener = null;
    mocks.addPluginListener.mockClear();
    mocks.openBookOrbitMediaProxy.mockReset();
    mocks.refreshBookOrbitMediaProxy.mockReset().mockResolvedValue(true);
    mocks.createBookOrbitClient.mockReset();
    mocks.ttsClaim.mockReset();
    mocks.ttsGetSessionByHash.mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses BlobAudioClock (not nativeTrackPlayer) on iOS when tracks are relative paths', async () => {
    const loadTrack = vi.fn(
      async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mp4' }),
    );
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake-track');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    const client = new MediaOverlayClient(undefined, iosAppService);
    await client.init();
    client.attachSource({
      resolveTracks: async () => [
        { url: '/api/v1/audiobooks/8/assets/a1/content', startOffset: 0, duration: 60 },
      ],
      loadTrack,
      loadBlob: async () => {
        throw new Error('unused');
      },
    });
    client.setSection(makeSection() as never);

    const ac = new AbortController();
    const iter = client.speak('<speak><mark name="m1"/>Hello world</speak>', ac.signal);
    const first = await iter.next();
    ac.abort();
    await iter.next().catch(() => {});

    expect(first.value?.code).toBe('boundary');
    expect(loadTrack).toHaveBeenCalledWith('/api/v1/audiobooks/8/assets/a1/content');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'plugin:native-tts|playout_control',
      expect.objectContaining({ payload: expect.objectContaining({ action: 'load' }) }),
    );
    await client.shutdown();
  });

  it('treats uppercase HTTPS:// track URLs as streamable on iOS and uses nativeTrackPlayer', async () => {
    const loadTrack = vi.fn();
    const recoverStream = vi.fn(async () => true);

    const client = new MediaOverlayClient(undefined, iosAppService);
    await client.init();
    client.attachSource({
      resolveTracks: async () => [
        { url: 'HTTPS://127.0.0.1:45678/sec/media?u=track1', startOffset: 0, duration: 60 },
      ],
      loadTrack,
      recoverStream,
      loadBlob: async () => {
        throw new Error('unused');
      },
    });
    client.setSection(makeSection() as never);

    const ac = new AbortController();
    const iter = client.speak('<speak><mark name="m1"/>Hello world</speak>', ac.signal);
    const first = await iter.next();

    expect(first.value?.code).toBe('boundary');
    expect(loadTrack).not.toHaveBeenCalled();
    expect(mocks.playoutListener).toBeTypeOf('function');

    // Simulate a native AVPlayer playout failure (e.g. 401 from loopback proxy)
    // and verify recoverStream is invoked and reloads the track natively.
    mocks.playoutListener?.({ type: 'error', session: 1 });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(recoverStream).toHaveBeenCalledTimes(1);
    const loadCalls = mocks.invoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'plugin:native-tts|playout_control' &&
        (args as { payload?: { action?: string } } | undefined)?.payload?.action === 'load',
    );
    expect(loadCalls).toHaveLength(2);
    expect(loadCalls[0]?.[1]).toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          action: 'load',
          path: 'HTTPS://127.0.0.1:45678/sec/media?u=track1',
        }),
      }),
    );
    expect(loadCalls[1]?.[1]).toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          action: 'load',
          path: 'HTTPS://127.0.0.1:45678/sec/media?u=track1',
        }),
      }),
    );

    ac.abort();
    await iter.next().catch(() => {});
    await client.shutdown();
  });

  it('openBookOrbitAudiobookSession uses NativeAudiobookClock + recovery on iOS when proxy is active', async () => {
    mocks.openBookOrbitMediaProxy.mockResolvedValue(
      (path: string) => `http://127.0.0.1:45678/sec/media?u=${encodeURIComponent(path)}`,
    );
    mocks.createBookOrbitClient.mockReturnValue({
      getManifest: async () => ({
        schema: MANIFEST_SCHEMA,
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        revision: 'rev1',
        book: { id: 8, title: 'Book', authors: ['Author'], narrators: [] },
        assets: [
          {
            assetId: 'a1',
            sequence: 1,
            format: 'm4b',
            durationMs: 60000,
            sizeBytes: 1000,
            etag: 'e1',
          },
        ],
        chapters: [],
      }),
      getPlaybackState: async () => ({}),
      putPlaybackState: async () => ({ revision: 1 }),
    });

    const book = {
      hash: 'book-hash-8',
      title: 'Book',
      author: 'Author',
      filePath: 'bookorbit://8',
    } as Book;

    const session = await openBookOrbitAudiobookSession({ appService: iosAppService, book });
    expect(session).not.toBeNull();
    expect(session!.controller.nativePlayout).toBe(true);

    // Start playback so NativeAudiobookClock registers its listener and loads the track.
    await session!.controller.start();
    expect(mocks.playoutListener).toBeTypeOf('function');

    // Emit native playout failure and verify refreshBookOrbitMediaProxy is invoked and reloads the track.
    mocks.playoutListener?.({ type: 'error', session: 1 });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mocks.refreshBookOrbitMediaProxy).toHaveBeenCalledTimes(1);
    const loadCalls = mocks.invoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'plugin:native-tts|playout_control' &&
        (args as { payload?: { action?: string } } | undefined)?.payload?.action === 'load',
    );
    expect(loadCalls).toHaveLength(2);
    await session!.controller.shutdown();
  });
});
