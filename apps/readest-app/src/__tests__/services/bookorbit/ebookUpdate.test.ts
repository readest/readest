import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, BookConfig, BookNote, PairedAudiobook } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { SystemSettings } from '@/types/settings';
import { NodeAppService } from '@/services/nodeAppService';
import { updateBookOrbitEbook } from '@/services/bookorbit/librarySync';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getCoverFilename, getLocalBookFilename } from '@/utils/book';
import { partialMD5FromBytes } from '@/utils/md5';

const server = vi.hoisted(() => ({
  fetchBookFile: vi.fn(),
  fetchCover: vi.fn(),
  getManifest: vi.fn(),
  connected: true,
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => (server.connected ? server : null),
}));

/** An EPUB as BookOrbit rewrites one: another title and identifier than before. */
const makeEpub = (title: string, text: string) => {
  const zip = zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    'content.opf': strToU8(
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
    ),
    'nav.xhtml': strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>`,
    ),
    'c1.xhtml': strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>${text}</p></body></html>`,
    ),
  });
  return zip.slice().buffer;
};

const oldFile = makeEpub('First Title', 'It was a dark night.');
const newFile = makeEpub('Corrected Title', 'It was a dark and stormy night.');
const oldHash = partialMD5FromBytes(oldFile);
const newHash = partialMD5FromBytes(newFile);

const audiobook = {
  version: 1,
  title: 'Sample Novel',
  files: [{ id: 'bookorbit', name: 'Sample Novel', path: 'bookorbit://42', duration: 120 }],
  chapters: [{ id: 'ch_1', fileId: 'bookorbit', label: 'One', start: 0, end: 120 }],
  mappings: [{ ebookChapterId: 'c1.xhtml', audioChapterId: 'ch_1' }],
  createdAt: 100,
  source: {
    kind: 'bookorbit',
    bookId: 42,
    tracks: [{ index: 0, startOffset: 0, duration: 120, contentUrl: '/audio/0' }],
  },
} as PairedAudiobook;

describe('updating a BookOrbit book to the newer file on the server (#9996)', () => {
  let dir: string;
  let service: NodeAppService;
  const live = () => useLibraryStore.getState().library.filter((book) => !book.deletedAt);
  const saved = async () => (await service.loadLibraryBooks()).filter((book) => !book.deletedAt);
  const settings = {} as SystemSettings;

  /** The shelf with the book downloaded and read here, and an update on the server. */
  const shelve = async (overrides: Partial<Book> = {}, config: Partial<BookConfig> = {}) => {
    const book: Book = {
      hash: oldHash,
      format: 'EPUB',
      title: 'Sample Novel',
      sourceTitle: 'Sample Novel',
      author: 'Alice Author',
      tags: ['favorite'],
      groupId: 'grp-1',
      progress: [30, 100],
      readingStatus: 'finished',
      readingStatusUpdatedAt: 300,
      createdAt: 100,
      updatedAt: 200,
      downloadedAt: 200,
      deletedAt: null,
      metadata: {
        title: 'Sample Novel',
        author: 'Alice Author',
        language: 'en',
        series: 'Sample Series',
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitFileHash: newHash,
        bookOrbitUpdate: true,
        bookOrbitSeen: { status: 'finished', statusAt: 300 },
      } as BookMetadata,
      ...overrides,
    };
    await service.createDir(book.hash, 'Books', true);
    if (book.downloadedAt) {
      await service.writeFile(getLocalBookFilename(book), 'Books', oldFile);
    }
    await service.saveBookConfig(book, {
      updatedAt: 250,
      location: 'epubcfi(/6/2!/4/2/1:3)',
      progress: [30, 100],
      booknotes: [
        { id: 'n1', type: 'annotation', cfi: 'epubcfi(/6/2!/4/2)', note: 'A note', createdAt: 1 },
      ],
      ...config,
    } as BookConfig);
    useLibraryStore.getState().setLibrary([book]);
    return book;
  };

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(tmpdir(), 'readest-bookorbit-'));
    service = new NodeAppService(dir);
    await service.init();
    useLibraryStore.setState({ libraryLoaded: true });
    useSettingsStore.setState({ settings });
    server.connected = true;
    server.fetchBookFile.mockReset().mockImplementation(async () => new Response(newFile));
    server.fetchCover.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    server.getManifest.mockReset().mockRejectedValue(new Error('404'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('keeps the entry, its details and what was read in it', async () => {
    const book = await shelve();
    const updated = await updateBookOrbitEbook(service, book);

    expect(server.fetchBookFile).toHaveBeenCalledWith(101);
    expect(live()).toEqual([updated]);
    expect(updated).toMatchObject({
      hash: newHash,
      title: 'Sample Novel',
      author: 'Alice Author',
      tags: ['favorite'],
      groupId: 'grp-1',
      createdAt: 100,
      progress: [30, 100],
      readingStatus: 'finished',
      readingStatusUpdatedAt: 300,
      metadata: {
        title: 'Sample Novel',
        series: 'Sample Series',
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitSeen: { status: 'finished', statusAt: 300 },
      },
    });
    expect(updated!.metadata?.bookOrbitUpdate).toBeUndefined();
    // Set, it would stop the library sync from following the server's details.
    expect(updated!.metadataUpdatedAt).toBeUndefined();
    const { file } = await service.loadBookContent(updated!);
    expect(partialMD5FromBytes(await file.arrayBuffer())).toBe(newHash);
    const config = await service.loadBookConfig(updated!, settings);
    expect(config.location).toBe('epubcfi(/6/2!/4/2/1:3)');
    expect(config.booknotes?.map(({ note }) => note)).toEqual(['A note']);
  });

  it('retires the old file once the shelf is saved', async () => {
    await updateBookOrbitEbook(service, await shelve());
    expect(await service.exists(oldHash, 'Books')).toBe(false);
    const saved = await service.loadLibraryBooks();
    expect(saved.map((b) => [b.hash, !!b.deletedAt]).sort()).toEqual(
      [
        [newHash, false],
        [oldHash, true],
      ].sort(),
    );
  });

  it('leaves the book as it was when the shelf cannot be saved', async () => {
    const book = await shelve();
    vi.spyOn(service, 'saveLibraryBooks').mockRejectedValueOnce(new Error('disk full'));
    await expect(updateBookOrbitEbook(service, book)).rejects.toThrow('disk full');
    expect(live()).toEqual([book]);
    expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(true);

    expect((await updateBookOrbitEbook(service, book))?.hash).toBe(newHash);
    expect(live().map((b) => b.hash)).toEqual([newHash]);
  });

  it('leaves the book as it was when the server sends something else', async () => {
    const book = await shelve();
    server.fetchBookFile.mockResolvedValueOnce(new Response('<html>Sign in</html>'));
    await expect(updateBookOrbitEbook(service, book)).rejects.toThrow();
    server.fetchBookFile.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(updateBookOrbitEbook(service, book)).rejects.toThrow('503');
    server.connected = false;
    await expect(updateBookOrbitEbook(service, book)).rejects.toThrow();
    expect(live()).toEqual([book]);
    expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(true);
  });

  it('does not bring back a book deleted while it downloads', async () => {
    const book = await shelve();
    server.fetchBookFile.mockImplementationOnce(async () => {
      useLibraryStore.getState().setLibrary([{ ...book, deletedAt: 400 }]);
      return new Response(newFile);
    });
    expect(await updateBookOrbitEbook(service, book)).toBeNull();
    expect(live()).toEqual([]);
  });

  describe.each([
    'importBook',
    'saveLibraryBooks',
  ] as const)('changed on the shelf during %s', (step) => {
    /** Runs `change` on the shelf's row while the update waits for this step. */
    const updateWhile = async (
      change: Partial<Book>,
      write: (book: Book) => Promise<void> = async () => {},
    ) => {
      const book = await shelve();
      const run = service[step].bind(service) as (...args: unknown[]) => Promise<never>;
      vi.spyOn(service, step).mockImplementationOnce(async (...args: unknown[]) => {
        const result = await run(...args);
        await write(book);
        const { library, setLibrary } = useLibraryStore.getState();
        setLibrary(library.map((row) => (row.hash === oldHash ? { ...row, ...change } : row)));
        return result;
      });
      return updateBookOrbitEbook(service, book);
    };
    it('keeps the edits', async () => {
      const metadata = { title: 'My Title', bookOrbitUpdate: true } as BookMetadata;
      const updated = await updateWhile({
        title: 'My Title',
        progress: [40, 100],
        readingStatus: 'reading',
        metadata,
        metadataUpdatedAt: 500,
      });
      expect(updated).toMatchObject({
        hash: newHash,
        title: 'My Title',
        progress: [40, 100],
        readingStatus: 'reading',
        metadataUpdatedAt: 500,
      });
      expect(updated!.metadata).toEqual({ title: 'My Title' });
      expect(live()).toEqual([updated]);
      expect(await saved()).toMatchObject([{ hash: newHash, title: 'My Title' }]);
      const { file } = await service.loadBookContent(updated!);
      expect(partialMD5FromBytes(await file.arrayBuffer())).toBe(newHash);
    });

    it('keeps what a reader still open on it saves', async () => {
      const updated = await updateWhile({}, async (book) => {
        const config = await service.loadBookConfig(book, settings);
        const note = { type: 'annotation', cfi: 'epubcfi(/6/2!/4/4)', note: 'Later' } as BookNote;
        config.booknotes!.push({ ...note, id: 'n2', createdAt: 2, updatedAt: 2 });
        await service.saveBookConfig(book, { ...config, updatedAt: Date.now() }, settings);
      });
      expect(await service.exists(oldHash, 'Books')).toBe(false);
      const config = await service.loadBookConfig(updated!, settings);
      expect(config.booknotes?.map(({ note }) => note)).toEqual(['A note', 'Later']);
      expect(config.location).toBe('epubcfi(/6/2!/4/2/1:3)');
    });

    it('keeps a cover chosen for it', async () => {
      const cover = strToU8('chosen');
      const coverHash = partialMD5FromBytes(cover.slice().buffer);
      // As on the web, where the URL holds the cover as it was when that was made.
      vi.spyOn(service, 'generateCoverImageUrl').mockImplementation(async (book) => {
        const name = getCoverFilename(book);
        const has = await service.exists(name, 'Books');
        return `blob:${has ? await service.readFile(name, 'Books', 'text') : 'none'}`;
      });
      const updated = await updateWhile({ coverHash, coverUpdatedAt: 500 }, (book) =>
        service.writeFile(getCoverFilename(book), 'Books', cover.slice().buffer),
      );
      expect(updated).toMatchObject({ hash: newHash, coverHash, coverUpdatedAt: 500 });
      expect(updated!.coverImageUrl).toBe('blob:chosen');
      expect(await service.readFile(getCoverFilename(updated!), 'Books', 'text')).toBe('chosen');
    });

    it('stays deleted', async () => {
      expect(await updateWhile({ deletedAt: 400, downloadedAt: null })).toBeNull();
      expect(live()).toEqual([]);
      if (step === 'saveLibraryBooks') expect(await saved()).toEqual([]);
      expect(await service.exists(newHash, 'Books')).toBe(false);
    });

    it('stays without a download once that was removed', async () => {
      expect(await updateWhile({ downloadedAt: null })).toBeNull();
      expect(live()).toMatchObject([{ hash: oldHash, downloadedAt: null }]);
      if (step === 'saveLibraryBooks') {
        expect(await saved()).toMatchObject([{ hash: oldHash, downloadedAt: null }]);
      }
      expect(await service.exists(newHash, 'Books')).toBe(false);
    });
  });

  it('has the notes and the cover of the new version in place before showing it', async () => {
    const book = await shelve();
    const steps: string[] = [];
    const showing = () => live().map((b) => b.hash);
    const { saveBookConfig, copyFile, saveLibraryBooks } = service;
    vi.spyOn(service, 'saveLibraryBooks').mockImplementationOnce(async (...args) => {
      await saveLibraryBooks.apply(service, args);
      await service.writeFile(getCoverFilename(book), 'Books', 'chosen');
      useLibraryStore.getState().setLibrary([{ ...book, coverHash: 'c', coverUpdatedAt: 500 }]);
    });
    vi.spyOn(service, 'saveBookConfig').mockImplementation(async (...args) => {
      steps.push(`config with ${showing()}`);
      await saveBookConfig.apply(service, args);
    });
    vi.spyOn(service, 'copyFile').mockImplementation(async (...args) => {
      steps.push(`cover with ${showing()}`);
      await copyFile.apply(service, args);
    });
    await updateBookOrbitEbook(service, book);
    expect(steps).toEqual([`config with ${oldHash}`, `cover with ${oldHash}`]);
    expect(showing()).toEqual([newHash]);
  });

  it('keeps the old version when a cover chosen for it cannot be copied', async () => {
    const book = await shelve();
    const { saveLibraryBooks } = service;
    vi.spyOn(service, 'saveLibraryBooks').mockImplementationOnce(async (...args) => {
      await saveLibraryBooks.apply(service, args);
      await service.writeFile(getCoverFilename(book), 'Books', 'chosen');
      useLibraryStore.getState().setLibrary([{ ...book, coverHash: 'c', coverUpdatedAt: 500 }]);
    });
    vi.spyOn(service, 'copyFile').mockRejectedValueOnce(new Error('disk full'));
    await expect(updateBookOrbitEbook(service, book)).rejects.toThrow('disk full');
    expect(live()).toMatchObject([{ hash: oldHash, coverUpdatedAt: 500 }]);
    expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(true);
    expect(await service.readFile(getCoverFilename(book), 'Books', 'text')).toBe('chosen');
    // After a restart too.
    expect(await saved()).toMatchObject([{ hash: oldHash, coverUpdatedAt: 500 }]);
    expect(await service.exists(newHash, 'Books')).toBe(false);
  });

  it.each([
    'saveLibraryBooks',
    'saveBookConfig',
  ] as const)('goes on when closing a reader window reloads the shelf during %s', async (step) => {
    const book = await shelve();
    const { importBook } = service;
    vi.spyOn(service, 'importBook').mockImplementationOnce(async (...args) => {
      const row = await importBook.apply(service, args);
      await service.writeFile(getCoverFilename(book), 'Books', 'chosen');
      useLibraryStore.getState().setLibrary([{ ...book, coverHash: 'c', coverUpdatedAt: 500 }]);
      return row;
    });
    const run = service[step].bind(service) as (...args: unknown[]) => Promise<void>;
    vi.spyOn(service, step).mockImplementationOnce(async (...args: unknown[]) => {
      await run(...args);
      useLibraryStore.getState().setLibrary(await service.loadLibraryBooks());
    });
    const updated = await updateBookOrbitEbook(service, book);
    expect(updated).toMatchObject({ hash: newHash, title: 'Sample Novel', coverHash: 'c' });
    expect(live()).toEqual([updated]);
    expect(await saved()).toMatchObject([{ hash: newHash, coverUpdatedAt: 500 }]);
    expect(await service.exists(getLocalBookFilename(updated!), 'Books')).toBe(true);
    expect(await service.readFile(getCoverFilename(updated!), 'Books', 'text')).toBe('chosen');
    expect(await service.exists(oldHash, 'Books')).toBe(false);
  });

  it('stays without a download when that was removed while the file came in', async () => {
    const book = await shelve();
    server.fetchBookFile.mockImplementationOnce(async () => {
      useLibraryStore.getState().setLibrary([{ ...book, downloadedAt: null }]);
      return new Response(newFile);
    });
    expect(await updateBookOrbitEbook(service, book)).toBeNull();
    expect(live()).toMatchObject([{ hash: oldHash, downloadedAt: null }]);
  });

  it('stays without a download when removing it changed the very book being updated', async () => {
    const book = await shelve();
    server.fetchBookFile.mockImplementationOnce(async () => {
      // As cloudService does for "Remove from Device Only".
      book.downloadedAt = null;
      return new Response(newFile);
    });
    expect(await updateBookOrbitEbook(service, book)).toBeNull();
    expect(live()).toMatchObject([{ hash: oldHash, downloadedAt: null }]);
  });

  it('goes back to a version it was updated from', async () => {
    const updated = await updateBookOrbitEbook(service, await shelve());
    server.fetchBookFile.mockImplementationOnce(async () => new Response(oldFile));
    const reverted = await updateBookOrbitEbook(service, updated!);
    expect(reverted?.hash).toBe(oldHash);
    expect(live().map((b) => b.hash)).toEqual([oldHash]);
    const config = await service.loadBookConfig(reverted!, settings);
    expect(config.booknotes?.map(({ note }) => note)).toEqual(['A note']);
  });

  it('withdraws the update when the server has the same file again', async () => {
    const book = await shelve();
    server.fetchBookFile.mockImplementationOnce(async () => new Response(oldFile));
    const kept = await updateBookOrbitEbook(service, book);
    const { bookOrbitUpdate: _, ...metadata } = book.metadata!;
    expect(live()).toEqual([kept]);
    expect(kept).toMatchObject({ hash: oldHash, title: 'Sample Novel', readingStatus: 'finished' });
    expect(kept!.metadata).toEqual(metadata);
    expect(kept!.metadataUpdatedAt).toBeUndefined();
    const config = await service.loadBookConfig(kept!, settings);
    expect(config.booknotes?.map(({ note }) => note)).toEqual(['A note']);
  });

  it('gives a book without a download here the newer file', async () => {
    const updated = await updateBookOrbitEbook(service, await shelve({ downloadedAt: null }));
    expect(updated).toMatchObject({ hash: newHash, downloadedAt: expect.any(Number) });
    const config = await service.loadBookConfig(updated!, settings);
    expect(config.location).toBe('epubcfi(/6/2!/4/2/1:3)');
  });

  it("takes the server's cover, and keeps one the reader chose", async () => {
    const cover = (text: string) => strToU8(text).slice().buffer;
    server.fetchCover.mockImplementation(async () => new Response(cover('server')));
    const read = async (book: Book) =>
      new TextDecoder().decode(
        (await service.readFile(getCoverFilename(book), 'Books', 'binary')) as ArrayBuffer,
      );
    const book = await shelve();
    expect(await read((await updateBookOrbitEbook(service, book))!)).toBe('server');

    await service.deleteDir(newHash, 'Books', true);
    const custom = await shelve({ coverUpdatedAt: 150 });
    await service.writeFile(getCoverFilename(custom), 'Books', cover('custom'));
    expect(await read((await updateBookOrbitEbook(service, custom))!)).toBe('custom');

    // One that failed to upload has no `coverUpdatedAt` (#9772).
    await service.deleteDir(newHash, 'Books', true);
    const failed = await shelve({
      coverHash: partialMD5FromBytes(cover('original')),
      pickedCoverHash: partialMD5FromBytes(cover('custom')),
    });
    await service.writeFile(getCoverFilename(failed), 'Books', cover('custom'));
    const updated = await updateBookOrbitEbook(service, failed);
    expect(await read(updated!)).toBe('custom');
    expect(updated).toMatchObject({
      coverHash: partialMD5FromBytes(cover('custom')),
      coverUpdatedAt: expect.any(Number),
    });
  });

  it('keeps the paired audiobook, and does not pair one that was unpaired', async () => {
    const hasAudiobook = (book: Book) => ({
      ...book,
      metadata: { ...book.metadata!, bookOrbitHasAudiobook: true },
    });
    const paired = hasAudiobook(await shelve({}, { audiobook }));
    useLibraryStore.getState().setLibrary([paired]);
    const updated = await updateBookOrbitEbook(service, paired);
    expect((await service.loadBookConfig(updated!, settings)).audiobook).toEqual(audiobook);

    await service.deleteDir(newHash, 'Books', true);
    const unpaired = hasAudiobook(await shelve());
    useLibraryStore.getState().setLibrary([unpaired]);
    await updateBookOrbitEbook(service, unpaired);
    expect(server.getManifest).not.toHaveBeenCalled();
  });
});
