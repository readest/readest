// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ destinations: [] as unknown[] }));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: async () => h.destinations,
}));

import { recordPurge } from '@/services/deletedDownload';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import {
  copyBookTranslations,
  createBookTranslations,
  holdBookTranslations,
  openBookTranslations,
  releaseBookTranslations,
  TRANSLATION_BATCH_SIZE,
  TRANSLATION_PENDING_SAVE_MS,
  TRANSLATION_SYNC_WAIT_MS,
} from '@/services/translators/bookSync';
import type { AppService, FileSystem } from '@/types/system';
import { cloud, device } from './bookSyncFakes';

const BOOK = 'hash-1';
const key = (text: string) => `custom:llm:en:fr:${text}`;

const open = (app: ReturnType<typeof device>, destinations: BookDataDestination[]) =>
  createBookTranslations(app as unknown as AppService, BOOK, async () => destinations);

afterEach(() => {
  vi.useRealTimers();
});

describe('book translation sync', () => {
  it('carries a book’s translations to another device in one batch', async () => {
    const dest = cloud();
    const a = open(device(), [dest]);
    a.add(key('Hello'), 'Bonjour');
    a.add(key('Goodbye'), 'Au revoir');
    await a.flush();
    expect(dest.files.size).toBe(1);

    const b = open(device(), [dest]);
    expect(await b.get(key('Hello'))).toBe('Bonjour');
    expect(await b.get(key('Goodbye'))).toBe('Au revoir');
    expect(await b.get(key('Unknown'))).toBeUndefined();
  });

  it('writes a batch every so many translations, not a file per translation', async () => {
    const dest = cloud();
    const a = open(device(), [dest]);
    // Translations arrive a page at a time.
    for (let batch = 1; batch <= 2; batch++) {
      for (let i = 0; i < TRANSLATION_BATCH_SIZE; i++) a.add(key(`${batch}-${i}`), `${batch}/${i}`);
      await vi.waitFor(() => expect(dest.files.size).toBe(batch));
    }
    a.add(key('last'), 'dernier');
    await a.flush();
    expect(dest.files.size).toBe(3);

    const b = open(device(), [dest]);
    expect(await b.get(key('1-0'))).toBe('1/0');
    expect(await b.get(key(`2-${TRANSLATION_BATCH_SIZE - 1}`))).toBe(
      `2/${TRANSLATION_BATCH_SIZE - 1}`,
    );
    expect(await b.get(key('last'))).toBe('dernier');
  });

  it('does not batch a translation it already has again', async () => {
    const dest = cloud();
    const a = open(device(), [dest]);
    a.add(key('Hello'), 'Bonjour');
    await a.flush();

    const b = open(device(), [dest]);
    expect(await b.get(key('Hello'))).toBe('Bonjour');
    b.add(key('Hello'), 'Bonjour');
    await b.flush();
    expect(dest.files.size).toBe(1);
  });

  it('keeps translations with the book when Book Data has nowhere to sync them', async () => {
    const app = device();
    const a = open(app, []);
    a.add(key('Hello'), 'Bonjour');
    await a.flush();
    expect([...app.files.keys()].every((path) => path.startsWith(`${BOOK}/translations/`))).toBe(
      true,
    );
    expect(await open(app, []).get(key('Hello'))).toBe('Bonjour');
  });

  it('loses none without Book Data when the app is killed', async () => {
    vi.useFakeTimers();
    const app = device();
    open(app, []).add(key('Hello'), 'Bonjour');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();

    expect(await open(app, []).get(key('Hello'))).toBe('Bonjour');
  });

  it('keeps what an earlier session left when it is read late', async () => {
    vi.useFakeTimers();
    const app = device();
    app.files.set(`${BOOK}/translations/pending.json`, JSON.stringify([[key('Hello'), 'Bonjour']]));
    const { readFile } = app;
    app.readFile = async (path) => {
      await new Promise((resolve) => setTimeout(resolve, 2 * TRANSLATION_PENDING_SAVE_MS));
      return readFile(path);
    };
    open(app, []).add(key('Goodbye'), 'Au revoir');
    await vi.advanceTimersByTimeAsync(3 * TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();
    app.readFile = readFile;
    const again = open(app, []);
    expect(await again.get(key('Hello'))).toBe('Bonjour');
    expect(await again.get(key('Goodbye'))).toBe('Au revoir');
  });

  it('keeps the newest translations when saving is slow', async () => {
    vi.useFakeTimers();
    const app = device();
    let slow = 2 * TRANSLATION_PENDING_SAVE_MS;
    app.createDir = async () => {
      const wait = slow;
      slow = 0;
      await new Promise((resolve) => setTimeout(resolve, wait));
    };
    const a = open(app, []);
    a.add(key('Hello'), 'Bonjour');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    a.add(key('Goodbye'), 'Au revoir');
    await vi.advanceTimersByTimeAsync(3 * TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();
    expect(await open(app, []).get(key('Goodbye'))).toBe('Au revoir');
  });

  it('keeps what was saved when the app is killed during the next save', async () => {
    vi.useFakeTimers();
    const app = device();
    const a = open(app, []);
    a.add(key('Hello'), 'Bonjour');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    // Only an atomic write leaves the old file whole.
    app.writeFile = async (path, _base, _body, options?: { atomic?: boolean }) => {
      if (!options?.atomic) app.files.set(path, '');
      throw new Error('Killed');
    };
    a.add(key('Goodbye'), 'Au revoir');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();
    expect(await open(app, []).get(key('Hello'))).toBe('Bonjour');
  });

  it('writes nothing back once the book is purged', async () => {
    vi.useFakeTimers();
    const app = device();
    const a = open(app, []);
    a.add(key('Hello'), 'Bonjour');
    app.files.clear();
    recordPurge(BOOK);
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();
    await a.flush();
    expect([...app.files.keys()]).toEqual([]);
  });

  it('keeps what two replaced versions of the book had in no batch yet', async () => {
    const app = device();
    app.files.set('v1/translations/pending.json', JSON.stringify([[key('Hello'), 'Bonjour']]));
    app.files.set('v2/translations/pending.json', JSON.stringify([[key('Bye'), 'Au revoir']]));
    app.files.set('v3/translations/pending.json', '[]');
    for (const version of ['v1', 'v2', 'v3']) {
      await copyBookTranslations(app as unknown as FileSystem, version, BOOK);
    }
    const a = open(app, []);
    expect(await a.get(key('Hello'))).toBe('Bonjour');
    expect(await a.get(key('Bye'))).toBe('Au revoir');
  });

  it('syncs what was translated before Book Data was turned on', async () => {
    const dest = cloud();
    const app = device();
    const before = open(app, []);
    before.add(key('Hello'), 'Bonjour');
    await before.flush();

    open(app, [dest]);
    await vi.waitFor(() => expect(dest.files.size).toBe(1));
    expect(await open(device(), [dest]).get(key('Hello'))).toBe('Bonjour');
  });

  it('sends a batch a failed upload left behind when the book opens again', async () => {
    const dest = cloud();
    const app = device();
    dest.failWrites = true;
    const first = open(app, [dest]);
    first.add(key('Hello'), 'Bonjour');
    await first.flush();
    expect(dest.files.size).toBe(0);

    dest.failWrites = false;
    const again = open(app, [dest]);
    expect(await again.get(key('Hello'))).toBe('Bonjour');
    await vi.waitFor(() => expect(dest.files.size).toBe(1));
  });

  it('sends a batch whose upload failed at the next flush, with nothing new', async () => {
    const dest = cloud();
    const a = open(device(), [dest]);
    a.add(key('Hello'), 'Bonjour');
    dest.failWrites = true;
    await a.flush();
    expect(dest.files.size).toBe(0);

    dest.failWrites = false;
    await a.flush();
    expect(dest.files.size).toBe(1);
  });

  it('passes over a batch it cannot read', async () => {
    const dest = cloud();
    dest.files.set(
      `${'0'.repeat(32)}.json`,
      new TextEncoder().encode('{"oops"').buffer as ArrayBuffer,
    );
    const a = open(device(), [dest]);
    a.add(key('Hello'), 'Bonjour');
    await a.flush();

    const b = open(device(), [dest]);
    expect(await b.get(key('Hello'))).toBe('Bonjour');
  });

  it('stops waiting for a destination that does not answer', async () => {
    vi.useFakeTimers();
    const hung: BookDataDestination = {
      id: 'webdav',
      list: () => new Promise(() => {}),
      read: async () => null,
      write: async () => {},
    };
    const a = open(device(), [hung]);
    let found: string | undefined | null = null;
    void a.get(key('Hello')).then((value) => (found = value));
    await vi.advanceTimersByTimeAsync(TRANSLATION_SYNC_WAIT_MS - 1);
    expect(found).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(found).toBeUndefined();
  });

  it('keeps unsent translations on the device until the book opens again', async () => {
    vi.useFakeTimers();
    const dest = cloud();
    const app = device();
    const killed = open(app, [dest]);
    killed.add(key('Hello'), 'Bonjour');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    // The app is killed here, before any batch is written.
    vi.useRealTimers();

    await open(app, [dest]).flush();
    expect(dest.files.size).toBe(1);
    expect(await open(device(), [dest]).get(key('Hello'))).toBe('Bonjour');
  });

  it('keeps what an earlier session left unsent when new translations are saved', async () => {
    vi.useFakeTimers();
    const dest = cloud();
    const app = device();
    open(app, [dest]).add(key('Hello'), 'Bonjour');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    // Killed, reopened, and killed again after one more translation.
    open(app, [dest]).add(key('Goodbye'), 'Au revoir');
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    vi.useRealTimers();

    await open(app, [dest]).flush();
    const other = open(device(), [dest]);
    expect(await other.get(key('Hello'))).toBe('Bonjour');
    expect(await other.get(key('Goodbye'))).toBe('Au revoir');
  });

  it('keeps the translations a flush holds saved while the open-time sync runs', async () => {
    vi.useFakeTimers();
    const dest = cloud();
    const app = device();
    const hung: BookDataDestination = { ...dest, list: () => new Promise(() => {}) };
    const a = open(app, [hung]);
    a.add(key('Hello'), 'Bonjour');
    void a.flush();
    await vi.advanceTimersByTimeAsync(TRANSLATION_PENDING_SAVE_MS);
    // Killed while the flush still waits for the sync.
    vi.useRealTimers();

    await open(app, [dest]).flush();
    expect(await open(device(), [dest]).get(key('Hello'))).toBe('Bonjour');
  });

  it('keeps translations whose batch could not be written for the next one', async () => {
    const dest = cloud();
    const app = device();
    const a = open(app, [dest]);
    a.add(key('Hello'), 'Bonjour');
    app.failWrites = true;
    await a.flush();
    expect(dest.files.size).toBe(0);

    app.failWrites = false;
    await a.flush();
    expect(dest.files.size).toBe(1);
  });

  it('does not send again what the open-time sync brings in', async () => {
    const dest = cloud();
    const a = open(device(), [dest]);
    a.add(key('Hello'), 'Bonjour');
    await a.flush();

    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const slow: BookDataDestination = {
      ...dest,
      list: async (...args) => {
        await answered;
        return dest.list(...args);
      },
    };
    const b = open(device(), [slow]);
    // B's own cache has another translation of it, met before the sync is in.
    b.add(key('Hello'), 'Bonjour !');
    const flushed = b.flush();
    answer();
    await flushed;
    expect(dest.files.size).toBe(1);
  });
});

describe('book translation sessions', () => {
  const app = device() as unknown as AppService;

  it('keeps one session while any view of the book holds it', async () => {
    holdBookTranslations(BOOK); // the page
    holdBookTranslations(BOOK); // the table of contents
    const session = openBookTranslations(app, BOOK);
    expect(session).toBeDefined();
    await releaseBookTranslations(BOOK);
    expect(openBookTranslations(app, BOOK)).toBe(session);
    await releaseBookTranslations(BOOK);
    expect(openBookTranslations(app, BOOK)).toBeUndefined();
  });
});
