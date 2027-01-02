// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrimmoryRequestError } from '@/services/grimmory/GrimmoryClient';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { eventDispatcher } from '@/utils/event';
import { RemoteFile } from '@/utils/file';

const h = vi.hoisted(() => ({
  env: {
    envConfig: {},
    appService: {
      writeFile: vi.fn(async (..._args: unknown[]) => {}),
      deleteFile: vi.fn(async (..._args: unknown[]) => {}),
      resolveFilePath: async (path: string) => `/cache/${path}`,
    },
  },
  isTauri: false,
  localPath: null as string | null,
  getLibraries: vi.fn(),
  uploadBookToGrimmory: vi.fn(),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string>) =>
    key.replace(/{{(\w+)}}/g, (_, name: string) => options?.[name] ?? ''),
}));
vi.mock('@/services/grimmory/GrimmoryClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/grimmory/GrimmoryClient')>()),
  GrimmoryClient: class {
    getLibraries = h.getLibraries;
  },
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => h.isTauri,
}));
vi.mock('@/services/sync/file/appLocalStore', () => ({
  createAppLocalStore: () => ({
    resolveLocalBookPath: async () => (h.localPath ? { path: h.localPath, size: 4 } : null),
  }),
}));
vi.mock('@/services/grimmory/upload', () => ({ uploadBookToGrimmory: h.uploadBookToGrimmory }));

import GrimmoryUploadDialog from '@/app/reader/components/grimmory/GrimmoryUploadDialog';

const novels = { id: 1, name: 'Novels', watch: true, paths: [{ id: 10, path: '/books/novels' }] };
const comics = { id: 2, name: 'Comics', watch: false, paths: [{ id: 20, path: '/books/comics' }] };
const file = new File(['text'], 'stored.epub');
const onClose = vi.fn();
const syncBook = vi.fn();
let toasts: string[] = [];
const recordToast = (event: CustomEvent) => void toasts.push(event.detail.message);
const open = () =>
  act(async () => void render(<GrimmoryUploadDialog bookKey='h-1' onClose={onClose} />));

beforeEach(() => {
  vi.clearAllMocks();
  toasts = [];
  Object.assign(h, { isTauri: false, localPath: null });
  h.getLibraries.mockResolvedValue([novels]);
  h.uploadBookToGrimmory.mockResolvedValue(true);
  const book = { hash: 'h', title: 'A Book', format: 'EPUB' };
  useBookDataStore.setState({ booksData: { h: { id: 'h', book, file } } } as never);
  const grimmory = { enabled: true, serverUrl: 'http://g', username: 'u', password: 'p' };
  useSettingsStore.setState({ settings: { grimmory } as SystemSettings });
  eventDispatcher.on('toast', recordToast);
  eventDispatcher.on('sync-book-progress', syncBook);
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('toast', recordToast);
  eventDispatcher.off('sync-book-progress', syncBook);
});

describe('GrimmoryUploadDialog (#10186)', () => {
  it('uploads right away when there is one place to put it, then syncs the book', async () => {
    await open();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.uploadBookToGrimmory).toHaveBeenCalledWith(
      expect.objectContaining({
        account: 'http://g|u',
        book: { hash: 'h', fileSize: file.size, titles: ['A Book', undefined] },
        file: { name: 'A Book.epub', source: file },
        target: { libraryId: 1, pathId: 10, isWatched: true },
      }),
    );
    expect(toasts).toEqual(['Uploading book…', 'Book uploaded: A Book']);
    expect(syncBook).toHaveBeenCalledTimes(1);
    expect(syncBook.mock.calls[0]![0].detail).toEqual({ bookKey: 'h-1' });
    expect(onClose).toHaveBeenCalled();
  });

  it('asks which library otherwise, and names the folder where a library has several', async () => {
    const paths = [...comics.paths, { id: 21, path: '/books/manga' }];
    h.getLibraries.mockResolvedValue([novels, { ...comics, paths }]);
    await open();
    expect(h.uploadBookToGrimmory).not.toHaveBeenCalled();
    expect(screen.queryByText('/books/novels')).toBeNull();
    await act(async () => void fireEvent.click(screen.getByText('/books/manga')));
    expect(h.uploadBookToGrimmory.mock.calls[0]![0].target).toEqual({
      libraryId: 2,
      pathId: 21,
      isWatched: false,
    });
  });

  it('sends the text of a book that is read from another server', async () => {
    const read = async () => new Response('streamed', { status: 206 });
    const remote = new RemoteFile('https://shelf.example.com/1', 'a.epub', '', 0, read);
    vi.spyOn(remote, 'arrayBuffer').mockResolvedValue(new TextEncoder().encode('streamed').buffer);
    useBookDataStore.setState(({ booksData }) => ({
      booksData: { h: { ...booksData['h']!, file: remote } },
    }));
    await open();
    const { source } = h.uploadBookToGrimmory.mock.calls[0]![0].file;
    // The form takes what the file object holds, which is nothing for a remote one.
    expect(source.size).toBe('streamed'.length);
  });

  it('streams the file from disk in the apps', async () => {
    Object.assign(h, { isTauri: true, localPath: '/books/h/book.epub' });
    await open();
    expect(h.uploadBookToGrimmory.mock.calls[0]![0].file.source).toBe('/books/h/book.epub');
    expect(h.env.appService.writeFile).not.toHaveBeenCalled();
  });

  it('copies a book opened from another app to the disk, and removes the copy', async () => {
    h.isTauri = true;
    h.uploadBookToGrimmory.mockImplementation(async () => {
      expect(h.env.appService.deleteFile).not.toHaveBeenCalled();
      throw new TypeError('offline');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await open();
    const [name, base, content] = h.env.appService.writeFile.mock.calls[0]!;
    expect([base, content]).toEqual(['Cache', file]);
    expect(h.uploadBookToGrimmory.mock.calls[0]![0].file.source).toBe(`/cache/${name}`);
    expect(h.env.appService.deleteFile).toHaveBeenCalledWith(name, 'Cache');
  });

  it('says so when Grimmory has the file but not yet the book', async () => {
    h.uploadBookToGrimmory.mockResolvedValue(false);
    await open();
    expect(toasts.at(-1)).toMatch(/^Book uploaded\. .*scan/);
    expect(syncBook).not.toHaveBeenCalled();
  });

  it.each([
    [new GrimmoryRequestError(403, 'Access denied.'), /not allowed to upload/],
    [
      new GrimmoryRequestError(409, 'File already exists'),
      /upload book: A Book\nFile already exists/,
    ],
    [new TypeError('Failed to fetch'), /upload book: A Book\nFailed to fetch/],
  ])('says why it failed: %s', async (error, message) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.uploadBookToGrimmory.mockRejectedValue(error);
    await open();
    expect(toasts.at(-1)).toMatch(message);
    expect(syncBook).not.toHaveBeenCalled();
  });

  it('says so when the libraries cannot be loaded, or there are none', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.getLibraries.mockRejectedValueOnce(new Error('503'));
    await open();
    h.getLibraries.mockResolvedValueOnce([]);
    await open();
    expect(toasts).toEqual([
      'Failed to load libraries from the server.',
      'No book libraries found on this server.',
    ]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
