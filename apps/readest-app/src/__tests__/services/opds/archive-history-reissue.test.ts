// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { REL, type OPDSPublication } from '@/types/opds';

const fetchFeed = vi.hoisted(() => vi.fn());
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: fetchFeed,
}));
vi.mock('@/services/opds/archiveStream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/opds/archiveStream')>()),
  canStreamOpdsArchive: () => true,
  createOpdsArchiveFetcher: vi.fn(() => vi.fn()),
}));

const { createOpdsArchiveSource, resolveOpdsArchiveSource } = await import(
  '@/services/opds/archiveHistory'
);
const { getOpdsArchiveBookHash } = await import('@/services/opds/archiveSource');
const { resolveBookContentSource } = await import('@/services/bookContent');
const { resolveNativeBookFilePath } = await import('@/services/bookService');
const { transformBookToDB, transformBookFromDB } = await import('@/utils/transform');
const { useSettingsStore } = await import('@/store/settingsStore');
const { useLibraryStore } = await import('@/store/libraryStore');
const { countSyncedRecords } = await import('@/hooks/useSync');

const catalog = { id: 'device-one', url: 'https://catalog.example/opds/', name: 'Catalog' };
const page = 'https://catalog.example/opds/?page=2';
const acquisition = 'https://catalog.example/download/edition.cbz?signature=local';
const proxyURL = 'https://readest.example/api/opds/proxy?url=' + encodeURIComponent(page);
const publication = (href: string): OPDSPublication => ({
  metadata: { id: 'urn:comic:one', title: 'Comic' },
  links: [{ rel: REL.ACQ, type: 'application/vnd.comicbook+zip', href }],
  images: [],
});

afterEach(() => {
  localStorage.clear();
  fetchFeed.mockReset();
});
const switchTo = (id: string) => localStorage.setItem('user', JSON.stringify({ id }));

describe('streamed archive library sync', () => {
  it('opens a synced fileless row on a second device using that device’s catalog', async () => {
    switchTo('alice');
    const source = createOpdsArchiveSource(
      catalog,
      publication('../download/edition.cbz?signature=local'),
      acquisition,
      page,
      proxyURL,
    )!;
    expect(source.feedPath).toBe('?page=2');
    const local: Book = {
      hash: getOpdsArchiveBookHash('alice', source),
      format: 'CBZ',
      title: 'Comic',
      author: 'Artist',
      metadata: { title: 'Comic', author: 'Artist', language: '', opdsArchiveSource: source },
      updatedAt: 20,
      createdAt: 10,
      progress: [8, 40],
    };
    const wire = transformBookToDB(local, 'alice');
    const record = { ...wire, id: 'db-row', updated_at: 20, deleted_at: null };
    expect(JSON.stringify(wire)).not.toContain('signature');
    expect(JSON.stringify(wire)).not.toContain(catalog.url);
    expect(wire.uploaded_at).toBeNull();
    expect(countSyncedRecords('books', [record])).toBe(1);
    expect(countSyncedRecords('books', [record], new Set([local.hash]))).toBe(0);
    const remote = transformBookFromDB(wire);
    expect(remote.progress).toEqual([8, 40]);
    const peerCatalog = { ...catalog, id: 'device-two' };
    useSettingsStore.getState().setSettings({
      ...useSettingsStore.getState().settings,
      opdsCatalogs: [peerCatalog],
    });
    const refreshed = acquisition.replace('=local', '=fresh');
    fetchFeed.mockImplementation(async () => {
      const res = new Response(
        JSON.stringify({ publications: [publication('../download/edition.cbz?signature=fresh')] }),
      );
      Object.defineProperty(res, 'url', { value: proxyURL });
      return res;
    });
    expect(await resolveOpdsArchiveSource(remote)).toEqual({
      url: refreshed,
      catalog: peerCatalog,
    });
    const fileSystem = { exists: vi.fn(async () => false) } as never;
    fetchFeed.mockClear();
    await expect(resolveNativeBookFilePath(fileSystem, vi.fn(), remote)).resolves.toBeNull();
    expect(fetchFeed).not.toHaveBeenCalled();
    await expect(resolveBookContentSource(fileSystem, remote)).resolves.toMatchObject({
      kind: 'url',
      path: refreshed,
    });

    const store = useLibraryStore.getState();
    store.setLibrary([remote]);
    expect(useLibraryStore.getState().getVisibleLibrary()).toContain(remote);
    switchTo('bob');
    store.refreshOpdsArchiveAccount();
    expect(useLibraryStore.getState().getVisibleLibrary()).not.toContain(remote);
    expect(store.getBookByHash(remote.hash)).toBeUndefined();
    expect(countSyncedRecords('books', [record])).toBe(0);
    await expect(resolveOpdsArchiveSource(remote)).resolves.toBeUndefined();
    switchTo('alice');
    store.refreshOpdsArchiveAccount();
    expect(useLibraryStore.getState().getVisibleLibrary()).toContain(remote);
  });

  it('keeps a nested feed path local even when it includes a numbered page', () => {
    const nested = 'https://catalog.example/opds/synthetic-private-path?page=2';
    expect(
      createOpdsArchiveSource(catalog, publication(acquisition), acquisition, nested, nested),
    ).toBeUndefined();
  });

  it('leaves ambiguous, cross-origin or secret-bearing feed references local', () => {
    const one = publication(acquisition);
    const variant = {
      ...one,
      links: [...one.links, { ...one.links[0]!, href: acquisition + '2' }],
    };
    expect(createOpdsArchiveSource(catalog, variant, acquisition, page, page)).toBeUndefined();
    expect(
      createOpdsArchiveSource(catalog, one, acquisition, page + '&token=local', page),
    ).toBeUndefined();
    expect(
      createOpdsArchiveSource(catalog, one, acquisition, 'https://other.example/feed', page),
    ).toBeUndefined();
  });
});
