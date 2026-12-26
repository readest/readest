// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  location: '',
  generateChatText: vi.fn(),
  bookData: {} as Record<string, unknown>,
  appService: {} as Record<string, unknown>,
  library: [] as unknown[],
  destinations: {} as Record<string, unknown[]>,
}));

vi.mock('@/utils/access', () => ({
  getAccessToken: async () => 'token',
  getSignedInToken: () => 'token',
  isCustomTranslatorAllowed: () => true,
  isSelfHosted: () => false,
}));
vi.mock('@/services/translators/custom/openaiCompatible', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/custom/openaiCompatible')>()),
  generateChatText: h.generateChatText,
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  default: { getAppService: async () => h.appService },
}));
vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => ({ location: h.location }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: { getState: () => ({ getBookData: () => h.bookData }) },
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: { getState: () => ({ library: h.library }) },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      getViewSettings: () => ({ annotationToolbarItems: [], xraySpoilerFree: true }),
    }),
  },
}));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: async (_app: unknown, bookHash: string) =>
    h.destinations[bookHash] ?? [],
}));

import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { __resetXRayStoreForTests, saveXRayBatch } from '@/services/xray/store';
import { syncXRay } from '@/services/xray/sync';
import type { XRayData, XRayEntity } from '@/services/xray/types';
import {
  __resetXRaySeriesForTests,
  getBookXRay,
  syncBookXRay,
  updateXRay,
} from '@/services/xray/xrayService';
import type { BookDoc } from '@/libs/document';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import type { AppService } from '@/types/system';

// The open book is the second of a series.
const BOOK = 'two-1';
const page = (section: number) => `epubcfi(/6/${(section + 1) * 2}!/4/2/1:0)`;

const book = (hash: string, series?: string, seriesIndex?: number) => ({
  hash,
  title: hash,
  author: 'A',
  primaryLanguage: 'en',
  metadata: { series, seriesIndex },
});

const entity = (
  name: string,
  description = `${name} description`,
  aliases: string[] = [],
): XRayEntity => ({
  name,
  type: 'character',
  aliases,
  description,
  facts: [{ key: 'Home', value: 'Kazan' }],
  quotes: [{ text: `${name} came.`, cfi: page(0) }],
});
const batch = (...entities: XRayEntity[]): XRayData => ({
  entities,
  relationships: [{ source: 'Anna', target: 'Boris', type: 'friend', quotes: [] }],
  events: [{ summary: 'Anna left', quotes: [{ text: 'Anna left.', cfi: page(0) }] }],
});
const save = (app: AppService, bookHash: string, data: XRayData) =>
  saveXRayBatch(app, bookHash, { position: 100, endCfi: page(0), data });

const device = async () => {
  const db = await NodeDatabaseService.open(':memory:');
  await migrate(db, getMigrations('xray'));
  __resetXRayStoreForTests();
  __resetXRaySeriesForTests();
  const app = { openDatabase: async () => db } as unknown as AppService;
  h.appService = app as unknown as Record<string, unknown>;
  return app;
};

// A sync destination in memory, with a folder for each book.
const cloud = (): BookDataDestination => {
  const files = new Map<string, ArrayBuffer>();
  return {
    id: 'readest',
    async list(bookHash) {
      return new Set(
        [...files.keys()]
          .filter((key) => key.startsWith(`${bookHash}/`))
          .map((key) => key.slice(bookHash.length + 1)),
      );
    },
    async read(bookHash, _kind, name) {
      return files.get(`${bookHash}/${name}`) ?? null;
    },
    async write(bookHash, _kind, name, body) {
      files.set(`${bookHash}/${name}`, body as ArrayBuffer);
    },
  };
};

const namesOf = async () => (await getBookXRay(BOOK))?.entities.map(({ name }) => name);

describe('the X-Ray of a book in a series', () => {
  beforeEach(() => {
    const sections = ['Anna met Boris in Kazan. ', 'Boris betrayed Anna at sea. '].map((text) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text.repeat(60)}</p>`;
        return doc;
      },
    }));
    const current = book('two', 'Sea', 2);
    h.bookData = { book: current, bookDoc: { sections } as unknown as BookDoc };
    h.library = [
      book('one', 'Sea', 1),
      current,
      book('three', 'Sea', 3),
      book('side', 'Sea'),
      book('elsewhere', 'Land', 1),
    ];
    h.destinations = {};
    h.location = page(0);
    h.generateChatText.mockReset();
    useCustomTranslatorStore.setState({
      loaded: true,
      translators: [
        { id: 'llm', type: 'openai-compatible', name: 'LLM', addedAt: 1, updatedAt: 1 },
      ],
    });
    useCustomDictionaryStore.setState(({ settings }) => ({
      settings: {
        ...settings,
        xrayAutoUpdate: false,
        providerEnabled: { ...settings.providerEnabled, [BUILTIN_PROVIDER_IDS.xray]: true },
      },
    }));
  });

  it('takes in the earlier books from the first page, without their quotes or timeline', async () => {
    const app = await device();
    await save(app, 'one', batch(entity('Anna'), entity('Boris')));
    await save(app, 'three', batch(entity('Zora')));
    await save(app, 'side', batch(entity('Sid')));
    await save(app, 'elsewhere', batch(entity('Olga')));

    expect(await namesOf()).toEqual(['Anna', 'Boris']);
    const xray = (await getBookXRay(BOOK))!;
    expect(xray.entities[0]).toMatchObject({
      description: 'Anna description',
      facts: [{ key: 'Home', value: 'Kazan' }],
      quotes: [],
    });
    expect(xray.relationships).toEqual([
      { source: 'Anna', target: 'Boris', type: 'friend', quotes: [] },
    ]);
    expect(xray.events).toEqual([]);
  });

  it("shows the book's own entries first, and its own over an earlier book's", async () => {
    const app = await device();
    await save(app, 'one', batch(entity('Anna', 'A girl'), entity('Boris')));
    await save(app, 'two', batch(entity('Clara'), entity('Anna', 'The queen')));

    expect(await namesOf()).toEqual(['Clara', 'Anna', 'Boris']);
    expect((await getBookXRay(BOOK))!.find('Anna')).toMatchObject({
      description: 'The queen',
      quotes: [{}],
    });
  });

  it('keeps an earlier entry that shares only an alias with one of its own', async () => {
    const app = await device();
    await save(
      app,
      'one',
      batch(entity('Boris', 'A sailor', ['the captain']), entity('Captain Anna')),
    );
    await save(app, 'two', batch(entity('Anna', 'The queen', ['the captain', 'Captain Anna'])));

    expect(await namesOf()).toEqual(['Anna', 'Boris']);
  });

  it('sends the names of the earlier books with each scan', async () => {
    const app = await device();
    await save(app, 'one', batch(entity('Anna'), entity('Boris')));
    h.generateChatText.mockResolvedValue(JSON.stringify({ entities: [] }));
    h.location = page(1);

    await updateXRay(BOOK);
    // The sync that an update starts, done before the next test.
    await syncBookXRay(BOOK);
    const { prompt } = h.generateChatText.mock.calls[0]![1] as { prompt: string };
    expect(JSON.parse(prompt).known).toEqual(['Anna', 'Boris']);
  });

  it("sends the book's own names last, those of earlier books too", async () => {
    const app = await device();
    const others = Array.from({ length: 200 }, (_, i) => entity(`Name ${i}`));
    await save(app, 'one', batch(entity('Anna'), ...others));
    await save(app, 'two', batch(entity('Anna')));
    h.generateChatText.mockResolvedValue(JSON.stringify({ entities: [] }));
    h.location = page(1);

    await updateXRay(BOOK);
    await syncBookXRay(BOOK);
    const { prompt } = h.generateChatText.mock.calls[0]![1] as { prompt: string };
    expect(JSON.parse(prompt).known.at(-1)).toBe('Anna');
  });

  it('takes in an earlier book read into the X-Ray on another device', async () => {
    const dest = cloud();
    h.destinations = { one: [dest], two: [dest] };
    const a = await device();
    await save(a, 'one', batch(entity('Anna')));
    await syncXRay(a, 'one', [dest]);

    await device();
    expect(await namesOf()).toBeUndefined();
    await syncBookXRay(BOOK);
    expect(await namesOf()).toEqual(['Anna']);
  });
});
