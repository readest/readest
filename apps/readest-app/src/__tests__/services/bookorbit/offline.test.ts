// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  downloadBookOrbitForOffline,
  findBookOrbitOfflineManifest,
  loadBookOrbitOfflineManifest,
  removeBookOrbitOffline,
} from '@/services/bookorbit/offline';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getBookOrbitOfflineDir } from '@/utils/audiobook';

const {
  getManifestMock,
  refreshAccessTokenMock,
  downloadFileMock,
  renameMock,
  statMock,
  mockClient,
} = vi.hoisted(() => {
  const getManifestMock = vi.fn();
  const refreshAccessTokenMock = vi.fn();
  const downloadFileMock = vi.fn();
  const renameMock = vi.fn();
  const statMock = vi.fn();
  const mockClient = {
    serverUrl: 'https://bookorbit.local',
    accessToken: 'tok1',
    allowSelfSignedCert: true,
    server: {
      serverUrl: 'https://bookorbit.local',
      customHeaders: { 'X-Custom': 'yes' },
    },
    getManifest: getManifestMock,
    refreshAccessToken: refreshAccessTokenMock,
  };
  return {
    getManifestMock,
    refreshAccessTokenMock,
    downloadFileMock,
    renameMock,
    statMock,
    mockClient,
  };
});

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => mockClient,
}));
vi.mock('@/libs/storage', () => ({ downloadFile: downloadFileMock }));
vi.mock('@tauri-apps/plugin-fs', () => ({ rename: renameMock, stat: statMock }));

const sampleManifest: BookOrbitManifest = {
  schema: 'bookorbit.audiobook-manifest',
  schemaVersion: 2,
  revision: 'rev-1',
  book: { id: 42, title: 'Dune', authors: ['Frank Herbert'], narrators: ['Scott Brick'] },
  assets: [
    {
      assetId: 'asset-2',
      sequence: 2,
      format: 'm4b',
      durationMs: 20_000,
      sizeBytes: 300,
      etag: 'e2',
    },
    {
      assetId: 'asset-1',
      sequence: 1,
      format: 'm4b',
      durationMs: 10_000,
      sizeBytes: 100,
      etag: 'e1',
    },
  ],
  chapters: [
    {
      id: 'ch_1',
      title: 'Chapter 1',
      assetId: 'asset-1',
      sequence: 1,
      startMs: 0,
      endMs: 10_000,
      assetOffsetMs: 0,
    },
    {
      id: 'ch_2',
      title: 'Chapter 2',
      assetId: 'asset-2',
      sequence: 2,
      startMs: 10_000,
      endMs: 30_000,
      assetOffsetMs: 0,
    },
  ],
};

const makeAppService = (existing: string[] = [], appPlatform: 'tauri' | 'web' = 'tauri') => {
  const files = new Map<string, string>();
  const existingSet = new Set(existing);
  return {
    files,
    existingSet,
    service: {
      appPlatform,
      exists: vi.fn(async (path: string) => existingSet.has(path) || files.has(path)),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
      createDir: vi.fn(async () => {}),
      writeFile: vi.fn(async (path: string, _base: string, content: string) => {
        files.set(path, content);
      }),
      readFile: vi.fn(async (path: string) => {
        if (!files.has(path)) throw new Error('not found');
        return files.get(path)!;
      }),
      deleteFile: vi.fn(async (path: string) => {
        files.delete(path);
        existingSet.delete(path);
      }),
      deleteDir: vi.fn(async () => {}),
    } as unknown as AppService,
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  mockClient.accessToken = 'tok1';
  mockClient.allowSelfSignedCert = true;
  getManifestMock.mockResolvedValue(sampleManifest);
  refreshAccessTokenMock.mockImplementation(async () => {
    mockClient.accessToken = 'tok2';
  });
  downloadFileMock.mockResolvedValue({});
  renameMock.mockResolvedValue(undefined);
  statMock.mockImplementation(async (path: string) => ({
    size: path.includes('2-asset-2') ? 300 : 100,
  }));
  useLibraryStore.setState({ library: [], libraryLoaded: true });
});

describe('downloadBookOrbitForOffline', () => {
  it('streams every track to a unique .part file, verifies size, renames atomically, and writes manifest last', async () => {
    const { service, files } = makeAppService();
    const progress = vi.fn();
    downloadFileMock
      .mockResolvedValueOnce({ 'Content-Length': '100' })
      .mockImplementationOnce(async ({ onProgress }) => {
        onProgress({ progress: 150, total: 300, transferSpeed: 10 });
        return { 'content-length': '300' };
      });

    const result = await downloadBookOrbitForOffline(service, 'epub-hash', 42, progress);

    const dir = getBookOrbitOfflineDir('epub-hash');
    const track1 = `${dir}/1-asset-1.m4b`;
    const track2 = `${dir}/2-asset-2.m4b`;

    expect(service.createDir).toHaveBeenCalledWith(dir, 'Books', true);
    const dst1 = downloadFileMock.mock.calls[0]![0].dst as string;
    const dst2 = downloadFileMock.mock.calls[1]![0].dst as string;
    expect(downloadFileMock.mock.calls[0]![0].url).toBe(
      'https://bookorbit.local/api/v1/audiobooks/42/assets/asset-1/content',
    );
    expect(downloadFileMock.mock.calls[1]![0].url).toBe(
      'https://bookorbit.local/api/v1/audiobooks/42/assets/asset-2/content',
    );
    expect(dst1).toMatch(new RegExp(`^/books/${track1}\\.[^/]+\\.part$`));
    expect(dst2).toMatch(new RegExp(`^/books/${track2}\\.[^/]+\\.part$`));
    expect(downloadFileMock.mock.calls[0]![0]).toMatchObject({
      headers: { 'X-Custom': 'yes', Authorization: 'Bearer tok1' },
      skipSslVerification: true,
    });
    expect(renameMock.mock.calls).toEqual([
      [dst1, `/books/${track1}`],
      [dst2, `/books/${track2}`],
    ]);

    const manifest = JSON.parse(files.get(`${dir}/manifest.json`)!);
    expect(manifest).toEqual(result);
    expect(manifest).toMatchObject({
      bookId: 42,
      revision: 'rev-1',
      duration: 30,
      assetIds: ['asset-1', 'asset-2'],
    });
    expect(manifest.tracks.map((t: { contentUrl: string }) => t.contentUrl)).toEqual([
      track1,
      track2,
    ]);
    // Manifest is written strictly after the last rename.
    expect(vi.mocked(service.writeFile).mock.invocationCallOrder[0]).toBeGreaterThan(
      renameMock.mock.invocationCallOrder[1]!,
    );
    expect(progress).toHaveBeenCalledWith({ progress: 250, total: 400, transferSpeed: 10 });
  });

  it('mints an access token before downloading when none is cached', async () => {
    mockClient.accessToken = '';
    const { service } = makeAppService();

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    expect(refreshAccessTokenMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock.mock.calls[0]![0].headers).toMatchObject({
      Authorization: 'Bearer tok2',
    });
  });

  it('refreshes an expired token on 401 and retries the track once', async () => {
    const { service } = makeAppService();
    downloadFileMock.mockRejectedValueOnce(new Error('request failed with status code 401'));

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    expect(refreshAccessTokenMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock).toHaveBeenCalledTimes(3);
    expect(downloadFileMock.mock.calls[1]![0].headers).toMatchObject({
      Authorization: 'Bearer tok2',
    });
  });

  it('does not retry on 401 when refreshAccessToken does not change the token (e.g. static API key)', async () => {
    const { service } = makeAppService();
    refreshAccessTokenMock.mockResolvedValue(undefined);
    downloadFileMock.mockRejectedValueOnce(new Error('request failed with status code 401'));

    await expect(downloadBookOrbitForOffline(service, 'epub-hash', 42)).rejects.toThrow(
      'status code 401',
    );
    expect(refreshAccessTokenMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock).toHaveBeenCalledTimes(1);
  });

  it('rejects 0-byte or truncated .part files and deletes them without renaming', async () => {
    const { service, files } = makeAppService();
    statMock.mockResolvedValueOnce({ size: 0 });

    await expect(downloadBookOrbitForOffline(service, 'epub-hash', 42)).rejects.toThrow(/empty/i);
    expect(renameMock).not.toHaveBeenCalled();
    expect(service.deleteFile).toHaveBeenCalledTimes(1);
    expect(files.size).toBe(0);

    vi.clearAllMocks();
    downloadFileMock.mockResolvedValueOnce({ 'Content-Length': '500' });
    statMock.mockResolvedValueOnce({ size: 100 });
    await expect(downloadBookOrbitForOffline(service, 'epub-hash', 42)).rejects.toThrow(
      /size mismatch/i,
    );
    expect(renameMock).not.toHaveBeenCalled();
    expect(service.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent downloads for the same bookHash', async () => {
    const { service } = makeAppService();
    let release!: () => void;
    downloadFileMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );

    const p1 = downloadBookOrbitForOffline(service, 'epub-hash', 42);
    const p2 = downloadBookOrbitForOffline(service, 'epub-hash', 42);
    await vi.waitFor(() => expect(downloadFileMock).toHaveBeenCalledTimes(1));
    release();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(getManifestMock).toHaveBeenCalledTimes(1);
  });

  it('clears stale offline files when the manifest revision changes', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const { service, files } = makeAppService([dir]);
    files.set(
      `${dir}/manifest.json`,
      JSON.stringify({
        bookId: 42,
        revision: 'rev-old',
        duration: 10,
        chapters: [],
        assetIds: ['old'],
        tracks: [],
      }),
    );

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    expect(service.deleteDir).toHaveBeenCalledWith(dir, 'Books', true);
  });

  it('skips tracks already downloaded by an earlier attempt', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const { service } = makeAppService([`${dir}/1-asset-1.m4b`]);

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock.mock.calls[0]![0].url).toBe(
      'https://bookorbit.local/api/v1/audiobooks/42/assets/asset-2/content',
    );
  });

  it('re-downloads a 0-byte existing track on retry while skipping valid non-empty tracks', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const track1 = `${dir}/1-asset-1.m4b`;
    const track2 = `${dir}/2-asset-2.m4b`;
    const { service } = makeAppService([track1, track2]);
    service.stats = vi.fn(async (path: string) => ({ size: path === track1 ? 100 : 0 }) as never);

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock.mock.calls[0]![0].url).toBe(
      'https://bookorbit.local/api/v1/audiobooks/42/assets/asset-2/content',
    );
  });

  it('sanitizes and caps server-supplied assetId and format against path traversal and overlong names', async () => {
    const { service } = makeAppService();
    getManifestMock.mockResolvedValue({
      ...sampleManifest,
      assets: [
        {
          assetId: `../../escape/${'a'.repeat(300)}`,
          sequence: 1,
          format: '../mp3',
          durationMs: 10_000,
          sizeBytes: 100,
          etag: 'e1',
        },
      ],
    });

    await downloadBookOrbitForOffline(service, 'epub-hash', 42);

    const dst = downloadFileMock.mock.calls[0]![0].dst as string;
    const basename = dst.split('/').pop()!;
    expect(dst.startsWith(`/books/${getBookOrbitOfflineDir('epub-hash')}/1-`)).toBe(true);
    expect(dst).not.toContain('..');
    expect(basename).toMatch(/\.mp3\.[^/]+\.part$/);
    expect(new TextEncoder().encode(basename).length).toBeLessThan(255);
  });

  it('cleans up .part file on download error and writes no manifest', async () => {
    const { service, files } = makeAppService();
    downloadFileMock.mockRejectedValueOnce(new Error('network error'));

    await expect(downloadBookOrbitForOffline(service, 'epub-hash', 42)).rejects.toThrow(
      'network error',
    );

    const dir = getBookOrbitOfflineDir('epub-hash');
    expect(service.deleteFile).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^${dir}/1-asset-1\\.m4b\\.[^/]+\\.part$`)),
      'Books',
    );
    expect(files.size).toBe(0);
  });

  it('cleans up .part and skips rename when aborted mid-track without writing a manifest', async () => {
    const { service, files } = makeAppService();
    const controller = new AbortController();
    downloadFileMock.mockImplementationOnce(async () => {
      controller.abort();
      return {};
    });

    await expect(
      downloadBookOrbitForOffline(service, 'epub-hash', 42, undefined, controller.signal),
    ).rejects.toThrow('Download cancelled');

    const dir = getBookOrbitOfflineDir('epub-hash');
    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(renameMock).not.toHaveBeenCalled();
    expect(service.deleteFile).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^${dir}/1-asset-1\\.m4b\\.[^/]+\\.part$`)),
      'Books',
    );
    expect(files.size).toBe(0);
  });
});

describe('loadBookOrbitOfflineManifest & findBookOrbitOfflineManifest', () => {
  it('returns null when missing or corrupt JSON', async () => {
    const { service, files } = makeAppService();
    expect(await loadBookOrbitOfflineManifest(service, 'epub-hash')).toBeNull();

    files.set(`${getBookOrbitOfflineDir('epub-hash')}/manifest.json`, '{invalid');
    expect(await loadBookOrbitOfflineManifest(service, 'epub-hash')).toBeNull();
  });

  it('prefers preferredBookHash and falls back to matching library BookOrbit audiobook', async () => {
    const dir = getBookOrbitOfflineDir('audio-hash');
    const trackPath = `${dir}/1-asset-1.m4b`;
    const { service, files } = makeAppService([trackPath]);
    const manifest = {
      bookId: 42,
      revision: 'rev-1',
      duration: 10,
      chapters: [],
      assetIds: ['asset-1'],
      tracks: [
        { index: 0, startOffset: 0, duration: 10, contentUrl: trackPath, mimeType: 'audio/mp4' },
      ],
    };
    files.set(`${dir}/manifest.json`, JSON.stringify(manifest));
    useLibraryStore.setState({
      library: [
        { hash: 'audio-hash', format: 'BOOKORBIT', filePath: 'bookorbit://42' } as unknown as Book,
      ],
      libraryLoaded: true,
    });

    const found = await findBookOrbitOfflineManifest(service, 42, 'epub-hash');
    expect(found).toEqual({ bookHash: 'audio-hash', manifest });

    // When both preferredBookHash and a library BookOrbit entry have intact manifests,
    // preferredBookHash wins.
    const epubDir = getBookOrbitOfflineDir('epub-hash');
    const epubTrackPath = `${epubDir}/1-asset-1.m4b`;
    const epubManifest = {
      ...manifest,
      tracks: [{ ...manifest.tracks[0]!, contentUrl: epubTrackPath }],
    };
    const both = makeAppService([trackPath, epubTrackPath]);
    both.files.set(`${dir}/manifest.json`, JSON.stringify(manifest));
    both.files.set(`${epubDir}/manifest.json`, JSON.stringify(epubManifest));
    expect(await findBookOrbitOfflineManifest(both.service, 42, 'epub-hash')).toEqual({
      bookHash: 'epub-hash',
      manifest: epubManifest,
    });
  });

  it('returns null when a manifest track file is missing on disk', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const { service, files } = makeAppService([]);
    files.set(
      `${dir}/manifest.json`,
      JSON.stringify({
        bookId: 42,
        revision: 'rev-1',
        duration: 10,
        chapters: [],
        assetIds: ['asset-1'],
        tracks: [{ index: 0, startOffset: 0, duration: 10, contentUrl: `${dir}/1-missing.m4b` }],
      }),
    );

    expect(await findBookOrbitOfflineManifest(service, 42, 'epub-hash')).toBeNull();
  });

  it('returns null when a manifest track file is 0 bytes according to appService.stats', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const trackPath = `${dir}/1-empty.m4b`;
    const { service, files } = makeAppService([trackPath]);
    service.stats = vi.fn(async () => ({ size: 0 }) as never);
    files.set(
      `${dir}/manifest.json`,
      JSON.stringify({
        bookId: 42,
        revision: 'rev-1',
        duration: 10,
        chapters: [],
        assetIds: ['asset-1'],
        tracks: [{ index: 0, startOffset: 0, duration: 10, contentUrl: trackPath }],
      }),
    );

    expect(await findBookOrbitOfflineManifest(service, 42, 'epub-hash')).toBeNull();
  });
});

describe('removeBookOrbitOffline', () => {
  it('deletes the offline directory when it exists and skips when absent', async () => {
    const dir = getBookOrbitOfflineDir('epub-hash');
    const { service, existingSet } = makeAppService([dir]);

    await removeBookOrbitOffline(service, 'epub-hash');
    expect(service.deleteDir).toHaveBeenCalledWith(dir, 'Books', true);

    vi.clearAllMocks();
    existingSet.clear();
    await removeBookOrbitOffline(service, 'epub-hash');
    expect(service.deleteDir).not.toHaveBeenCalled();
  });
});
