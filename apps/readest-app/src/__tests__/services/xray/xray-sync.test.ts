// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  location: '',
  generateChatText: vi.fn(),
  bookData: {} as Record<string, unknown>,
  appService: {} as Record<string, unknown>,
  toolbar: [] as string[],
  more: [] as string[],
  destinations: [] as unknown[],
  lookups: 0,
  listeners: {} as Record<string, ((event: { payload: string }) => void)[]>,
  emitted: [] as [string, string][],
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'reader' }) }));

// Tauri's window events, as one bus for every window.
vi.mock('@tauri-apps/api/event', () => ({
  emit: async (event: string, payload: string) => {
    h.emitted.push([event, payload]);
    for (const handler of h.listeners[event] ?? []) handler({ payload });
  },
  listen: async (event: string, handler: (event: { payload: string }) => void) => {
    (h.listeners[event] ??= []).push(handler);
    return () => {};
  },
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
  isTauriAppPlatform: () => true,
}));
vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => ({ location: h.location }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: { getState: () => ({ getBookData: () => h.bookData }) },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      getViewSettings: () => ({
        annotationToolbarItems: h.toolbar,
        annotationToolbarMoreItems: h.more,
        xraySpoilerFree: true,
      }),
    }),
  },
}));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: async () => {
    h.lookups++;
    return h.destinations;
  },
  hasBookDataDestination: () => h.destinations.length > 0,
}));

import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import {
  __resetXRayStoreForTests,
  deleteXRay,
  getXRay,
  getXRayBatches,
  getXRayEnd,
  getXRayGeneration,
  replaceXRay,
  saveXRayBatch,
} from '@/services/xray/store';
import { syncXRay } from '@/services/xray/sync';
import type { XRayData } from '@/services/xray/types';
import {
  clearBookXRay,
  getBookXRay,
  purgeBookXRay,
  stopXRayUpdate,
  syncBookXRay,
  updateXRay,
  useXRayStore,
} from '@/services/xray/xrayService';
import { emit } from '@tauri-apps/api/event';
import type { BookDoc } from '@/libs/document';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import type { AppService } from '@/types/system';

const BOOK = 'hash-1';
const CFI = 'epubcfi(/6/2!/4/2/1:0)';

const data = (...names: string[]): XRayData => ({
  entities: names.map((name) => ({
    name,
    type: 'character',
    aliases: [],
    description: `${name} description`,
    facts: [],
    quotes: [{ text: name, cfi: CFI }],
  })),
  relationships: [],
  events: [],
});

// A device of its own: its own xray.db. The store keeps one database open,
// so switching devices starts it afresh.
const device = async () => {
  const db = await NodeDatabaseService.open(':memory:');
  await migrate(db, getMigrations('xray'));
  return { openDatabase: async () => db } as unknown as AppService;
};
const on = (app: AppService) => {
  __resetXRayStoreForTests();
  h.appService = app as unknown as Record<string, unknown>;
  return app;
};
const save = (app: AppService, position: number, ...names: string[]) =>
  saveXRayBatch(app, BOOK, {
    position,
    endCfi: `epubcfi(/6/2!/4/2/1:${position})`,
    data: data(...names),
  });
const namesIn = async (app: AppService) =>
  (await getXRay(app, BOOK))?.entities.map(({ name }) => name) ?? [];

// A sync destination in memory, such as Readest Cloud, with a log of reads.
const cloud = () => {
  const files = new Map<string, ArrayBuffer>();
  const reads: string[] = [];
  const dest: BookDataDestination & { files: typeof files; reads: string[]; lists: number } = {
    id: 'readest',
    files,
    reads,
    lists: 0,
    async list() {
      dest.lists++;
      return new Set(files.keys());
    },
    async read(_hash, _kind, name) {
      reads.push(name);
      return files.get(name) ?? null;
    },
    async write(_hash, _kind, name, body) {
      files.set(name, body as ArrayBuffer);
    },
  };
  return dest;
};

describe('syncXRay', () => {
  it('carries an X-Ray to another device, and then only what was read since', async () => {
    const dest = cloud();
    const a = on(await device());
    await save(a, 100, 'Anna');
    await save(a, 200, 'Boris');
    await syncXRay(a, BOOK, [dest]);
    expect(dest.files.size).toBe(2);

    const b = on(await device());
    expect(await syncXRay(b, BOOK, [dest])).toBe(true);
    expect(await namesIn(b)).toEqual(['Anna', 'Boris']);
    expect((await getXRayEnd(b, BOOK)).position).toBe(200);

    on(a);
    await save(a, 300, 'Kazan');
    await syncXRay(a, BOOK, [dest]);
    on(b);
    dest.reads.length = 0;
    await syncXRay(b, BOOK, [dest]);
    expect(dest.reads).toHaveLength(1);
    expect(await namesIn(b)).toEqual(['Anna', 'Boris', 'Kazan']);
    expect(await syncXRay(b, BOOK, [dest])).toBe(false);
  });

  it('keeps the batches that read further when two devices read the same pages apart', async () => {
    const dest = cloud();
    const a = on(await device());
    await save(a, 100, 'A1');
    await save(a, 200, 'A2');
    await save(a, 300, 'A3');
    await syncXRay(a, BOOK, [dest]);
    const b = on(await device());
    await save(b, 150, 'B1');
    await save(b, 250, 'B2');
    expect(await syncXRay(b, BOOK, [dest])).toBe(true);
    // Never a mix of the two.
    expect(await namesIn(b)).toEqual(['A1', 'A2', 'A3']);

    const c = on(await device());
    await syncXRay(c, BOOK, [dest]);
    expect(await namesIn(c)).toEqual(['A1', 'A2', 'A3']);
    on(a);
    expect(await syncXRay(a, BOOK, [dest])).toBe(false);
    expect(await namesIn(a)).toEqual(['A1', 'A2', 'A3']);
  });

  it('takes the batches of one device, not one from each, where both end at the same place', async () => {
    const dest = cloud();
    const b = on(await device());
    await save(b, 100, 'Bea');
    await save(b, 300, 'Cid');
    await syncXRay(b, BOOK, [dest]);
    const a = on(await device());
    await save(a, 100, 'Anna');
    expect(await syncXRay(a, BOOK, [dest])).toBe(true);
    // B's second batch was read knowing only what B's first one found.
    expect(await namesIn(a)).toEqual(['Bea', 'Cid']);
  });

  it('takes no batch of another device after one that only looks the same', async () => {
    const dest = cloud();
    const b = on(await device());
    await save(b, 100, 'Bea');
    // A batch in which nothing was found reads the same on any device.
    await save(b, 200);
    await save(b, 300, 'Cid');
    await syncXRay(b, BOOK, [dest]);
    const a = on(await device());
    await save(a, 100, 'Anna');
    await save(a, 200);
    await syncXRay(a, BOOK, [dest]);
    expect(await namesIn(a)).toEqual(['Bea', 'Cid']);
  });

  it('keeps the stored X-Ray when replacing it fails', async () => {
    const a = on(await device());
    await save(a, 100, 'Anna');
    const broken = { position: 200, endCfi: CFI, data: { entities: [1n] } as unknown as XRayData };
    await expect(
      replaceXRay(a, BOOK, 1000, [{ position: 100, endCfi: CFI, data: data('Boris') }, broken]),
    ).rejects.toThrow();
    expect(await namesIn(a)).toEqual(['Anna']);
    expect(await getXRayGeneration(a, BOOK)).toBe(0);
  });

  it("keeps another book's batch saved while a replacement fails", async () => {
    const db = await NodeDatabaseService.open(':memory:');
    await migrate(db, getMigrations('xray'));
    let saving: Promise<void> | undefined;
    // Another book's batch, saved just as the replacement begins.
    const execute = async (sql: string, params?: unknown[]) => {
      const result = await db.execute(sql, params);
      if (sql === 'BEGIN' && !saving) {
        saving = saveXRayBatch(a, 'other', { position: 100, endCfi: CFI, data: data('Olga') });
      }
      return result;
    };
    const conn = {
      execute,
      select: db.select.bind(db),
      batch: db.batch.bind(db),
      close: db.close.bind(db),
    };
    const a = on({ openDatabase: async () => conn } as unknown as AppService);
    const broken = { position: 200, endCfi: CFI, data: { entities: [1n] } as unknown as XRayData };
    await expect(
      replaceXRay(a, BOOK, 1000, [{ position: 100, endCfi: CFI, data: data('Boris') }, broken]),
    ).rejects.toThrow();
    await saving;
    expect((await getXRayBatches(a, 'other')).map(({ position }) => position)).toEqual([100]);
  });

  it('clears the X-Ray on every device after a Clear on one, for good', async () => {
    const dest = cloud();
    const a = on(await device());
    await save(a, 100, 'Anna');
    await syncXRay(a, BOOK, [dest]);
    const b = on(await device());
    await syncXRay(b, BOOK, [dest]);
    expect(await namesIn(b)).toEqual(['Anna']);

    on(a);
    await replaceXRay(a, BOOK, 1000, []);
    await syncXRay(a, BOOK, [dest]);
    expect(await namesIn(a)).toEqual([]);

    on(b);
    expect(await syncXRay(b, BOOK, [dest])).toBe(true);
    expect(await namesIn(b)).toEqual([]);
    expect(await getXRayGeneration(b, BOOK)).toBe(1000);

    // What was read after the Clear comes across; what was read before it never again.
    await save(b, 100, 'Boris');
    await syncXRay(b, BOOK, [dest]);
    on(a);
    await syncXRay(a, BOOK, [dest]);
    expect(await namesIn(a)).toEqual(['Boris']);
  });

  it('leaves the X-Ray as it is when a batch it needs cannot be read', async () => {
    const dest = cloud();
    const a = on(await device());
    await save(a, 100, 'Anna');
    await save(a, 200, 'Boris');
    await syncXRay(a, BOOK, [dest]);
    const [, second] = [...dest.files.keys()].sort();
    dest.files.set(second!, new TextEncoder().encode('{"endCfi":').buffer as ArrayBuffer);

    const b = on(await device());
    await save(b, 100, 'Kazan');
    expect(await syncXRay(b, BOOK, [dest])).toBe(false);
    expect(await namesIn(b)).toEqual(['Kazan']);
  });
});

describe('deleteXRay', () => {
  it("drops the X-Ray of a book and which one it was, and keeps another book's", async () => {
    const a = on(await device());
    await replaceXRay(a, BOOK, 1000, [{ position: 100, endCfi: CFI, data: data('Anna') }]);
    await saveXRayBatch(a, 'other', { position: 100, endCfi: CFI, data: data('Olga') });
    expect(await namesIn(a)).toEqual(['Anna']);

    await deleteXRay(a, BOOK);
    expect(await namesIn(a)).toEqual([]);
    expect(await getXRayGeneration(a, BOOK)).toBe(0);
    expect(await getXRayBatches(a, 'other')).toHaveLength(1);
  });
});

describe('the X-Ray of an open book', () => {
  const entity = (name: string, quote: string) => ({
    name,
    type: 'character',
    aliases: [],
    description: `${name} description`,
    facts: [],
    quotes: [{ passage: 0, text: quote }],
  });
  const page = (section: number) => `epubcfi(/6/${(section + 1) * 2}!/4/2/1:0)`;
  const setXRay = (enabled: boolean) =>
    useCustomDictionaryStore.setState(({ settings }) => ({
      settings: {
        ...settings,
        xrayAutoUpdate: false,
        providerEnabled: { ...settings.providerEnabled, [BUILTIN_PROVIDER_IDS.xray]: enabled },
      },
    }));

  beforeEach(() => {
    const sections = ['Anna met Boris in Kazan. ', 'Boris betrayed Anna at sea. '].map((text) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text.repeat(60)}</p>`;
        return doc;
      },
    }));
    h.bookData = {
      book: { title: 'Sea', author: 'A', primaryLanguage: 'en' },
      bookDoc: { sections } as unknown as BookDoc,
    };
    h.generateChatText.mockReset();
    h.toolbar = [];
    h.more = [];
    useCustomTranslatorStore.setState({
      loaded: true,
      translators: [
        { id: 'llm', type: 'openai-compatible', name: 'LLM', addedAt: 1, updatedAt: 1 },
      ],
    });
    setXRay(true);
  });

  it('is not read again on a device that opens it after another one read it', async () => {
    const dest = cloud();
    h.destinations = [dest];
    on(await device());
    h.generateChatText.mockResolvedValueOnce(
      JSON.stringify({ entities: [entity('Anna', 'Anna met Boris in Kazan.')] }),
    );
    h.location = page(1);
    await updateXRay(BOOK);
    await vi.waitFor(() => expect(dest.files.size).toBe(1));

    on(await device());
    void syncBookXRay(BOOK);
    await updateXRay(BOOK);
    expect(h.generateChatText).toHaveBeenCalledTimes(1);
    expect((await getBookXRay(BOOK))!.entities.map(({ name }) => name)).toEqual(['Anna']);
  });

  it('keeps each reader to its own page while the X-Ray loads', async () => {
    const app = on(await device());
    await replaceXRay(app, BOOK, 1000, [
      { position: 0, endCfi: page(0), data: data('Anna') },
      { position: 1, endCfi: page(1), data: data('Boris') },
    ]);
    const read = [getXRay(app, BOOK, page(0)), getXRay(app, BOOK, page(1))];
    const [earlier, later] = await Promise.all(read);
    expect(later!.entities.map(({ name }) => name)).toEqual(['Anna', 'Boris']);
    expect(earlier!.entities.map(({ name }) => name)).toEqual(['Anna']);
  });

  it('keeps an X-Ray already shown to its page when another pane reads on', async () => {
    const app = on(await device());
    await replaceXRay(app, BOOK, 1000, [
      { position: 0, endCfi: page(0), data: data('Anna') },
      { position: 1, endCfi: page(1), data: data('Boris') },
    ]);
    const earlier = await getXRay(app, BOOK, page(0));
    const later = await getXRay(app, BOOK, page(1));
    expect(later!.entities.map(({ name }) => name)).toEqual(['Anna', 'Boris']);
    expect(earlier!.entities.map(({ name }) => name)).toEqual(['Anna']);
    expect(earlier!.find('Boris')).toBeUndefined();
  });

  it('refreshes the open book after another window saves its X-Ray', async () => {
    const app = on(await device());
    h.location = page(1);
    expect(await getBookXRay(BOOK)).toBeNull();
    const db = await app.openDatabase('xray', 'xray.db', 'Data');
    await db.execute(
      'INSERT INTO xray_batches (book_hash, position, end_cfi, payload) VALUES (?, ?, ?, ?)',
      ['hash', 0, page(0), JSON.stringify(data('Alice'))],
    );
    const { revision } = useXRayStore.getState();
    await emit('book-xray-changed', { bookHash: 'hash', sourceLabel: 'reader' });
    await emit('book-xray-changed', { bookHash: 'unrelated', sourceLabel: 'other' });
    expect(useXRayStore.getState().revision).toBe(revision);
    await emit('book-xray-changed', { bookHash: 'hash', sourceLabel: 'other' });
    expect((await getBookXRay(BOOK))?.find('Alice')).toBeDefined();
    expect(useXRayStore.getState().revision).toBe(revision + 1);
  });

  it('clears the X-Ray on other devices too', async () => {
    const dest = cloud();
    h.destinations = [dest];
    const app = on(await device());
    h.appService['ask'] = async () => true;
    await clearBookXRay(BOOK, 'Sure?', 'Sure?');
    // The book key of an open book starts with its hash.
    const generation = await getXRayGeneration(app, BOOK.split('-')[0]!);
    expect(generation).toBeGreaterThan(0);
    await vi.waitFor(() => expect([...dest.files.keys()]).toEqual([`${generation}.json`]));
  });

  it("asks the synced question only while the book's X-Ray syncs somewhere", async () => {
    const asked: string[] = [];
    on(await device()).ask = async (question: string) => {
      asked.push(question);
      return false;
    };
    h.destinations = [cloud()];
    await clearBookXRay(BOOK, 'Here?', 'Everywhere?');
    h.destinations = [];
    await clearBookXRay(BOOK, 'Here?', 'Everywhere?');
    expect(asked).toEqual(['Everywhere?', 'Here?']);
  });

  // Looking a destination up can refresh the session over the network.
  it('asks before it looks up where the X-Ray syncs', async () => {
    let lookupsBeforeAsking = -1;
    on(await device()).ask = async () => {
      lookupsBeforeAsking = h.lookups;
      return false;
    };
    h.destinations = [cloud()];
    h.lookups = 0;
    await clearBookXRay(BOOK, 'Here?', 'Everywhere?');
    expect(lookupsBeforeAsking).toBe(0);
  });

  it('saves what it read before a section failed to load before a Clear can run', async () => {
    h.destinations = [];
    const sections = (h.bookData['bookDoc'] as { sections: unknown[] }).sections;
    const text = 'Anna met Boris in Kazan. '.repeat(520);
    sections[0] = {
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text}</p>`;
        return doc;
      },
    };
    sections[1] = { createDocument: () => Promise.reject(new Error('unreadable section')) };
    const app = on(await device());
    app.ask = async () => true;
    h.generateChatText.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(JSON.stringify({ entities: [entity('Anna', 'Anna met Boris in Kazan.')] })),
            50,
          ),
        ),
    );
    h.location = page(1);
    await updateXRay(BOOK);
    await clearBookXRay(BOOK, 'Sure?', 'Sure?');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await getBookXRay(BOOK)).toBeNull();
  });

  // On desktop a book opens in a reader window of its own, with its own copy of
  // the X-Ray service, so a purge from the library has to reach its update (#8500).
  describe('purged while it updates', () => {
    const HASH = BOOK.split('-')[0]!;
    const waiting: (() => void)[] = [];
    let answering = false;
    const rows = async (app: AppService) => {
      const db = await app.openDatabase('xray', 'xray.db', 'Data');
      return (await db.select('SELECT 1 FROM xray_batches WHERE book_hash = ?', [HASH])).length;
    };
    // What the library window does: drops the X-Ray on its own connection,
    // then tells the other windows.
    const deleteElsewhere = async (app: AppService) => {
      const db = await app.openDatabase('xray', 'xray.db', 'Data');
      await db.execute('DELETE FROM xray_batches WHERE book_hash = ?', [HASH]);
      await db.execute('DELETE FROM xray_generations WHERE book_hash = ?', [HASH]);
    };
    const purgeElsewhere = async (app: AppService) => {
      await deleteElsewhere(app);
      await emit('book-xray-purged', HASH);
    };
    // Another device read the start of the book into the X-Ray it syncs.
    const syncedElsewhere = async () => {
      const dest = cloud();
      const other = on(await device());
      await saveXRayBatch(other, HASH, { position: 100, endCfi: page(0), data: data('Anna') });
      await syncXRay(other, HASH, [dest]);
      return dest;
    };
    // Its first batch saved, the update is purged while it asks about the next ones.
    const purgeMidUpdate = async (app: AppService, purge: () => Promise<void>) => {
      const update = updateXRay(BOOK);
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(1));
      waiting.shift()!();
      await vi.waitFor(async () => expect(await rows(app)).toBe(1));
      await purge();
      answering = true;
      for (const answer of waiting.splice(0)) answer();
      await update;
      // Long enough for a sync after it to have taken something in.
      await new Promise((resolve) => setTimeout(resolve, 100));
    };

    beforeEach(() => {
      waiting.length = 0;
      answering = false;
      h.emitted.length = 0;
      const text = 'Anna met Boris in Kazan. '.repeat(2500);
      (h.bookData['bookDoc'] as { sections: unknown[] }).sections[0] = {
        createDocument: async () => {
          const doc = document.implementation.createHTMLDocument();
          doc.body.innerHTML = `<p>${text}</p>`;
          return doc;
        },
      };
      h.generateChatText.mockImplementation(
        (_translator: unknown, { abortSignal }: { abortSignal: AbortSignal }) =>
          new Promise((resolve, reject) => {
            abortSignal.addEventListener('abort', () => reject(new Error('aborted')));
            const answer = () =>
              resolve(JSON.stringify({ entities: [entity('Anna', 'Anna met Boris in Kazan.')] }));
            if (answering) answer();
            else waiting.push(answer);
          }),
      );
      h.location = page(1);
    });
    // A failed test leaves no update behind to hold the book's lock.
    afterEach(() => {
      answering = true;
      for (const answer of waiting.splice(0)) answer();
    });

    it('in another window stops here and leaves nothing of what it read', async () => {
      h.destinations = [];
      const app = on(await device());
      await purgeMidUpdate(app, () => purgeElsewhere(app));
      expect(await rows(app)).toBe(0);
      expect(await getBookXRay(BOOK)).toBeNull();
      expect(useXRayStore.getState().updates[HASH]).toEqual({ running: false });
    });

    it('in another window takes in no X-Ray of the book from where it syncs', async () => {
      h.destinations = [await syncedElsewhere()];
      const app = on(await device());
      await purgeMidUpdate(app, () => purgeElsewhere(app));
      expect(await rows(app)).toBe(0);
    });

    it('here stops it, takes in nothing synced, and tells the other windows', async () => {
      h.destinations = [await syncedElsewhere()];
      const app = on(await device());
      app.hasWindow = true;
      await purgeMidUpdate(app, () => purgeBookXRay(app, HASH));
      expect(await rows(app)).toBe(0);
      expect(useXRayStore.getState().updates[HASH]).toEqual({ running: false });
      expect(h.emitted).toEqual([['book-xray-purged', HASH]]);
    });

    it('here just after a Stop takes in nothing synced', async () => {
      h.destinations = [await syncedElsewhere()];
      const app = on(await device());
      await purgeMidUpdate(app, async () => {
        stopXRayUpdate(BOOK);
        await purgeBookXRay(app, HASH);
      });
      expect(await rows(app)).toBe(0);
    });

    it('in another window drops what an update here saved after it and ended before word came', async () => {
      h.destinations = [];
      const app = on(await device());
      const update = updateXRay(BOOK);
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(1));
      await deleteElsewhere(app);
      answering = true;
      for (const answer of waiting.splice(0)) answer();
      await update;
      expect(await rows(app)).toBeGreaterThan(0);
      await emit('book-xray-purged', HASH);
      await vi.waitFor(async () => expect(await rows(app)).toBe(0));
    });
  });

  it('asks no sync destination while X-Ray is off', async () => {
    const dest = cloud();
    h.destinations = [dest];
    on(await device());
    setXRay(false);
    await syncBookXRay(BOOK);
    expect(dest.lists).toBe(0);
    h.toolbar = ['xray'];
    await syncBookXRay(BOOK);
    expect(dest.lists).toBe(1);
    // In the toolbar's More drawer it is on all the same.
    h.toolbar = [];
    h.more = ['xray'];
    await syncBookXRay(BOOK);
    expect(dest.lists).toBe(2);
  });
});
