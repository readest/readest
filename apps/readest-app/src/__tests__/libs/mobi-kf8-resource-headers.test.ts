// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Opening a KF8 book reads the first four bytes of every resource record to
 * find `RESC`, which holds the page spreads (readest#9226). In a book with
 * large images each of them is a read of its own.
 */

const FIXTURE = resolve(__dirname, '../fixtures/data/repro-5918.azw3');

interface KF8Book {
  mobi: {
    headers: { kf8: { resourceStart: number } };
    pdb: { numRecords: number };
    loadMagic: (index: number) => Promise<string>;
  };
  getResourcesByMagic: (keys: string[]) => Promise<Record<string, number>>;
}

/** The first resource record in these tests. The fixture has no resources of its own. */
const START = 10;

/** A book whose resource records start with `magics`, each read after `delay`. */
const openBook = async (magics: string[], delay: (i: number) => number) => {
  const { MOBI } = (await import('foliate-js/mobi.js')) as unknown as {
    MOBI: new (opts: { unzlib: null }) => { open: (f: File) => Promise<KF8Book> };
  };
  const file = new File([new Uint8Array(readFileSync(FIXTURE))], 'book.azw3');
  const book = await new MOBI({ unzlib: null }).open(file);
  book.mobi.headers.kf8.resourceStart = START;
  book.mobi.pdb.numRecords = START + magics.length;

  const reads = { all: [] as number[], open: 0, most: 0 };
  vi.spyOn(book.mobi, 'loadMagic').mockImplementation(async (index) => {
    const i = index - START;
    reads.all.push(i);
    reads.most = Math.max(reads.most, ++reads.open);
    await new Promise((r) => setTimeout(r, delay(i)));
    reads.open--;
    if (magics[i] === 'fail') throw new Error('read failed');
    return magics[i]!;
  });
  return { book, reads };
};

const JPEG = '\xff\xd8\xff\xe0';

describe('KF8 resource headers', () => {
  it('reads eight at a time, and each one once', async () => {
    const magics = Array.from({ length: 20 }, () => JPEG);
    const { book, reads } = await openBook(magics, () => 1);

    expect(await book.getResourcesByMagic(['RESC'])).toEqual({});
    expect(reads.most).toBe(8);
    expect(reads.all).toEqual(magics.map((_, i) => i));
  });

  it('takes the last match when an earlier one is read later', async () => {
    const magics = [JPEG, 'RESC', JPEG, 'PAGE', 'RESC', 'fail', JPEG, JPEG, JPEG, 'PAGE', JPEG];
    const { book } = await openBook(magics, (i) => 12 - i);

    expect(await book.getResourcesByMagic(['RESC', 'PAGE'])).toEqual({
      RESC: START + 4,
      PAGE: START + 9,
    });
  });
});
