import * as CFI from 'foliate-js/epubcfi.js';
import type { DatabaseRow, DatabaseService } from '@/types/database';
import type { AppService } from '@/types/system';
import { addSharedBatch } from './series';
import { XRay, xrayKey } from './snapshot';
import type { XRayData, XRayQuote } from './types';

export interface XRayBatch {
  position: number;
  endCfi: string;
  data: XRayData;
}

let opening: Promise<DatabaseService> | null = null;
// The book being read, with its first `count` batches merged, and what `quoted`
// quotes of the next one show. Page turns only compare CFIs; one that admits
// more merges them anew, as another pane may still show what was merged before.
type BookXRay = {
  bookHash: string;
  batches: XRayBatch[];
  count: number;
  quoted: number;
  merged: XRay;
};
let cached: BookXRay | null = null;
const loading = new Map<string, Promise<BookXRay>>();

export const invalidateXRay = (bookHash: string) => {
  const pending = loading.delete(bookHash);
  if (cached?.bookHash !== bookHash) return pending;
  cached = null;
  return true;
};

const openDb = (appService: AppService): Promise<DatabaseService> => {
  if (!opening) {
    opening = appService.openDatabase('xray', 'xray.db', 'Data');
    opening.catch(() => {
      opening = null;
    });
  }
  return opening;
};

export const __resetXRayStoreForTests = () => {
  opening = null;
  loading.clear();
  cached = null;
};

const readBook = async (appService: AppService, bookHash: string) => {
  const db = await openDb(appService);
  const rows = await db.select<
    DatabaseRow & { position: number; end_cfi: string; payload: string }
  >('SELECT position, end_cfi, payload FROM xray_batches WHERE book_hash = ? ORDER BY position', [
    bookHash,
  ]);
  const batches = rows.map(({ position, end_cfi, payload }) => ({
    position,
    endCfi: end_cfi,
    data: JSON.parse(payload) as XRayData,
  }));
  return { bookHash, batches, count: 0, quoted: 0, merged: new XRay() };
};

const load = async (appService: AppService, bookHash: string): Promise<BookXRay> => {
  if (cached?.bookHash === bookHash) return cached;
  const pending = loading.get(bookHash);
  if (pending) return pending;
  const read: Promise<BookXRay> = readBook(appService, bookHash)
    .then((book) => {
      // A save in another window may have invalidated this read before it returned.
      if (loading.get(bookHash) !== read) return load(appService, bookHash);
      cached = book;
      return book;
    })
    .finally(() => {
      if (loading.get(bookHash) === read) loading.delete(bookHash);
    });
  loading.set(bookHash, read);
  return read;
};

/** The stored batches of a book, in reading order. */
export const getXRayBatches = async (appService: AppService, bookHash: string) =>
  (await load(appService, bookHash)).batches;

/** The stored batches of a book other than the open one, read past the open one's cache. */
export const readXRay = async (appService: AppService, bookHash: string): Promise<XRayData[]> => {
  const db = await openDb(appService);
  const rows = await db.select<DatabaseRow & { payload: string }>(
    'SELECT payload FROM xray_batches WHERE book_hash = ? ORDER BY position',
    [bookHash],
  );
  return rows.map(({ payload }) => JSON.parse(payload) as XRayData);
};

/** Shelf members have no reading order. Read their batches in bounded groups. */
export const readShelfXRay = async (appService: AppService, hashes: string[]) => {
  const db = await openDb(appService);
  let result: XRay | null = null;
  for (let i = 0; i < hashes.length; i += 100) {
    const ids = hashes.slice(i, i + 100);
    const rows = await inTurn(() =>
      db.select<DatabaseRow & { payload: string }>(
        `SELECT payload FROM xray_batches WHERE book_hash IN (${ids.map(() => '?').join(',')})
       ORDER BY book_hash, position`,
        ids,
      ),
    );
    for (const { payload } of rows) {
      result ??= new XRay();
      addSharedBatch(result, JSON.parse(payload) as XRayData);
    }
  }
  return result;
};

/** Which X-Ray of a book the stored one is: each Clear starts the next. */
export const getXRayGeneration = async (appService: AppService, bookHash: string) => {
  const db = await openDb(appService);
  const [row] = await db.select<DatabaseRow & { generation: number }>(
    'SELECT generation FROM xray_generations WHERE book_hash = ?',
    [bookHash],
  );
  return row?.generation ?? 0;
};

/** Where the stored X-Ray of a book ends (-1 when there is none), and the names in it. */
export const getXRayEnd = async (appService: AppService, bookHash: string) => {
  const { batches } = await load(appService, bookHash);
  return {
    position: batches.at(-1)?.position ?? -1,
    names: batches.flatMap(({ data }) => data.entities.map(({ name }) => name)),
  };
};

/**
 * What a batch whose end is still ahead says of what was read: its people and
 * things quoted from before the page, and the relationships and events quoted
 * only from there. A description, facts and other names were written from the
 * whole batch, so they wait for its end, as does what names someone not met yet.
 */
const readSoFar = (
  { data }: XRayBatch,
  xray: XRay,
  isBefore: (quote: XRayQuote) => boolean,
): XRayData => {
  const met = new Set<string>();
  const isMet = (name: string, quotes: XRayQuote[]) =>
    met.has(name) || !!xray.find(name) || quotes.some(({ text }) => text.includes(name));
  const entities = data.entities
    .map((entity) => ({ ...entity, quotes: entity.quotes.filter(isBefore) }))
    .filter(({ name, quotes }) => quotes.length && isMet(name, quotes))
    .map((entity) => ({ ...entity, aliases: [], description: '', facts: [] }));
  for (const { name } of entities) met.add(name);
  const unmet = data.entities.filter(({ name }) => !met.has(name) && !xray.find(name));
  const isRead = (text: string, quotes: XRayQuote[]) =>
    quotes.every(isBefore) &&
    unmet.every(({ name, aliases }) =>
      [name, ...aliases].every(
        (other) => !xrayKey(text).includes(xrayKey(other)) || isMet(other, quotes),
      ),
    );
  return {
    entities,
    relationships: data.relationships.filter(
      ({ source, target, type, quotes }) =>
        isRead(type, quotes) && isMet(source, quotes) && isMet(target, quotes),
    ),
    events: data.events.filter(({ summary, quotes }) => isRead(summary, quotes)),
  };
};

/**
 * What the stored X-Ray says up to the page at `location`, or all it says
 * without one; null before anything is read.
 */
export const getXRay = async (
  appService: AppService,
  bookHash: string,
  location?: string,
): Promise<XRay | null> => {
  const book = await load(appService, bookHash);
  // Batches are in reading order, so the ones read are a prefix.
  let count = location ? 0 : book.batches.length;
  let end = book.batches.length;
  while (location && count < end) {
    const middle = (count + end) >> 1;
    if (CFI.compare(book.batches[middle]!.endCfi, location) <= 0) count = middle + 1;
    else end = middle;
  }
  const next = book.batches[count];
  const page = location && CFI.collapse(location);
  const isBefore = ({ cfi }: XRayQuote) => CFI.compare(cfi, page) < 0;
  const quoted = next
    ? [...next.data.entities, ...next.data.relationships, ...next.data.events]
        .flatMap(({ quotes }) => quotes)
        .filter(isBefore).length
    : 0;
  if (count !== book.count || quoted !== book.quoted) {
    book.merged = new XRay();
    for (const { data } of book.batches.slice(0, count)) book.merged.add(data);
    if (next && quoted) book.merged.add(readSoFar(next, book.merged, isBefore));
    book.count = count;
    book.quoted = quoted;
  }
  const { entities, relationships, events } = book.merged;
  return count || entities.length || relationships.length || events.length ? book.merged : null;
};

// Writes take turns: a replacement's transaction on the shared connection
// would take in, and could roll back, a save for another book.
let writing: Promise<unknown> = Promise.resolve();
const inTurn = <T>(write: () => Promise<T>): Promise<T> => {
  const done = writing.then(write, write);
  writing = done.catch(() => {});
  return done;
};

const insert = async (appService: AppService, bookHash: string, batch: XRayBatch) => {
  const db = await openDb(appService);
  await db.execute(
    'INSERT OR REPLACE INTO xray_batches (book_hash, position, end_cfi, payload) VALUES (?, ?, ?, ?)',
    [bookHash, batch.position, batch.endCfi, JSON.stringify(batch.data)],
  );
  loading.delete(bookHash);
  if (cached?.bookHash === bookHash) cached.batches.push(batch);
};

export const saveXRayBatch = (
  appService: AppService,
  bookHash: string,
  batch: XRayBatch,
): Promise<void> => inTurn(() => insert(appService, bookHash, batch));

/**
 * Stores `batches`, none to clear it, as the X-Ray of a book in `generation`;
 * if that fails, the X-Ray stored before stays.
 */
export const replaceXRay = (
  appService: AppService,
  bookHash: string,
  generation: number,
  batches: readonly XRayBatch[],
): Promise<void> => {
  const replace = async () => {
    const db = await openDb(appService);
    await db.execute('BEGIN');
    try {
      await db.execute('DELETE FROM xray_batches WHERE book_hash = ?', [bookHash]);
      invalidateXRay(bookHash);
      for (const batch of batches) await insert(appService, bookHash, batch);
      await db.execute(
        'INSERT OR REPLACE INTO xray_generations (book_hash, generation) VALUES (?, ?)',
        [bookHash, generation],
      );
      await db.execute('COMMIT');
    } catch (err) {
      await db.execute('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      // A read while this ran may have kept part of it.
      invalidateXRay(bookHash);
    }
  };
  return inTurn(replace);
};

/** Drops the X-Ray of a book, and which one it was, as when the book is purged. */
export const deleteXRay = (appService: AppService, bookHash: string): Promise<void> =>
  inTurn(async () => {
    const db = await openDb(appService);
    await db.execute('DELETE FROM xray_batches WHERE book_hash = ?', [bookHash]);
    await db.execute('DELETE FROM xray_generations WHERE book_hash = ?', [bookHash]);
    invalidateXRay(bookHash);
  });

/** Turso has no auto-checkpoint: fold the WAL into the file after an update. */
export const checkpointXRay = async (appService: AppService): Promise<void> => {
  await (await openDb(appService)).execute('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
};
