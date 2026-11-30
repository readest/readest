// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Uint8ArrayWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { downloadOpdsArchiveForOffline } from '@/services/opds/archiveOffline';

const mocks = vi.hoisted(() => ({
  fetchArchive: vi.fn<typeof fetch>(),
  resolve: vi.fn(),
  open: vi.fn(),
  rename: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-fs')>()),
  open: mocks.open,
  rename: mocks.rename,
}));
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  getOPDSDirectFetchOptions: () => undefined,
  prepareOPDSDownload: async () => ({ headers: {}, webFetch: mocks.fetchArchive }),
}));
vi.mock('@/services/opds/archiveTransport', () => ({
  createOPDSArchiveTransport: () => mocks.fetchArchive,
}));
vi.mock('@/services/opds/archiveHistory', () => ({ resolveOpdsArchiveSource: mocks.resolve }));

const book: Book = {
  hash: 'existing-book',
  format: 'CBZ',
  title: 'Streamed comic',
  author: 'Fixture author',
  createdAt: 1,
  updatedAt: 2,
};
const url = 'https://catalog.example/comic.cbz';
const catalog = { id: 'test-catalog', name: 'Test catalog', url: 'https://catalog.example/opds' };

const goodArchive = async () => {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await zip.add('001.png', new TextReader('First page'));
  return zip.close();
};

const makeService = () => ({
  appPlatform: 'web' as const,
  createDir: vi.fn(async () => {}),
  exists: vi.fn(async () => false),
  writeFile: vi.fn(async (_path: string, _base: string, _file: File) => {}),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue({ url, catalog });
});

describe('saving an opened OPDS archive', () => {
  it('shares an active transfer and saves bytes under the existing library hash', async () => {
    const original = await goodArchive();
    mocks.fetchArchive.mockResolvedValue(new Response(original));
    const service = makeService();
    const signal = new AbortController().signal;
    const manualProgress = vi.fn();
    const queueProgress = vi.fn();
    const app = service as unknown as AppService;
    const first = downloadOpdsArchiveForOffline(app, book, manualProgress, signal);
    expect(downloadOpdsArchiveForOffline(app, book, queueProgress, signal)).toBe(first);
    await first;

    expect(manualProgress).toHaveBeenCalled();
    expect(queueProgress.mock.calls).toEqual(manualProgress.mock.calls);
    expect(mocks.fetchArchive).toHaveBeenCalledTimes(1);
    expect(service.writeFile).toHaveBeenCalledTimes(1);
    const [path, base, file] = service.writeFile.mock.calls[0]!;
    expect(path).toBe('existing-book/Streamed comic.cbz');
    expect(base).toBe('Books');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(original);
  });

  it('validates a native temporary archive with its CBZ extension before promoting it', async () => {
    const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await zip.add('001.png', new TextReader('First page'));
    await zip.add('README.txt', new TextReader('Source credits'));
    const original = await zip.close();
    mocks.fetchArchive.mockResolvedValue(new Response(original));
    mocks.open.mockResolvedValue({
      write: async (bytes: Uint8Array) => bytes.length,
      close: async () => {},
    });
    const service = {
      ...makeService(),
      appPlatform: 'tauri',
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
      openFile: vi.fn(async (path: string) => new File([original], path.split('/').pop()!)),
      deleteDir: vi.fn(async () => {}),
    };
    const signal = new AbortController().signal;
    await downloadOpdsArchiveForOffline(service as unknown as AppService, book, undefined, signal);

    expect(service.openFile).toHaveBeenCalledWith(expect.stringMatching(/\.cbz$/), 'Books');
    expect(mocks.rename).toHaveBeenCalledWith(
      expect.stringMatching(/offline-download-.*\.cbz$/),
      '/books/existing-book/Streamed comic.cbz',
    );
    expect(service.deleteDir).toHaveBeenCalledOnce();
  });

  it('keeps a saved file until a requested replacement is valid', async () => {
    const service = makeService();
    service.exists.mockResolvedValue(true);
    mocks.fetchArchive.mockResolvedValue(new Response('sign in to continue'));
    const signal = new AbortController().signal;
    const save = (replace = false) =>
      downloadOpdsArchiveForOffline(
        service as unknown as AppService,
        book,
        undefined,
        signal,
        replace,
      );

    await save();
    expect(mocks.fetchArchive).not.toHaveBeenCalled();
    await expect(save(true)).rejects.toThrow();
    expect(service.writeFile).not.toHaveBeenCalled();
  });
});
