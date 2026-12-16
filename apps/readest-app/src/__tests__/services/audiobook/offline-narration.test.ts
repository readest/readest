import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findOfflineAbsManifest,
  findOfflineProviderManifest,
  loadOfflineNarrationTrack,
  registerOfflineNarrationProvider,
  resolveOfflineNarrationTracks,
  type OfflineNarrationTrackInput,
} from '@/services/audiobook/offlineNarration';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

const convertFileSrc = vi.fn((p: string) => `asset://localhost/${encodeURIComponent(p)}`);
const stat = vi.fn(async () => ({ size: 1024 }));
const getLocalMediaUrl = vi.fn<(...args: unknown[]) => Promise<string | null>>(async () => null);
const loadAbsOfflineManifest = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (p: string) => convertFileSrc(p) }));
vi.mock('@tauri-apps/plugin-fs', () => ({ stat: (...args: unknown[]) => stat(...(args as [])) }));
vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: (...args: unknown[]) => getLocalMediaUrl(...args),
}));
vi.mock('@/services/audiobookshelf/offline', () => ({
  loadAbsOfflineManifest: (...args: unknown[]) => loadAbsOfflineManifest(...args),
}));

const TRACKS: OfflineNarrationTrackInput[] = [
  { startOffset: 0, duration: 10, contentUrl: 'h1/abs-offline/1-part1.m4b', mimeType: 'audio/mp4' },
  {
    startOffset: 10,
    duration: 20,
    contentUrl: 'h1/abs-offline/2-part2.m4b',
    mimeType: 'audio/mp4',
  },
];

const makeApp = (overrides: Partial<AppService> = {}): AppService =>
  ({
    appPlatform: 'tauri',
    isMobileApp: false,
    isIOSApp: false,
    isAndroidApp: false,
    isLinuxApp: false,
    exists: vi.fn(async () => true),
    resolveFilePath: vi.fn(async (p: string) => `/books/${p}`),
    stats: vi.fn(async () => ({ size: 2048 })),
    readFile: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
    openFile: vi.fn(async () => new Blob([new Uint8Array([4, 5])], { type: 'audio/mp4' })),
    ...overrides,
  }) as unknown as AppService;

beforeEach(() => {
  vi.clearAllMocks();
  stat.mockResolvedValue({ size: 1024 });
  getLocalMediaUrl.mockResolvedValue(null);
  loadAbsOfflineManifest.mockReset();
  registerOfflineNarrationProvider('bookorbit', null);
  useLibraryStore.setState({ library: [], libraryLoaded: true });
});

describe('resolveOfflineNarrationTracks', () => {
  it.each(['ios', 'android'] as const)('returns absolute local paths on %s', async (os) => {
    const app = makeApp({
      isMobileApp: true,
      isIOSApp: os === 'ios',
      isAndroidApp: os === 'android',
    });
    const resolved = await resolveOfflineNarrationTracks(app, TRACKS);
    expect(resolved).toEqual([
      { url: 'file:///books/h1/abs-offline/1-part1.m4b', startOffset: 0, duration: 10 },
      { url: 'file:///books/h1/abs-offline/2-part2.m4b', startOffset: 10, duration: 20 },
    ]);
    expect(getLocalMediaUrl).not.toHaveBeenCalled();
  });

  it('prefers loopback proxy on desktop Tauri and falls back to convertFileSrc', async () => {
    getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:9999/t1').mockResolvedValueOnce(null);
    const resolved = await resolveOfflineNarrationTracks(makeApp(), TRACKS);
    expect(resolved?.map((t) => t.url)).toEqual([
      'http://127.0.0.1:9999/t1',
      'asset://localhost/%2Fbooks%2Fh1%2Fabs-offline%2F2-part2.m4b',
    ]);
  });

  it('falls back all tracks to Books-relative paths on Linux when any proxy URL is null', async () => {
    getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:9999/t1').mockResolvedValueOnce(null);
    const resolved = await resolveOfflineNarrationTracks(makeApp({ isLinuxApp: true }), TRACKS);
    expect(resolved?.map((t) => t.url)).toEqual([
      'h1/abs-offline/1-part1.m4b',
      'h1/abs-offline/2-part2.m4b',
    ]);
    expect(convertFileSrc).not.toHaveBeenCalled();
  });

  it('returns Books-relative paths on web without calling Tauri stat', async () => {
    const resolved = await resolveOfflineNarrationTracks(makeApp({ appPlatform: 'web' }), TRACKS);
    expect(resolved?.map((t) => t.url)).toEqual([
      'h1/abs-offline/1-part1.m4b',
      'h1/abs-offline/2-part2.m4b',
    ]);
    expect(stat).not.toHaveBeenCalled();
  });

  it('returns null on empty, missing, 0-byte, or invalid track metadata', async () => {
    expect(await resolveOfflineNarrationTracks(makeApp(), [])).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(makeApp(), [{ ...TRACKS[0]!, duration: 0 }]),
    ).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(makeApp({ exists: vi.fn(async () => false) }), TRACKS),
    ).toBeNull();
    stat.mockResolvedValueOnce({ size: 0 });
    expect(await resolveOfflineNarrationTracks(makeApp(), TRACKS)).toBeNull();
    stat.mockRejectedValueOnce(new Error('ENOENT'));
    expect(await resolveOfflineNarrationTracks(makeApp(), TRACKS)).toBeNull();
    const zeroWebApp = makeApp({
      appPlatform: 'web',
      stats: vi.fn(async () => ({ size: 0 })) as unknown as AppService['stats'],
    });
    expect(await resolveOfflineNarrationTracks(zeroWebApp, TRACKS)).toBeNull();
  });
});

describe('loadOfflineNarrationTrack', () => {
  it('reads binary bytes on Tauri and opens File/Blob on web', async () => {
    const tauriApp = makeApp();
    const tauriBlob = await loadOfflineNarrationTrack(tauriApp, 'h1/abs-offline/1.m4b');
    expect(tauriApp.readFile).toHaveBeenCalledWith('h1/abs-offline/1.m4b', 'Books', 'binary');
    expect(tauriBlob.size).toBe(3);

    const webApp = makeApp({ appPlatform: 'web' });
    const webBlob = await loadOfflineNarrationTrack(webApp, 'h1/abs-offline/1.m4b');
    expect(webApp.openFile).toHaveBeenCalledWith('h1/abs-offline/1.m4b', 'Books');
    expect(webBlob.size).toBe(2);
  });
});

describe('findOfflineAbsManifest and provider extension hook', () => {
  it('returns an intact offline ABS manifest and rejects missing or 0-byte tracks', async () => {
    const absBook = {
      hash: 'h1',
      format: 'ABS',
      filePath: 'abs://srv1/item1',
      absDownloadedAt: 1000,
    } as Book;
    useLibraryStore.setState({ library: [absBook], libraryLoaded: true });
    loadAbsOfflineManifest.mockResolvedValue({ duration: 30, chapters: [], tracks: TRACKS });

    const app = makeApp();
    expect(await findOfflineAbsManifest(app, 'srv1', 'item1')).toEqual({
      bookHash: 'h1',
      manifest: { duration: 30, chapters: [], tracks: TRACKS },
    });

    const emptyStatsApp = makeApp({
      stats: vi.fn(async () => ({ size: 0 })) as unknown as AppService['stats'],
    });
    expect(await findOfflineAbsManifest(emptyStatsApp, 'srv1', 'item1')).toBeNull();
  });

  it('delegates to a registered offline provider hook and falls back to null safely', async () => {
    const source = { kind: 'bookorbit' as const, bookId: 42, tracks: [] };
    expect(await findOfflineProviderManifest(makeApp(), source, 'h1')).toBeNull();

    registerOfflineNarrationProvider('bookorbit', {
      findManifest: async () => ({ duration: 30, tracks: TRACKS }),
    });
    expect(await findOfflineProviderManifest(makeApp(), source, 'h1')).toEqual({
      duration: 30,
      tracks: TRACKS,
    });

    registerOfflineNarrationProvider('bookorbit', {
      findManifest: async () => {
        throw new Error('corrupt manifest');
      },
    });
    expect(await findOfflineProviderManifest(makeApp(), source, 'h1')).toBeNull();
  });
});
