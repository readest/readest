import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { cdp } from 'vitest/browser';
import * as CFI from 'foliate-js/epubcfi.js';
import { withFormValue } from '@/app/reader/utils/formFields';
import { type BookDoc, DocumentLoader } from '@/libs/document';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { ingestFile } from '@/services/ingestService';
import { mergeEpubs } from '@/services/mergeEpubs';
import { isBookNavCacheCurrent } from '@/services/nav';
import type { BookNote } from '@/types/book';
import environmentConfig from '@/services/environment';
import { readWebCover } from '@/services/webBookCovers';
import { WebAppService } from '@/services/webAppService';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import {
  getBookNavFilename,
  getConfigFilename,
  getCoverFilename,
  getLocalBookFilename,
} from '@/utils/book';
import { fsTests } from './suites/fs-tests';
import { libraryTests } from './suites/library-tests';
import { bookTests } from './suites/book-tests';

const translate: TranslationFunc = (key, options) =>
  key.replace(/{{(\w+)}}/g, (_match, name) => String(options![name]));

const bookUrl = (name: string) => new URL(`../fixtures/data/${name}`, import.meta.url).href;

async function getBookFile(name: string): Promise<File> {
  const response = await fetch(bookUrl(name));
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('AppFileSystem', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'path' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('files', mode);
      const request = run(tx.objectStore('files'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The IndexedDB record at a resolved path, as books were saved before OPFS. */
const idbRecord = (path: string) =>
  withStore<{ path: string } | undefined>('readonly', (store) => store.get(path));
const putIdbRecord = (path: string, content: string) =>
  withStore('readwrite', (store) => store.put({ path, content }));

async function opfsFileHandle(path: string): Promise<FileSystemFileHandle> {
  const segments = path.split('/');
  const name = segments.pop()!;
  let dir = await navigator.storage.getDirectory();
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment);
  return dir.getFileHandle(name);
}

/** The text of the OPFS file at a resolved path, or null when there is none. */
async function opfsText(path: string): Promise<string | null> {
  try {
    return await (await (await opfsFileHandle(path)).getFile()).text();
  } catch {
    return null;
  }
}

async function clearOpfs() {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry('Readest', { recursive: true }).catch(() => {});
}

describe('WebAppService', () => {
  let service: WebAppService;

  beforeEach(async () => {
    await withStore('readwrite', (store) => store.clear());
    await clearOpfs();
    service = new WebAppService();
    await service.init();
  });

  describe('book files in OPFS (#8367)', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['a scan', [2000, 3000], [768, 1152]],
      // Wide enough to fill a cropped tile.
      ['a webtoon strip', [1000, 8000], [768, 6144]],
      ['a small cover', [600, 900], [600, 900]],
    ])('scales %s down for the shelf and keeps the full cover', async (_, full, shelf) => {
      const web = await environmentConfig.getAppService();
      const page = new OffscreenCanvas(full[0]!, full[1]!);
      page.getContext('2d')!.fillRect(0, 0, full[0]!, full[1]!);
      const png = new Uint8Array(await (await page.convertToBlob()).arrayBuffer());
      const cbz = new File([zipSync({ '001.png': png })], `${full}.cbz`);
      const book = (await web.importBook(cbz, []))!;

      const size = async (cover: File | null | undefined) => {
        const { width, height } = await createImageBitmap(cover!);
        return [width, height];
      };
      expect(await size(await readWebCover(book, true))).toEqual(shelf);
      expect(await size(await readWebCover(book))).toEqual(full);
    });

    it('saves a scaled cover for later visits until the cover or the book goes', async () => {
      const web = await environmentConfig.getAppService();
      const scan = async (color: string) => {
        const page = new OffscreenCanvas(1000, 1500);
        const context = page.getContext('2d')!;
        context.fillStyle = color;
        context.fillRect(0, 0, 1000, 1500);
        return new Uint8Array(await (await page.convertToBlob()).arrayBuffer());
      };
      const cbz = new File([zipSync({ '001.png': await scan('red') })], 'Saved.cbz');
      const book = (await web.importBook(cbz, []))!;
      const folder = `cover-thumbnails/${book.hash}`;
      const saved = async () => (await web.readDirectory(folder, 'Cache')).map(({ path }) => path);
      // A later visit has nothing in memory: another blob URL stands in for it.
      let visit = 0;
      const open = () => readWebCover({ ...book, coverImageUrl: `blob:${++visit}` }, true);
      const red = async () => {
        const cover = await createImageBitmap((await open())!);
        const context = new OffscreenCanvas(1, 1).getContext('2d')!;
        context.drawImage(cover, 0, 0);
        return context.getImageData(0, 0, 1, 1).data[0]! > 128;
      };
      expect(await red()).toBe(true);
      await expect.poll(saved).toHaveLength(1);

      const decode = vi.spyOn(window, 'createImageBitmap');
      expect((await open())!.size).toBeGreaterThan(0);
      expect(decode).not.toHaveBeenCalled();
      decode.mockRestore();

      // The file changes before the book's cover hash does, as in an edit or a sync.
      const [before] = await saved();
      await web.writeFile(getCoverFilename(book), 'Books', (await scan('blue')).buffer);
      expect(await red()).toBe(false);
      await expect
        .poll(async () => {
          const paths = await saved();
          return paths.length === 1 && paths[0] !== before;
        })
        .toBe(true);

      await web.deleteBook(book, 'purge');
      expect(await saved()).toEqual([]);
    });

    it('reopens a comic saved under its filename without scanning the folder', async ({
      onTestFinished,
    }) => {
      // One 1×1 PNG page and no ComicInfo.xml: the loader titles it "Weird Tales.cbz".
      const png = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        ),
        (c) => c.charCodeAt(0),
      );
      const cbz = new File([zipSync({ '001.png': png })], 'Weird Tales.cbz');
      const book = (await service.importBook(cbz, []))!;
      const key = `${book.hash}-1`;
      const library = useLibraryStore.getState();
      const reader = useReaderStore.getState();
      const { getBookData, clearBookData } = useBookDataStore.getState();
      // Older readers saved the comic's filename as its source title.
      library.setLibrary([{ ...book, sourceTitle: 'Weird Tales.cbz' }]);
      onTestFinished(async () => {
        reader.clearViewState(key);
        await getBookData(key)?.bookDoc?.destroy?.();
        clearBookData(book.hash);
        useLibraryStore.setState(library);
      });
      const scan = vi.spyOn(service.fs, 'readDir');

      await reader.initViewState({ getAppService: async () => service }, book.hash, key);

      const opened = getBookData(key)!;
      expect(scan).not.toHaveBeenCalled();
      expect(opened.bookDoc?.metadata.title).toBe('Weird Tales');
      expect(opened.book?.sourceTitle).toBe('Weird Tales');
      expect(opened.book?.metaHash).toBe(book.metaHash);
    });

    it('finds a renamed book in IndexedDB without reading the contents of its folder', async ({
      onTestFinished,
    }) => {
      const source = await getBookFile('sample-alice.epub');
      const book = (await service.importBook(source, []))!;
      await service.deleteFile(getLocalBookFilename(book), 'Books');
      const path = 'Readest/Books/' + book.hash + '/original.epub';
      const content = await source.arrayBuffer();
      await withStore('readwrite', (store) => store.put({ path, content }));
      onTestFinished(() => service.deleteDir(book.hash, 'Books'));

      const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll');
      const { file } = await service.loadBookContent(book);
      expect(file.name).toBe('original.epub');
      expect(await file.arrayBuffer()).toStrictEqual(content);
      expect(scan).not.toHaveBeenCalled();
    });

    it('writes a local book directly to OPFS in Chromium', async () => {
      const source = await getBookFile('sample-alice.txt');
      const text = await source.text();
      const write = vi.spyOn(FileSystemWritableFileStream.prototype, 'write');
      await service.writeFile('h1/book.txt', 'Books', source);

      if (navigator.userAgent.includes('Chrome/'))
        expect(write).toHaveBeenCalledExactlyOnceWith(source);
      expect(await opfsText('Readest/Books/h1/book.txt')).toBe(text);
      expect(await idbRecord('Readest/Books/h1/book.txt')).toBeUndefined();
      const file = await service.openFile('h1/book.txt', 'Books');
      expect(file.name).toBe('book.txt');
      expect(await file.text()).toBe(text);
      expect(await service.readFile('h1/book.txt', 'Books', 'text')).toBe(text);
      expect((await service.stats('h1/book.txt', 'Books')).size).toBe(source.size);
    });

    it.each(['local', 'remote'])('exports a renamed %s book without copying it', async (kind) => {
      const source = await getBookFile('sample-alice.epub');
      const book = (await service.importBook(source, []))!;
      if (kind === 'remote') {
        await service.deleteFile(getLocalBookFilename(book), 'Books');
        book.url = bookUrl(source.name);
      }
      const save = vi.spyOn(service, 'saveFile').mockResolvedValue(true);
      const copy = vi.spyOn(service.fs, 'copyFile');
      const write = vi.spyOn(service.fs, 'writeFile');

      await service.exportBook({ ...book, title: 'My Alice' });

      const [name, content] = save.mock.calls[0]!;
      expect(name).toBe('My Alice.epub');
      expect(await new Response(content).arrayBuffer()).toStrictEqual(await source.arrayBuffer());
      expect(copy).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
    });

    it('keeps other folders in IndexedDB', async () => {
      await service.writeFile('notes.json', 'Data', '{}');

      expect(await idbRecord('Readest/notes.json')).toBeDefined();
      expect(await opfsText('Readest/notes.json')).toBeNull();
    });

    it('deletes only the selected IndexedDB folder', async ({ onTestFinished }) => {
      const text = await (await getBookFile('sample-alice.txt')).text();
      await putIdbRecord('Readest/Books/old', '');
      await putIdbRecord('Readest/Books/old/\uffffbook.txt', text);
      await putIdbRecord('Readest/Books/old0', '');
      await putIdbRecord('Readest/Books/old0/book.txt', text);
      const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll');
      onTestFinished(() => scan.mockRestore());

      await service.deleteDir('old', 'Books', true);

      expect(scan).not.toHaveBeenCalled();
      const read = vi.spyOn(IDBObjectStore.prototype, 'get');
      expect(await service.exists('old', 'Books')).toBe(false);
      expect(await service.exists('old/\uffffbook.txt', 'Books')).toBe(false);
      expect(await service.exists('old0', 'Books')).toBe(true);
      expect(await service.exists('old0/book.txt', 'Books')).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect(await (await service.openFile('old0/book.txt', 'Books')).text()).toBe(text);
      expect(await service.readFile('old0/book.txt', 'Books', 'text')).toBe(text);
    });

    it('moves a book saved in IndexedDB to OPFS when it is written again', async () => {
      await putIdbRecord('Readest/Books/old/config.json', '{"v":1}');

      await service.writeFile('old/config.json', 'Books', '{"v":2}');

      expect(await idbRecord('Readest/Books/old/config.json')).toBeUndefined();
      expect(await service.readFile('old/config.json', 'Books', 'text')).toBe('{"v":2}');
    });

    it('lists and deletes a book folder across both stores', async () => {
      await putIdbRecord('Readest/Books/mixed/cover.png', 'old cover');
      await service.writeFile('mixed/book.epub', 'Books', 'new book');
      await service.copyFile('mixed/book.epub', 'Books', 'moved/book.epub', 'Books');

      const items = await service.readDirectory('mixed', 'Books');
      expect(items.map((item) => item.path).sort()).toEqual(['book.epub', 'cover.png']);
      expect(await opfsText('Readest/Books/moved/book.epub')).toBe('new book');

      await service.deleteDir('mixed', 'Books', true);

      expect(await service.exists('mixed/book.epub', 'Books')).toBe(false);
      expect(await service.exists('mixed/cover.png', 'Books')).toBe(false);
      expect(await opfsText('Readest/Books/mixed/book.epub')).toBeNull();
      expect(await service.readDirectory('mixed', 'Books')).toEqual([]);
    });

    it('reads a book saved in IndexedDB once per open (#9663)', async ({ onTestFinished }) => {
      const source = await getBookFile('sample-alice.epub');
      const book = (await service.importBook(source, []))!;
      const path = `Readest/Books/${getLocalBookFilename(book)}`;
      await service.deleteFile(getLocalBookFilename(book), 'Books');
      const content = await source.arrayBuffer();
      await withStore('readwrite', (store) => store.put({ path, content }));
      const stamp = await service.getBookFileStamp(book);
      const key = `${book.hash}-1`;
      const library = useLibraryStore.getState();
      const reader = useReaderStore.getState();
      const { getBookData, clearBookData } = useBookDataStore.getState();
      library.setLibrary([book]);
      onTestFinished(async () => {
        useLibraryStore.setState(library);
        await service.deleteDir(book.hash, 'Books');
      });
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');
      const readCache = vi.spyOn(service, 'loadBookCache');
      const exists = vi.spyOn(service.fs, 'exists');
      const readNav = vi.spyOn(service, 'loadBookNav');

      for (const open of ['first', 'next']) {
        get.mockClear();
        readCache.mockClear();
        readNav.mockClear();
        await reader.initViewState({ getAppService: async () => service }, book.hash, key);
        expect(getBookData(key)!.file!.size, open).toBe(source.size);
        expect(exists, open).not.toHaveBeenCalledWith(getBookNavFilename(book), 'Books');
        const nav = await readNav.mock.results[0]!.value;
        if (open === 'first') expect(nav).toBeNull();
        else {
          expect(isBookNavCacheCurrent(nav)).toBe(true);
          expect(nav?.toc.length).toBeGreaterThan(0);
        }
        expect(
          get.mock.calls.filter(([read]) => read === path),
          open,
        ).toHaveLength(1);
        // The stamp stays the one a look at the stored file gives.
        expect(getBookData(key)!.fileStamp, open).toBe(stamp);
        // The next open starts from what the first one kept.
        const kept = await readCache.mock.results[0]!.value;
        expect(kept !== null, open).toBe(open === 'next');
        await vi.waitFor(async () =>
          expect(await service.loadBookCache(book, 'epub.json', stamp!), open).toBeTruthy(),
        );
        reader.clearViewState(key);
        await getBookData(key)?.bookDoc?.destroy?.();
        clearBookData(book.hash);
      }
    });

    it('merges EPUBs in selection order and keeps nested chapter links working', async ({
      onTestFinished,
    }) => {
      const alice = await getBookFile('sample-alice.epub');
      const files = unzipSync(new Uint8Array(await alice.arrayBuffer()));
      files['OPS/main?#0.xml'] = files['OPS/main0.xml']!;
      delete files['OPS/main0.xml'];
      const opf = strFromU8(files['OPS/fb.opf']!).replaceAll('main0.xml', 'main%3F%230.xml');
      files['OPS/fb.opf'] = strToU8(
        opf.replace(/<dc:title>.*?<\/dc:title>/, '<dc:title>Alice II</dc:title>'),
      );
      files['OPS/fb.ncx'] = strToU8(
        strFromU8(files['OPS/fb.ncx']!).replace('main0.xml', 'main%3F%230.xml#chapter_458'),
      );
      const second = new File([zipSync(files)], 'second.epub');
      const a = (await service.importBook(alice, []))!;
      const b = (await service.importBook(second, []))!;
      // Named as on the shelf, where a book can have been renamed.
      const renamed = { ...a, title: 'Alice I' };
      const merged = await mergeEpubs(
        service,
        [b, renamed],
        await service.loadSettings(),
        translate,
      );
      const { book } = await new DocumentLoader(merged.file).open();
      onTestFinished(() => book.destroy?.());

      expect(book.metadata.title).toBe('Alice II + Alice I');
      expect(book.toc?.map((item) => item.label)).toEqual(['Alice II', 'Alice I']);
      const chapter = (i: number) =>
        book.toc![i]!.subitems!.find((item) => item.label.includes('Rabbit Hole'))!;
      const [path, anchor] = book.splitTOCHref(chapter(0).href);
      const section = book.sections.find((s) => s.id === path);
      expect(section).toBeDefined();
      const doc = await section!.createDocument();
      expect(doc.getElementById(String(anchor))?.textContent).toContain('Alice was beginning');
      const css = doc.querySelector('link[rel="stylesheet"]')!.getAttribute('href')!;
      expect(await book.loadText!(section!.resolveHref!(css))).toBe(
        strFromU8(files['OPS/css/main.css']!),
      );
      expect(await book.loadText!(chapter(1).href)).toContain('Alice was beginning');
    });

    it('names a merge of three or more books after the first one', async ({ onTestFinished }) => {
      const a = (await service.importBook(await getBookFile('sample-alice.epub'), []))!;
      const books = ['Alice I', 'Alice II', 'Alice III'].map((title) => ({ ...a, title }));
      const merged = await mergeEpubs(service, books, await service.loadSettings(), translate);
      const { book } = await new DocumentLoader(merged.file).open();
      onTestFinished(() => book.destroy?.());

      expect(book.metadata.title).toBe('Alice I + 2 more');
      expect(book.toc?.map((item) => item.label)).toEqual(['Alice I', 'Alice II', 'Alice III']);
    });

    it.each([
      'cover',
      'library',
    ])('appends only new novel chapters and protects the original on %s failure', async (failure) => {
      const { downloadNovel } = await import('@/services/novel/novelImport');
      const { findNovel, saveNovelUpdate, withNovelPrefix } = await import(
        '@/services/novel/novelUpdate'
      );
      const text = await (await getBookFile('sample-alice.txt')).text();
      const parts = text.split(/^Chapter \d+.*$/m).slice(1, 5);
      const url = 'https://novels.example.org/alice';
      const chapters = parts.map((_, i) => ({ title: 'Chapter ' + (i + 1), url: url + '/' + i }));
      const fetchPage = vi.fn(async (href: string) => {
        const part = parts[Number(href.split('/').at(-1))]!;
        return {
          html: '<div id="content"><p>' + part.split(/\n\s*\n/).join('</p><p>') + '</p></div>',
          finalUrl: href,
        };
      });
      const toc = {
        title: 'Alice  in Wonderland',
        author: 'Lewis Carroll',
        chapters,
        coverUrl: null,
        weak: { title: false, author: false },
      };
      const original = await downloadNovel({ ...toc, chapters: chapters.slice(0, 3) }, url, {
        fetchPage,
      });
      const book = (await service.importBook(original.file, []))!;
      expect(findNovel([book], url)).toBe(book);
      const { book: doc } = await new DocumentLoader(original.file).open();
      const section = doc.sections[0]!;
      const paragraph = (await section.createDocument()).querySelectorAll('p')[1]!;
      const range = paragraph.ownerDocument.createRange();
      range.selectNodeContents(paragraph);
      const passage = range.toString();
      const cfi = CFI.joinIndir(section.cfi!, CFI.fromRange(range));
      await doc.destroy?.();
      const settings = await service.loadSettings();
      const mark = { cfi, createdAt: 1000, updatedAt: 1000, note: '' };
      await service.saveBookConfig(
        book,
        {
          updatedAt: 1000,
          location: cfi,
          booknotes: [
            { ...mark, id: 'mark', type: 'bookmark' },
            { ...mark, id: 'highlight', type: 'annotation', text: passage, note: 'Alice' },
          ],
        },
        settings,
      );
      fetchPage.mockClear();
      const append = (list: typeof chapters) =>
        withNovelPrefix(service, book, url, list, (previous) =>
          downloadNovel({ ...toc, title: 'A longer volume', chapters: list }, url, {
            fetchPage,
            previous,
          }),
        );
      await expect(
        append([chapters[1]!, chapters[0]!, ...chapters.slice(2)]),
      ).resolves.toBeUndefined();
      expect(fetchPage).not.toHaveBeenCalled();
      const files = unzipSync(new Uint8Array(await original.file.arrayBuffer()));
      files['toc.ncx'] = strToU8(strFromU8(files['toc.ncx']!).replace('Chapter 1', 'Edited label'));
      const edited = new File([zipSync(files)], original.file.name);
      await expect(
        withNovelPrefix(
          { loadBookContent: async () => ({ book, file: edited }) },
          book,
          url,
          chapters,
          async () => true,
        ),
      ).resolves.toBeUndefined();
      const result = await append(chapters);
      expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([chapters[3]!.url]);
      const library = [book];
      await service.saveLibraryBooks(library);
      const update = { hash: book.hash, url, title: book.title, count: 3 };
      const save = () => saveNovelUpdate(service, () => library, result!.file, update);
      if (failure === 'library') {
        const write = service.fs.writeFile.bind(service.fs);
        const failSave = vi.spyOn(service.fs, 'writeFile').mockImplementation(async (...args) => {
          if (args[0] === 'library.json') throw new Error('disk full');
          return write(...args);
        });
        await expect(save()).rejects.toThrow('disk full');
        expect((await service.loadLibraryBooks())[0]?.hash).toBe(update.hash);
        expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(true);
        const backup = JSON.parse(
          (await service.readFile('library.json.bak', 'Books', 'text')) as string,
        );
        const replacement = backup.find((row: { deletedAt?: number }) => !row.deletedAt);
        expect(replacement.hash).not.toBe(update.hash);
        expect(await service.exists(getLocalBookFilename(replacement), 'Books')).toBe(true);
        failSave.mockRestore();
      } else {
        vi.spyOn(service, 'generateCoverImageUrl').mockRejectedValueOnce(new Error('cover failed'));
        await expect(save()).rejects.toThrow('cover failed');
        expect(book.hash).toBe(update.hash);
        expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(true);
      }
      const editedConfig = await service.loadBookConfig(book, settings);
      editedConfig.booknotes!.find((note) => note.id === 'highlight')!.note = 'Later note';
      await service.saveBookConfig(book, editedConfig, settings);
      const updated = (await save())![0]!;
      expect(
        (await service.loadLibraryBooks()).filter((b) => !b.deletedAt).map((b) => b.hash),
      ).toEqual([updated.hash]);
      expect(await service.exists(getLocalBookFilename(book), 'Books')).toBe(false);
      const config = await service.loadBookConfig(updated, settings);
      expect(config.location).toBe(cfi);
      expect(config.booknotes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'bookmark', cfi }),
          expect.objectContaining({ type: 'annotation', cfi, note: 'Later note' }),
        ]),
      );
      const { book: reopened } = await new DocumentLoader(
        (await service.loadBookContent(updated)).file,
      ).open();
      expect(reopened.sections).toHaveLength(4);
      expect((await reopened.sections[3]!.createDocument()).body.textContent).toContain(
        'It was the White Rabbit, trotting slowly back again',
      );
      const { index, anchor } = reopened.resolveCFI!(config.location!)!;
      expect((anchor!(await reopened.sections[index]!.createDocument()) as Range).toString()).toBe(
        passage,
      );
      await reopened.destroy?.();
    });

    it('keeps the bookmarks, highlights, drawings and form answers of merged EPUBs', async () => {
      const settings = await service.loadSettings();
      const alice = await getBookFile('sample-alice.epub');
      const files = unzipSync(new Uint8Array(await alice.arrayBuffer()));
      files['OPS/fb.opf'] = strToU8(
        strFromU8(files['OPS/fb.opf']!)
          .replace(/<dc:title>.*?<\/dc:title>/, '<dc:title>Alice II</dc:title>')
          // An itemref's id goes in the CFIs of its section.
          .replace(/<itemref (?=[^>]*"main0")/, '<itemref id="ref0" '),
      );
      const a = (await service.importBook(alice, []))!;
      const b = (await service.importBook(new File([zipSync(files)], 'second.epub'), []))!;

      // The text a CFI covers, and the file of its section without the book's folder.
      const read = async (doc: BookDoc, cfi: string) => {
        const { index, anchor } = doc.resolveCFI!(cfi)!;
        const section = doc.sections[index]!;
        const range = anchor!(await section.createDocument()) as Range;
        return [section.id.split('/').pop(), range.toString()];
      };
      const stamps = { createdAt: 1000, updatedAt: 2000 };
      const expected: unknown[] = [];
      for (const source of [b, a]) {
        const { book: doc } = await new DocumentLoader(
          (await service.loadBookContent(source)).file,
        ).open();
        const cfiOf = async (file: string, paragraph: number, length: number) => {
          const section = doc.sections.find((s) => s.id.endsWith(file))!;
          const text = (await section.createDocument()).querySelectorAll('p')[paragraph]!;
          const range = text.ownerDocument.createRange();
          range.setStart(text.firstChild!, 0);
          range.setEnd(text.firstChild!, length);
          return CFI.joinIndir(section.cfi!, CFI.fromRange(range));
        };
        const bookmark = await cfiOf('main0.xml', 1, 0);
        const highlight = await cfiOf('main1.xml', 2, 12);
        const drawing = await cfiOf('main2.xml', 3, 8);
        const field = doc.sections[3]!.cfi!.replace(/\)$/, '!/4/2)');
        const note = { note: '', ...stamps };
        const booknotes: BookNote[] = [
          // The copies of a book can share a note, by its id.
          { ...note, id: 'shared', type: 'bookmark', cfi: bookmark, text: 'mark' },
          {
            ...note,
            id: 'highlight',
            type: 'annotation',
            cfi: highlight,
            text: 'words',
            style: 'underline',
            color: 'green',
            note: `from ${source.title}`,
            page: 7,
            bookHash: source.hash,
            metaHash: source.metaHash,
            xpointer0: '/body/DocFragment[5]/body/p[3]/text().0',
            xpointer1: '/body/DocFragment[5]/body/p[3]/text().12',
            crosspoint: { spine: 4, start_offset: 0, end_offset: 12 },
          },
          {
            ...note,
            id: 'drawing',
            type: 'ink',
            cfi: drawing,
            ink: [{ id: 's1', color: '#1a1a1a', width: 0.006, anchor: drawing, points: [[0, 1]] }],
          },
          ...withFormValue([], field, 'an answer', 1000),
          { ...note, id: 'gone', type: 'annotation', cfi: highlight, deletedAt: 3000 },
          { ...note, id: 'notebook', type: 'notebook', cfi: bookmark, note: '# Notes' },
        ];
        await service.saveBookConfig(source, { updatedAt: 1000, booknotes }, settings);
        expected.push(
          ['bookmark', 'mark', undefined, ...(await read(doc, bookmark))],
          ['annotation', 'words', 'green', ...(await read(doc, highlight))],
          ['ink', undefined, undefined, ...(await read(doc, drawing))],
          ['form', undefined, undefined, ...(await read(doc, field))],
        );
        await doc.destroy?.();
      }

      const { file, booknotes } = await mergeEpubs(service, [b, a], settings, translate);
      const merged = (await ingestFile(
        { file, booknotes, books: [] },
        { appService: service, settings, isLoggedIn: false },
      ))!;
      const config = await service.loadBookConfig(merged, settings);
      const { book: doc } = await new DocumentLoader(file).open();
      const notes = config.booknotes!.toSorted(
        (x, y) =>
          doc.resolveCFI!(x.cfi)!.index - doc.resolveCFI!(y.cfi)!.index ||
          CFI.compare(x.cfi, y.cfi),
      );
      const found = await Promise.all(
        notes.map(async (n) => [n.type, n.text, n.color, ...(await read(doc, n.cfi))]),
      );
      const byPlace = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).toSorted();
      expect(byPlace(found)).toEqual(byPlace(expected));
      // Every place is in its own book: the first four notes in the first half.
      const half = doc.sections.length / 2;
      expect(notes.map((n) => doc.resolveCFI!(n.cfi)!.index >= half)).toEqual([
        ...Array(4).fill(false),
        ...Array(4).fill(true),
      ]);
      expect(notes.filter((n) => n.type === 'annotation').map((n) => n.note)).toEqual([
        'from Alice II',
        `from ${a.title}`,
      ]);

      expect(new Set(notes.map((n) => n.id)).size).toBe(8);
      for (const n of notes) {
        expect([n.createdAt, n.updatedAt]).toEqual(n.type === 'form' ? [1000, 1000] : [1000, 2000]);
        // What held in the source book only.
        for (const key of ['page', 'bookHash', 'metaHash', 'xpointer0', 'xpointer1', 'crosspoint'])
          expect(n[key as keyof BookNote], key).toBeUndefined();
        if (n.ink) expect(n.ink[0]!.anchor).toBe(n.cfi);
        // The reader finds the answer of a field by its place.
        if (n.type === 'form') {
          expect(withFormValue([n], n.cfi, 'changed', 5000)).toHaveLength(1);
          const section = doc.sections[doc.resolveCFI!(n.cfi)!.index]!;
          expect(n.cfi).toBe(section.cfi!.replace(/\)$/, '!/4/2)'));
        }
      }
      // Old notes reach the other devices under the new book.
      expect(config.lastSyncedAtNotes).toBe(0);
      await doc.destroy?.();
    });

    it.each([
      [
        'lists a file it does not have',
        (files: Record<string, Uint8Array>) => {
          files['OPS/fb.opf'] = strToU8(
            strFromU8(files['OPS/fb.opf']!).replace(
              '</manifest>',
              '<item id="gone" href="fonts/gone.ttf" media-type="application/x-font-ttf"/></manifest>',
            ),
          );
        },
      ],
      [
        'lists a file twice',
        (files: Record<string, Uint8Array>) => {
          files['OPS/fb.opf'] = strToU8(
            strFromU8(files['OPS/fb.opf']!).replace(
              '</manifest>',
              '<item id="again" href="css/main.css" media-type="text/css"/></manifest>',
            ),
          );
        },
      ],
      [
        'has a heading without a link in its contents',
        (files: Record<string, Uint8Array>) => {
          files['OPS/fb.ncx'] = strToU8(
            strFromU8(files['OPS/fb.ncx']!).replace('src="title.xml"', 'src=""'),
          );
        },
      ],
    ])('merges an EPUB that %s', async (_, change) => {
      const alice = await getBookFile('sample-alice.epub');
      const files = unzipSync(new Uint8Array(await alice.arrayBuffer()));
      change(files);
      const a = (await service.importBook(alice, []))!;
      const b = (await service.importBook(new File([zipSync(files)], 'second.epub'), []))!;
      const merged = await mergeEpubs(service, [b, a], await service.loadSettings(), translate);
      const { book } = await new DocumentLoader(merged.file).open();
      expect(book.toc![0]!.subitems!.map((item) => item.label)).toEqual(
        book.toc![1]!.subitems!.map((item) => item.label),
      );
      const sections = book.sections.length / 2;
      const text = async (i: number) => (await book.sections[i]!.createDocument()).body.textContent;
      expect(await text(4)).toContain('Alice');
      expect(await text(4)).toBe(await text(4 + sections));
      book.destroy?.();
    });

    it('purges the sections an open kept for the next one', async () => {
      const book = (await service.importBook(await getBookFile('sample-alice.epub'), []))!;
      const stamp = (await service.getBookFileStamp(book))!;
      await service.saveBookCache(book, 'res-1.json', 'the text of a section', stamp);
      await service.saveBookCache({ ...book, hash: 'other' }, 'res-1.json', 'another', stamp);
      const kept = () =>
        withStore<IDBValidKey[]>('readonly', (store) => store.getAllKeys()).then((keys) =>
          keys.map(String).filter((key) => key.includes('/res-')),
        );
      expect(await kept()).toHaveLength(2);

      await service.deleteBook(book, 'purge');

      expect(await kept()).toEqual(['Cache/book-cache/other/res-1.json']);
    });

    it('saves a book opened from a URL with its bytes', async () => {
      const source = await getBookFile('sample-alice.txt');
      const remote = await service.openFile(bookUrl(source.name), 'None');
      await service.writeFile('url/alice.txt', 'Books', remote);
      expect(await opfsText('Readest/Books/url/alice.txt')).toBe(await source.text());
    });

    it('removes only newly created files when a write fails', async ({ onTestFinished }) => {
      const book = await getBookFile('sample-alice.txt');
      const saved = await book.text();
      await service.writeFile('failed/old.txt', 'Books', book);
      book.stream = () =>
        new ReadableStream({ pull: (c) => c.error(new Error('connection lost')) });
      const write = (path: string) => service.writeFile(path, 'Books', book);

      await expect(write('failed/new.txt')).rejects.toThrow('connection lost');
      expect(await service.exists('failed/new.txt', 'Books')).toBe(false);
      await expect(write('failed/old.txt')).rejects.toThrow('connection lost');
      expect(await service.readFile('failed/old.txt', 'Books', 'text')).toBe(saved);

      // A lookup that fails for another reason than NotFoundError (#8792)
      // can't tell whether the file is there, so the write stops before it.
      const lookup = vi.spyOn(FileSystemDirectoryHandle.prototype, 'getFileHandle');
      onTestFinished(() => lookup.mockRestore());
      const interrupted = new DOMException('lookup interrupted', 'AbortError');
      lookup.mockRejectedValueOnce(interrupted);
      await expect(write('failed/old.txt')).rejects.toBe(interrupted);
      expect(await opfsText('Readest/Books/failed/old.txt')).toBe(saved);
      // An empty new file would hide a book saved in IndexedDB before.
      await putIdbRecord('Readest/Books/failed/idb.txt', 'old bytes');
      lookup.mockRejectedValueOnce(interrupted);
      await expect(write('failed/idb.txt')).rejects.toBe(interrupted);
      expect(await service.readFile('failed/idb.txt', 'Books', 'text')).toBe('old bytes');
    });

    it('leaves no new file behind when its writable lets go of it late (#8480)', async () => {
      // Chromium gives a failed writable's lock back a moment after pipeTo
      // rejects, and removeEntry refuses a file a writable still holds. Under
      // load the cleanup ran in that moment and the empty file stayed. A second
      // writable that lets go 50 ms after the failure stands in for it.
      class LateUnlockFile extends File {
        override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
          return new ReadableStream({
            pull: async (c) => {
              const handle = await opfsFileHandle('Readest/Books/late/new.epub');
              const other = await handle.createWritable();
              setTimeout(() => void other.abort(), 50);
              c.error(new Error('connection lost'));
            },
          });
        }
      }

      await expect(
        service.writeFile('late/new.epub', 'Books', new LateUnlockFile([], 'new.epub')),
      ).rejects.toThrow('connection lost');
      expect(await service.exists('late/new.epub', 'Books')).toBe(false);
    });

    it('reads a file whole while it is saved again (#9397)', async () => {
      const path = 'busy/config.json';
      await service.writeFile(path, 'Books', '{"v":1}');
      // A save that comes once the read has the file, as Chromium then fails the read.
      const { getFile } = FileSystemFileHandle.prototype;
      let saved: Promise<void> | undefined;
      vi.spyOn(FileSystemFileHandle.prototype, 'getFile').mockImplementationOnce(async function (
        this: FileSystemFileHandle,
      ) {
        const file = await getFile.call(this);
        saved = service.writeFile(path, 'Books', '{"v":2}');
        await Promise.race([saved, new Promise((r) => setTimeout(r, 200))]);
        return file;
      });

      expect(await service.readFile(path, 'Books', 'text')).toBe('{"v":1}');
      await saved;
      expect(await service.readFile(path, 'Books', 'text')).toBe('{"v":2}');
    });

    it("doesn't take a config it can't look up or read for a book without one", async () => {
      const book = (await service.importBook(await getBookFile('sample-alice.epub'), []))!;
      const settings = await service.loadSettings();
      const load = () => service.loadBookConfig(book, settings);
      await service.saveBookConfig(book, { ...(await load()), location: 'saved' }, settings);

      const interrupted = new DOMException('lookup interrupted', 'AbortError');
      vi.spyOn(FileSystemDirectoryHandle.prototype, 'getFileHandle').mockRejectedValueOnce(
        interrupted,
      );
      await expect(load()).rejects.toThrow();
      const unreadable = new DOMException('cannot be read', 'NotReadableError');
      vi.spyOn(FileSystemFileHandle.prototype, 'getFile').mockRejectedValueOnce(unreadable);
      await expect(load()).rejects.toBe(unreadable);

      expect((await load()).location).toBe('saved');
      await service.deleteFile(getConfigFilename(book), 'Books');
      expect((await load()).location).toBeUndefined();
    });

    it("keeps another write's file when a write to the same path fails", async () => {
      // Folder imports of identical bytes write the same Books/<hash>/ files at
      // once. The failed one's cleanup must not delete what the other saved.
      class SlowBrokenFile extends File {
        override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
          return new ReadableStream({
            pull: (c) =>
              new Promise((r) => setTimeout(r, 100)).then(() =>
                c.error(new Error('connection lost')),
              ),
          });
        }
      }

      const failed = service.writeFile(
        'same/book.epub',
        'Books',
        new SlowBrokenFile([], 'book.epub'),
      );
      const saved = service.writeFile(
        'same/book.epub',
        'Books',
        new File(['book bytes'], 'book.epub'),
      );

      await expect(failed).rejects.toThrow('connection lost');
      await saved;
      expect(await opfsText('Readest/Books/same/book.epub')).toBe('book bytes');
    });
  });

  describe('when a write runs out of room', () => {
    // Firefox holds a site to 10 GB of storage until it is granted persistent
    // storage. A 1 MB quota override makes Chromium refuse the write the same
    // way, and granting persist() lifts the override, as Firefox lifts its cap.
    const { origin } = location;
    const setQuota = (quotaSize?: number) =>
      cdp().send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
    const book = () => new File([new Uint8Array(2 * 1024 * 1024)], 'book.pdf');

    beforeEach(() => setQuota(1024 * 1024));
    afterEach(async () => {
      vi.restoreAllMocks();
      await setQuota();
    });

    it.each(['Books', 'Data'] as const)('retries the %s write after a grant', async (base) => {
      // Make IndexedDB see the new quota even if the database was already open.
      await cdp().send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb' });
      const file = await getBookFile('sample-war-peace.mobi');
      vi.spyOn(navigator.storage, 'persisted').mockResolvedValue(false);
      const persist = vi.spyOn(navigator.storage, 'persist').mockImplementation(async () => {
        await setQuota();
        return true;
      });

      await service.writeFile(file.name, base, file);

      expect(persist).toHaveBeenCalledTimes(1);
      expect((await service.stats(file.name, base)).size).toBe(file.size);
    });

    it('fails with the quota error when persistent storage is refused', async () => {
      vi.spyOn(navigator.storage, 'persisted').mockResolvedValue(false);
      const persist = vi.spyOn(navigator.storage, 'persist').mockResolvedValue(false);

      await expect(service.writeFile('full/book.pdf', 'Books', book())).rejects.toMatchObject({
        name: 'QuotaExceededError',
      });
      expect(persist).toHaveBeenCalledTimes(1);
      expect(await service.exists('full/book.pdf', 'Books')).toBe(false);
    });

    it('asks once for books imported together', async () => {
      // Both writes fail before the answer comes back, as when the user is
      // still reading the prompt.
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const persisted = vi.spyOn(navigator.storage, 'persisted').mockImplementation(async () => {
        if (persisted.mock.calls.length === 2) answer();
        return false;
      });
      const persist = vi.spyOn(navigator.storage, 'persist').mockImplementation(async () => {
        await answered;
        await setQuota();
        return true;
      });

      await Promise.all([
        service.writeFile('a/book.pdf', 'Books', book()),
        service.writeFile('b/book.pdf', 'Books', book()),
      ]);

      expect(persist).toHaveBeenCalledTimes(1);
      expect(await service.exists('a/book.pdf', 'Books')).toBe(true);
      expect(await service.exists('b/book.pdf', 'Books')).toBe(true);
    });
  });

  describe('the file database connection (#8778)', () => {
    /** Deletes the file database, as another tab clearing site data does. */
    const deleteFileDatabase = () =>
      new Promise<'deleted' | 'blocked'>((resolve, reject) => {
        const request = indexedDB.deleteDatabase('AppFileSystem');
        request.onsuccess = () => resolve('deleted');
        request.onblocked = () => resolve('blocked');
        request.onerror = () => reject(request.error);
      });
    const countOpens = () => {
      const open = vi.spyOn(indexedDB, 'open');
      return () => open.mock.calls.filter(([name]) => name === 'AppFileSystem').length;
    };

    afterEach(() => vi.restoreAllMocks());

    it('reuses the open connection for later operations', async () => {
      await service.writeFile('a.json', 'Data', 'a');
      const opens = countOpens();

      await Promise.all([
        service.readFile('a.json', 'Data', 'text'),
        service.exists('a.json', 'Data'),
        service.stats('a.json', 'Data'),
        service.writeFile('b.json', 'Data', 'b'),
      ]);

      expect(await service.readFile('b.json', 'Data', 'text')).toBe('b');
      expect(opens()).toBe(0);
    });

    it('lets another tab delete the database, then opens it once for the next writes', async () => {
      await service.writeFile('a.json', 'Data', 'a');

      expect(await deleteFileDatabase()).toBe('deleted');
      const opens = countOpens();
      await Promise.all([
        service.writeFile('b.json', 'Data', 'b'),
        service.writeFile('c.json', 'Data', 'c'),
      ]);

      expect(opens()).toBe(1);
      expect(await service.readFile('c.json', 'Data', 'text')).toBe('c');
      expect(await service.exists('a.json', 'Data')).toBe(false);
    });

    it('opens the database again after an open fails', async () => {
      // A newer version on disk makes the open fail.
      expect(await deleteFileDatabase()).toBe('deleted');
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('AppFileSystem', 2);
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      });
      await expect(service.writeFile('a.json', 'Data', 'a')).rejects.toMatchObject({
        name: 'VersionError',
      });

      expect(await deleteFileDatabase()).toBe('deleted');
      await service.writeFile('a.json', 'Data', 'a');
      expect(await service.readFile('a.json', 'Data', 'text')).toBe('a');
    });
  });

  it('should resolve file paths with base prefix', async () => {
    const resolved = await service.resolveFilePath('test.json', 'Books');
    expect(resolved).toBe('Readest/Books/test.json');
  });

  it('should resolve empty Data path to prefix', async () => {
    const resolved = await service.resolveFilePath('', 'Data');
    expect(resolved).toBe('Readest');
  });

  it('should set localBooksDir after init', () => {
    expect(service.localBooksDir).toBe('Readest/Books');
  });

  fsTests(() => service);
  libraryTests(() => service);
  bookTests(() => service, getBookFile);
});
