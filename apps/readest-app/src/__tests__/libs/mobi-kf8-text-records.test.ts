// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * KF8 text sits in compressed records, and a chapter is a byte range of the
 * decompressed text (readest#9226). In a PalmDOC-compressed book every record
 * but the last decompresses to `recordSize` bytes, so a chapter's records can be
 * read directly. In a HUFF/CDIC book, most files from the Amazon store, records
 * stop a few bytes short, so offsets are only known by walking from the start
 * or the end of the text. The stylesheets come last in it, and every chapter
 * loads them, so a walk from the start reads the whole book.
 */

const FIXTURE = resolve(__dirname, '../fixtures/data/repro-5918.azw3');

interface MobiContainer {
  headers: { palmdoc: { numTextRecords: number; recordSize: number } };
  pdb: { numRecords: number };
  loadRecord: (index: number) => Promise<ArrayBuffer>;
  loadText: (index: number) => Promise<Uint8Array>;
}
interface KF8Section {
  createDocument?: () => Promise<Document>;
}
interface KF8Book {
  mobi: MobiContainer;
  sections: KF8Section[];
  loadFlow: (index: number) => Promise<Uint8Array>;
}

const openBook = async (bytes: Uint8Array<ArrayBuffer>): Promise<KF8Book> => {
  const { MOBI } = (await import('foliate-js/mobi.js')) as unknown as {
    MOBI: new (opts: { unzlib: null }) => { open: (f: File) => Promise<KF8Book> };
  };
  return new MOBI({ unzlib: null }).open(new File([bytes], 'book.azw3'));
};

const evenBook = () => new Uint8Array(readFileSync(FIXTURE));

/** The same book with its text stored uncompressed, in records a few bytes short. */
const unevenBook = async () => {
  const { mobi } = await openBook(evenBook());
  const { numTextRecords, recordSize } = mobi.headers.palmdoc;
  const text = Buffer.concat(
    await Promise.all(Array.from({ length: numTextRecords }, (_, i) => mobi.loadText(i))),
  );
  const records = await Promise.all(
    Array.from({ length: mobi.pdb.numRecords }, async (_, i) =>
      Buffer.from(await mobi.loadRecord(i)),
    ),
  );
  const header = records[0]!;
  header.writeUInt16BE(1, 0); // no compression
  header.writeUInt32BE(0, 240); // no trailing entries
  let pos = 0;
  for (let i = 0; i < numTextRecords; i++) {
    const end = i === numTextRecords - 1 ? text.length : pos + recordSize - 1 - (i % 5);
    records[i + 1] = text.subarray(pos, end);
    pos = end;
  }
  const index = Buffer.from(evenBook().subarray(0, 78 + records.length * 8 + 2));
  let offset = index.length;
  records.forEach((record, i) => {
    index.writeUInt32BE(offset, 78 + i * 8);
    offset += record.length;
  });
  return new Uint8Array(Buffer.concat([index, ...records]));
};

const BOOKS: [string, () => Promise<Uint8Array<ArrayBuffer>>][] = [
  ['even', async () => evenBook()],
  ['uneven', unevenBook],
];

const readSection = async (section: KF8Section) =>
  section.createDocument
    ? ((await section.createDocument()).documentElement.textContent ?? '')
    : '';

/** The text records read while `read` runs, without repeats. */
const recordsRead = async (book: KF8Book, read: () => Promise<unknown>) => {
  const spy = vi.spyOn(book.mobi, 'loadText');
  await read();
  const indices = new Set(spy.mock.calls.map(([index]) => index));
  spy.mockRestore();
  return [...indices].sort((a, b) => a - b);
};

describe('KF8 text records', () => {
  it('has the same text with even and uneven records', async () => {
    const even = await openBook(evenBook());
    const uneven = await openBook(await unevenBook());
    const sizes = await Promise.all([0, 1, 2].map((i) => uneven.mobi.loadText(i)));
    expect(sizes.map((r) => r.length)).toEqual([4095, 4094, 4093]);

    for (const [i, section] of even.sections.entries()) {
      expect(await readSection(uneven.sections[i]!)).toBe(await readSection(section));
    }
    expect(await uneven.loadFlow(1)).toEqual(await even.loadFlow(1));
  });

  it('reads only the records of a chapter in the middle when records are even', async () => {
    const book = await openBook(evenBook());
    const last = book.mobi.headers.palmdoc.numTextRecords - 1;
    const read = await recordsRead(book, () => readSection(book.sections[6]!));

    // The last record tells that the others are full; the rest are in a row.
    expect(read.at(-1)).toBe(last);
    const chapter = read.slice(0, -1);
    expect(chapter[0]).toBeGreaterThan(5);
    expect(chapter.length).toBeLessThan(6);
    expect(chapter.at(-1)! - chapter[0]!).toBe(chapter.length - 1);
  });

  it('does not read the whole text for the stylesheet when records are uneven', async () => {
    const book = await openBook(await unevenBook());
    const last = book.mobi.headers.palmdoc.numTextRecords - 1;

    expect(await recordsRead(book, () => book.loadFlow(1))).toEqual([last]);
  });

  it.each(
    BOOKS,
  )('keeps the text in order when loads overlap, with %s records', async (_, bytes) => {
    const expected = await openBook(await bytes());
    const book = await openBook(await bytes());
    const loadText = book.mobi.loadText.bind(book.mobi);
    // A file read in ranges finishes its reads out of order.
    let reads = 0;
    vi.spyOn(book.mobi, 'loadText').mockImplementation(async (index) => {
      await new Promise((r) => setTimeout(r, (reads++ * 7) % 5));
      return loadText(index);
    });

    const text = await Promise.all(book.sections.map(readSection));
    for (const [i, section] of expected.sections.entries()) {
      expect(text[i]).toBe(await readSection(section));
    }
  });

  it.each(BOOKS)('reads a record again after a failed read, with %s records', async (_, bytes) => {
    const expected = await readSection((await openBook(await bytes())).sections[1]!);

    const book = await openBook(await bytes());
    const loadText = book.mobi.loadText.bind(book.mobi);
    const last = book.mobi.headers.palmdoc.numTextRecords - 1;
    let failed = false;
    vi.spyOn(book.mobi, 'loadText').mockImplementation(async (index) => {
      if (index !== last && !failed) {
        failed = true;
        throw new Error('read failed');
      }
      return loadText(index);
    });

    await expect(readSection(book.sections[1]!)).rejects.toThrow('read failed');
    expect(await readSection(book.sections[1]!)).toBe(expected);
  });
});
