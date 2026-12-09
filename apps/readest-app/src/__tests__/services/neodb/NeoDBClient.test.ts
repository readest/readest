// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { Book, BookConfig, BookNote } from '@/types/book';
import { NeoDBAuthError, NeoDBClient, NeoDBUnmatchedError } from '@/services/neodb';

const SERVER = 'https://neodb.social';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Route = (url: string, init: RequestInit) => Response | undefined;

const methodOf = (init?: RequestInit) => init?.method ?? 'GET';

/** Answers with the first matching route; the account preference is always there. */
const route = (...routes: Route[]) =>
  fetchMock.mockImplementation(async (url, init) => {
    for (const r of [...routes, on('GET', '/api/me/preference', () => preference(1))]) {
      const res = r(url, init);
      if (res) return res;
    }
    throw new Error(`unexpected ${methodOf(init)} ${url}`);
  });

const on =
  (method: string, path: string, respond: (init: RequestInit, url: string) => Response): Route =>
  (url, init) =>
    methodOf(init) === method && new URL(url).pathname === path ? respond(init, url) : undefined;

const calls = (method: string, path: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => methodOf(init) === method && new URL(url).pathname === path,
  );

const sent = (method: string, path: string, index = 0) =>
  JSON.parse(String(calls(method, path)[index]?.[1].body));

const preference = (visibility: number) =>
  json({
    default_visibility: visibility,
    default_crosspost: false,
    hidden_categories: [],
    catalog_languages: [],
    language: 'en',
  });

const item = (uuid: string, title: string, extra: Record<string, unknown> = {}) => ({
  uuid,
  title,
  category: 'book',
  author: ['Jane Austen'],
  publisher: ['Penguin'],
  pub_year: 2003,
  cover_image_url: null,
  isbn: null,
  ...extra,
});

const searchResult = (...items: unknown[]) => json({ data: items, pages: 1, count: items.length });

const notFound = () => json({ message: 'Mark not found' }, 404);

const book = (extra: Partial<Book> = {}) =>
  ({ hash: 'h', title: 'Pride and Prejudice', author: 'Jane Austen', ...extra }) as Book;

const cfg = (config: Partial<BookConfig>) => ({ updatedAt: 0, ...config }) as BookConfig;

const LINK = { server: SERVER, uuid: 'pp-uuid', title: 'Pride and Prejudice' };

const newClient = () => new NeoDBClient({ server: SERVER, accessToken: 'token' }, fetchMock);

const highlight = (id: string, text: string, note = '', extra: Partial<BookNote> = {}) =>
  ({
    id,
    type: 'annotation',
    cfi: `epubcfi(/6/2!/4/${id})`,
    text,
    note,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as BookNote;

const remoteNote = (uuid: string, content: string) => ({
  uuid,
  title: '',
  content,
  visibility: 1,
  created_time: '2026-12-01T00:00:00Z',
});

const noteList = (...notes: unknown[]) => json({ data: notes, pages: 1, count: notes.length });

describe('NeoDBClient.searchBooks', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  test('searches an ISBN-10 as its ISBN-13, the only form NeoDB indexes', async () => {
    route(on('GET', '/api/catalog/search', () => searchResult()));

    await newClient().searchBooks('0-14-143951-3');

    const url = new URL(calls('GET', '/api/catalog/search')[0]![0]);
    expect(url.searchParams.get('query')).toBe('9780141439518');
    expect(url.searchParams.get('category')).toBe('book');
  });

  test('sends the token, and lists books with their author and edition', async () => {
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(item('pp-uuid', 'Pride and Prejudice', { isbn: '9780141439518' }), {
          uuid: 'film',
          title: 'Pride and Prejudice',
          category: 'movie',
        }),
      ),
    );

    const found = await newClient().searchBooks('Pride and Prejudice');

    expect(calls('GET', '/api/catalog/search')[0]![1].headers).toMatchObject({
      Authorization: 'Bearer token',
    });
    expect(found).toEqual([
      {
        uuid: 'pp-uuid',
        title: 'Pride and Prejudice',
        author: 'Jane Austen',
        edition: 'Penguin · 2003',
        coverUrl: null,
        isbn: '9780141439518',
      },
    ]);
  });

  test('resolves a pasted link through catalog/fetch', async () => {
    route(on('GET', '/api/catalog/fetch', () => json(item('pp-uuid', 'Pride and Prejudice'))));

    const found = await newClient().searchBooks('https://www.goodreads.com/book/show/1885');

    const url = new URL(calls('GET', '/api/catalog/fetch')[0]![0]);
    expect(url.searchParams.get('url')).toBe('https://www.goodreads.com/book/show/1885');
    expect(found.map((c) => c.uuid)).toEqual(['pp-uuid']);
  });

  test('says when NeoDB is still importing a pasted link', async () => {
    route(on('GET', '/api/catalog/fetch', () => json({ message: 'Fetch in progress' }, 202)));

    await expect(newClient().searchBooks('https://openlibrary.org/books/OL1M')).rejects.toThrow(
      /still importing/i,
    );
  });
});

describe('NeoDBClient.pushProgress', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  test('links by ISBN and shelves an unmarked book as Reading with the account visibility', async () => {
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(
          item('other', 'Pride and Prejudice', { isbn: '9780393962949' }),
          item('pp-uuid', 'Pride and Prejudice', { isbn: '9780141439518' }),
        ),
      ),
      on('GET', '/api/me/shelf/item/pp-uuid', notFound),
      on('POST', '/api/me/shelf/item/pp-uuid', () => json({ message: 'OK' })),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({ type: 'percentage' })),
    );

    const link = await newClient().pushProgress(
      book({ metadata: { isbn: '9780141439518' } } as Partial<Book>),
      cfg({ progress: [25, 100] }),
    );

    expect(link).toEqual(LINK);
    expect(sent('POST', '/api/me/shelf/item/pp-uuid')).toEqual({
      shelf_type: 'progress',
      visibility: 1,
    });
    expect(sent('POST', '/api/me/shelf/item/pp-uuid/progress')).toEqual({
      type: 'percentage',
      value: '25',
    });
  });

  test('matches a book without an ISBN only when the title and an author agree', async () => {
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(item('pp-uuid', 'Pride and Prejudice', { author: ['Someone Else'] })),
      ),
    );

    await expect(newClient().pushProgress(book(), cfg({ progress: [1, 10] }))).rejects.toThrow(
      NeoDBUnmatchedError,
    );
    expect(calls('POST', '/api/me/shelf/item/pp-uuid')).toHaveLength(0);

    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(
          item('zh', '傲慢与偏见', { author: ['简·奥斯汀'] }),
          item('pp-uuid', 'Pride and Prejudice', { author: ['Jane  Austen'] }),
        ),
      ),
      on('GET', '/api/me/shelf/item/pp-uuid', () => json({ shelf_type: 'progress' })),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
    );

    await expect(newClient().pushProgress(book(), cfg({ progress: [1, 10] }))).resolves.toEqual(
      LINK,
    );

    // An entry that lists no author can't confirm the match: Link Book picks it.
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(item('pp-uuid', 'Pride and Prejudice', { author: [] })),
      ),
    );

    await expect(newClient().pushProgress(book(), cfg({ progress: [1, 10] }))).rejects.toThrow(
      NeoDBUnmatchedError,
    );

    // A name inside another name is not that author.
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(item('pp-uuid', 'Pride and Prejudice', { author: ['Ann'] })),
      ),
    );

    await expect(
      newClient().pushProgress(book({ author: 'Joanne Smith' }), cfg({ progress: [1, 10] })),
    ).rejects.toThrow(NeoDBUnmatchedError);

    // One of the book's authors is enough, written with or without initials' dots.
    route(
      on('GET', '/api/catalog/search', () =>
        searchResult(item('pp-uuid', 'Pride and Prejudice', { author: ['J.R.R. Tolkien'] })),
      ),
      on('GET', '/api/me/shelf/item/pp-uuid', () => json({ shelf_type: 'progress' })),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
    );

    await expect(
      newClient().pushProgress(
        book({ author: 'Christopher Tolkien, JRR Tolkien' }),
        cfg({ progress: [1, 10] }),
      ),
    ).resolves.toEqual(LINK);
  });

  test('uses the saved link without searching, unless it came from another server', async () => {
    route(
      on('GET', '/api/me/shelf/item/pp-uuid', () => json({ shelf_type: 'progress' })),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
      on('GET', '/api/catalog/search', () => searchResult(item('pp-uuid', 'Pride and Prejudice'))),
    );

    await newClient().pushProgress(book(), cfg({ progress: [1, 10], neodb: LINK }));
    expect(calls('GET', '/api/catalog/search')).toHaveLength(0);

    await newClient().pushProgress(
      book(),
      cfg({ progress: [1, 10], neodb: { ...LINK, server: 'https://eggplant.place' } }),
    );
    expect(calls('GET', '/api/catalog/search')).toHaveLength(1);
  });

  test('keeps the rating, comment, tags and visibility when moving a wishlist book to Reading', async () => {
    route(
      on('GET', '/api/me/shelf/item/pp-uuid', () =>
        json({
          shelf_type: 'wishlist',
          visibility: 2,
          rating_grade: 8,
          comment_text: 'Want this',
          tags: ['classics'],
        }),
      ),
      on('POST', '/api/me/shelf/item/pp-uuid', () => json({ message: 'OK' })),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
    );

    await newClient().pushProgress(book(), cfg({ progress: [3, 10], neodb: LINK }));

    expect(sent('POST', '/api/me/shelf/item/pp-uuid')).toEqual({
      shelf_type: 'progress',
      visibility: 2,
      rating_grade: 8,
      comment_text: 'Want this',
      tags: ['classics'],
    });
  });

  test('leaves a book on Reading, Finished or Dropped on its shelf', async () => {
    for (const shelf of ['progress', 'complete', 'dropped']) {
      fetchMock.mockReset();
      route(
        on('GET', '/api/me/shelf/item/pp-uuid', () => json({ shelf_type: shelf, visibility: 0 })),
        on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
      );

      await newClient().pushProgress(book(), cfg({ progress: [5, 10], neodb: LINK }));

      expect(calls('POST', '/api/me/shelf/item/pp-uuid')).toHaveLength(0);
      expect(sent('POST', '/api/me/shelf/item/pp-uuid/progress')).toEqual({
        type: 'percentage',
        value: '50',
      });
    }
  });

  test('marks the book Finished on reaching the end', async () => {
    route(
      on('GET', '/api/me/shelf/item/pp-uuid', () =>
        json({ shelf_type: 'progress', visibility: 0, rating_grade: null, tags: [] }),
      ),
      on('POST', '/api/me/shelf/item/pp-uuid/progress', () => json({})),
      on('POST', '/api/me/shelf/item/pp-uuid', () => json({ message: 'OK' })),
    );

    await newClient().pushProgress(book(), cfg({ progress: [10, 10], neodb: LINK }));

    expect(sent('POST', '/api/me/shelf/item/pp-uuid')).toMatchObject({
      shelf_type: 'complete',
      visibility: 0,
    });
  });

  test('reports a refused token as an auth error', async () => {
    route(on('GET', '/api/me/shelf/item/pp-uuid', () => json({ message: 'Unauthorized' }, 401)));

    await expect(
      newClient().pushProgress(book(), cfg({ progress: [1, 10], neodb: LINK })),
    ).rejects.toThrow(NeoDBAuthError);
  });
});

describe('NeoDBClient.syncNotes', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  const NOTES = '/api/me/note/item/pp-uuid/';

  // NeoDB answers each post with the note it made: n1, n2, …
  const posting = () => {
    let next = 0;
    return on('POST', NOTES, () => json(remoteNote(`n${++next}`, '')));
  };

  const deletes = () => fetchMock.mock.calls.filter(([, init]) => methodOf(init) === 'DELETE');

  test('posts a new highlight as a note with the account visibility, and keeps its uuid', async () => {
    route(
      on('GET', NOTES, () => noteList()),
      posting(),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: LINK,
        booknotes: [highlight('a', 'It is a truth\nuniversally acknowledged', 'Famous line')],
      }),
    );

    expect(sent('POST', NOTES)).toEqual({
      title: '',
      content: '> It is a truth\n> universally acknowledged\n\nFamous line',
      visibility: 1,
    });
    expect(result).toEqual({
      link: { ...LINK, notes: { a: 'n1' } },
      posted: 1,
      updated: 0,
      deleted: 0,
    });
  });

  test('takes over the same note posted from another device instead of posting it twice', async () => {
    route(on('GET', NOTES, () => noteList(remoteNote('n1', '> It is a truth'))));

    const result = await newClient().syncNotes(
      book(),
      cfg({ neodb: LINK, booknotes: [highlight('a', 'It is a truth')] }),
    );

    expect(calls('POST', NOTES)).toHaveLength(0);
    expect(result).toEqual({
      link: { ...LINK, notes: { a: 'n1' } },
      posted: 0,
      updated: 0,
      deleted: 0,
    });
  });

  test('replaces the note of a highlight whose note changed', async () => {
    route(
      on('GET', NOTES, () => noteList(remoteNote('n1', '> It is a truth\n\nold thought'))),
      on('DELETE', '/api/me/note/n1', () => json({ message: 'OK' })),
      on('POST', NOTES, () => json(remoteNote('n2', ''))),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: { ...LINK, notes: { a: 'n1' } },
        booknotes: [highlight('a', 'It is a truth', 'new thought')],
      }),
    );

    expect(calls('DELETE', '/api/me/note/n1')).toHaveLength(1);
    expect(sent('POST', NOTES).content).toBe('> It is a truth\n\nnew thought');
    expect(result).toEqual({
      link: { ...LINK, notes: { a: 'n2' } },
      posted: 0,
      updated: 1,
      deleted: 0,
    });
  });

  test('takes over another device’s note for an edited highlight instead of posting the edit twice', async () => {
    route(
      on('GET', NOTES, () =>
        noteList(
          remoteNote('n1', '> It is a truth\n\nold thought'),
          remoteNote('n2', '> It is a truth\n\nnew thought'),
        ),
      ),
      on('DELETE', '/api/me/note/n1', () => json({ message: 'OK' })),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: { ...LINK, notes: { a: 'n1' } },
        booknotes: [highlight('a', 'It is a truth', 'new thought')],
      }),
    );

    expect(calls('POST', NOTES)).toHaveLength(0);
    expect(deletes().map(([url]) => new URL(url).pathname)).toEqual(['/api/me/note/n1']);
    expect(result.link.notes).toEqual({ a: 'n2' });
    expect(result.updated).toBe(1);
  });

  test('never replaces or deletes a note it did not post, even one quoting the same passage', async () => {
    // Written on NeoDB, or by another app in the same quote form.
    route(
      on('GET', NOTES, () =>
        noteList(remoteNote('k1', '> It is a truth\n\nTheir thought\n\nChapter 1')),
      ),
      posting(),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: LINK,
        booknotes: [
          highlight('a', 'It is a truth', 'My thought'),
          highlight('b', 'It is a truth', '', { deletedAt: 5 }),
        ],
      }),
    );

    expect(deletes()).toHaveLength(0);
    expect(sent('POST', NOTES).content).toBe('> It is a truth\n\nMy thought');
    expect(result).toMatchObject({ posted: 1, updated: 0, deleted: 0 });
  });

  test('keeps two highlights of the same passage as two notes', async () => {
    route(
      on('GET', NOTES, () => noteList()),
      posting(),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: LINK,
        booknotes: [highlight('a', 'Again', 'first'), highlight('b', 'Again', 'second')],
      }),
    );

    expect(calls('POST', NOTES).map(([, init]) => JSON.parse(String(init.body)).content)).toEqual([
      '> Again\n\nfirst',
      '> Again\n\nsecond',
    ]);
    expect(result.link.notes).toEqual({ a: 'n1', b: 'n2' });
  });

  test('deletes the note of a highlight deleted in Readest, and leaves other notes alone', async () => {
    route(
      on('GET', NOTES, () =>
        noteList(
          remoteNote('n1', '> It is a truth'),
          remoteNote('mine', 'Written on NeoDB'),
          remoteNote('kept', '> Still here'),
        ),
      ),
      on('DELETE', '/api/me/note/n1', () => json({ message: 'OK' })),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: { ...LINK, notes: { a: 'n1', b: 'kept' } },
        booknotes: [
          highlight('a', 'It is a truth', '', { deletedAt: 5 }),
          highlight('b', 'Still here'),
          // The same passage highlighted again and deleted: the other highlight's note stays.
          highlight('c', 'Still here', '', { deletedAt: 5 }),
        ],
      }),
    );

    expect(deletes()).toHaveLength(1);
    expect(calls('DELETE', '/api/me/note/n1')).toHaveLength(1);
    expect(result).toEqual({
      link: { ...LINK, notes: { b: 'kept' } },
      posted: 0,
      updated: 0,
      deleted: 1,
    });
  });

  test('keeps the uuids it posted when a later request fails, and returns the failure', async () => {
    let next = 0;
    route(
      on('GET', NOTES, () => noteList()),
      on('POST', NOTES, () =>
        ++next === 1 ? json(remoteNote('n1', '')) : json({ message: 'Bad gateway' }, 502),
      ),
    );

    const result = await newClient()
      .syncNotes(
        book(),
        cfg({ neodb: LINK, booknotes: [highlight('a', 'First'), highlight('b', 'Second')] }),
      )
      .catch((thrown: unknown) => ({ thrown }));

    expect(result).toMatchObject({ link: { notes: { a: 'n1' } }, posted: 1 });
    expect(result).toHaveProperty('failure', expect.any(Error));
  });

  test('reads every page of notes, and sends bookmarks and handwriting nowhere', async () => {
    fetchMock.mockReset();
    route(
      (url, init) => {
        const u = new URL(url);
        if (methodOf(init) !== 'GET' || u.pathname !== NOTES) return undefined;
        return u.searchParams.get('page') === '2'
          ? json({ data: [remoteNote('n2', '> Second page')], pages: 2, count: 2 })
          : json({ data: [remoteNote('n1', '> First page')], pages: 2, count: 2 });
      },
      on('POST', NOTES, () => json(remoteNote('n3', ''))),
    );

    const result = await newClient().syncNotes(
      book(),
      cfg({
        neodb: LINK,
        booknotes: [
          highlight('a', 'First page'),
          highlight('b', 'Second page'),
          highlight('c', 'Bookmarked', '', { type: 'bookmark' }),
          highlight('d', '', 'ink', { type: 'ink' }),
        ],
      }),
    );

    expect(calls('POST', NOTES)).toHaveLength(0);
    expect(result).toMatchObject({ posted: 0, updated: 0, deleted: 0 });
  });
});
