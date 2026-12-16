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
const getLocalMediaUrl = vi.fn<(...a: unknown[]) => Promise<string | null>>(async () => null);
const loadAbsOfflineManifest = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (p: string) => convertFileSrc(p) }));
vi.mock('@tauri-apps/plugin-fs', () => ({ stat: (...a: unknown[]) => stat(...(a as [])) }));
vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: (...a: unknown[]) => getLocalMediaUrl(...a),
}));
vi.mock('@/services/audiobookshelf/offline', () => ({
  loadAbsOfflineManifest: (...a: unknown[]) => loadAbsOfflineManifest(...a),
}));

const TRACKS: OfflineNarrationTrackInput[] = [
  { startOffset: 0, duration: 10, contentUrl: 'h1/abs-offline/1.m4b', mimeType: 'audio/mp4' },
  { startOffset: 10, duration: 20, contentUrl: 'h1/abs-offline/2.m4b', mimeType: 'audio/mp4' },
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

describe('offlineNarration', () => {
  it('resolves tracks per platform (mobile file://, desktop proxy/asset, Linux uniform fallback, web)', async () => {
    const ios = await resolveOfflineNarrationTracks(
      makeApp({ isMobileApp: true, isIOSApp: true }),
      TRACKS,
    );
    expect(ios?.map((t) => t.url)).toEqual([
      'file:///books/h1/abs-offline/1.m4b',
      'file:///books/h1/abs-offline/2.m4b',
    ]);
    expect(getLocalMediaUrl).not.toHaveBeenCalled();

    getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:9999/t1').mockResolvedValueOnce(null);
    const mac = await resolveOfflineNarrationTracks(makeApp(), TRACKS);
    expect(mac?.map((t) => t.url)).toEqual([
      'http://127.0.0.1:9999/t1',
      'asset://localhost/%2Fbooks%2Fh1%2Fabs-offline%2F2.m4b',
    ]);

    getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:9999/t1').mockResolvedValueOnce(null);
    const linux = await resolveOfflineNarrationTracks(makeApp({ isLinuxApp: true }), TRACKS);
    expect(linux?.map((t) => t.url)).toEqual(['h1/abs-offline/1.m4b', 'h1/abs-offline/2.m4b']);

    const web = await resolveOfflineNarrationTracks(makeApp({ appPlatform: 'web' }), TRACKS);
    expect(web?.map((t) => t.url)).toEqual(['h1/abs-offline/1.m4b', 'h1/abs-offline/2.m4b']);
  });

  it('returns null on empty, missing, 0-byte, or invalid tracks across Tauri and Web', async () => {
    const zeroStats = vi.fn(async () => ({ size: 0 })) as unknown as AppService['stats'];
    expect(await resolveOfflineNarrationTracks(makeApp(), [])).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(makeApp(), [{ ...TRACKS[0]!, duration: 0 }]),
    ).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(makeApp({ exists: vi.fn(async () => false) }), TRACKS),
    ).toBeNull();
    stat.mockResolvedValueOnce({ size: 0 });
    expect(await resolveOfflineNarrationTracks(makeApp(), TRACKS)).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(
        makeApp({ appPlatform: 'web', stats: zeroStats }),
        TRACKS,
      ),
    ).toBeNull();
  });

  it('loads local track blobs on Tauri and Web and validates ABS/provider manifests', async () => {
    expect((await loadOfflineNarrationTrack(makeApp(), 'h1/abs-offline/1.m4b')).size).toBe(3);
    expect(
      (await loadOfflineNarrationTrack(makeApp({ appPlatform: 'web' }), 'h1/abs-offline/1.m4b'))
        .size,
    ).toBe(2);

    useLibraryStore.setState({
      library: [
        { hash: 'h1', format: 'ABS', filePath: 'abs://srv1/item1', absDownloadedAt: 1000 } as Book,
      ],
      libraryLoaded: true,
    });
    loadAbsOfflineManifest.mockResolvedValue({ duration: 30, chapters: [], tracks: TRACKS });
    expect((await findOfflineAbsManifest(makeApp(), 'srv1', 'item1'))?.bookHash).toBe('h1');
    const zeroStats = vi.fn(async () => ({ size: 0 })) as unknown as AppService['stats'];
    expect(await findOfflineAbsManifest(makeApp({ stats: zeroStats }), 'srv1', 'item1')).toBeNull();

    const source = { kind: 'bookorbit' as const, bookId: 42, tracks: [] };
    expect(await findOfflineProviderManifest(makeApp(), source, 'h1')).toBeNull();
    registerOfflineNarrationProvider('bookorbit', {
      findManifest: async () => ({ duration: 30, tracks: TRACKS }),
    });
    expect(await findOfflineProviderManifest(makeApp(), source, 'h1')).toEqual({
      duration: 30,
      tracks: TRACKS,
    });
  });
});
