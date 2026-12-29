// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  exportBook,
  getBookFileSize,
  isBookAvailable,
  loadBookContent,
} from '@/services/bookService';
import { resolveBookContentSource } from '@/services/bookContent';
import { deleteBook } from '@/services/cloudService';
import { useABSServerStore } from '@/store/absServerStore';
import { getLocalBookFilename } from '@/utils/book';
import type { Book } from '@/types/book';
import type { BaseDir, FileSystem } from '@/types/system';

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'bookhash',
    format: 'EPUB',
    title: 'sample',
    author: 'Author',
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    downloadedAt: 1,
    ...overrides,
  };
}

function makeFs(options: {
  existing?: Array<[string, BaseDir]>;
  files?: Record<string, File>;
}): FileSystem {
  const existing = new Set((options.existing ?? []).map(([path, base]) => `${base}:${path}`));
  const files = options.files ?? {};
  return {
    resolvePath: vi.fn(),
    getURL: vi.fn(),
    getBlobURL: vi.fn(),
    getImageURL: vi.fn(),
    openFile: vi.fn(async (path: string, base: BaseDir) => {
      const file = files[`${base}:${path}`];
      if (!file) throw new Error(`missing ${base}:${path}`);
      return file;
    }),
    copyFile: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    removeFile: vi.fn(),
    readDir: vi.fn().mockResolvedValue([]),
    createDir: vi.fn(),
    removeDir: vi.fn(),
    exists: vi.fn(async (path: string, base: BaseDir) => existing.has(`${base}:${path}`)),
    stats: vi.fn(),
    getPrefix: vi.fn(),
  };
}

describe('book content source resolution', () => {
  test('getBookFileSize reads external in-place sources when no managed copy exists', async () => {
    const book = makeBook({ filePath: '/Users/me/Library/sample.epub' });
    const fs = makeFs({
      existing: [[book.filePath!, 'None']],
      files: {
        'None:/Users/me/Library/sample.epub': new File(['external content'], 'sample.epub'),
      },
    });

    await expect(getBookFileSize(fs, book)).resolves.toBe('external content'.length);
    expect(fs.openFile).toHaveBeenCalledWith('/Users/me/Library/sample.epub', 'None');
  });

  test('releases the temporary copy opened to measure a content URI', async () => {
    const bytes = await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url));
    const uri = 'content://com.android.providers.downloads.documents/document/12';
    const copy = Object.assign(new File([new Uint8Array(bytes)], 'Alice.epub'), {
      close: vi.fn(),
      discardTemporaryCopy: vi.fn(),
    });
    const fs = makeFs({ files: { [`None:${uri}`]: copy } });

    await expect(getBookFileSize(fs, makeBook({ filePath: uri }))).resolves.toBe(bytes.length);
    expect(copy.close).toHaveBeenCalledOnce();
    expect(copy.discardTemporaryCopy).toHaveBeenCalledOnce();
  });

  test('exports a renamed book through the native save dialog without a temporary copy', async () => {
    const bytes = await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url));
    const book = makeBook({ sourceTitle: 'Alice', title: 'My Alice' });
    const path = getLocalBookFilename(book);
    const file = new File([new Uint8Array(bytes)], 'Alice.epub', { type: 'application/epub+zip' });
    const fs = makeFs({ existing: [[path, 'Books']], files: { [`Books:${path}`]: file } });
    const copyFile = vi.fn();
    const saveFile = vi.fn().mockResolvedValue(true);

    await exportBook(fs, book, {
      appPlatform: 'tauri',
      isIOSApp: false,
      resolveFilePath: async () => path,
      copyFile,
      saveFile,
    });

    expect(copyFile).not.toHaveBeenCalled();
    expect(saveFile).toHaveBeenCalledWith('My Alice.epub', expect.any(ArrayBuffer), {
      mimeType: file.type,
    });
    expect(Buffer.from(saveFile.mock.calls[0]![1]).equals(bytes)).toBe(true);
  });

  test('exports the external file on iOS when the managed copy is missing', async () => {
    const bytes = await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url));
    const book = makeBook({ filePath: '/Users/me/Library/sample.epub' });
    const fs = makeFs({
      existing: [[book.filePath!, 'None']],
      files: {
        'None:/Users/me/Library/sample.epub': new File([new Uint8Array(bytes)], 'sample.epub', {
          type: 'application/epub+zip',
        }),
      },
    });
    const resolveFilePath = vi.fn(async (path: string, base: BaseDir) => `${base}:${path}`);
    const copyFile = vi.fn();
    const saveFile = vi.fn().mockResolvedValue(true);

    await exportBook(fs, book, {
      appPlatform: 'tauri',
      isIOSApp: true,
      resolveFilePath,
      copyFile,
      saveFile,
    });

    expect(resolveFilePath).toHaveBeenCalledWith('/Users/me/Library/sample.epub', 'None');
    expect(resolveFilePath).not.toHaveBeenCalledWith(getLocalBookFilename(book), 'Books');
    expect(copyFile).not.toHaveBeenCalled();
    expect(saveFile).toHaveBeenCalledWith('sample.epub', expect.any(ArrayBuffer), {
      filePath: 'None:/Users/me/Library/sample.epub',
      mimeType: 'application/epub+zip',
    });
  });

  test('isBookAvailable treats PSE streams as available content sources', async () => {
    const book = makeBook({ format: 'CBZ', url: 'pse://encoded-stream' });
    const fs = makeFs({});

    await expect(isBookAvailable(fs, book)).resolves.toBe(true);
  });

  test('isBookAvailable treats an ABS book as available without probing the filesystem', async () => {
    const book = makeBook({
      format: 'ABS',
      downloadedAt: undefined,
      filePath: 'abs://server-1/item-abc',
    });
    const fs = makeFs({});

    await expect(isBookAvailable(fs, book)).resolves.toBe(true);
    // ABS books stream from the server; resolving a content source (and thus
    // probing the abs:// filePath) must never happen for them.
    expect(fs.exists).not.toHaveBeenCalled();
  });

  test('getBookFileSize returns null for an ABS book instead of a false-positive size', async () => {
    const book = makeBook({
      format: 'ABS',
      downloadedAt: undefined,
      filePath: 'abs://server-1/item-abc',
    });
    const fs = makeFs({});

    await expect(getBookFileSize(fs, book)).resolves.toBeNull();
  });
});

describe('ABS ebook content source', () => {
  const server = {
    id: 'server-1',
    contentId: 'server-1',
    name: 'Home',
    url: 'http://abs.local',
    accessToken: 'tok-1',
  };
  const path = 'http://abs.local/api/items/item-abc/ebook?token=tok-1';
  const absEbook = () =>
    makeBook({
      format: 'ABS',
      downloadedAt: undefined,
      filePath: 'abs://server-1/item-abc',
      metadata: { title: 'sample', author: 'Author', language: 'en', absMediaType: 'ebook' },
    });

  beforeEach(() => {
    useABSServerStore.setState({ servers: [server] });
  });

  test('resolves to a url source whose fetcher owns the access token', async () => {
    const source = await resolveBookContentSource(makeFs({}), absEbook());

    expect(source).toMatchObject({ kind: 'url', base: 'None', path });
    if (source.kind !== 'url') throw new Error('expected a url source');
    expect(source.fetcher).toBeTypeOf('function');
  });

  test('loadBookContent opens the stream through that fetcher', async () => {
    const fs = makeFs({ files: { [`None:${path}`]: new File([], 'ebook') } });

    await loadBookContent(fs, absEbook());

    expect(fs.openFile).toHaveBeenCalledWith(path, 'None', undefined, expect.any(Function));
  });

  // The download is named after sourceTitle, which the reader then sets to the
  // EPUB's own title and the library sync sets back to the server's (#8765).
  const downloadedUnderServerTitle = () => {
    const book = { ...absEbook(), sourceTitle: 'EPUB Title', absDownloadedAt: 1 };
    const fs = makeFs({ existing: [['bookhash/Server Title.abs', 'Books']] });
    vi.mocked(fs.readDir).mockResolvedValue([
      { path: 'cover.png', size: 1 },
      { path: 'config.json', size: 1 },
      { path: 'Server Title.abs', size: 1 },
    ]);
    return { book, fs };
  };

  test('opens a download saved under another title instead of streaming (#8765)', async () => {
    const { book, fs } = downloadedUnderServerTitle();

    const source = await resolveBookContentSource(fs, book);

    expect(source).toMatchObject({
      kind: 'managed',
      path: 'bookhash/Server Title.abs',
      base: 'Books',
    });
  });

  test('Remove Offline Download deletes a download saved under another title (#8765)', async () => {
    const { book, fs } = downloadedUnderServerTitle();

    await deleteBook(fs, book, 'local');

    expect(fs.removeFile).toHaveBeenCalledWith('bookhash/Server Title.abs', 'Books');
    expect(book.absDownloadedAt).toBeNull();
  });

  test('streams a book with no offline download, whatever its folder holds', async () => {
    const { book, fs } = downloadedUnderServerTitle();

    const source = await resolveBookContentSource(fs, { ...book, absDownloadedAt: null });

    expect(source).toMatchObject({ kind: 'url', path });
  });
});
