import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import {
  downloadGrimmoryEbook,
  removeGrimmoryLibraryBooks,
  syncGrimmoryLibrary,
} from '@/services/grimmory/librarySync';
import { GrimmorySyncStore } from '@/services/grimmory/GrimmorySyncStore';
import type { GrimmoryBook } from '@/services/grimmory/types';
import { NodeAppService } from '@/services/nodeAppService';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { partialMD5FromBytes } from '@/utils/md5';

/** A small made-up EPUB; stored, so texts of one length make files of one size. */
const makeEpub = (title: string, text: string): ArrayBuffer => {
  const zip = zipSync(
    {
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ),
      'content.opf': strToU8(
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      ),
      'c1.xhtml': strToU8(
        `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>${text}</p></body></html>`,
      ),
    },
    { level: 0 },
  );
  return zip.slice().buffer;
};

const lantern = makeEpub('Lantern', 'The keeper lit the lamp at dusk.');
const orchard = makeEpub('Orchard', 'The keeper lit the lamp at dawn.');

const server = {
  books: [] as GrimmoryBook[],
  files: new Map<number, ArrayBuffer>(),
  covers: new Set<number>(),
  contentReads: 0,
  contentFails: false,
  onList: () => {},
  onDownload: (): void | Promise<void> => {},
  onRead: () => {},
};

const serve = async (url: string, init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(url);
  if (pathname === '/api/v1/auth/login') return Response.json({ accessToken: 'token' });
  if (pathname === '/api/v1/books') {
    server.onList();
    return Response.json(server.books);
  }
  const [, bookId, rest] = pathname.match(/^\/api\/v1\/books\/(\d+)\/(.+)$/) ?? [];
  const book = server.books.find(({ id }) => id === Number(bookId));
  if (book && rest === 'content') {
    server.contentReads++;
    server.onRead();
    if (server.contentFails) return new Response(null, { status: 503 });
    const file = server.files.get(book.primaryFile!.id)!;
    const range = new Headers(init?.headers).get('Range')!;
    const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/)!;
    return new Response(file.slice(Number(start), Number(end) + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${file.byteLength}` },
    });
  }
  const fileId = rest?.match(/^files\/(\d+)\/download$/)?.[1];
  if (book && (rest === 'download' || fileId)) {
    await server.onDownload();
    return new Response(server.files.get(fileId ? Number(fileId) : book.primaryFile!.id));
  }
  const coverId = Number(pathname.match(/^\/api\/v1\/media\/book\/(\d+)\/cover$/)?.[1]);
  if (server.covers.has(coverId)) return new Response(new Uint8Array([137, 80, 78, 71]));
  return new Response(null, { status: 404 });
};

const listBook = (id: number, bytes: ArrayBuffer, over: Partial<GrimmoryBook> = {}) => {
  server.files.set(id * 10, bytes);
  const book: GrimmoryBook = {
    id,
    libraryId: 1,
    metadata: { title: `Listed ${id}`, authors: ['Mara Ellison'] },
    primaryFile: {
      id: id * 10,
      fileName: `Listed ${id}.epub`,
      extension: 'epub',
      bookType: 'EPUB',
      fileSizeKb: Math.floor(bytes.byteLength / 1024),
    },
    ...over,
  };
  server.books.push(book);
  return book;
};

describe('listing Grimmory libraries on the bookshelf (#10187)', () => {
  let dir: string;
  let service: NodeAppService;
  const live = () => useLibraryStore.getState().library.filter((book) => !book.deletedAt);
  const titles = () =>
    live()
      .map(({ title }) => title)
      .sort();
  const configure = (over: Partial<SystemSettings['grimmory']> = {}) => {
    const { settings } = useSettingsStore.getState();
    const grimmory = { ...settings.grimmory, ...over };
    useSettingsStore.setState({ settings: { ...settings, grimmory } });
  };
  /** Import a file as the reader would, and return its row. */
  const importOwn = async (bytes: ArrayBuffer, name: string) => {
    const books = [...useLibraryStore.getState().library];
    const book = await service.importBook(new File([bytes], name), books);
    useLibraryStore.getState().setLibrary(books);
    return book!;
  };

  beforeEach(async () => {
    Object.assign(server, { books: [], contentReads: 0, contentFails: false });
    Object.assign(server, { onList: () => {}, onDownload: () => {}, onRead: () => {} });
    server.files.clear();
    server.covers.clear();
    vi.stubGlobal('fetch', vi.fn(serve));
    dir = await fsp.mkdtemp(path.join(tmpdir(), 'readest-grimmory-'));
    await fsp.mkdir(path.join(dir, 'Readest'));
    service = new NodeAppService(dir);
    await service.init();
    useLibraryStore.setState({ library: [], libraryLoaded: true });
    useSettingsStore.setState({
      saveSettings: vi.fn(async () => {}),
      settings: {
        grimmory: {
          enabled: true,
          syncLibrary: true,
          serverUrl: 'http://localhost:6060',
          username: 'alice',
          password: 'secret',
        },
      } as SystemSettings,
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('adds the ebooks of the chosen libraries with their details', async () => {
    listBook(1, lantern, {
      metadata: {
        title: 'The Lantern Keeper',
        authors: ['Mara Ellison', 'Jonas Whit'],
        seriesName: 'Harbour Lights',
        seriesNumber: 1,
        categories: ['Fiction'],
        tags: ['sea'],
      },
    });
    listBook(2, orchard, { libraryId: 2 });
    configure({ libraryIds: [1] });
    await syncGrimmoryLibrary(service);

    expect(live()).toEqual([
      expect.objectContaining({
        title: 'The Lantern Keeper',
        author: 'Mara Ellison, Jonas Whit',
        format: 'EPUB',
        tags: ['sea'],
        metadata: expect.objectContaining({
          series: 'Harbour Lights',
          seriesIndex: 1,
          subject: ['Fiction', 'sea'],
          grimmorySource: expect.stringMatching(/^grimmory:book:1@/),
        }),
      }),
    ]);
    expect(live()[0]!.downloadedAt).toBeUndefined();
    expect((await service.loadLibraryBooks()).map(({ title }) => title)).toEqual([
      'The Lantern Keeper',
    ]);
    expect(useSettingsStore.getState().settings.grimmory.lastLibrarySyncAt).toBeGreaterThan(0);

    configure({ libraryIds: undefined });
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Listed 2', 'The Lantern Keeper']);
  });

  it('leaves out audiobooks and books without a file', async () => {
    const audio = { id: 15, fileName: 'tone.m4b', extension: 'm4b', bookType: 'AUDIOBOOK' };
    listBook(1, lantern, { primaryFile: audio });
    listBook(2, lantern, { primaryFile: null });
    const both = listBook(3, orchard);
    both.alternativeFormats = [both.primaryFile!];
    both.primaryFile = audio;
    await syncGrimmoryLibrary(service);
    // The third has an ebook beside its audiobook.
    expect(live().map(({ metadata }) => metadata?.grimmorySource)).toEqual([
      expect.stringMatching(/^grimmory:book:3:30@/),
    ]);
  });

  it('does not list a book twice that is on the device already', async () => {
    const own = await importOwn(lantern, 'my copy.epub');
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    expect(live()).toEqual([own]);
    // One read for the size and one for each range the hash is made of.
    expect(server.contentReads).toBeLessThanOrEqual(13);

    server.contentReads = 0;
    await syncGrimmoryLibrary(service);
    expect(live()).toEqual([own]);
    expect(server.contentReads).toBe(0);
  });

  it('still knows it after the server gave the file another id', async () => {
    const own = await importOwn(lantern, 'my copy.epub');
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    server.books = [];
    listBook(2, lantern);
    await syncGrimmoryLibrary(service);
    expect(live()).toEqual([own]);
  });

  it('lists another book of the same size, and reads its file only once', async () => {
    expect(orchard.byteLength).toBe(lantern.byteLength);
    await importOwn(lantern, 'lantern.epub');
    listBook(1, orchard);
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Lantern', 'Listed 1']);

    server.contentReads = 0;
    // As after a restart, with the shelf read from disk again.
    useLibraryStore.getState().setLibrary(await service.loadLibraryBooks());
    await syncGrimmoryLibrary(service);
    expect(server.contentReads).toBe(0);
  });

  it('does not list a book twice that is only in the cloud, or whose listed size is stale', async () => {
    const cloud = await importOwn(lantern, 'lantern.epub');
    useLibraryStore.getState().setLibrary([{ ...cloud, uploadedAt: 5, downloadedAt: null }]);
    const listed = listBook(1, lantern, { metadata: { title: ' lantern ' } });
    listed.primaryFile!.fileSizeKb = 900;
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Lantern']);
  });

  it('takes an entry off the shelf once the same file was imported', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Listed 1']);
    await importOwn(lantern, 'lantern.epub');
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Lantern']);
  });

  it('waits with a book it could not compare', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await importOwn(orchard, 'orchard.epub');
    listBook(1, lantern);
    server.contentFails = true;
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Orchard']);
    server.contentFails = false;
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Listed 1', 'Orchard']);
  });

  it('gives a downloaded book the hash of its file, and keeps it one book', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const updated = await downloadGrimmoryEbook(service, live()[0]!);
    expect(updated).toMatchObject({
      hash: partialMD5FromBytes(lantern),
      title: 'Listed 1',
      downloadedAt: expect.any(Number),
    });
    expect(live()).toEqual([updated]);
    const { file } = await service.loadBookContent(updated!);
    expect(await file.arrayBuffer()).toEqual(lantern);

    await syncGrimmoryLibrary(service);
    expect(live()).toEqual([updated]);
  });

  it('downloads the other format an entry stands for', async () => {
    const book = listBook(1, lantern);
    book.alternativeFormats = [book.primaryFile!];
    book.primaryFile = { id: 11, extension: 'm4b', bookType: 'AUDIOBOOK' };
    await syncGrimmoryLibrary(service);
    const updated = await downloadGrimmoryEbook(service, live()[0]!);
    expect(updated!.hash).toBe(partialMD5FromBytes(lantern));
  });

  it('stays off the device when it is removed from it during another download', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const book = (await downloadGrimmoryEbook(service, live()[0]!))!;
    server.onDownload = () => {
      // As cloudService does for "Remove from Device Only".
      book.downloadedAt = null;
    };
    expect(await downloadGrimmoryEbook(service, book)).toBeNull();
    expect(live()).toMatchObject([{ hash: book.hash, downloadedAt: null }]);
  });

  it('opens the copy that is here when the file turns out to be the same', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const [entry] = live();
    const own = await importOwn(lantern, 'lantern.epub');
    expect(await downloadGrimmoryEbook(service, entry!)).toEqual(own);
    expect(live()).toEqual([own]);
  });

  it('drops a book gone from the server, unless it was downloaded', async () => {
    listBook(1, lantern);
    listBook(2, orchard);
    await syncGrimmoryLibrary(service);
    await downloadGrimmoryEbook(service, live().find(({ title }) => title === 'Listed 1')!);
    server.books = [];
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Listed 1']);
    expect(live()[0]!.metadata?.grimmorySource).toBeUndefined();
  });

  it('follows changed details, but not over the reader’s own', async () => {
    const book = listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    book.metadata = { title: 'Second Edition' };
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Second Edition']);
    useLibraryStore
      .getState()
      .setLibrary(live().map((row) => ({ ...row, title: 'Mine', metadataUpdatedAt: 5 })));
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Mine']);
  });

  it('saves nothing while nothing changes', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const save = vi.spyOn(service, 'saveLibraryBooks');
    const { library } = useLibraryStore.getState();
    await syncGrimmoryLibrary(service);
    expect(save).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().library).toBe(library);
  });

  it('shows the books first and then fetches their covers', async () => {
    const metadata = { title: 'With a cover', coverUpdatedOn: '2026-01-01T00:00:00Z' };
    listBook(1, lantern, { metadata });
    server.covers.add(1);
    const covers = () => useLibraryStore.getState().library.map((book) => !!book.coverHash);
    const seen: boolean[][] = [];
    const save = vi.spyOn(service, 'saveLibraryBooks').mockImplementation(async () => {
      seen.push(covers());
    });
    await syncGrimmoryLibrary(service);
    expect(save).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([[false], [true]]);
  });

  it('takes its books back when it is turned off, also from a sync that is under way', async () => {
    listBook(1, lantern);
    listBook(2, orchard);
    await syncGrimmoryLibrary(service);
    await downloadGrimmoryEbook(service, live().find(({ title }) => title === 'Listed 1')!);
    server.onList = () => configure({ syncLibrary: false });
    const running = syncGrimmoryLibrary(service);
    await removeGrimmoryLibraryBooks(service);
    await running;
    expect(titles()).toEqual(['Listed 1']);
    expect(live()[0]!.metadata?.grimmorySource).toBeUndefined();
  });

  it('tells the books of two accounts apart, though both number them from 1', async () => {
    listBook(1, lantern);
    listBook(2, orchard);
    await syncGrimmoryLibrary(service);
    const own = (await downloadGrimmoryEbook(
      service,
      live().find(({ title }) => title === 'Listed 1')!,
    ))!;
    // As settings sync does when another device signs in elsewhere.
    configure({ serverUrl: 'http://localhost:7070' });
    server.books = [];
    listBook(1, orchard, { metadata: { title: 'Elsewhere 1' } });
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Elsewhere 1', 'Listed 1']);
    expect(live()).toContainEqual(own);
    await expect(downloadGrimmoryEbook(service, own)).rejects.toThrow('No Grimmory account');
    expect(live()).toContainEqual(own);
  });

  it('gives the book of another account no cover of this one', async () => {
    const metadata = { title: 'Elsewhere 1', coverUpdatedOn: '2026-12-20T10:00:00Z' };
    listBook(1, lantern, { metadata });
    server.covers.add(1);
    const other = {
      hash: 'other',
      title: 'Listed 1',
      syncedAt: 5,
      metadata: { grimmorySource: 'grimmory:book:1@0123abcd' },
    } as Book;
    useLibraryStore.getState().setLibrary([other]);
    await syncGrimmoryLibrary(service);
    expect(live()).toMatchObject([
      { title: 'Listed 1' },
      { title: 'Elsewhere 1', coverDownloadedAt: expect.any(Number) },
    ]);
    expect(live()[0]).toEqual(other);
  });

  it('knows a book of the same server under another address', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const book = (await downloadGrimmoryEbook(service, live()[0]!))!;
    // As on another device, which has it from Readest Cloud and no file yet.
    await service.deleteDir(book.hash, 'Books', true);
    const row = { ...book, downloadedAt: null, syncedAt: 5 };
    await service.saveLibraryBooks([row], { overwrite: true });
    useLibraryStore.getState().setLibrary([row]);
    configure({ serverUrl: 'http://127.0.0.1:6060' });
    // Read on that device while the sync is under way.
    vi.spyOn(GrimmorySyncStore.prototype, 'getBooks').mockImplementationOnce(async () => {
      const { setLibrary } = useLibraryStore.getState();
      server.onRead = () => setLibrary([{ ...row, progress: [7, 9] }]);
      return new Map();
    });
    await syncGrimmoryLibrary(service);
    expect(live()).toMatchObject([{ hash: book.hash, title: 'Listed 1', progress: [7, 9] }]);
    expect(await downloadGrimmoryEbook(service, live()[0]!)).toMatchObject({
      hash: book.hash,
      downloadedAt: expect.any(Number),
    });
  });

  it('lists a file the server has twice once, when it was downloaded', async () => {
    listBook(1, lantern);
    listBook(2, lantern);
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Listed 1', 'Listed 2']);
    const updated = await downloadGrimmoryEbook(
      service,
      live().find(({ title }) => title === 'Listed 1')!,
    );
    await syncGrimmoryLibrary(service);
    expect(live()).toEqual([updated]);

    server.contentReads = 0;
    const save = vi.spyOn(service, 'saveLibraryBooks');
    await syncGrimmoryLibrary(service);
    expect(server.contentReads).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(live()).toEqual([updated]);
  });

  it('keeps the downloaded book when a second tap downloads it once more', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const entry = live()[0]!;
    // Both taps have the same object, which the first one turns into the downloaded book.
    const tap = async () => Object.assign(entry, await downloadGrimmoryEbook(service, entry));
    let finishSecond = () => {};
    const isFirstDone = new Promise<void>((resolve) => (finishSecond = resolve));
    let downloads = 0;
    server.onDownload = () => (++downloads === 2 ? isFirstDone : undefined);
    const [first, second] = [tap(), tap()];
    await first;
    finishSecond();
    await second;
    expect(live().map(({ hash }) => hash)).toEqual([partialMD5FromBytes(lantern)]);
  });

  it('keeps one entry of a book another device downloaded', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const [entry] = live();
    const cloud = { ...entry!, hash: partialMD5FromBytes(lantern), syncedAt: 5 };
    useLibraryStore.getState().setLibrary([entry!, cloud]);
    await syncGrimmoryLibrary(service);
    expect(live().map(({ hash }) => hash)).toEqual([cloud.hash]);
  });

  it('takes the link off a book another window has read further in', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const book = (await downloadGrimmoryEbook(service, live()[0]!))!;
    const read: Book = { ...book, progress: [7, 9], updatedAt: Date.now() };
    await service.saveLibraryBooks([read]);
    await removeGrimmoryLibraryBooks(service);
    const stored = (await service.loadLibraryBooks()).find(({ hash }) => hash === book.hash);
    expect(stored!.progress).toEqual([7, 9]);
    expect(stored!.metadata?.grimmorySource).toBeUndefined();
  });

  it('downloads into the copy that is only in the cloud, under another title', async () => {
    // No other test has this file, so its size isn't known here.
    const harbor = makeEpub('Harbor', 'The boats came in with the tide.');
    const own = await importOwn(harbor, 'harbor.epub');
    await service.deleteDir(own.hash, 'Books', true);
    const cloud = { ...own, uploadedAt: 5, downloadedAt: null };
    await service.saveLibraryBooks([cloud], { overwrite: true });
    useLibraryStore.getState().setLibrary([cloud]);
    listBook(1, harbor);
    await syncGrimmoryLibrary(service);
    expect(titles()).toEqual(['Harbor', 'Listed 1']);
    const opened = await downloadGrimmoryEbook(
      service,
      live().find(({ title }) => title === 'Listed 1')!,
    );
    expect(opened).toMatchObject({
      hash: own.hash,
      title: 'Harbor',
      uploadedAt: 5,
      downloadedAt: expect.any(Number),
    });
    expect(live()).toEqual([opened]);
    const { file } = await service.loadBookContent(opened!);
    expect(await file.arrayBuffer()).toEqual(harbor);
  });

  it('keeps a book that is downloaded again while the account is disconnected', async () => {
    listBook(1, lantern);
    await syncGrimmoryLibrary(service);
    const book = (await downloadGrimmoryEbook(service, live()[0]!))!;
    let removing: Promise<void> | undefined;
    server.onDownload = () => {
      removing = removeGrimmoryLibraryBooks(service);
    };
    await downloadGrimmoryEbook(service, book);
    await removing;
    expect(live()).toMatchObject([{ hash: book.hash, downloadedAt: expect.any(Number) }]);
  });
});
