// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findOfflineAbsManifest,
  loadOfflineNarrationTrack,
  resolveOfflineNarrationTracks,
} from '@/services/audiobook/offlineNarration';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getAbsOfflineDir } from '@/utils/audiobook';

const { getLocalMediaUrlMock, convertFileSrcMock, statMock } = vi.hoisted(() => ({
  getLocalMediaUrlMock: vi.fn(),
  convertFileSrcMock: vi.fn((path: string) => `asset://localhost${path}`),
  statMock: vi.fn(),
}));

vi.mock('@/services/audiobook/mediaProxy', () => ({
  getLocalMediaUrl: getLocalMediaUrlMock,
}));
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcMock,
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  stat: statMock,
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
      openFile: vi.fn(async () => new Blob(['web-audio'], { type: 'audio/mp4' })),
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
  statMock.mockResolvedValue({ size: 1024 });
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

  it('falls back ALL tracks to Books-relative paths on Linux Tauri when only one track returns null from media proxy', async () => {
    getLocalMediaUrlMock
      .mockResolvedValueOnce('http://127.0.0.1:9999/secret/file1')
      .mockResolvedValueOnce(null);
    const { service } = makeAppService(
      { isLinuxApp: true },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved).toEqual([
      { url: 'h1/abs-offline/1-part1.m4b', startOffset: 0, duration: 100 },
      { url: 'h1/abs-offline/2-part2.m4b', startOffset: 100, duration: 200 },
    ]);
    expect(convertFileSrcMock).not.toHaveBeenCalled();
  });

  it('returns Books-relative paths on web for OPFS Blob loading', async () => {
    const { service } = makeAppService(
      { appPlatform: 'web' },
      tracks.map((t) => t.contentUrl),
    );

    const resolved = await resolveOfflineNarrationTracks(service, tracks);

    expect(resolved?.[0]?.url).toBe('h1/abs-offline/1-part1.m4b');
    expect(statMock).not.toHaveBeenCalled();
  });

  it('returns null when any offline track file is missing so caller falls back to streaming', async () => {
    const { service } = makeAppService({}, [tracks[0]!.contentUrl]);

    expect(await resolveOfflineNarrationTracks(service, tracks)).toBeNull();
  });

  it('returns null on Tauri when a track file is 0 bytes or stat fails', async () => {
    const { service } = makeAppService(
      {},
      tracks.map((t) => t.contentUrl),
    );
    statMock.mockResolvedValueOnce({ size: 0 });
    expect(await resolveOfflineNarrationTracks(service, tracks)).toBeNull();

    statMock.mockRejectedValueOnce(new Error('EACCES'));
    expect(await resolveOfflineNarrationTracks(service, tracks)).toBeNull();
  });

  it('returns null when track timeline metadata is invalid', async () => {
    const { service } = makeAppService(
      {},
      tracks.map((t) => t.contentUrl),
    );
    expect(
      await resolveOfflineNarrationTracks(service, [{ ...tracks[0]!, duration: 0 }]),
    ).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(service, [{ ...tracks[0]!, startOffset: -1 }]),
    ).toBeNull();
    expect(
      await resolveOfflineNarrationTracks(service, [{ ...tracks[0]!, contentUrl: '' }]),
    ).toBeNull();
  });
});

describe('loadOfflineNarrationTrack', () => {
  it('reads binary bytes via readFile on Tauri so Linux avoids 0-byte virtual NativeFile', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const { service } = makeAppService({
      appPlatform: 'tauri',
      readFile: vi.fn(async () => bytes),
    });

    const blob = await loadOfflineNarrationTrack(service, 'h1/abs-offline/1-part1.m4b');

    expect(service.readFile).toHaveBeenCalledWith('h1/abs-offline/1-part1.m4b', 'Books', 'binary');
    expect(service.openFile).not.toHaveBeenCalled();
    expect(blob.size).toBe(4);
    expect(blob.type).toBe('audio/mp4');
  });

  it('uses openFile on Web/OPFS', async () => {
    const { service } = makeAppService({ appPlatform: 'web' });

    const blob = await loadOfflineNarrationTrack(service, 'h1/abs-offline/1-part1.m4b');

    expect(service.openFile).toHaveBeenCalledWith('h1/abs-offline/1-part1.m4b', 'Books');
    expect(blob.size).toBeGreaterThan(0);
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

  it('returns null when no matching downloaded ABS audiobook exists, track is missing, or manifest is malformed', async () => {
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

    files.set(`${dir}/manifest.json`, JSON.stringify({ itemId: 'item1', tracks: 'invalid' }));
    expect(await findOfflineAbsManifest(service, 'srv1', 'item1')).toBeNull();
  });
});
