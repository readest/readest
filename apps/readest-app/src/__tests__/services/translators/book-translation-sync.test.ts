import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import {
  createBookTranslations,
  TRANSLATION_BATCH_SIZE,
  TRANSLATION_SYNC_WAIT_MS,
} from '@/services/translators/bookSync';
import type { AppService } from '@/types/system';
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
    for (let i = 0; i < TRANSLATION_BATCH_SIZE * 2 + 10; i++) a.add(key(`line ${i}`), `ligne ${i}`);
    await vi.waitFor(() => expect(dest.files.size).toBe(2));
    await a.flush();
    expect(dest.files.size).toBe(3);

    const b = open(device(), [dest]);
    expect(await b.get(key('line 0'))).toBe('ligne 0');
    expect(await b.get(key(`line ${TRANSLATION_BATCH_SIZE * 2 + 9}`))).toBe(
      `ligne ${TRANSLATION_BATCH_SIZE * 2 + 9}`,
    );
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

  it('keeps translations on the device when Book Data has nowhere to sync them', async () => {
    const app = device();
    const a = open(app, []);
    a.add(key('Hello'), 'Bonjour');
    await a.flush();
    expect(app.files.size).toBe(0);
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
});
