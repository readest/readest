// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
import type { AudiobookSource } from '@/services/audiobook/AudiobookController';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

const h = vi.hoisted(() => ({
  streamUrl: null as ((contentPath: string) => string) | null,
  controllerCtor: vi.fn(),
}));

const manifest: BookOrbitManifest = {
  schema: MANIFEST_SCHEMA,
  schemaVersion: SUPPORTED_SCHEMA_VERSION,
  revision: 'f'.repeat(64),
  book: { id: 8, title: 'Sherlock', authors: ['Doyle'], narrators: [] },
  assets: [
    { assetId: 'aud_0', sequence: 0, format: 'm4b', durationMs: 100_000, sizeBytes: 1, etag: 'a' },
  ],
  chapters: [],
};

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({
    getManifest: async () => manifest,
    getPlaybackState: async () => null,
    fetchAsset: vi.fn(),
  }),
}));
vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: async () => h.streamUrl,
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: { getSessionByHash: () => null, claim: vi.fn() },
}));
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    source: unknown,
    clock: unknown,
  ) {
    h.controllerCtor(source, clock);
  }),
}));

const { openBookOrbitAudiobookSession } = await import(
  '@/services/bookorbit/openBookOrbitAudiobook'
);
const { BlobAudioClock, HtmlAudioClock } = await import('@/services/audiobook/AudiobookClock');
const { NativeAudiobookClock } = await import('@/services/audiobook/NativeAudiobookClock');

const book = { hash: 'h8', title: 'Sherlock', filePath: 'bookorbit://8' } as Book;
const open = (appService: Partial<AppService>) =>
  openBookOrbitAudiobookSession({
    appService: { saveLibraryBooks: vi.fn(async () => {}), ...appService } as AppService,
    book,
  });
const opened = () => {
  const [source, clock] = h.controllerCtor.mock.calls[0]!;
  return { source: source as AudiobookSource, clock };
};

const serverUrl = (path: string) => `https://home.example${path}`;

beforeEach(() => {
  h.streamUrl = null;
  h.controllerCtor.mockReset();
});

describe('openBookOrbitAudiobookSession', () => {
  // A whole-track blob of a several-hundred-MB M4B held the app in memory
  // until it was killed, and played through a WebKit element with no
  // lock-screen controls or background playback (#8870).
  it('streams through the app-process AVPlayer on iOS', async () => {
    h.streamUrl = serverUrl;

    await open({ isIOSApp: true });

    const { source, clock } = opened();
    expect(clock).toBeInstanceOf(NativeAudiobookClock);
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      'https://home.example/api/v1/audiobooks/8/assets/aud_0/content',
    );
  });

  it('streams through a media element where the loopback proxy is up', async () => {
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    await open({ isIOSApp: false });

    expect(opened().clock).toBeInstanceOf(HtmlAudioClock);
  });

  it('fetches whole tracks when there is no stream URL, iOS included', async () => {
    await open({ isIOSApp: true });

    expect(opened().clock).toBeInstanceOf(BlobAudioClock);
  });
});
