// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import {
  canRestoreOpdsArchive,
  downloadOpdsArchiveForOffline,
} from '@/services/opds/archiveOffline';

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  download: vi.fn(),
  fallback: vi.fn(),
  rangeFetch: vi.fn(),
}));

vi.mock('@/services/environment', () => ({ isWebAppPlatform: () => true }));
vi.mock('@/app/opds/utils/opdsReq', () => ({
  getOPDSWebRequestOptions: () => ({ mode: 'same-origin', credentials: 'omit' }),
}));
vi.mock('@/libs/storage', () => ({ downloadFile: vi.fn() }));
vi.mock('@/services/opds/archiveHistory', () => ({ resolveOpdsArchiveSource: mocks.source }));
vi.mock('@/services/opds/archiveStream', () => ({
  canStreamOpdsArchive: () => true,
  createOpdsArchiveFetcher: () => mocks.rangeFetch,
}));
vi.mock('@/services/opds/audioStream', () => ({
  resolveOpdsAudioAuth: vi.fn(),
  trackAllowsSelfSignedCert: vi.fn(),
  trackHeaders: () => ({ Accept: '*/*' }),
}));
vi.mock('@/services/opds/download', () => ({ downloadOpdsWebFile: mocks.download }));
vi.mock('@/utils/book', () => ({
  getDir: (book: Book) => book.hash,
  getLocalBookFilename: (book: Book) => `${book.hash}/Comic.cbz`,
}));
vi.mock('@/utils/transfer', () => ({ webDownload: mocks.fallback }));

const url = 'https://catalog.example/opds/comic.cbz';
const book: Book = {
  hash: 'archive',
  format: 'CBZ',
  title: 'Comic',
  author: '',
  createdAt: 1,
  updatedAt: 1,
};
const makeApp = () => ({
  createDir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.source.mockResolvedValue({ url, catalog: { id: 'catalog' } });
});

it('keeps the staging file until the managed copy is saved', async () => {
  const file = new File(['comic'], 'staging.cbz');
  const release = vi.fn(async () => undefined);
  const app = makeApp();
  app.writeFile.mockImplementation(async () => {
    expect(release).not.toHaveBeenCalled();
  });
  mocks.download.mockResolvedValue({ file, release });
  const controller = new AbortController();

  await downloadOpdsArchiveForOffline(
    app as unknown as AppService,
    book,
    vi.fn(),
    controller.signal,
  );

  expect(app.writeFile).toHaveBeenCalledWith('archive/Comic.cbz', 'Books', file);
  expect(mocks.download).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ request: expect.objectContaining({ signal: controller.signal }) }),
  );
  expect(release).toHaveBeenCalledOnce();
  expect(mocks.fallback).not.toHaveBeenCalled();
});

it('releases a staging file when saving fails', async () => {
  const release = vi.fn(async () => undefined);
  const app = makeApp();
  app.writeFile.mockRejectedValue(new Error('Disk full'));
  mocks.download.mockResolvedValue({ file: new File(['comic'], 'staging.cbz'), release });

  await expect(
    downloadOpdsArchiveForOffline(
      app as unknown as AppService,
      book,
      vi.fn(),
      new AbortController().signal,
    ),
  ).rejects.toThrow('Disk full');

  expect(release).toHaveBeenCalledOnce();
});

it('keeps the local copy eligible for removal only while the stream still opens', async () => {
  const cancel = vi.fn();
  mocks.rangeFetch.mockResolvedValueOnce({ body: { cancel } }).mockRejectedValueOnce(new Error());

  await expect(canRestoreOpdsArchive(book)).resolves.toBe(true);
  expect(mocks.rangeFetch).toHaveBeenCalledWith(url, { headers: { Range: 'bytes=0-0' } });
  expect(cancel).toHaveBeenCalledOnce();
  await expect(canRestoreOpdsArchive(book)).resolves.toBe(false);
});
