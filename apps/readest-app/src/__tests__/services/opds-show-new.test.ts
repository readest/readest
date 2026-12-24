import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OPDSCatalog } from '@/types/opds';
import type { AppService } from '@/types/system';

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: vi.fn(() => false),
  isTauriAppPlatform: vi.fn(() => true),
  getAPIBaseUrl: () => '/api',
  getNodeAPIBaseUrl: () => '/node-api',
}));

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

vi.mock('@/libs/storage', () => ({ downloadFile: vi.fn().mockResolvedValue({}) }));

vi.mock('@/app/opds/utils/opdsReq', () => ({
  fetchWithAuth: vi.fn(),
  probeAuth: vi.fn().mockResolvedValue(null),
  needsProxy: vi.fn(() => false),
  getProxiedURL: vi.fn((url: string) => url),
  probeFilename: vi.fn().mockResolvedValue(''),
}));

vi.mock('@/services/opds/sourceMap', () => ({
  upsertOPDSSourceMapping: vi.fn().mockResolvedValue(undefined),
  findBookByOPDSSources: vi.fn().mockResolvedValue(null),
}));

// A feed over the real limit takes jsdom seconds to parse.
vi.mock('@/services/opds/types', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/opds/types')>()),
  MAX_KNOWN_ENTRIES: 20,
}));

import { fetchWithAuth } from '@/app/opds/utils/opdsReq';
import { downloadFile } from '@/libs/storage';
import {
  forgetSeenEntries,
  loadSubscriptionState,
  markEntriesSeen,
  syncSubscribedCatalogs,
} from '@/services/opds';
import { MAX_KNOWN_ENTRIES } from '@/services/opds/types';

const FEED = 'https://comics.example.com/opds/series/12';
const PAGE_2 = `${FEED}?page=2`;

const chapter = (n: number) => `
  <entry>
    <id>urn:harbour:${n}</id>
    <title>Harbour Stories #${n}</title>
    <updated>2026-12-0${(n % 9) + 1}T10:00:00Z</updated>
    <link rel="http://opds-spec.org/acquisition" href="/file/${n}.cbz"
      type="application/vnd.comicbook+zip"/>
  </entry>`;

const feedXML = (chapters: number[], next?: string) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>urn:harbour</id>
  <title>Harbour Stories</title>
  ${next ? `<link rel="next" href="${next}" type="application/atom+xml;profile=opds-catalog"/>` : ''}
  ${chapters.map(chapter).join('')}
</feed>`;

// URL to feed; a URL left out answers 502, as a proxy does while its server restarts.
let feeds: Record<string, string>;
let files: Record<string, string>;
let appService: AppService;

const show: OPDSCatalog = { id: 'cat-1', name: 'Harbour Stories', url: FEED, showNew: true };
const download: OPDSCatalog = { ...show, showNew: false, autoDownload: true };

const check = (catalog: OPDSCatalog) => syncSubscribedCatalogs([catalog], appService, []);
const newEntries = async () => (await loadSubscriptionState(appService, 'cat-1')).newEntryIds;
const downloaded = () =>
  vi.mocked(downloadFile).mock.calls.map(([{ url }]) => Number(url!.match(/(\d+)\.cbz/)![1]));

beforeEach(() => {
  vi.clearAllMocks();
  feeds = { [FEED]: feedXML([1, 2, 3]) };
  files = {};
  let imported = 0;
  appService = {
    exists: async (path: string) => path in files,
    readFile: async (path: string) => files[path],
    writeFile: async (path: string, _base: string, content: string) => {
      files[path] = content;
    },
    createDir: async () => {},
    resolveFilePath: async (path: string) => `/cache/${path}`,
    importBook: async () => ({ hash: `hash-${++imported}`, title: 'Harbour Stories' }),
  } as unknown as AppService;
  vi.mocked(fetchWithAuth).mockImplementation(async (url: string) => {
    const xml = feeds[url];
    return {
      ok: !!xml,
      url,
      status: xml ? 200 : 502,
      statusText: xml ? 'OK' : 'Bad Gateway',
      text: async () => xml ?? '',
    } as unknown as Response;
  });
});

describe('Show new books of a catalog (#9252)', () => {
  it('counts the entries added after the first check and downloads nothing', async () => {
    await check(show);
    expect(await newEntries()).toEqual([]);

    feeds[FEED] = feedXML([1, 2, 3, 4, 5]);
    await check(show);
    await check(show);

    expect(await newEntries()).toEqual(['urn:harbour:4', 'urn:harbour:5']);
    expect((await loadSubscriptionState(appService, 'cat-1')).lastCheckedAt).toBeGreaterThan(0);
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('counts an entry once after the catalog was opened', async () => {
    await check(show);
    feeds[FEED] = feedXML([1, 2, 3, 4]);
    await check(show);

    await markEntriesSeen(appService, 'cat-1');
    expect(await newEntries()).toEqual([]);

    feeds[FEED] = feedXML([1, 2, 3, 4, 5]);
    await check(show);
    expect(await newEntries()).toEqual(['urn:harbour:5']);
  });

  it('takes what the feed holds as seen when Show is chosen again', async () => {
    await check(show);
    feeds[FEED] = feedXML([1, 2, 3, 4]);
    await forgetSeenEntries(appService, 'cat-1');
    await check(show);
    expect(await newEntries()).toEqual([]);
  });

  it('starts over when the address of the catalog changes', async () => {
    await check(show);
    const url = 'https://comics.example.com/opds/series/13';
    feeds[url] = feedXML([7, 8]);

    // Changed on another device, or while a check of the old one was running.
    await check({ ...show, url });
    expect(await newEntries()).toEqual([]);

    feeds[url] = feedXML([7, 8, 9]);
    await check({ ...show, url });
    expect(await newEntries()).toEqual(['urn:harbour:9']);
  });

  it('changes nothing when the server is down', async () => {
    feeds = {};
    expect((await check(show)).errors).toHaveLength(1);
    feeds[FEED] = feedXML([1, 2, 3]);
    await check(show);
    expect(await newEntries()).toEqual([]);

    feeds[FEED] = feedXML([1, 2, 3, 4]);
    await check(show);
    feeds = {};
    await check(show);
    expect(await newEntries()).toEqual(['urn:harbour:4']);
  });

  it('does not take a feed with an unreadable page as seen', async () => {
    feeds[FEED] = feedXML([1, 2], PAGE_2);
    expect((await check(show)).errors).toHaveLength(1);
    feeds[PAGE_2] = feedXML([3, 4]);
    await check(show);
    expect(await newEntries()).toEqual([]);
  });

  it('keeps every entry of a large feed as seen', async () => {
    const all = Array.from({ length: MAX_KNOWN_ENTRIES + 5 }, (_, i) => i + 1);
    feeds[FEED] = feedXML(all);
    await check(show);
    await check(show);
    expect(await newEntries()).toEqual([]);
  });

  it('downloads what Show counted and saw after switching to Download, once', async () => {
    await check(download);
    expect(downloaded()).toEqual([1, 2, 3]);

    feeds[FEED] = feedXML([1, 2, 3, 4]);
    await forgetSeenEntries(appService, 'cat-1');
    await check(show);
    feeds[FEED] = feedXML([1, 2, 3, 4, 5]);
    await check(show);
    expect(await newEntries()).toEqual(['urn:harbour:5']);
    vi.mocked(downloadFile).mockClear();

    await check(download);
    await check(download);
    expect(downloaded()).toEqual([4, 5]);
  });
});
