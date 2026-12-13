// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getBookOrbitOfflineDir } from '@/utils/audiobook';

const h = vi.hoisted(() => ({
  client: null as {
    getManifest: ReturnType<typeof vi.fn>;
    getPlaybackState: ReturnType<typeof vi.fn>;
    putPlaybackState: ReturnType<typeof vi.fn>;
    fetchAsset: ReturnType<typeof vi.fn>;
  } | null,
  streamUrl: null as ((path: string) => string) | null,
  localMediaUrl: null as ((path: string, contentType: string) => string | null) | null,
  claimedClock: null as unknown,
  claimedMeta: null as unknown,
  claimedSource: null as unknown,
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => h.client,
}));
vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: async () => h.streamUrl,
}));
vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: async (path: string, contentType: string) =>
    h.localMediaUrl ? h.localMediaUrl(path, contentType) : null,
}));
vi.mock('@/services/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/environment')>();
  return {
    ...actual,
    isTauriAppPlatform: () => true,
  };
});
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://localhost${path}`,
}));
vi.mock('@/services/audiobook/NativeAudiobookClock', () => ({
  NativeAudiobookClock: class MockNativeAudiobookClock {
    kind = 'native';
  },
}));
vi.mock('@/services/audiobook/AudiobookClock', () => ({
  HtmlAudioClock: class MockHtmlAudioClock {
    kind = 'html';
  },
  BlobAudioClock: class MockBlobAudioClock {
    kind = 'blob';
    constructor(public loader: unknown) {}
  },
}));
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: class MockAudiobookController {
    kind = 'audiobook';
    terminated = false;
    constructor(
      public source: unknown,
      public clock: unknown,
    ) {
      h.claimedSource = source;
      h.claimedClock = clock;
    }
    getCurrentChapter() {
      return undefined;
    }
  },
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getSessionByHash: () => null,
    claim: (_key: string, _controller: unknown, meta: unknown) => {
      h.claimedMeta = meta;
    },
  },
}));

const { openBookOrbitAudiobookSession } = await import(
  '@/services/bookorbit/openBookOrbitAudiobook'
);

const book = {
  hash: 'bo-hash',
  format: 'BOOKORBIT',
  title: 'Dune',
  author: 'Frank Herbert',
  filePath: 'bookorbit://42',
  progress: [120, 300],
} as unknown as Book;

beforeEach(() => {
  vi.clearAllMocks();
  h.client = null;
  h.streamUrl = null;
  h.localMediaUrl = null;
  h.claimedClock = null;
  h.claimedMeta = null;
  h.claimedSource = null;
});

describe('openBookOrbitAudiobookSession — offline-first', () => {
  it('plays a downloaded BookOrbit audiobook offline on iOS with NativeAudiobookClock (avoiding WKWebView OOM)', async () => {
    const dir = getBookOrbitOfflineDir('bo-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 42,
          revision: 'rev-1',
          duration: 300,
          chapters: [{ id: 1, start: 0, end: 300, title: 'Ch 1' }],
          assetIds: ['asset-1'],
          tracks: [
            {
              index: 0,
              startOffset: 0,
              duration: 300,
              contentUrl: trackPath,
              mimeType: 'audio/mp4',
            },
          ],
        }),
      ],
    ]);

    const appService = {
      isIOSApp: true,
      appPlatform: 'tauri',
      exists: vi.fn(async (p: string) => p === trackPath || files.has(p)),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw new Error('not found');
        return files.get(p)!;
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    // Note: h.client is null (offline / no server client), yet session still opens!
    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.claimedClock).toEqual({ kind: 'native' });
    expect(h.claimedMeta).toMatchObject({ ownsAudioFocus: true });
    const source = h.claimedSource as {
      resolveUrl: (path: string) => string;
      startAt: number;
      tracks: { contentUrl: string }[];
    };
    expect(source.startAt).toBe(120);
    expect(source.tracks[0]!.contentUrl).toBe(`/books/${trackPath}`);
    expect(source.resolveUrl(`/books/${trackPath}`)).toBe(`/books/${trackPath}`);
  });

  it('uses loopback media proxy URLs with HtmlAudioClock on desktop Tauri when available', async () => {
    const dir = getBookOrbitOfflineDir('bo-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 42,
          revision: 'rev-1',
          duration: 300,
          chapters: [{ id: 1, start: 0, end: 300, title: 'Ch 1' }],
          assetIds: ['asset-1'],
          tracks: [
            {
              index: 0,
              startOffset: 0,
              duration: 300,
              contentUrl: trackPath,
              mimeType: 'audio/mp4',
            },
          ],
        }),
      ],
    ]);
    h.localMediaUrl = (path) => `http://127.0.0.1:4321/local?path=${encodeURIComponent(path)}`;

    const appService = {
      isIOSApp: false,
      appPlatform: 'tauri',
      exists: vi.fn(async (p: string) => p === trackPath || files.has(p)),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw new Error('not found');
        return files.get(p)!;
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.claimedClock).toEqual({ kind: 'html' });
    const source = h.claimedSource as { resolveUrl: (path: string) => string };
    expect(source.resolveUrl(`/books/${trackPath}`)).toBe(
      `http://127.0.0.1:4321/local?path=${encodeURIComponent(`/books/${trackPath}`)}`,
    );
  });

  it('falls back to streaming when no offline copy exists', async () => {
    h.client = {
      getManifest: vi.fn().mockResolvedValue({
        schema: 'bookorbit.audiobook-manifest',
        schemaVersion: 2,
        revision: 'rev-1',
        book: { id: 42, title: 'Dune', authors: ['Frank Herbert'], narrators: [] },
        assets: [
          {
            assetId: 'asset-1',
            sequence: 1,
            format: 'mp3',
            durationMs: 300_000,
            sizeBytes: 1000,
            etag: 'e1',
          },
        ],
        chapters: [
          {
            id: 'ch_1',
            title: 'Ch 1',
            assetId: 'asset-1',
            sequence: 1,
            startMs: 0,
            endMs: 300_000,
            assetOffsetMs: 0,
          },
        ],
      }),
      getPlaybackState: vi.fn().mockResolvedValue(null),
      putPlaybackState: vi.fn().mockResolvedValue({ revision: 1 }),
      fetchAsset: vi.fn(),
    };
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    const appService = {
      isIOSApp: false,
      appPlatform: 'tauri',
      exists: vi.fn(async () => false),
      readFile: vi.fn(async () => {
        throw new Error('not found');
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.client.getManifest).toHaveBeenCalledWith(42);
    expect(h.claimedClock).toEqual({ kind: 'html' });
  });

  it('falls back to streaming getManifest when manifest.json exists on disk but a track file is missing', async () => {
    const dir = getBookOrbitOfflineDir('bo-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 42,
          revision: 'rev-1',
          duration: 300,
          chapters: [{ id: 1, start: 0, end: 300, title: 'Ch 1' }],
          assetIds: ['asset-1'],
          tracks: [
            {
              index: 0,
              startOffset: 0,
              duration: 300,
              contentUrl: trackPath,
              mimeType: 'audio/mp4',
            },
          ],
        }),
      ],
    ]);
    h.client = {
      getManifest: vi.fn().mockResolvedValue({
        schema: 'bookorbit.audiobook-manifest',
        schemaVersion: 2,
        revision: 'rev-1',
        book: { id: 42, title: 'Dune', authors: ['Frank Herbert'], narrators: [] },
        assets: [
          {
            assetId: 'asset-1',
            sequence: 1,
            format: 'mp3',
            durationMs: 300_000,
            sizeBytes: 1000,
            etag: 'e1',
          },
        ],
        chapters: [],
      }),
      getPlaybackState: vi.fn().mockResolvedValue(null),
      putPlaybackState: vi.fn().mockResolvedValue({ revision: 1 }),
      fetchAsset: vi.fn(),
    };
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    const appService = {
      isIOSApp: false,
      appPlatform: 'tauri',
      exists: vi.fn(async () => false),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw new Error('not found');
        return files.get(p)!;
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.client.getManifest).toHaveBeenCalledWith(42);
    expect(h.claimedClock).toEqual({ kind: 'html' });
  });

  it('opens an offline session cleanly when h.client is configured and getPlaybackState rejects while offline', async () => {
    const dir = getBookOrbitOfflineDir('bo-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 42,
          revision: 'rev-1',
          duration: 300,
          chapters: [{ id: 1, start: 0, end: 300, title: 'Ch 1' }],
          assetIds: ['asset-1'],
          tracks: [
            {
              index: 0,
              startOffset: 0,
              duration: 300,
              contentUrl: trackPath,
              mimeType: 'audio/mp4',
            },
          ],
        }),
      ],
    ]);
    h.client = {
      getManifest: vi.fn(),
      getPlaybackState: vi.fn().mockRejectedValue(new Error('network unreachable')),
      putPlaybackState: vi.fn(),
      fetchAsset: vi.fn(),
    };

    const appService = {
      isIOSApp: true,
      appPlatform: 'tauri',
      exists: vi.fn(async (p: string) => p === trackPath || files.has(p)),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw new Error('not found');
        return files.get(p)!;
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.client.getManifest).not.toHaveBeenCalled();
    expect(h.client.getPlaybackState).toHaveBeenCalledWith(42);
    expect(h.claimedClock).toEqual({ kind: 'native' });
    const source = h.claimedSource as { startAt: number };
    expect(source.startAt).toBe(120);
  });

  it('rejects zero-byte offline tracks via appService.stats and falls back to streaming', async () => {
    const dir = getBookOrbitOfflineDir('bo-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 42,
          revision: 'rev-1',
          duration: 300,
          chapters: [{ id: 1, start: 0, end: 300, title: 'Ch 1' }],
          assetIds: ['asset-1'],
          tracks: [
            {
              index: 0,
              startOffset: 0,
              duration: 300,
              contentUrl: trackPath,
              mimeType: 'audio/mp4',
            },
          ],
        }),
      ],
    ]);
    h.client = {
      getManifest: vi.fn().mockResolvedValue({
        schema: 'bookorbit.audiobook-manifest',
        schemaVersion: 2,
        revision: 'rev-1',
        book: { id: 42, title: 'Dune', authors: ['Frank Herbert'], narrators: [] },
        assets: [
          {
            assetId: 'asset-1',
            sequence: 1,
            format: 'mp3',
            durationMs: 300_000,
            sizeBytes: 1000,
            etag: 'e1',
          },
        ],
        chapters: [],
      }),
      getPlaybackState: vi.fn().mockResolvedValue(null),
      putPlaybackState: vi.fn().mockResolvedValue({ revision: 1 }),
      fetchAsset: vi.fn(),
    };
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    const appService = {
      isIOSApp: true,
      appPlatform: 'tauri',
      exists: vi.fn(async (p: string) => p === trackPath || files.has(p)),
      stats: vi.fn(async () => ({ size: 0 })),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw new Error('not found');
        return files.get(p)!;
      }),
      resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
      saveLibraryBooks: vi.fn(async () => {}),
    } as unknown as AppService;

    const session = await openBookOrbitAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    expect(h.client.getManifest).toHaveBeenCalledWith(42);
    expect(h.claimedClock).toEqual({ kind: 'html' });
  });
});
