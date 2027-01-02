import { describe, expect, it } from 'vitest';

import { DocumentLoader } from '@/libs/document';
import { computeBookNav, hydrateBookNav } from '@/services/nav';
import { getBookDocPageCount } from '@/utils/book';

// `words`: what the id of the span around each word starts with.
type Options = { words?: string; narrated?: boolean; fixed?: boolean };

// The chapters' words, 10 and 20 thousand of them, with an anchor halfway.
const CHAPTERS = [10000, 20000];

const makeChapter = (count: number, chapter: number, { words }: Options) => {
  const paragraphs = Array.from({ length: count / 100 }, (_, p) => {
    const text = Array.from({ length: 100 }, (_, w) =>
      words
        ? `<span id="${words}_${chapter}_${p}_word_${w}">alongside</span>`
        : p === 0 && w === 0
          ? '<span class="first">alongside</span>'
          : 'alongside',
    ).join(' ');
    return `<p${p === count / 200 ? ' id="half"' : ''}>${text}</p>`;
  });
  return `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${chapter}</title></head><body>${paragraphs.join('\n')}</body></html>`;
};

const open = async (options: Options) => {
  const { ZipWriter, BlobWriter, TextReader } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(new BlobWriter('application/epub+zip'));
  const add = (name: string, text: string) => writer.add(name, new TextReader(text));
  const overlay = options.narrated ? ' media-overlay="smil"' : '';
  await add(
    'META-INF/container.xml',
    `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  await add(
    'book.opf',
    `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">narrated</dc:identifier><dc:title>Narrated</dc:title><dc:language>en</dc:language>
    ${options.fixed ? '<meta property="rendition:layout">pre-paginated</meta>' : ''}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="smil" href="c.smil" media-type="application/smil+xml"/>
    ${CHAPTERS.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"${overlay}/>`).join('')}
  </manifest>
  <spine>${CHAPTERS.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine>
</package>`,
  );
  await add(
    'nav.xhtml',
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${CHAPTERS.map(
      (_, i) =>
        `<li><a href="c${i}.xhtml">Chapter</a><ol><li><a href="c${i}.xhtml#half">Half</a></li></ol></li>`,
    ).join('')}</ol></nav></body></html>`,
  );
  await add('c.smil', '<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body/></smil>');
  for (const [i, count] of CHAPTERS.entries()) {
    await add(`c${i}.xhtml`, makeChapter(count, i, options));
  }
  const file = new File([await (await writer.close()).arrayBuffer()], 'narrated.epub');
  const { book, format } = await new DocumentLoader(file).open();
  return { book, pages: getBookDocPageCount(book, format)! };
};

describe('chapter sizes of a narrated book (#10325)', () => {
  it.each([
    'chapter',
    '第一章',
  ])('has the pages of the same book without the narration, with ids like %s', async (words) => {
    const plain = await open({});
    const narrated = await open({ words, narrated: true });

    expect(plain.pages).toBe(202);
    expect(Math.abs(narrated.pages - plain.pages)).toBeLessThanOrEqual(2);
    const [first, second] = narrated.book.sections;
    expect(first!.sourceSize).toBeGreaterThan(4 * first!.size);
    // Where a chapter starts in the book, as a share of it, stays what it was.
    expect(second!.size / first!.size).toBeCloseTo(second!.sourceSize! / first!.sourceSize!, 3);
  });

  it('puts an entry inside a chapter on the page it has without the narration', async () => {
    const locate = async (options: Options) => {
      const { book } = await open(options);
      hydrateBookNav(book, await computeBookNav(book));
      return book.toc!.map((item) => item.subitems![0]!.location!.current);
    };
    expect(await locate({})).toEqual([33, 134]);
    const [first, second] = await locate({ words: 'chapter', narrated: true });
    expect(Math.abs(first! - 33)).toBeLessThanOrEqual(2);
    expect(Math.abs(second! - 134)).toBeLessThanOrEqual(2);
  });

  it.each([
    ['a book without narration', { words: 'chapter' }],
    ['a fixed-layout book', { words: 'chapter', narrated: true, fixed: true }],
  ] as const)('leaves the sizes of %s', async (_label, options) => {
    const { book } = await open(options);
    expect(book.sections[0]!.sourceSize).toBeUndefined();
    expect(book.sections[0]!.size).toBe(makeChapter(CHAPTERS[0]!, 0, options).length);
  });
});
