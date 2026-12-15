// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OPDSCatalog, OPDSFeed, OPDSPublication } from '@/types/opds';
import { REL } from '@/types/opds';
import type { AppService } from '@/types/system';

vi.mock('@/services/opds/feedChecker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/opds/feedChecker')>();
  return {
    ...actual,
    fetchFeed: vi.fn(),
  };
});

import { fetchFeed } from '@/services/opds/feedChecker';
import {
  clearOPDSVirtualFeed,
  extractVirtualEntries,
  fetchVirtualFeedPage,
  getOPDSCatalogKey,
  getVirtualBookHash,
  inferOPDSBookFormat,
  isOPDSBackedBook,
  isSameOriginAsCatalog,
  isVirtualOPDSBook,
  loadOPDSVirtualFeed,
  MAX_VIRTUAL_ENTRIES_PER_CATALOG,
  pruneOPDSVirtualFeeds,
  resolveSafeHttpURL,
  saveOPDSVirtualFeed,
  toVirtualBook,
} from '@/services/opds/virtualFeed';
import {
  listOPDSEntryMappings,
  listOPDSSourceMappings,
  migrateOPDSCatalogMappings,
  upsertOPDSEntryMapping,
  upsertOPDSSourceMapping,
  withOPDSDb,
} from '@/services/opds/sourceMap';
import {
  getOPDSCoverUrlKey,
  MAX_COVER_URLS,
  useOPDSVirtualLibraryStore,
} from '@/store/opdsVirtualLibraryStore';

const mockedFetchFeed = vi.mocked(fetchFeed);

const makeCatalog = (overrides: Partial<OPDSCatalog> = {}): OPDSCatalog => ({
  id: 'cat-local-1',
  contentId: 'cat-content-1',
  name: 'Calibre Home',
  url: 'https://books.example.com/opds',
  showInBookshelf: true,
  ...overrides,
});

const makePub = (
  id: string,
  title: string,
  href: string,
  type = 'application/epub+zip',
  coverHref?: string,
): OPDSPublication => ({
  metadata: {
    id,
    title,
    author: [{ name: 'Jane Author', links: [] }],
    updated: '2026-12-01T00:00:00Z',
  },
  links: [{ rel: REL.ACQ, href, type }],
  images: coverHref ? [{ rel: REL.COVER[0], href: coverHref, type: 'image/jpeg' }] : [],
});

interface FeedRow {
  catalog_id: string;
  feed_url: string;
  next_page_url: string | null;
  fetched_at: number;
}

interface EntryRow {
  catalog_id: string;
  entry_id: string;
  position: number;
  title: string;
  author: string;
  acquisition_url: string;
  mime_type: string;
  cover_url: string | null;
  updated: string | null;
  metadata_json: string | null;
}

interface MappingRow {
  catalog_id: string;
  entry_id: string;
  book_hash: string;
}

interface SourceMappingRow {
  catalog_id: string;
  source_url: string;
  book_hash: string;
}

class InMemoryOPDSDatabase {
  feeds = new Map<string, FeedRow>();
  entries = new Map<string, EntryRow>();
  mappings = new Map<string, MappingRow>();
  sourceMappings = new Map<string, SourceMappingRow>();
  executedSql: string[] = [];
  failOnSql?: (normalizedSql: string) => boolean;

  execute = vi.fn(async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    this.executedSql.push(normalized);
    if (this.failOnSql?.(normalized)) {
      throw new Error(`Injected SQL failure on: ${normalized}`);
    }

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rowsAffected: 0, lastInsertId: 0 };
    }

    if (
      normalized.startsWith('UPDATE opds_virtual_feeds SET next_page_url = ? WHERE catalog_id = ?')
    ) {
      const [next_page_url, catalog_id] = params as [string | null, string];
      const existing = this.feeds.get(catalog_id);
      if (!existing) {
        return { rowsAffected: 0, lastInsertId: 0 };
      }
      this.feeds.set(catalog_id, {
        ...existing,
        next_page_url,
      });
      return { rowsAffected: 1, lastInsertId: 0 };
    }

    if (normalized.startsWith('DELETE FROM opds_virtual_entries WHERE catalog_id NOT IN')) {
      const keep = new Set(params as string[]);
      let count = 0;
      for (const [k, row] of this.entries.entries()) {
        if (!keep.has(row.catalog_id)) {
          this.entries.delete(k);
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized.startsWith('DELETE FROM opds_virtual_feeds WHERE catalog_id NOT IN')) {
      const keep = new Set(params as string[]);
      let count = 0;
      for (const catalogId of Array.from(this.feeds.keys())) {
        if (!keep.has(catalogId)) {
          this.feeds.delete(catalogId);
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized === 'DELETE FROM opds_virtual_entries') {
      const count = this.entries.size;
      this.entries.clear();
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized === 'DELETE FROM opds_virtual_feeds') {
      const count = this.feeds.size;
      this.feeds.clear();
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized.startsWith('DELETE FROM opds_virtual_entries WHERE catalog_id = ?')) {
      const [catalogId] = params as [string];
      let count = 0;
      for (const [k, row] of this.entries.entries()) {
        if (row.catalog_id === catalogId) {
          this.entries.delete(k);
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized.startsWith('DELETE FROM opds_virtual_feeds WHERE catalog_id = ?')) {
      const [catalogId] = params as [string];
      const deleted = this.feeds.delete(catalogId);
      return { rowsAffected: deleted ? 1 : 0, lastInsertId: 0 };
    }
    if (normalized.startsWith('DELETE FROM opds_entry_mappings WHERE catalog_id = ?')) {
      const [catalogId] = params as [string];
      let count = 0;
      for (const [k, row] of this.mappings.entries()) {
        if (row.catalog_id === catalogId) {
          this.mappings.delete(k);
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized.startsWith('DELETE FROM opds_source_mappings WHERE catalog_id = ?')) {
      const [catalogId] = params as [string];
      let count = 0;
      for (const [k, row] of this.sourceMappings.entries()) {
        if (row.catalog_id === catalogId) {
          this.sourceMappings.delete(k);
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }

    if (
      normalized.startsWith('INSERT OR IGNORE INTO opds_entry_mappings') ||
      (normalized.startsWith('INSERT INTO opds_entry_mappings') &&
        normalized.includes('SELECT ?, entry_id'))
    ) {
      const [newCatalogId, oldCatalogId] = params as [string, string];
      const overwrite = normalized.includes('DO UPDATE');
      let count = 0;
      for (const row of Array.from(this.mappings.values())) {
        if (row.catalog_id !== oldCatalogId) continue;
        const key = `${newCatalogId}\0${row.entry_id}`;
        if (overwrite || !this.mappings.has(key)) {
          this.mappings.set(key, { ...row, catalog_id: newCatalogId });
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (
      normalized.startsWith('INSERT OR IGNORE INTO opds_source_mappings') ||
      (normalized.startsWith('INSERT INTO opds_source_mappings') &&
        normalized.includes('SELECT ?, source_url'))
    ) {
      const [newCatalogId, oldCatalogId] = params as [string, string];
      const overwrite = normalized.includes('DO UPDATE');
      let count = 0;
      for (const row of Array.from(this.sourceMappings.values())) {
        if (row.catalog_id !== oldCatalogId) continue;
        const key = `${newCatalogId}\0${row.source_url}`;
        if (overwrite || !this.sourceMappings.has(key)) {
          this.sourceMappings.set(key, { ...row, catalog_id: newCatalogId });
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }
    if (normalized.startsWith('INSERT OR IGNORE INTO opds_virtual_feeds')) {
      const [newCatalogId, oldCatalogId] = params as [string, string];
      const existing = this.feeds.get(oldCatalogId);
      if (existing && !this.feeds.has(newCatalogId)) {
        this.feeds.set(newCatalogId, { ...existing, catalog_id: newCatalogId });
        return { rowsAffected: 1, lastInsertId: 0 };
      }
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    if (
      normalized.startsWith('INSERT OR IGNORE INTO opds_virtual_entries') &&
      normalized.includes('SELECT ?, entry_id')
    ) {
      const [newCatalogId, oldCatalogId] = params as [string, string];
      let count = 0;
      for (const row of Array.from(this.entries.values())) {
        if (row.catalog_id !== oldCatalogId) continue;
        const key = `${newCatalogId}\0${row.entry_id}`;
        if (!this.entries.has(key)) {
          this.entries.set(key, { ...row, catalog_id: newCatalogId });
          count++;
        }
      }
      return { rowsAffected: count, lastInsertId: 0 };
    }

    if (normalized.startsWith('INSERT INTO opds_virtual_feeds')) {
      const [catalog_id, feed_url, next_page_url, fetched_at] = params as [
        string,
        string,
        string | null,
        number,
      ];
      this.feeds.set(catalog_id, { catalog_id, feed_url, next_page_url, fetched_at });
    } else if (
      normalized.startsWith('INSERT INTO opds_virtual_entries') ||
      normalized.startsWith('INSERT OR IGNORE INTO opds_virtual_entries')
    ) {
      const [
        catalog_id,
        entry_id,
        position,
        title,
        author,
        acquisition_url,
        mime_type,
        cover_url,
        updated,
        metadata_json,
      ] = params as [
        string,
        string,
        number,
        string,
        string,
        string,
        string,
        string | null,
        string | null,
        string | null,
      ];
      const key = `${catalog_id}\0${entry_id}`;
      if (normalized.startsWith('INSERT OR IGNORE') && this.entries.has(key)) {
        return { rowsAffected: 0, lastInsertId: 0 };
      }
      this.entries.set(key, {
        catalog_id,
        entry_id,
        position,
        title,
        author,
        acquisition_url,
        mime_type,
        cover_url,
        updated,
        metadata_json,
      });
    } else if (normalized.startsWith('INSERT INTO opds_entry_mappings')) {
      const [catalog_id, entry_id, book_hash] = params as [string, string, string];
      this.mappings.set(`${catalog_id}\0${entry_id}`, { catalog_id, entry_id, book_hash });
    } else if (normalized.startsWith('INSERT INTO opds_source_mappings')) {
      const [catalog_id, source_url, book_hash] = params as [string, string, string];
      this.sourceMappings.set(`${catalog_id}\0${source_url}`, {
        catalog_id,
        source_url,
        book_hash,
      });
    }
    return { rowsAffected: 1, lastInsertId: 0 };
  });

  select = vi.fn(async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.includes('FROM opds_virtual_feeds')) {
      const [catalogId] = params as [string];
      const row = this.feeds.get(catalogId);
      return row ? [row] : [];
    }
    if (normalized.includes('MAX(position)')) {
      const [catalogId] = params as [string];
      const positions = Array.from(this.entries.values())
        .filter((r) => r.catalog_id === catalogId)
        .map((r) => r.position);
      return [
        {
          max_pos: positions.length ? Math.max(...positions) : null,
          entry_count: positions.length,
        },
      ];
    }
    if (normalized.includes('FROM opds_virtual_entries')) {
      const [catalogId] = params as [string];
      return Array.from(this.entries.values())
        .filter((r) => r.catalog_id === catalogId)
        .sort((a, b) => a.position - b.position);
    }
    if (
      normalized.includes('FROM opds_entry_mappings') &&
      normalized.includes('WHERE catalog_id IN')
    ) {
      const ids = params as string[];
      return Array.from(this.mappings.values()).filter((r) => ids.includes(r.catalog_id));
    }
    if (
      normalized.includes('FROM opds_source_mappings') &&
      normalized.includes('WHERE catalog_id IN')
    ) {
      const ids = params as string[];
      return Array.from(this.sourceMappings.values()).filter((r) => ids.includes(r.catalog_id));
    }
    return [];
  });

  batch = vi.fn(async () => {});
  close = vi.fn(async () => {});
}

const makeAppService = (db: InMemoryOPDSDatabase): AppService =>
  ({ openDatabase: vi.fn(async () => db) }) as unknown as AppService;

describe('OPDS virtual feed & mappings', () => {
  beforeEach(() => {
    mockedFetchFeed.mockReset();
    useOPDSVirtualLibraryStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces stable catalog keys, virtual hashes, and normalized Book projections', () => {
    const catalog = makeCatalog();
    expect(getOPDSCatalogKey(catalog)).toBe('cat-content-1');
    expect(getOPDSCatalogKey({ id: 'only-id' })).toBe('only-id');

    const h1 = getVirtualBookHash('cat-content-1', 'urn:book:1');
    const h2 = getVirtualBookHash('cat-content-1', 'urn:book:1');
    expect(h1).toBe(h2);
    expect(h1.startsWith('opds:')).toBe(true);

    const book = toVirtualBook(
      {
        catalogId: 'cat-content-1',
        entryId: 'urn:book:1',
        position: 0,
        title: '',
        author: 'Frank Herbert',
        acquisitionUrl: 'https://books.example.com/dune.pdf',
        mimeType: 'application/octet-stream',
        coverUrl: 'https://books.example.com/dune.jpg',
        updated: '2026-12-01T00:00:00Z',
        metadata: { author: ['Frank Herbert', 'Brian Herbert'] },
      },
      'Calibre Home',
      null,
      'Localized Untitled',
    );
    expect(book.hash).toBe(h1);
    expect(book.format).toBe('PDF');
    expect(book.title).toBe('Localized Untitled');
    expect(book.metadata?.author).toBe('Frank Herbert, Brian Herbert');
    expect(book.metadata?.language).toBe('');
    expect(isVirtualOPDSBook(book)).toBe(true);
    expect(isOPDSBackedBook(book)).toBe(true);
    expect(book.downloadedAt).toBeUndefined();
    expect(book.uploadedAt).toBeUndefined();
  });

  it('infers format from trailing filename extension when MIME type is application/octet-stream', () => {
    expect(
      inferOPDSBookFormat('application/octet-stream', 'https://books.example.com/dl/book.pdf'),
    ).toBe('PDF');
    expect(
      inferOPDSBookFormat('application/octet-stream', 'https://books.example.com/dl/comic.cbz'),
    ).toBe('CBZ');
    expect(
      inferOPDSBookFormat('application/octet-stream', 'https://books.example.com/dl/novel.fb2.zip'),
    ).toBe('FBZ');
    expect(
      inferOPDSBookFormat('application/octet-stream', 'https://books.example.com/dl/noext'),
    ).toBe('EPUB');
  });

  it('validates safe HTTP(S) URLs and same-origin catalog scoping', () => {
    expect(resolveSafeHttpURL('https://books.example.com/opds')).toBe(
      'https://books.example.com/opds',
    );
    expect(resolveSafeHttpURL('/new', 'https://books.example.com/opds')).toBe(
      'https://books.example.com/new',
    );
    expect(resolveSafeHttpURL('javascript:alert(1)', 'https://books.example.com/opds')).toBeNull();
    expect(resolveSafeHttpURL('file:///etc/passwd', 'https://books.example.com/opds')).toBeNull();
    expect(resolveSafeHttpURL('data:text/html,hi')).toBeNull();

    expect(
      isSameOriginAsCatalog(
        'https://books.example.com/dl/1.epub',
        'https://books.example.com/opds',
      ),
    ).toBe(true);
    expect(
      isSameOriginAsCatalog('https://cdn.other.com/1.epub', 'https://books.example.com/opds'),
    ).toBe(false);
    expect(
      isSameOriginAsCatalog('http://books.example.com/1.epub', 'https://books.example.com/opds'),
    ).toBe(false);
  });

  it('extracts virtual entries, skips unsafe schemes, and stores empty string for untitled entries', () => {
    const feed: OPDSFeed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: [
        makePub('urn:1', 'Book One', '/dl/1.epub', 'application/epub+zip', '/covers/1.jpg'),
        makePub('urn:1', 'Book One Duplicate', '/dl/1.epub'),
        {
          metadata: { id: 'urn:2', title: '' },
          links: [{ rel: REL.ACQ, href: '/dl/2.pdf', type: 'application/octet-stream' }],
          images: [],
        },
        {
          metadata: { id: 'urn:evil', title: 'Bad Scheme' },
          links: [{ rel: REL.ACQ, href: 'javascript:alert(1)', type: 'application/epub+zip' }],
          images: [],
        },
        {
          metadata: { id: 'urn:file', title: 'File Scheme' },
          links: [{ rel: REL.ACQ, href: 'file:///etc/passwd', type: 'application/epub+zip' }],
          images: [],
        },
        {
          metadata: { id: 'urn:no-acq', title: 'No Link' },
          links: [{ rel: 'alternate', href: '/info', type: 'text/html' }],
          images: [],
        },
      ],
    };

    const entries = extractVirtualEntries('cat-1', feed, 'https://books.example.com/opds');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      catalogId: 'cat-1',
      entryId: 'urn:1',
      position: 0,
      title: 'Book One',
      acquisitionUrl: 'https://books.example.com/dl/1.epub',
      coverUrl: 'https://books.example.com/covers/1.jpg',
    });
    expect(entries[1]).toMatchObject({
      catalogId: 'cat-1',
      entryId: 'urn:2',
      position: 1,
      title: '',
      acquisitionUrl: 'https://books.example.com/dl/2.pdf',
    });
  });

  it('returns null when fetchFeed returns null or catalog URL is unsafe', async () => {
    mockedFetchFeed.mockResolvedValueOnce(null);
    const result = await fetchVirtualFeedPage(makeCatalog());
    expect(result).toBeNull();

    const badScheme = await fetchVirtualFeedPage(makeCatalog({ url: 'javascript:alert(1)' }));
    expect(badScheme).toBeNull();
    expect(mockedFetchFeed).toHaveBeenCalledTimes(1);
  });

  it('resolves relative bookshelfFeedUrl against catalog.url', async () => {
    const catalog = makeCatalog({ bookshelfFeedUrl: '/opds/recent' });
    mockedFetchFeed.mockResolvedValueOnce({
      feed: {
        metadata: { title: 'Recent' },
        links: [],
        publications: [makePub('urn:r1', 'Recent Book', '/dl/r1.epub')],
      },
      baseURL: 'https://books.example.com/opds/recent',
    });

    const page = await fetchVirtualFeedPage(catalog);
    expect(mockedFetchFeed).toHaveBeenCalledWith(
      'https://books.example.com/opds/recent',
      '',
      '',
      {},
      catalog,
    );
    expect(page?.entries).toHaveLength(1);
  });

  it('falls back to root feed when newest feed is empty or null', async () => {
    const catalog = makeCatalog();
    const rootFeed: OPDSFeed = {
      metadata: { title: 'Root' },
      links: [],
      navigation: [{ rel: 'http://opds-spec.org/sort/new', href: '/opds/new', title: 'New' }],
      publications: [makePub('urn:root', 'Root Book', '/dl/root.epub')],
    };
    mockedFetchFeed
      .mockResolvedValueOnce({ feed: rootFeed, baseURL: 'https://books.example.com/opds' })
      .mockResolvedValueOnce({
        feed: { metadata: { title: 'Empty New' }, links: [], publications: [] },
        baseURL: 'https://books.example.com/opds/new',
      });

    const page = await fetchVirtualFeedPage(catalog);
    expect(page?.feedUrl).toBe('https://books.example.com/opds');
    expect(page?.entries.map((e) => e.entryId)).toEqual(['urn:root']);
  });

  it('breaks multi-hop pagination cycles using visitedUrls', async () => {
    const catalog = makeCatalog();
    const pageB: OPDSFeed = {
      metadata: { title: 'Page 2' },
      links: [{ rel: 'next', href: '/opds/page/1' }],
      publications: [makePub('urn:p2', 'Page 2 Book', '/dl/p2.epub')],
    };
    mockedFetchFeed.mockResolvedValueOnce({
      feed: pageB,
      baseURL: 'https://books.example.com/opds/page/2',
    });

    const visited = new Set(['https://books.example.com/opds/page/1']);
    const page = await fetchVirtualFeedPage(
      catalog,
      'https://books.example.com/opds/page/2',
      visited,
    );
    expect(page?.entries.map((e) => e.entryId)).toEqual(['urn:p2']);
    expect(page?.nextPageUrl).toBeUndefined();
  });

  it('wraps save/clear/prune in transactions, closes db on success and error, and preserves feed_url on append', async () => {
    const db = new InMemoryOPDSDatabase();
    const appService = makeAppService(db);

    await saveOPDSVirtualFeed(appService, 'cat-1', {
      feedUrl: 'https://books.example.com/opds/new',
      nextPageUrl: 'https://books.example.com/opds/new?page=2',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-1',
          entryId: 'urn:1',
          position: 0,
          title: 'First',
          author: 'A',
          acquisitionUrl: 'https://books.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(db.executedSql).toContain('BEGIN');
    expect(db.executedSql).toContain('COMMIT');

    // Append page 2 with a duplicate entry + new entry -> preserves root feed_url and contiguous positions
    db.executedSql = [];
    await saveOPDSVirtualFeed(
      appService,
      'cat-1',
      {
        feedUrl: 'https://books.example.com/opds/new?page=2',
        nextPageUrl: undefined,
        fetchedAt: 2000,
        entries: [
          {
            catalogId: 'cat-1',
            entryId: 'urn:1',
            position: 0,
            title: 'First Dup',
            author: 'A',
            acquisitionUrl: 'https://books.example.com/1.epub',
            mimeType: 'application/epub+zip',
          },
          {
            catalogId: 'cat-1',
            entryId: 'urn:2',
            position: 1,
            title: 'Second',
            author: 'B',
            acquisitionUrl: 'https://books.example.com/2.epub',
            mimeType: 'application/epub+zip',
          },
        ],
      },
      { append: true },
    );

    expect(
      db.executedSql.some((s) =>
        s.startsWith('UPDATE opds_virtual_feeds SET next_page_url = ? WHERE catalog_id = ?'),
      ),
    ).toBe(true);
    const loaded = await loadOPDSVirtualFeed(appService, 'cat-1');
    expect(loaded?.feedUrl).toBe('https://books.example.com/opds/new');
    expect(loaded?.fetchedAt).toBe(1000);
    expect(loaded?.entries.map((e) => [e.entryId, e.position])).toEqual([
      ['urn:1', 0],
      ['urn:2', 1],
    ]);

    // Clearing a catalog then appending to it aborts cleanly without resurrecting rows
    await clearOPDSVirtualFeed(appService, 'cat-1');
    await saveOPDSVirtualFeed(
      appService,
      'cat-1',
      {
        feedUrl: 'https://books.example.com/opds/new?page=3',
        fetchedAt: 3000,
        entries: [
          {
            catalogId: 'cat-1',
            entryId: 'urn:3',
            position: 0,
            title: 'Stale Page',
            author: 'C',
            acquisitionUrl: 'https://books.example.com/3.epub',
            mimeType: 'application/epub+zip',
          },
        ],
      },
      { append: true },
    );
    expect(await loadOPDSVirtualFeed(appService, 'cat-1')).toBeNull();

    // Error triggers ROLLBACK and still closes DB
    const closeCallsBeforeError = db.close.mock.calls.length;
    db.failOnSql = (sql) => sql.startsWith('INSERT INTO opds_virtual_feeds');
    await expect(
      saveOPDSVirtualFeed(appService, 'cat-err', {
        feedUrl: 'https://books.example.com/opds',
        fetchedAt: 4000,
        entries: [],
      }),
    ).rejects.toThrow('Injected SQL failure');
    expect(db.executedSql[db.executedSql.length - 1]).toBe('ROLLBACK');
    expect(db.close).toHaveBeenCalledTimes(closeCallsBeforeError + 1);
    db.failOnSql = undefined;

    // withOPDSDb closes even when fn throws directly
    const beforeDirect = db.close.mock.calls.length;
    await expect(
      withOPDSDb(appService, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(db.close).toHaveBeenCalledTimes(beforeDirect + 1);
  });

  it('recovers gracefully from corrupt or non-object metadata_json in loadOPDSVirtualFeed', async () => {
    const db = new InMemoryOPDSDatabase();
    const appService = makeAppService(db);

    db.feeds.set('cat-1', {
      catalog_id: 'cat-1',
      feed_url: 'https://books.example.com/opds',
      next_page_url: null,
      fetched_at: 1000,
    });
    const badJsonValues = ['{bad-json', 'null', '[1,2,3]', '"just-a-string"', '42'];
    badJsonValues.forEach((raw, idx) => {
      db.entries.set(`cat-1\0urn:${idx}`, {
        catalog_id: 'cat-1',
        entry_id: `urn:${idx}`,
        position: idx,
        title: `Book ${idx}`,
        author: '',
        acquisition_url: `https://books.example.com/${idx}.epub`,
        mime_type: 'application/epub+zip',
        cover_url: null,
        updated: null,
        metadata_json: raw,
      });
    });

    const loaded = await loadOPDSVirtualFeed(appService, 'cat-1');
    expect(loaded?.entries).toHaveLength(badJsonValues.length);
    for (const entry of loaded!.entries) {
      expect(entry.metadata).toBeUndefined();
    }
  });

  it('prunes inactive virtual feeds and migrates/lists catalog mappings', async () => {
    const db = new InMemoryOPDSDatabase();
    const appService = makeAppService(db);

    await saveOPDSVirtualFeed(appService, 'cat-keep', {
      feedUrl: 'https://keep.example.com/opds',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-keep',
          entryId: 'urn:k1',
          position: 0,
          title: 'Keep',
          author: '',
          acquisitionUrl: 'https://keep.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });
    await saveOPDSVirtualFeed(appService, 'cat-drop', {
      feedUrl: 'https://drop.example.com/opds',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-drop',
          entryId: 'urn:d1',
          position: 0,
          title: 'Drop',
          author: '',
          acquisitionUrl: 'https://drop.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });

    await pruneOPDSVirtualFeeds(appService, ['cat-keep']);
    expect(await loadOPDSVirtualFeed(appService, 'cat-keep')).not.toBeNull();
    expect(await loadOPDSVirtualFeed(appService, 'cat-drop')).toBeNull();

    // Source & entry mappings + migration from old local ID to cross-device contentId
    await upsertOPDSEntryMapping(appService, {
      catalogId: 'cat-keep',
      entryId: 'urn:k1',
      bookHash: 'hash-k1',
    });
    await upsertOPDSSourceMapping(appService, {
      catalogId: 'cat-keep',
      sourceUrl: 'https://keep.example.com/1.epub',
      bookHash: 'hash-k1',
    });

    expect(await listOPDSEntryMappings(appService, ['cat-keep'])).toEqual({
      'cat-keep': { 'urn:k1': 'hash-k1' },
    });
    expect(await listOPDSSourceMappings(appService, ['cat-keep'])).toEqual({
      'cat-keep': { 'https://keep.example.com/1.epub': 'hash-k1' },
    });

    await migrateOPDSCatalogMappings(appService, 'cat-keep', 'cat-migrated');
    expect(await listOPDSEntryMappings(appService, ['cat-keep', 'cat-migrated'])).toEqual({
      'cat-migrated': { 'urn:k1': 'hash-k1' },
    });
    expect(await listOPDSSourceMappings(appService, ['cat-keep', 'cat-migrated'])).toEqual({
      'cat-migrated': { 'https://keep.example.com/1.epub': 'hash-k1' },
    });
    expect(await loadOPDSVirtualFeed(appService, 'cat-keep')).toBeNull();
    expect((await loadOPDSVirtualFeed(appService, 'cat-migrated'))?.entries).toHaveLength(1);

    // Pruning with empty list clears all virtual feeds
    await pruneOPDSVirtualFeeds(appService, []);
    expect(await loadOPDSVirtualFeed(appService, 'cat-migrated')).toBeNull();
  });

  it('tracks requestGen, versioned coverUrls keys, and revokes blob: URLs in opdsVirtualLibraryStore', () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const store = useOPDSVirtualLibraryStore.getState();

    expect(store.getRequestGen('cat-1')).toBe(0);
    expect(store.bumpRequestGen('cat-1')).toBe(1);
    expect(store.bumpRequestGen('cat-1')).toBe(2);
    expect(useOPDSVirtualLibraryStore.getState().getRequestGen('cat-1')).toBe(2);

    const hash = getVirtualBookHash('cat-1', 'urn:1');
    const keyV1 = getOPDSCoverUrlKey(hash, 'https://books.example.com/c.jpg', '2026-12-01');
    const keyV2 = getOPDSCoverUrlKey(hash, 'https://books.example.com/c.jpg', '2026-12-02');
    expect(keyV1).not.toBe(keyV2);

    store.setFeed('cat-1', {
      catalogId: 'cat-1',
      feedUrl: 'https://books.example.com/opds',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-1',
          entryId: 'urn:1',
          position: 0,
          title: 'One',
          author: '',
          acquisitionUrl: 'https://books.example.com/1.epub',
          mimeType: 'application/epub+zip',
          coverUrl: 'https://books.example.com/c.jpg',
          updated: '2026-12-01',
        },
      ],
    });

    store.setCoverUrl(keyV1, 'blob:https://app/old-v1');
    store.setCoverUrl(keyV1, 'blob:https://app/new-v1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://app/old-v1');

    // Refreshing feed with updated timestamp prunes and revokes stale v1 blob URL
    store.setFeed('cat-1', {
      catalogId: 'cat-1',
      feedUrl: 'https://books.example.com/opds',
      fetchedAt: 2000,
      entries: [
        {
          catalogId: 'cat-1',
          entryId: 'urn:1',
          position: 0,
          title: 'One',
          author: '',
          acquisitionUrl: 'https://books.example.com/1.epub',
          mimeType: 'application/epub+zip',
          coverUrl: 'https://books.example.com/c.jpg',
          updated: '2026-12-02',
        },
      ],
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://app/new-v1');
    expect(useOPDSVirtualLibraryStore.getState().coverUrls[keyV1]).toBeUndefined();

    // removeCatalog revokes remaining blob URLs and bumps requestGen
    store.setCoverUrl(keyV2, 'blob:https://app/v2');
    store.removeCatalog('cat-1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://app/v2');
    expect(useOPDSVirtualLibraryStore.getState().getRequestGen('cat-1')).toBe(3);
  });

  it('migrateOPDSCatalogMappings preserves existing newCatalogId entries without position collision', async () => {
    const db = new InMemoryOPDSDatabase();
    const appService = makeAppService(db);

    await saveOPDSVirtualFeed(appService, 'cat-old', {
      feedUrl: 'https://old.example.com/opds',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-old',
          entryId: 'urn:old-1',
          position: 0,
          title: 'Old Book',
          author: '',
          acquisitionUrl: 'https://old.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });
    await saveOPDSVirtualFeed(appService, 'cat-new', {
      feedUrl: 'https://new.example.com/opds',
      fetchedAt: 2000,
      entries: [
        {
          catalogId: 'cat-new',
          entryId: 'urn:new-1',
          position: 0,
          title: 'New Book',
          author: '',
          acquisitionUrl: 'https://new.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });

    await migrateOPDSCatalogMappings(appService, 'cat-old', 'cat-new');

    expect(await loadOPDSVirtualFeed(appService, 'cat-old')).toBeNull();
    const newFeed = await loadOPDSVirtualFeed(appService, 'cat-new');
    expect(newFeed?.entries.map((e) => [e.entryId, e.position])).toEqual([['urn:new-1', 0]]);
  });

  it('isolates malformed OPDS 2.0 entries and filters audio links before getEntryId in extractVirtualEntries', () => {
    const feed = {
      metadata: { title: 'Mixed OPDS 2.0' },
      links: [],
      publications: [
        null,
        {
          metadata: { id: 101, title: 'Numeric ID Valid', published: 2026, language: [42, 'en'] },
          links: [null, { rel: REL.ACQ, href: '/dl/101.epub', type: 999 }],
          images: [],
        },
        {
          // No explicit id: audio link (.mp3) must be filtered BEFORE getEntryId so EPUB URL is used
          metadata: { title: 'Audio + EPUB' },
          links: [
            { rel: REL.ACQ, href: '/dl/audio.mp3', type: 'application/octet-stream' },
            { rel: REL.ACQ, href: '/dl/ebook.epub', type: 'application/epub+zip' },
          ],
          images: [],
        },
        {
          // Audio-only entry must be skipped
          metadata: { id: 'urn:audio-only', title: 'Audiobook' },
          links: [{ rel: REL.ACQ, href: '/dl/book.m4b', type: 'application/octet-stream' }],
          images: [],
        },
        makePub('urn:good', 'Surviving Book', '/dl/good.epub'),
      ],
    } as unknown as OPDSFeed;

    const entries = extractVirtualEntries('cat-1', feed, 'https://books.example.com/opds');
    expect(entries.map((e) => e.entryId)).toEqual([
      '101',
      'https://books.example.com/dl/ebook.epub',
      'urn:good',
    ]);
    expect(entries[0]!.mimeType).toBe('application/octet-stream');
  });

  it('records requested and redirected URLs in visitedUrls and detects redirected pagination cycles', async () => {
    const catalog = makeCatalog();
    mockedFetchFeed.mockResolvedValueOnce({
      feed: {
        metadata: { title: 'Redirected Page 2' },
        links: [{ rel: 'next', href: 'https://books.example.com/opds/canonical-p2' }],
        publications: [makePub('urn:p2', 'Book 2', '/dl/2.epub')],
      },
      baseURL: 'https://books.example.com/opds/canonical-p2',
    });

    const page = await fetchVirtualFeedPage(
      catalog,
      'https://books.example.com/opds/page/2',
      new Set(['https://books.example.com/opds']),
    );
    expect(page?.nextPageUrl).toBeUndefined();
    expect(page?.visitedUrls).toEqual(
      expect.arrayContaining([
        'https://books.example.com/opds',
        'https://books.example.com/opds/page/2',
        'https://books.example.com/opds/canonical-p2',
      ]),
    );
  });

  it('hashes authVersion in getOPDSCoverUrlKey so plaintext passwords/tokens never appear', () => {
    const hash = getVirtualBookHash('cat-1', 'urn:1');
    const secret = 'user:super-secret-password-123';
    const key1 = getOPDSCoverUrlKey(hash, 'https://books.example.com/c.jpg', '2026-12-01', secret);
    const key2 = getOPDSCoverUrlKey(
      hash,
      'https://books.example.com/c.jpg',
      '2026-12-01',
      'user:other-password',
    );
    const keyNoAuth = getOPDSCoverUrlKey(hash, 'https://books.example.com/c.jpg', '2026-12-01');

    expect(key1).not.toContain(secret);
    expect(key1).not.toContain('super-secret-password-123');
    expect(key1).not.toBe(key2);
    expect(key1).not.toBe(keyNoAuth);
  });

  it('preserves fetchedAt, records requested and redirected page URLs, and caps entries in appendEntries', () => {
    const store = useOPDSVirtualLibraryStore.getState();
    store.setFeed('cat-1', {
      catalogId: 'cat-1',
      feedUrl: 'https://books.example.com/opds',
      nextPageUrl: 'https://books.example.com/opds/page/2',
      fetchedAt: 1000,
      entries: [
        {
          catalogId: 'cat-1',
          entryId: 'urn:0',
          position: 0,
          title: 'Book 0',
          author: '',
          acquisitionUrl: 'https://books.example.com/0.epub',
          mimeType: 'application/epub+zip',
        },
      ],
    });

    store.appendEntries(
      'cat-1',
      [
        {
          catalogId: 'cat-1',
          entryId: 'urn:1',
          position: 0,
          title: 'Book 1',
          author: '',
          acquisitionUrl: 'https://books.example.com/1.epub',
          mimeType: 'application/epub+zip',
        },
      ],
      'https://books.example.com/opds/page/3',
      9999,
      'https://books.example.com/opds/page/2',
      'https://books.example.com/opds/canonical-page-2',
    );

    const state = useOPDSVirtualLibraryStore.getState();
    expect(state.feedsByCatalog['cat-1']?.fetchedAt).toBe(1000);
    expect(state.visitedPagesByCatalog['cat-1']).toEqual([
      'https://books.example.com/opds',
      'https://books.example.com/opds/page/2',
      'https://books.example.com/opds/canonical-page-2',
    ]);

    // Cap enforcement
    const overflowEntries = Array.from(
      { length: MAX_VIRTUAL_ENTRIES_PER_CATALOG + 50 },
      (_, i) => ({
        catalogId: 'cat-1',
        entryId: `urn:cap:${i}`,
        position: i,
        title: `Book ${i}`,
        author: '',
        acquisitionUrl: `https://books.example.com/cap-${i}.epub`,
        mimeType: 'application/epub+zip',
      }),
    );
    store.appendEntries('cat-1', overflowEntries, 'https://books.example.com/opds/page/4', 12345);
    const cappedState = useOPDSVirtualLibraryStore.getState();
    expect(cappedState.feedsByCatalog['cat-1']?.entries).toHaveLength(
      MAX_VIRTUAL_ENTRIES_PER_CATALOG,
    );
    expect(cappedState.feedsByCatalog['cat-1']?.nextPageUrl).toBeUndefined();
  });

  it('clears mappings in removeCatalog, supports invalidateCatalogCovers/removeMappingsByBookHash, and bounds coverUrls', () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const store = useOPDSVirtualLibraryStore.getState();

    const makeEntry = (catalogId: string, entryId: string) => ({
      catalogId,
      entryId,
      position: 0,
      title: entryId,
      author: '',
      acquisitionUrl: `https://books.example.com/${entryId}.epub`,
      mimeType: 'application/epub+zip',
      coverUrl: `https://books.example.com/${entryId}.jpg`,
    });

    store.setFeed('cat-1', {
      catalogId: 'cat-1',
      feedUrl: 'https://books.example.com/opds1',
      fetchedAt: 1000,
      entries: [makeEntry('cat-1', 'urn:1')],
    });
    store.setFeed('cat-2', {
      catalogId: 'cat-2',
      feedUrl: 'https://books.example.com/opds2',
      fetchedAt: 1000,
      entries: [makeEntry('cat-2', 'urn:2')],
    });

    store.recordEntryMapping('cat-1', 'urn:1', 'hash-1');
    store.recordSourceMapping('cat-1', 'https://books.example.com/urn:1.epub', 'hash-1');
    store.recordEntryMapping('cat-2', 'urn:2', 'hash-2');
    store.recordSourceMapping('cat-2', 'https://books.example.com/urn:2.epub', 'hash-2');

    const k1 = getOPDSCoverUrlKey(
      getVirtualBookHash('cat-1', 'urn:1'),
      'https://books.example.com/urn:1.jpg',
      undefined,
      'auth-v1',
    );
    const k2 = getOPDSCoverUrlKey(
      getVirtualBookHash('cat-2', 'urn:2'),
      'https://books.example.com/urn:2.jpg',
    );
    store.setCoverUrl(k1, 'blob:https://app/c1');
    store.setCoverUrl(k2, 'blob:https://app/c2');

    // invalidateCatalogCovers removes only cat-1 covers
    store.invalidateCatalogCovers('cat-1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://app/c1');
    expect(useOPDSVirtualLibraryStore.getState().coverUrls[k1]).toBeUndefined();
    expect(useOPDSVirtualLibraryStore.getState().coverUrls[k2]).toBe('blob:https://app/c2');

    // removeCatalog clears entryMappings and sourceMappings for cat-1
    store.removeCatalog('cat-1');
    expect(useOPDSVirtualLibraryStore.getState().entryMappings['cat-1']).toBeUndefined();
    expect(useOPDSVirtualLibraryStore.getState().sourceMappings['cat-1']).toBeUndefined();
    expect(useOPDSVirtualLibraryStore.getState().entryMappings['cat-2']).toEqual({
      'urn:2': 'hash-2',
    });

    // removeMappingsByBookHash clears matching hash from both maps
    store.removeMappingsByBookHash('hash-2');
    expect(useOPDSVirtualLibraryStore.getState().entryMappings['cat-2']).toBeUndefined();
    expect(useOPDSVirtualLibraryStore.getState().sourceMappings['cat-2']).toBeUndefined();

    // coverUrls size is bounded to MAX_COVER_URLS
    for (let i = 0; i < MAX_COVER_URLS + 25; i++) {
      store.setCoverUrl(
        `opds:hash-${i} https://example.com/${i}.jpg `,
        `https://example.com/${i}.jpg`,
      );
    }
    expect(Object.keys(useOPDSVirtualLibraryStore.getState().coverUrls)).toHaveLength(
      MAX_COVER_URLS,
    );
  });
});
