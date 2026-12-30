import { md5 } from 'js-md5';
import { getPurgeCount } from '@/services/deletedDownload';
import {
  pullBookData,
  pushBookData,
  type BookDataKind,
  type BookDataListings,
} from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_TRANSLATIONS_DIR } from '@/services/sync/file/layout';
import type { AppService, FileSystem } from '@/types/system';

// A book's translations are kept with the book for as long as the book is, in
// batches: `<md5>.json` under `Books/<hash>/translations/`, holding
// `[cache key, translation]` pairs. A batch is written once
// TRANSLATION_BATCH_SIZE new translations gather, and when the reader closes
// the book or the app goes to the background. Book Data syncs the batches.
export const TRANSLATION_BATCH_SIZE = 200;
// How long a translation waits for the batches other devices synced, when the
// book opens, before it asks the translator.
export const TRANSLATION_SYNC_WAIT_MS = 5000;
// Translations not in a batch yet are saved this long after the last one, so a
// closed window or a killed app loses none: the next open batches them.
export const TRANSLATION_PENDING_SAVE_MS = 2000;
export const getBookTranslationsDir = (bookHash: string) => `${bookHash}/translations`;

const BATCH = /^[0-9a-f]{32}\.json$/;
// Not a batch: never listed or sent.
const PENDING_FILE = 'pending.json';

type Pair = [string, string];

const parseBatch = (body: ArrayBuffer | null): Pair[] | null => {
  if (!body) return null;
  try {
    const pairs: unknown = JSON.parse(new TextDecoder().decode(body));
    const valid =
      Array.isArray(pairs) &&
      pairs.every(
        (pair) => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string',
      );
    return valid ? (pairs as Pair[]) : null;
  } catch {
    return null;
  }
};

export const createBookTranslations = (
  appService: AppService,
  bookHash: string,
  getDestinations: () => Promise<BookDataDestination[]>,
) => {
  const dir = getBookTranslationsDir(bookHash);
  const synced = new Map<string, string>();
  // Translations in no batch yet, this session's and what an earlier one left.
  // They are saved on the device too, and leave only once a batch holds them.
  const unsent = new Map<string, string>();
  let fresh = 0;
  const take = (pairs: Pair[]) => {
    for (const [key, translation] of pairs) if (!synced.has(key)) synced.set(key, translation);
  };

  // A purge, here or in another window, takes the folder: nothing brings it back.
  const purges = getPurgeCount(bookHash);
  const write = async (name: string, body: string | ArrayBuffer) => {
    if (getPurgeCount(bookHash) !== purges) return;
    await appService.createDir(dir, 'Books', true);
    await appService.writeFile(`${dir}/${name}`, 'Books', body);
  };

  const kind = {
    id: SYNC_BOOK_TRANSLATIONS_DIR,
    listLocal: async () =>
      (await appService.readDirectory(dir, 'Books').catch(() => []))
        .map(({ path }) => path)
        .filter((name) => BATCH.test(name)),
    filesOf: (unit) => [unit],
    contentTypeOf: () => 'application/json',
    readLocal: async (unit) =>
      (await appService.readFile(`${dir}/${unit}`, 'Books', 'binary')) as ArrayBuffer,
    unitOf: (file) => (BATCH.test(file) ? file : null),
    hasLocal: (unit) => appService.exists(`${dir}/${unit}`, 'Books'),
    async importUnit(unit, read) {
      const body = await read(unit);
      const pairs = parseBatch(body);
      if (!pairs) return false;
      await write(unit, body!);
      take(pairs);
      return true;
    },
  } satisfies BookDataKind;

  // Rounds with the destinations run one after another, so two never upload
  // the same batch at once.
  const listings: BookDataListings = new Map();
  let round = Promise.resolve();
  const run = (task: () => Promise<unknown>) =>
    (round = round.then(task).then(
      () => {},
      (err) => console.warn('Book translation sync failed', err),
    ));

  const loaded = (async () => {
    for (const unit of await kind.listLocal()) {
      take(parseBatch(await kind.readLocal(unit).catch(() => null)) ?? []);
    }
    const saved = await kind.readLocal(PENDING_FILE).catch(() => null);
    for (const [key, translation] of parseBatch(saved) ?? []) {
      if (!unsent.has(key)) unsent.set(key, translation);
    }
  })();
  const opening = getDestinations().catch(() => []);
  const pulled = run(async () => {
    await loaded;
    await pullBookData(kind, bookHash, await opening, listings);
  });
  // Batches an earlier upload left behind go out now.
  run(async () => pushBookData(kind, bookHash, await opening, listings));
  const ready = loaded.then(() =>
    Promise.race([pulled, new Promise((resolve) => setTimeout(resolve, TRANSLATION_SYNC_WAIT_MS))]),
  );

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  // Once an earlier session's are in, and one at a time, so no save drops any.
  let saving: Promise<unknown> = loaded;
  const savePending = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saving = saving.then(() => write(PENDING_FILE, JSON.stringify([...unsent]))).catch(() => {});
    }, TRANSLATION_PENDING_SAVE_MS);
  };

  const flushOnce = async () => {
    // Compared with what this device and the open-time sync already hold.
    await ready;
    const pairs = [...unsent].filter(([key]) => !synced.has(key));
    try {
      if (pairs.length) {
        const body = JSON.stringify(pairs);
        await write(`${md5(body)}.json`, body);
        take(pairs);
      }
      for (const key of [...unsent.keys()]) if (synced.has(key)) unsent.delete(key);
      savePending();
      const destinations = await getDestinations();
      // Also sends a batch whose upload failed earlier in this session.
      await run(async () => pushBookData(kind, bookHash, destinations, listings));
    } catch (err) {
      console.warn('Book translation sync failed', err);
    }
  };
  // One at a time, so two never write the same translations.
  let flushing = Promise.resolve();
  const flush = () => (flushing = flushing.then(flushOnce));

  return {
    /** The book's translation for a cache key, once the open-time sync is in or timed out. */
    async get(key: string): Promise<string | undefined> {
      await ready;
      return synced.get(key) ?? unsent.get(key);
    },
    /** A translation shown in the book; batched for sync. */
    add(key: string, translation: string) {
      if (!translation || synced.has(key) || unsent.has(key)) return;
      unsent.set(key, translation);
      savePending();
      if (++fresh < TRANSLATION_BATCH_SIZE) return;
      fresh = 0;
      void flush();
    },
    flush,
  };
};

export type BookTranslations = ReturnType<typeof createBookTranslations>;

/** Take a book's translations along when a newer version of its file replaces it. */
export const copyBookTranslations = async (fs: FileSystem, fromHash: string, toHash: string) => {
  const from = getBookTranslationsDir(fromHash);
  const to = getBookTranslationsDir(toHash);
  const files = await fs.readDir(from, 'Books').catch(async (err) => {
    if (await fs.exists(from, 'Books')) throw err;
    return [];
  });
  if (!files.length) return;
  await fs.createDir(to, 'Books', true);
  for (const { path } of files) {
    if (path !== PENDING_FILE) {
      await fs.copyFile(`${from}/${path}`, 'Books', `${to}/${path}`, 'Books');
      continue;
    }
    // As a batch, or it would replace what another version left in its own.
    const pairs = parseBatch(
      (await fs.readFile(`${from}/${path}`, 'Books', 'binary')) as ArrayBuffer,
    );
    if (!pairs?.length) continue;
    const body = JSON.stringify(pairs);
    await fs.writeFile(`${to}/${md5(body)}.json`, 'Books', body);
  }
};

// One session per open book, shared by every view that translates in it (the
// page and the table of contents). It lives while any of them holds it.
const sessions = new Map<string, BookTranslations>();
const holders = new Map<string, number>();

export const holdBookTranslations = (bookHash: string) => {
  holders.set(bookHash, (holders.get(bookHash) ?? 0) + 1);
};

export const releaseBookTranslations = (bookHash: string) => {
  const left = (holders.get(bookHash) ?? 1) - 1;
  if (left > 0) {
    holders.set(bookHash, left);
    return;
  }
  holders.delete(bookHash);
  const session = sessions.get(bookHash);
  sessions.delete(bookHash);
  return session?.flush();
};

/** The book's session, or undefined once no view holds it. */
export const openBookTranslations = (appService: AppService, bookHash: string) => {
  if (!holders.has(bookHash)) return undefined;
  let session = sessions.get(bookHash);
  if (!session) {
    session = createBookTranslations(appService, bookHash, async () => {
      // Lazy: the sync modules stay out of the translator's module graph.
      const { getBookDataDestinations } = await import('@/services/sync/bookData/destinationsFor');
      return getBookDataDestinations(appService, bookHash);
    });
    sessions.set(bookHash, session);
  }
  return session;
};

export const flushBookTranslations = (bookHash: string) => sessions.get(bookHash)?.flush();
