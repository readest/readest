// A book read in place keeps the hash of its first import, so editing its file (in Calibre, in
// Sigil) changes the book without changing what its cache is filed under. The next open must show
// the file as it is now, not what an earlier open kept.
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { NodeAppService } from '@/services/nodeAppService';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import type { Book } from '@/types/book';

const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
const page = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>T</title></head><body>${body}</body></html>`;
// Stored, not deflated: editions with chapter names of one length are files of one size.
const epub = (chapter: string) =>
  zipSync(
    {
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(container),
      'content.opf': strToU8(
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">in-place</dc:identifier><dc:title>In Place</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="${chapter}.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
      ),
      'nav.xhtml': strToU8(
        page(`<nav epub:type="toc"><ol><li><a href="${chapter}.xhtml">C</a></li></ol></nav>`),
      ),
      [`${chapter}.xhtml`]: strToU8(page('<p>Text.</p>')),
    },
    { level: 0, mtime: new Date(2026, 0, 1) },
  );

describe('a book read in place whose file is edited', () => {
  let dir: string;
  let file: string;
  let service: NodeAppService;
  let book: Book;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'readest-in-place-'));
    service = new NodeAppService(path.join(dir, 'app'));
    await service.init();
    file = path.join(dir, 'Book.epub');
    await fsp.writeFile(file, epub('old'));
    book = (await service.importBook(file, [], { inPlace: true }))!;
    expect(book.filePath).toBe(file);
    useLibraryStore.getState().setLibrary([book]);
  });

  afterEach(async () => {
    useBookDataStore.setState({ booksData: {} });
    useReaderStore.setState({ viewStates: {} });
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const open = async () => {
    const key = `${book.hash}-1`;
    await useReaderStore
      .getState()
      .initViewState({ getAppService: async () => service } as never, book.hash, key);
    const { bookDoc } = useBookDataStore.getState().getBookData(key)!;
    useReaderStore.getState().clearViewState(key);
    useBookDataStore.getState().clearBookData(key);
    return bookDoc!.sections.map((section) => section.id);
  };
  const keptSnapshot = () => service.readFile(`book-cache/${book.hash}/epub.json`, 'Cache', 'text');

  test('opens as the edited file, though its name, size and hash are the same', async () => {
    expect(await open()).toEqual(['old.xhtml']);
    await vi.waitFor(async () => expect(await keptSnapshot()).toContain('old.xhtml'));

    const before = await fsp.stat(file);
    await fsp.writeFile(file, epub('new'));
    await fsp.utimes(file, before.atime, new Date(before.mtimeMs + 60_000));
    expect((await fsp.stat(file)).size).toBe(before.size);

    expect(await open()).toEqual(['new.xhtml']);
  });
});
