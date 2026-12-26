// @vitest-environment happy-dom
// #9237: ComicInfo.xml can mark the reading direction, the front cover and the
// double pages. Without them a manga opened left to right, with its credit page
// as the cover, and a spread saved as one page was paired with the next page.
import { describe, expect, it } from 'vitest';

import type { BookDoc } from '@/libs/document';
import { setCoverSpread } from '@/utils/spread';
import { makeComicBook } from 'foliate-js/comic-book.js';

const PAGES = ['000-credits.jpg', '001-cover.jpg', '002.jpg', '003.jpg'];

const open = async (comicInfo?: string, pages = PAGES, folder = ''): Promise<BookDoc> => {
  const files: Record<string, string> = Object.fromEntries(pages.map((name) => [name, name]));
  if (comicInfo !== undefined) {
    files[`${folder}ComicInfo.xml`] = `<ComicInfo>${comicInfo}</ComicInfo>`;
  }
  const book = await makeComicBook(
    {
      // The archive lists its entries out of page order.
      entries: Object.keys(files)
        .reverse()
        .map((filename) => ({ filename })),
      loadBlob: async (name: string) => new Blob([files[name]!]),
      getSize: () => 1,
      getComment: async () => '',
    },
    new File([], 'test.cbz'),
  );
  return book as unknown as BookDoc;
};

const cover = async (comicInfo?: string) => (await (await open(comicInfo)).getCover())!.text();
const spreads = async (comicInfo?: string) =>
  (await open(comicInfo)).sections.map((section) => section.pageSpread);

describe('the pages marked in ComicInfo.xml (#9237)', () => {
  it('takes the marked front cover and keeps the credit page first', async () => {
    const info = '<Pages><Page Image="0" /><Page Image="1" Type="FrontCover" /></Pages>';
    expect(await cover(info)).toBe('001-cover.jpg');
    expect((await open(info)).sections.map((section) => section.id)).toEqual(PAGES);
  });

  it('keeps the first page as the cover when no valid page is marked', async () => {
    for (const info of [
      undefined,
      '',
      '<Pages><Page Image="1" Type="Story" /></Pages>',
      '<Pages><Page Type="FrontCover" /></Pages>',
      '<Pages><Page Image="-1" Type="FrontCover" /></Pages>',
      '<Pages><Page Image="4" Type="FrontCover" /></Pages>',
    ]) {
      expect(await cover(info), info).toBe('000-credits.jpg');
    }
  });

  it('reads right to left only when the comic says so', async () => {
    expect((await open('<Manga>YesAndRightToLeft</Manga>')).dir).toBe('rtl');
    for (const info of [undefined, '', '<Manga>Yes</Manga>', '<Manga>No</Manga>']) {
      expect((await open(info)).dir, info).toBeUndefined();
    }
  });

  it('gives each marked double page a spread of its own', async () => {
    expect(
      await spreads(
        '<Pages><Page Image="0" DoublePage="false" /><Page Image="2" DoublePage="true" />' +
          '<Page Image="3" DoublePage="True" /><Page Image="9" DoublePage="true" /></Pages>',
      ),
    ).toEqual([undefined, undefined, 'center', 'center']);
    for (const info of [undefined, '']) {
      expect(await spreads(info), info).toEqual([undefined, undefined, undefined, undefined]);
    }
  });

  it('starts a right to left comic on the right page', async () => {
    const book = await open('<Manga>YesAndRightToLeft</Manga>');
    setCoverSpread(book, false);
    expect(book.sections[0]!.pageSpread).toBe('right');
  });

  it('reads the marks of a ComicInfo.xml beside its pages only when it covers every page', async () => {
    const info = '<Pages><Page Image="1" Type="FrontCover" DoublePage="true" /></Pages>';
    const marks = async (pages: string[], folder: string) => {
      const book = await open(info, pages, folder);
      const wide = book.sections.filter((section) => section.pageSpread === 'center');
      return [await (await book.getCover())!.text(), wide.map((section) => section.id)];
    };
    // One folder zipped with its pages.
    expect(await marks(['Vol 1/1.jpg', 'Vol 1/2.jpg'], 'Vol 1/')).toEqual([
      'Vol 1/2.jpg',
      ['Vol 1/2.jpg'],
    ]);
    // An archive of chapters: the file numbers the pages of chapter 2 alone.
    expect(await marks(['Ch 1/1.jpg', 'Ch 1/2.jpg', 'Ch 2/1.jpg', 'Ch 2/2.jpg'], 'Ch 2/')).toEqual([
      'Ch 1/1.jpg',
      [],
    ]);
  });
});
