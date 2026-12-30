import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from '@/app/opds/utils/opdsReq';
import { fetchShelfEntries } from '@/services/opds/shelf';
import { HlcGenerator } from '@/libs/crdt';
import { createOPDSBookshelf, persistedBookshelfSchema } from '@/services/bookshelves/definitions';
import { evaluateBookshelves } from '@/services/bookshelves/evaluate';
import { applyBookshelfDraft, readBookshelves } from '@/services/bookshelves/state';
import { useOPDSShelfStore } from '@/store/opdsShelfStore';
import { useSettingsStore } from '@/store/settingsStore';

const LIST = 'https://books.example/opds/new';
const list = { url: LIST, title: 'New', catalogId: 'cat', catalogName: 'Books' };

const feed = (body: string) =>
  `<feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>List</title>${body}</feed>`;
const book = (id: string, title: string, author = 'Ann Author') => `<entry>
  <id>${id}</id><title>${title}</title><author><name>${author}</name></author>
  <updated>2026-01-02T00:00:00Z</updated>
  <link rel="http://opds-spec.org/image" href="/covers/${id}.jpg" type="image/jpeg"/>
  <link rel="http://opds-spec.org/acquisition/open-access" href="/${id}.epub" type="application/epub+zip"/>
</entry>`;
const link = (href: string, title: string) => `<entry>
  <id>${href}</id><title>${title}</title>
  <link rel="subsection" href="${href}" type="application/atom+xml;profile=opds-catalog"/>
</entry>`;

let pages: Record<string, string>;
const requested = () => vi.mocked(fetchWithAuth).mock.calls.map(([url]) => new URL(url).pathname);

beforeEach(() => {
  pages = {};
  vi.mocked(fetchWithAuth)
    .mockReset()
    .mockImplementation(async (url: string) => {
      const text = pages[new URL(url).pathname];
      const res = new Response(text ?? '', { status: text === undefined ? 503 : 200 });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    });
});

describe('fetchShelfEntries', () => {
  it('reads the books of a list, each once', async () => {
    pages['/opds/new'] = feed(book('a', 'Alpha') + book('b', 'Beta') + book('a', 'Alpha'));
    expect(await fetchShelfEntries(list, undefined)).toEqual([
      {
        id: 'a',
        title: 'Alpha',
        author: 'Ann Author',
        format: 'EPUB',
        coverUrl: 'https://books.example/covers/a.jpg',
        updated: '2026-01-02T00:00:00Z',
        pageUrl: LIST,
        item: expect.objectContaining({
          entryId: 'a',
          acquisitionHref: '/a.epub',
          mimeType: 'application/epub+zip',
          baseURL: LIST,
        }),
      },
      expect.objectContaining({ id: 'b', title: 'Beta' }),
    ]);
  });

  it('has nothing to download for a book that is only sold or lent', async () => {
    pages['/opds/new'] = feed(
      book('a', 'Alpha').replace('acquisition/open-access', 'acquisition/buy'),
    );
    const [entry] = await fetchShelfEntries(list, undefined);
    expect(entry!.id).toBe('a');
    expect(entry!.item).toBeUndefined();
  });

  it('has nothing to download for a book on a web page', async () => {
    pages['/opds/new'] = feed(book('a', 'Alpha').replace('application/epub+zip', 'text/html'));
    const [entry] = await fetchShelfEntries(list, undefined);
    expect(entry!.id).toBe('a');
    expect(entry!.item).toBeUndefined();
  });

  it('follows a list of links to the page of each book, and skips links to other lists', async () => {
    pages['/opds/new'] = feed(
      link('/book/1', 'Alpha') + link('/authors', 'Authors') + link('/gone', 'Gone'),
    );
    // One book in two editions, as Project Gutenberg lists them: without images first.
    pages['/book/1'] = feed(book('1-plain', 'Alpha') + book('1-images', 'Alpha'));
    pages['/authors'] = feed(book('x', 'One') + book('y', 'Two'));
    const entries = await fetchShelfEntries(list, undefined);
    expect(entries.map(({ id, pageUrl }) => ({ id, pageUrl }))).toEqual([
      { id: '1-images', pageUrl: 'https://books.example/book/1' },
    ]);
  });

  it("doesn't read the page of a book it knows again", async () => {
    pages['/opds/new'] = feed(link('/book/1', 'Alpha') + link('/book/2', 'Beta'));
    pages['/book/1'] = feed(book('1', 'Alpha'));
    pages['/book/2'] = feed(book('2', 'Beta'));
    const known = (await fetchShelfEntries(list, undefined)).slice(0, 1);
    vi.mocked(fetchWithAuth).mockClear();
    expect((await fetchShelfEntries(list, undefined, known)).map((e) => e.id)).toEqual(['1', '2']);
    expect(requested()).toEqual(['/opds/new', '/book/2']);
  });

  it('reads the page of a book kept by an older version, which has no file to download', async () => {
    pages['/opds/new'] = feed(link('/book/1', 'Alpha') + link('/book/2', 'Beta'));
    pages['/book/1'] = feed(book('1', 'Alpha'));
    pages['/book/2'] = feed(book('2', 'Beta'));
    const old = (await fetchShelfEntries(list, undefined)).map(({ item: _, ...entry }) => entry);
    delete pages['/book/2'];
    const entries = await fetchShelfEntries(list, undefined, old);
    // The second page can't be read now, which is no reason to drop its book.
    expect(entries.map(({ id, item }) => [id, item?.acquisitionHref])).toEqual([
      ['1', '/1.epub'],
      ['2', undefined],
    ]);
  });

  it("sends the login to the catalog's own site only", async () => {
    pages['/opds/new'] = feed(link('https://elsewhere.example/1', 'A') + link('/book/1', 'B'));
    pages['/book/1'] = pages['/1'] = feed(book('1', 'Alpha'));
    const saved = { id: 'cat', name: 'Books', url: LIST, username: 'me', password: 'pw' };
    await fetchShelfEntries(list, saved);
    const logins = vi
      .mocked(fetchWithAuth)
      .mock.calls.map(([url, username]) => [new URL(url).host, username]);
    expect(logins).toEqual([
      ['books.example', 'me'],
      ['elsewhere.example', ''],
      ['books.example', 'me'],
    ]);
  });

  it('throws when the list cannot be read, or none of the pages it links to', async () => {
    await expect(fetchShelfEntries(list, undefined)).rejects.toThrow();
    pages['/opds/new'] = feed(link('/book/1', 'Alpha') + link('/book/2', 'Beta'));
    await expect(fetchShelfEntries(list, undefined)).rejects.toThrow();
  });
});

describe('a catalog list as a bookshelf', () => {
  const shelf = createOPDSBookshelf('New', list);
  const libraryBook = (progress?: [number, number]) =>
    ({ hash: `h${progress}`, title: 'Mine', author: '', format: 'EPUB', progress }) as Book;

  it('is a valid shelf that no library book matches, so older versions show nothing for it', () => {
    const { opds: _opds, ...asOlderVersionsReadIt } = shelf;
    const [result] = evaluateBookshelves(
      [libraryBook(), libraryBook([3, 9])],
      [asOlderVersionsReadIt],
    );
    expect(result!.books).toEqual([]);
  });

  it('keeps its list through saving and reading back', () => {
    expect(persistedBookshelfSchema.safeParse(shelf).success).toBe(true);
    const hlc = new HlcGenerator('device');
    const { state } = applyBookshelfDraft(
      { rows: {} },
      readBookshelves({}),
      [...readBookshelves({}), shelf],
      { userId: '', deviceId: 'device', next: () => hlc.next() },
      {},
    );
    const saved = readBookshelves({ bookshelves: state }).find((s) => s.id === shelf.id);
    expect(saved?.opds).toEqual(list);
  });
});

describe('opdsShelfStore', () => {
  const shelf = createOPDSBookshelf('New', list);
  let files: Record<string, string>;
  const appService = {
    exists: async (path: string) => path in files,
    readFile: async (path: string) => files[path],
    createDir: async () => {},
    writeFile: async (path: string, _base: string, content: string) => {
      files[path] = content;
    },
  } as unknown as AppService;
  const ids = () => useOPDSShelfStore.getState().lists[shelf.id]?.entries.map((e) => e.id);
  const setShelf = (enabled = true, catalog: object = {}, id = shelf.id) => {
    const hlc = new HlcGenerator('device');
    const { state } = applyBookshelfDraft(
      { rows: {} },
      readBookshelves({}),
      [...readBookshelves({}), { ...shelf, id, enabled }],
      { userId: '', deviceId: 'device', next: () => hlc.next() },
      {},
    );
    useSettingsStore.setState({
      settings: {
        bookshelves: state,
        opdsCatalogs: [
          { id: 'local', contentId: 'cat', name: 'Books', url: LIST, username: 'me', ...catalog },
        ],
      } as unknown as SystemSettings,
    });
  };

  beforeEach(() => {
    files = {};
    useOPDSShelfStore.setState({ lists: {}, loaded: false });
    pages['/opds/new'] = feed(book('a', 'Alpha'));
    setShelf();
  });

  it('reads a list with the login of its catalog, and again only after an hour or on request', async () => {
    const { refresh } = useOPDSShelfStore.getState();
    await refresh(appService);
    expect(ids()).toEqual(['a']);
    expect(vi.mocked(fetchWithAuth).mock.calls[0]![1]).toBe('me');

    pages['/opds/new'] = feed(book('b', 'Beta') + book('a', 'Alpha'));
    await refresh(appService);
    expect(ids()).toEqual(['a']);
    await refresh(appService, true);
    expect(ids()).toEqual(['b', 'a']);

    vi.useFakeTimers({ now: Date.now() + 61 * 60 * 1000, toFake: ['Date'] });
    pages['/opds/new'] = feed(book('c', 'Gamma'));
    await refresh(appService);
    vi.useRealTimers();
    expect(ids()).toEqual(['c']);
  });

  it('reads a list again on request while the lists are being checked', async () => {
    const { refresh } = useOPDSShelfStore.getState();
    await refresh(appService);
    pages['/opds/new'] = feed(book('b', 'Beta'));
    const checking = refresh(appService);
    await refresh(appService, true);
    await checking;
    expect(ids()).toEqual(['b']);
  });

  it('keeps the last books when the catalog is unreachable, also after a restart', async () => {
    await useOPDSShelfStore.getState().refresh(appService);
    useOPDSShelfStore.setState({ lists: {}, loaded: false });
    delete pages['/opds/new'];
    await useOPDSShelfStore.getState().refresh(appService, true);
    expect(ids()).toEqual(['a']);
  });

  it('keeps a list just added beside the ones on disk', async () => {
    await useOPDSShelfStore.getState().refresh(appService);
    useOPDSShelfStore.setState({ lists: {}, loaded: false });
    await useOPDSShelfStore.getState().add(appService, 'other', []);
    expect(Object.keys(JSON.parse(Object.values(files)[0]!))).toEqual([shelf.id, 'other']);
  });

  it.each([
    ['a hidden shelf', false, {}],
    ['a disabled catalog', true, { disabled: true }],
  ])('leaves the catalog alone for %s', async (_name, enabled, catalog) => {
    setShelf(enabled, catalog);
    await useOPDSShelfStore.getState().refresh(appService, true);
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it('keeps a list added while the others are being read', async () => {
    const { add, refresh } = useOPDSShelfStore.getState();
    const added = createOPDSBookshelf('Added', list).id;
    const read = vi.mocked(fetchWithAuth).getMockImplementation()!;
    vi.mocked(fetchWithAuth).mockImplementationOnce(async (...args) => {
      setShelf(true, {}, added);
      await add(appService, added, []);
      return read(...args);
    });
    await refresh(appService);
    expect(Object.keys(useOPDSShelfStore.getState().lists)).toEqual([added]);
  });

  it('forgets the books of a deleted shelf', async () => {
    await useOPDSShelfStore.getState().refresh(appService);
    useSettingsStore.setState({ settings: {} as SystemSettings });
    await useOPDSShelfStore.getState().refresh(appService);
    expect(ids()).toBeUndefined();
    expect(Object.values(files)).toEqual(['{}']);
  });
});
