// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PairedAudiobookBookOrbitSource } from '@/types/book';
import type { AppService } from '@/types/system';
import { getBookOrbitOfflineDir } from '@/utils/audiobook';

const h = vi.hoisted(() => ({
  streamUrl: null as ((path: string) => string) | null,
  fetchAsset: vi.fn(),
  openProxyCalls: 0,
  stat: vi.fn(async () => ({ size: 1024 })),
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({ fetchAsset: h.fetchAsset }),
}));
vi.mock('@/services/bookorbit/mediaProxy', () => ({
  openBookOrbitMediaProxy: async () => {
    h.openProxyCalls += 1;
    return h.streamUrl;
  },
}));
vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: async (path: string) =>
    `http://127.0.0.1:99/local?p=${encodeURIComponent(path)}`,
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  stat: h.stat,
}));

const { bookOrbitNarrationTracks, loadBookOrbitTrack } = await import(
  '@/services/bookorbit/narration'
);

const source: PairedAudiobookBookOrbitSource = {
  kind: 'bookorbit',
  bookId: 8,
  tracks: [
    { index: 0, startOffset: 0, duration: 3907, contentUrl: '/api/v1/audiobooks/8/a/1/content' },
    { index: 1, startOffset: 3907, duration: 2479, contentUrl: '/api/v1/audiobooks/8/a/2/content' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.streamUrl = null;
  h.openProxyCalls = 0;
  h.stat.mockResolvedValue({ size: 1024 });
});

describe('bookOrbitNarrationTracks', () => {
  // The proxy is a real origin, so the element issues its own Range requests
  // and a chapter starting part-way into a track can be seeked to.
  it('streams through the media proxy when it is available', async () => {
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;

    const tracks = await bookOrbitNarrationTracks(source);

    expect(tracks.map((track) => track.url)).toEqual([
      'http://127.0.0.1:9/s/media?u=%2Fapi%2Fv1%2Faudiobooks%2F8%2Fa%2F1%2Fcontent',
      'http://127.0.0.1:9/s/media?u=%2Fapi%2Fv1%2Faudiobooks%2F8%2Fa%2F2%2Fcontent',
    ]);
    expect(tracks.map((track) => track.startOffset)).toEqual([0, 3907]);
  });

  // Without it, `url` carries the server path instead, which the blob loader
  // is handed back: swapping the field silently narrates nothing.
  it('falls back to the asset path, keeping the timeline intact', async () => {
    const tracks = await bookOrbitNarrationTracks(source);

    expect(tracks).toEqual([
      { url: '/api/v1/audiobooks/8/a/1/content', startOffset: 0, duration: 3907 },
      { url: '/api/v1/audiobooks/8/a/2/content', startOffset: 3907, duration: 2479 },
    ]);
  });

  it('prefers locally downloaded offline tracks without opening the remote media proxy', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const t1 = `${dir}/1-a1.m4b`;
    const t2 = `${dir}/2-a2.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 8,
          revision: 'r1',
          duration: 6386,
          chapters: [],
          assetIds: ['a1', 'a2'],
          tracks: [
            { index: 0, startOffset: 0, duration: 3907, contentUrl: t1, mimeType: 'audio/mp4' },
            { index: 1, startOffset: 3907, duration: 2479, contentUrl: t2, mimeType: 'audio/mp4' },
          ],
        }),
      ],
    ]);
    const appService = {
      appPlatform: 'tauri',
      isIOSApp: true,
      isAndroidApp: false,
      isMobileApp: true,
      exists: vi.fn(async (path: string) => path === t1 || path === t2 || files.has(path)),
      readFile: vi.fn(async (path: string) => {
        if (!files.has(path)) throw new Error('not found');
        return files.get(path)!;
      }),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
    } as unknown as AppService;

    const tracks = await bookOrbitNarrationTracks(source, { appService, bookHash: 'epub-hash' });

    expect(h.openProxyCalls).toBe(0);
    expect(tracks).toEqual([
      { url: `/books/${t1}`, startOffset: 0, duration: 3907 },
      { url: `/books/${t2}`, startOffset: 3907, duration: 2479 },
    ]);
  });

  it('falls back to streaming when no offline manifest exists or offline lookup throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;
    const appService = {
      appPlatform: 'tauri',
      exists: vi.fn(async () => {
        throw new Error('disk error');
      }),
      readFile: vi.fn(async () => {
        throw new Error('not found');
      }),
    } as unknown as AppService;

    const tracks = await bookOrbitNarrationTracks(source, { appService, bookHash: 'epub-hash' });

    expect(h.openProxyCalls).toBe(1);
    expect(tracks[0]!.url).toContain('http://127.0.0.1:9/s/media');
  });

  it('falls back to streaming when offline manifest track offsets or durations do not match paired source', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.streamUrl = (path) => `http://127.0.0.1:9/s/media?u=${encodeURIComponent(path)}`;
    const dir = getBookOrbitOfflineDir('epub-hash');
    const t1 = `${dir}/1-a1.m4b`;
    const t2 = `${dir}/2-a2.m4b`;
    const files = new Map<string, string>([
      [
        `${dir}/manifest.json`,
        JSON.stringify({
          bookId: 8,
          revision: 'r2',
          duration: 7000,
          chapters: [],
          assetIds: ['a1', 'a2'],
          tracks: [
            { index: 0, startOffset: 0, duration: 4000, contentUrl: t1, mimeType: 'audio/mp4' },
            { index: 1, startOffset: 4000, duration: 3000, contentUrl: t2, mimeType: 'audio/mp4' },
          ],
        }),
      ],
    ]);
    const appService = {
      appPlatform: 'tauri',
      isIOSApp: true,
      isMobileApp: true,
      exists: vi.fn(async (path: string) => path === t1 || path === t2 || files.has(path)),
      readFile: vi.fn(async (path: string) => {
        if (!files.has(path)) throw new Error('not found');
        return files.get(path)!;
      }),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
    } as unknown as AppService;

    const tracks = await bookOrbitNarrationTracks(source, { appService, bookHash: 'epub-hash' });

    expect(h.openProxyCalls).toBe(1);
    expect(tracks).toEqual([
      {
        url: 'http://127.0.0.1:9/s/media?u=%2Fapi%2Fv1%2Faudiobooks%2F8%2Fa%2F1%2Fcontent',
        startOffset: 0,
        duration: 3907,
      },
      {
        url: 'http://127.0.0.1:9/s/media?u=%2Fapi%2Fv1%2Faudiobooks%2F8%2Fa%2F2%2Fcontent',
        startOffset: 3907,
        duration: 2479,
      },
    ]);
  });
});

describe('loadBookOrbitTrack', () => {
  it('reads local Books-relative offline tracks via appService without calling server', async () => {
    const localBlob = new Blob(['local-audio'], { type: 'audio/mp4' });
    const appService = {
      appPlatform: 'web',
      openFile: vi.fn(async () => localBlob),
    } as unknown as AppService;

    const blob = await loadBookOrbitTrack('epub-hash/bookorbit-offline/1-a1.m4b', appService);

    expect(blob).toBe(localBlob);
    expect(appService.openFile).toHaveBeenCalledWith(
      'epub-hash/bookorbit-offline/1-a1.m4b',
      'Books',
    );
    expect(h.fetchAsset).not.toHaveBeenCalled();
  });

  it('fetches server-relative paths through BookOrbitClient', async () => {
    const remoteBlob = new Blob(['remote-audio'], { type: 'audio/mpeg' });
    h.fetchAsset.mockResolvedValue({ ok: true, blob: async () => remoteBlob });

    const blob = await loadBookOrbitTrack('/api/v1/audiobooks/8/a/1/content');

    expect(blob).toBe(remoteBlob);
    expect(h.fetchAsset).toHaveBeenCalledWith('/api/v1/audiobooks/8/a/1/content');
  });
});
