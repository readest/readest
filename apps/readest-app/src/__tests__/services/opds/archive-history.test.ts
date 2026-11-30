// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveOpdsArchiveSource,
  createOpdsArchiveSource,
  persistOpdsArchive,
} from '@/services/opds/archiveHistory';
import { getOpdsArchiveBookHash } from '@/services/opds/archiveSource';
import { createOPDSArchiveTransport } from '@/services/opds/archiveTransport';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { AppService } from '@/types/system';
import type { OPDSArchivePreview } from '@/services/opds/archivePreview';
import type { Book } from '@/types/book';
import { REL, type OPDSCatalog, type OPDSPublication } from '@/types/opds';

vi.mock('@/services/opds/archiveTransport', () => ({ createOPDSArchiveTransport: vi.fn() }));
const pushChanges = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/libs/sync', () => ({
  SyncClient: class {
    pushChanges = pushChanges;
  },
}));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => true }));
vi.mock('@/services/sync/cloudSyncProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/cloudSyncProvider')>()),
  isReadestCloudEnabled: () => true,
}));

const catalog: OPDSCatalog = {
  id: 'device-id',
  contentId: 'a'.repeat(32),
  name: 'Remote Books',
  url: 'https://catalog.example/feed?key=local',
  username: 'fixture-user',
  password: 'fixture-pass',
};

const publication = (token: string): OPDSPublication => ({
  metadata: { id: 'publication-id', title: 'Volume 12' },
  links: [
    {
      rel: REL.ACQ,
      type: 'application/vnd.comicbook+zip',
      href: `https://files.example/volume-12.cbz?signature=${token}`,
    },
  ],
  images: [],
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem('user');
  useLibraryStore.getState().setLibrary([]);
  useSettingsStore.getState().settings.opdsCatalogs = [];
});

describe('range archive history source', () => {
  it('resolves a fresh signed acquisition without serializing either URL credential', async () => {
    const first = publication('expired');
    const feedURL = 'https://catalog.example/titles?page=2';
    const source = createOpdsArchiveSource(catalog, first, first.links[0]!.href!, feedURL, feedURL);
    expect(JSON.stringify(source)).not.toMatch(/signature|expired|\.cbz|key|fixture-pass/);
    expect(source?.feedPath).toBe('/titles?page=2');

    useSettingsStore.getState().settings.opdsCatalogs = [{ ...catalog, id: 'peer-device-id' }];
    const book: Book = {
      hash: getOpdsArchiveBookHash(null, source!),
      format: 'CBZ',
      title: 'Volume 12',
      author: '',
      createdAt: 1,
      updatedAt: 1,
      metadata: { title: 'Volume 12', author: '', language: 'en', opdsArchiveSource: source },
    };
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(
      vi.fn(async () => Response.json({ publications: [publication('fresh')] })),
    );

    const resolved = await resolveOpdsArchiveSource(book);
    expect(createOPDSArchiveTransport).toHaveBeenCalledWith(
      feedURL,
      expect.objectContaining({
        id: 'peer-device-id',
        username: 'fixture-user',
      }),
    );
    expect(resolved).toEqual({
      url: 'https://files.example/volume-12.cbz?signature=fresh',
      catalog: { id: 'peer-device-id', name: 'Remote Books', url: catalog.url },
    });
  });

  const sourceBook = (pub: OPDSPublication, feedURL: string) => {
    const source = createOpdsArchiveSource(catalog, pub, pub.links[0]!.href!, feedURL, feedURL)!;
    return {
      hash: getOpdsArchiveBookHash(null, source),
      format: 'CBZ',
      title: 'Volume 12',
      author: '',
      createdAt: 1,
      updatedAt: 1,
      metadata: { title: 'Volume 12', author: '', language: 'en', opdsArchiveSource: source },
    } satisfies Book;
  };

  it('selects the archive when the same path also serves an EPUB and the feed reorders links', async () => {
    const feedURL = 'https://catalog.example/titles';
    const archive = {
      href: 'https://catalog.example/download?id=7&format=cbz',
      type: 'application/vnd.comicbook+zip',
      rel: REL.ACQ,
    };
    const ebook = {
      href: 'https://catalog.example/download?id=7&format=epub',
      type: 'application/epub+zip',
      rel: REL.ACQ,
    };
    const original = { ...publication('first'), links: [archive, ebook] };
    useSettingsStore.getState().settings.opdsCatalogs = [catalog];
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(
      vi.fn(async () =>
        Response.json({
          publications: [{ ...original, links: [ebook, archive] }],
        }),
      ),
    );

    expect((await resolveOpdsArchiveSource(sourceBook(original, feedURL)))?.url).toBe(archive.href);
  });

  it('uses the acquisition from a single Atom entry document', async () => {
    const detailURL = 'https://catalog.example/details/12';
    const selected = publication('expired');
    useSettingsStore.getState().settings.opdsCatalogs = [catalog];
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(
      vi.fn(
        async () =>
          new Response(
            `<entry xmlns="http://www.w3.org/2005/Atom">
        <id>publication-id</id><title>Volume 12</title>
        <link rel="${REL.ACQ}" type="application/vnd.comicbook+zip"
              href="https://files.example/volume-12.cbz?signature=new"/>
      </entry>`,
          ),
      ),
    );

    expect((await resolveOpdsArchiveSource(sourceBook(selected, detailURL)))?.url).toBe(
      'https://files.example/volume-12.cbz?signature=new',
    );
  });

  it('finds an archive that moved to the next page of the recorded feed', async () => {
    const page1 = 'https://catalog.example/titles?page=1';
    const page2 = 'https://catalog.example/titles?page=2';
    const transported = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === page1
        ? Response.json({ publications: [], links: [{ rel: 'next', href: '?page=2' }] })
        : Response.json({ publications: [publication('fresh')], links: [] }),
    );
    useSettingsStore.getState().settings.opdsCatalogs = [catalog];
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(transported);

    expect((await resolveOpdsArchiveSource(sourceBook(publication('old'), page1)))?.url).toBe(
      'https://files.example/volume-12.cbz?signature=fresh',
    );
    expect(transported.mock.calls.map(([url]) => url)).toEqual([page1, page2]);
  });

  it('walks at most five pages and stops at a repeated page', async () => {
    const page1 = 'https://catalog.example/titles?page=1';
    const source = sourceBook(publication('old'), page1);
    useSettingsStore.getState().settings.opdsCatalogs = [catalog];
    const loop = vi.fn(async (url: RequestInfo | URL) => {
      const page = Number(new URL(String(url)).searchParams.get('page'));
      return Response.json({
        publications: [],
        links: [{ rel: 'next', href: `?page=${3 - page}` }],
      });
    });
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(loop);
    expect(await resolveOpdsArchiveSource(source)).toBeUndefined();
    expect(loop).toHaveBeenCalledTimes(2);

    const long = vi.fn(async (url: RequestInfo | URL) => {
      const page = Number(new URL(String(url)).searchParams.get('page'));
      return Response.json({
        publications: [],
        links: [{ rel: 'next', href: `?page=${page + 1}` }],
      });
    });
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(long);
    expect(await resolveOpdsArchiveSource(source)).toBeUndefined();
    expect(long).toHaveBeenCalledTimes(5);
  });

  it('keeps the bare OPDS marker on child feeds, including pagination', () => {
    const selected = publication('expired');
    const feed = 'https://catalog.example/titles/Comics/?opds&page=2';
    const href = selected.links[0]!.href!;
    expect(createOpdsArchiveSource(catalog, selected, href, feed, feed)?.feedPath).toBe(
      '/titles/Comics/?opds&page=2',
    );
    expect(
      createOpdsArchiveSource(catalog, selected, href, feed.replace('opds', 'opds=secret'), feed),
    ).toBeUndefined();
  });

  it('repeats a supported search using the publication title rather than the original term', async () => {
    const rawSearch = 'https://catalog.example/search?query=my-private-query';
    const selected = publication('old');
    const book = sourceBook(selected, rawSearch);
    const source = book.metadata.opdsArchiveSource;
    expect(source).toMatchObject({ feedPath: '/search', searchParam: 'query' });
    expect(JSON.stringify(source)).not.toContain('my-private-query');

    useSettingsStore.getState().settings.opdsCatalogs = [catalog];
    const transported = vi.fn(async () =>
      Response.json({
        publications: [publication('fresh')],
      }),
    );
    vi.mocked(createOPDSArchiveTransport).mockReturnValue(transported);
    expect((await resolveOpdsArchiveSource(book))?.url).toBe(
      'https://files.example/volume-12.cbz?signature=fresh',
    );
    expect(transported).toHaveBeenCalledWith('https://catalog.example/search?query=Volume+12', {
      signal: undefined,
    });
  });

  it('does not persist indistinguishable archive variants', () => {
    const feedURL = 'https://catalog.example/titles';
    const base = publication('old');
    const archive = base.links[0]!;
    const selected = {
      ...base,
      links: [
        { ...archive, href: 'https://files.example/get?edition=1' },
        { ...archive, href: 'https://files.example/get?edition=2' },
      ],
    };
    expect(
      createOpdsArchiveSource(catalog, selected, selected.links[0]!.href!, feedURL, feedURL),
    ).toBeUndefined();
  });

  it('publishes the scoped row as soon as the reader saves it locally', async () => {
    const initial = sourceBook(publication('old'), catalog.url);
    const owner = 'fixture-account';
    localStorage.setItem('user', JSON.stringify({ id: owner }));
    const book: Book = {
      ...initial,
      hash: getOpdsArchiveBookHash(owner, initial.metadata.opdsArchiveSource),
    };
    const appService = {
      createDir: vi.fn(async () => {}),
      saveLibraryBooks: vi.fn(async () => {}),
      exists: vi.fn(async () => false),
    } as unknown as AppService;
    const preview = {
      book,
      doc: { getCover: vi.fn(async () => null) },
    } as unknown as OPDSArchivePreview;
    await persistOpdsArchive(appService, preview);

    expect(appService.saveLibraryBooks).toHaveBeenCalledWith([book]);
    expect(pushChanges).toHaveBeenCalledWith({ books: [book] });
    expect(book.syncedAt).toBeUndefined();
  });

  it('keeps an unknown query string out of the cross-device reference', () => {
    const selected = publication('expired');
    const signedFeed = 'https://catalog.example/titles?token=private';
    expect(
      createOpdsArchiveSource(catalog, selected, selected.links[0]!.href!, signedFeed, signedFeed),
    ).toBeUndefined();
  });
});
