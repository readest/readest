// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findOfflineAbsManifest,
  resolveOfflineNarrationTracks,
} from '@/services/audiobook/offlineNarration';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getAbsOfflineDir } from '@/utils/audiobook';

const { getLocalMediaUrlMock, convertFileSrcMock } = vi.hoisted(() => ({
  getLocalMediaUrlMock: vi.fn(),
  convertFileSrcMock: vi.fn((path: string) => `asset://localhost${path}`),
}));

vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: getLocalMediaUrlMock,
}));
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcMock,
}));

const makeAppService = (overrides: Partial<AppService> = {}, existing: string[] = []) => {
  const files = new Map<string, string>();
  const existingSet = new Set(existing);
  return {
    files,
    service: {
      appPlatform: 'tauri',
      isIOSApp: false,
      isAndroidApp: false,
      isMobileApp: false,
      isLinuxApp: false,
      exists: vi.fn(async (path: string) => existingSet.has(path) || files.has(path)),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
      readFile: vi.fn(async (path: string) => {
        if (!files.has(path)) throw new Error('not found');
        return files.get(path)!;
      }),
      ...overrides,
    } as unknown as AppService,
  };
};

const tracks = [
  {
    startOffset: 0,
    duration: 100,
    contentUrl: 'h1/abs-offline/1-part1.m4b',
    mimeType: 'audio/mp4',
  },
  {
    startOffset: 100,
    duration: 200,
    contentUrl: 'h1/abs-offline/2-part2.m4b',
    mimeType: 'audio/mp4',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  getLocalMediaUrlMock.mockResolvedValue('http://127.0.0.1:9999/secret/file');
  useLibraryStore.setState({ library: [], libraryLoaded: true });
});

describe('resolveOfflineNarrationTracks', () => {
  it('returns raw absolute paths on iOS so NativeNarrationPlayer avoids WKWebView memory', async () => {
    const { service } = makeAppService(
      { isIOSApp: true, isMobileApp: true },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved).toEqual([
      { url: '/books/h1/abs-offline/1-part1.m4b', startOffset: 0, duration: 100 },
      { url: '/books/h1/abs-offline/2-part2.m4b', startOffset: 100, duration: 200 },
    ]);
    expect(getLocalMediaUrlMock).not.toHaveBeenCalled();
  });

  it('returns raw absolute paths on Android for NativeNarrationPlayer', async () => {
    const { service } = makeAppService(
      { isAndroidApp: true, isMobileApp: true },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved?.[0]?.url).toBe('/books/h1/abs-offline/1-part1.m4b');
    expect(getLocalMediaUrlMock).not.toHaveBeenCalled();
  });

  it('uses loopback media proxy on desktop Tauri and falls back to convertFileSrc on macOS/Windows', async () => {
    const { service } = makeAppService(
      {},
      tracks.map((t) => t.contentUrl),
    );
    const proxied = await resolveOfflineNarrationTracks(service, tracks);
    expect(proxied?.[0]?.url).toBe('http://127.0.0.1:9999/secret/file');

    getLocalMediaUrlMock.mockResolvedValue(null);
    const asset = await resolveOfflineNarrationTracks(service, tracks);
    expect(asset?.[0]?.url).toBe('asset://localhost/books/h1/abs-offline/1-part1.m4b');
  });

  it('falls back to Books-relative paths on Linux Tauri when media proxy is unavailable', async () => {
    getLocalMediaUrlMock.mockResolvedValue(null);
    const { service } = makeAppService(
      { isLinuxApp: true },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved?.[0]?.url).toBe('h1/abs-offline/1-part1.m4b');
    expect(convertFileSrcMock).not.toHaveBeenCalled();
  });

  it('returns Books-relative paths on web for OPFS Blob loading', async () => {
    const { service } = makeAppService(
      { appPlatform: 'web' },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved?.[0]?.url).toBe('h1/abs-offline/1-part1.m4b');
  });

  it('returns null when any offline track file is missing so caller falls back to streaming', async () => {
    const { service } = makeAppService({}, [tracks[0]!.contentUrl]);

    expect(await resolveOfflineNarrationTracks(service, tracks)).toBeNull();
  });
});

describe('findOfflineAbsManifest', () => {
  it('finds an intact downloaded ABS audiobook matching (serverId, itemId)', async () => {
    const dir = getAbsOfflineDir('abs-hash');
    const trackPath = `${dir}/1-book.m4b`;
    const { service, files } = makeAppService({}, [trackPath]);
    const manifest = {
      itemId: 'item1',
      duration: 300,
      chapters: [],
      tracks: [
        { index: 1, startOffset: 0, duration: 300, contentUrl: trackPath, mimeType: 'audio/mp4' },
      ],
    };
    files.set(`${dir}/manifest.json`, JSON.stringify(manifest));
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 12345,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });

    expect(await findOfflineAbsManifest(service, 'srv1', 'item1')).toEqual({
      bookHash: 'abs-hash',
      manifest,
    });
  });

  it('returns null when no matching downloaded ABS audiobook exists or track file is missing', async () => {
    const dir = getAbsOfflineDir('abs-hash');
    const { service, files } = makeAppService({}, []);
    files.set(
      `${dir}/manifest.json`,
      JSON.stringify({
        itemId: 'item1',
        duration: 300,
        chapters: [],
        tracks: [{ index: 1, startOffset: 0, duration: 300, contentUrl: `${dir}/1-missing.m4b` }],
      }),
    );
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 12345,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });

    expect(await findOfflineAbsManifest(service, 'srv1', 'item1')).toBeNull();
    expect(await findOfflineAbsManifest(service, 'srv1', 'other-item')).toBeNull();
  });
});
