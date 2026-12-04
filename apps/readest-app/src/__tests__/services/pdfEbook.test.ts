import { describe, expect, test, vi } from 'vitest';
import {
  buildPdfEbook,
  createPdfEbookPages,
  mapPdfEbookPosition,
  pdfSourceHash,
} from '@/services/pdfEbook';
import { configureZip } from '@/utils/zip';

const hash = '0123456789abcdef0123456789abcdef';

describe('PDF ebook companion', () => {
  test('the reader can open a page while packaging waits, and both reuse its recognition', async () => {
    const remaining = Promise.withResolvers<[{ kind: 'text'; text: string }]>();
    const read = vi.fn(async (index: number) =>
      index === 0 ? [{ kind: 'text' as const, text: '正文' }] : remaining.promise,
    );
    const signal = new AbortController().signal;
    const getPage = createPdfEbookPages(read, async () => null, signal);
    const complete = vi.fn();
    const ebook = buildPdfEbook(
      { sourceHash: hash, title: '小说', author: '作者', language: 'zh' },
      2,
      0,
      getPage,
      null,
      signal,
    ).then(complete);
    expect((await getPage(0)).chapter.html).toContain('正文');
    expect(complete).not.toHaveBeenCalled();
    remaining.resolve([{ kind: 'text', text: '结尾' }]);
    await ebook;
    expect(read.mock.calls).toEqual([[0], [1]]);
  });
  test('keeps the exact EPUB position when it is on the matching source page', () => {
    expect(mapPdfEbookPosition('epubcfi(/6/8)', 'epubcfi(/6/8!/4/14/1:18)', 8)).toBe(
      'epubcfi(/6/8!/4/14/1:18)',
    );
    expect(mapPdfEbookPosition('epubcfi(/6/10!/4/20/1:412)', 'epubcfi(/6/8)', 8)).toBe(
      'epubcfi(/6/10)',
    );
    expect(mapPdfEbookPosition('epubcfi(/6/22!/4/20/1:412)', undefined, 8)).toBeUndefined();
  });

  test('writes ordinary reflowable sections in PDF order with their visuals and cover', async () => {
    const jpg = new Blob(['cover bytes'], { type: 'image/jpeg' });
    const read = async (page: number) =>
      page === 1
        ? [
            { kind: 'text' as const, text: '第二页正文 <正文>' },
            { kind: 'picture' as const, src: 'data:image/png;base64,YWJj', caption: '原表格' },
          ]
        : [];
    const signal = new AbortController().signal;
    const book = await buildPdfEbook(
      { sourceHash: hash, title: '小说', author: '作者', language: 'zh' },
      2,
      1,
      createPdfEbookPages(read, async () => jpg, signal),
      jpg,
      signal,
    );
    await configureZip();
    const { BlobReader, ZipReader, TextWriter } = await import('@zip.js/zip.js');
    const zip = new ZipReader(new BlobReader(book));
    try {
      const entries = await zip.getEntries();
      const readEntry = async (name: string) => {
        const entry = entries.find((e) => e.filename === name);
        if (!entry || entry.directory) throw new Error(name);
        return entry.getData(new TextWriter());
      };
      const packageDoc = new DOMParser().parseFromString(
        await readEntry('content.opf'),
        'application/xml',
      );
      expect(pdfSourceHash(packageDoc.querySelector('identifier')?.textContent ?? '')).toBe(hash);
      expect(packageDoc.querySelectorAll('spine itemref')).toHaveLength(2);
      expect(packageDoc.querySelector('meta[name="cover"]')).toBeTruthy();
      expect(await readEntry('OEBPS/cover.jpg')).toBe('cover bytes');
      expect(await readEntry('OEBPS/chapter1.xhtml')).toContain('images/page-1.jpg');
      expect(await readEntry('OEBPS/chapter2.xhtml')).toContain('第二页正文 &lt;正文&gt;');
      expect(await readEntry('OEBPS/chapter2.xhtml')).toContain('原表格');
      expect(await readEntry('OEBPS/images/p2-2.png')).toBe('abc');
    } finally {
      await zip.close();
    }
  });
});
