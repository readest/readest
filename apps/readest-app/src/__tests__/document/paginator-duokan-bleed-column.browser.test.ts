import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { transformStylesheet } from '@/utils/style';

// A Duokan-made book marks its chapter-opening image band with
// `duokan-bleed`, then follows that rule with geometry tuned to Duokan's page
// padding for the same selector: `width: 116%` and `-8%` side margins, all
// `!important`. That later rule beat the bleed geometry readest writes into
// the first one, so the band hung 8% past its column and its edge painted
// down the margin of the next page.
const BOOK_CSS = `
div.chapter-image-frame { display: block; width: auto; max-width: 100%; margin: 0 auto 0 !important; text-align: center; }
div.chapter-image-frame.duokan-full-bleed { duokan-bleed: lefttopright; qrbleed: left top right; bleed: left top right; }
div.chapter-image-frame.duokan-full-bleed { box-sizing: border-box; width: 116% !important; max-width: none !important; margin-top: -4% !important; margin-left: -8% !important; margin-right: -8% !important; padding: 0 !important; border: 0 !important; text-align: center; }
div.chapter-image-frame.duokan-full-bleed .chapter-image { display: block; width: 100% !important; max-width: none !important; height: auto !important; margin: 0 !important; }
p { text-indent: 2em; margin: 0.8em 0; }
`;

const buildBook = async (css: string) => {
  const paragraphs = Array.from(
    { length: 40 },
    (_, i) => `<p>Paragraph ${i + 1}: the text that follows the opening image band.</p>`,
  ).join('\n');
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
      <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
        <rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles>
      </container>`),
    'book.opf': strToU8(`<?xml version="1.0"?>
      <package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:identifier id="id">duokan-bleed-column</dc:identifier>
          <dc:title>Duokan bleed</dc:title><dc:language>en</dc:language>
        </metadata>
        <manifest>
          <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
          <item id="style" href="style.css" media-type="text/css"/>
          <item id="band" href="band.svg" media-type="image/svg+xml"/>
        </manifest>
        <spine><itemref idref="chapter"/></spine>
      </package>`),
    'chapter.xhtml': strToU8(`<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title>
        <link rel="stylesheet" type="text/css" href="style.css"/>
      </head><body>
        <div class="chapter-image-frame duokan-full-bleed">
          <img class="chapter-image" src="band.svg" alt="" width="100%"/>
        </div>
        ${paragraphs}
      </body></html>`),
    'style.css': strToU8(css),
    'band.svg': strToU8(
      '<svg xmlns="http://www.w3.org/2000/svg" width="696" height="392" viewBox="0 0 696 392"><rect width="696" height="392" fill="#c33"/></svg>',
    ),
  });
  const file = new File([zip], 'duokan-bleed.epub', { type: 'application/epub+zip' });
  const { book } = await new DocumentLoader(file).open();
  return book;
};

const waitForStabilized = (el: HTMLElement, timeout = 5000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stabilized timeout')), timeout);
    el.addEventListener(
      'stabilized',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

describe('Paginator Duokan full-bleed band (browser)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    if (paginator) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
    }
  });

  const openChapter = async (width: number, columns: number) => {
    const book: BookDoc = await buildBook(transformStylesheet(BOOK_CSS, width, 600, false));
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, {
      width: `${width}px`,
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    el.setAttribute('max-column-count', String(columns));
    el.setAttribute('max-inline-size', columns > 1 ? '720' : '2000');
    el.setAttribute('gap', '5%');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      el.setAttribute(`margin-${side}`, '16px');
    }
    document.body.appendChild(el);
    paginator = el;
    paginator.open(book);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index: 0 });
    await stabilized;
    await new Promise((r) => setTimeout(r, 300));
    const content = paginator.getContents().find((c) => c.index === 0);
    expect(content).toBeDefined();
    return content!.doc;
  };

  // The band bleeds to the edges of its page tile, and no further: past the
  // tile it paints on the neighbouring page.
  const expectBandFillsItsTile = (doc: Document) => {
    const root = doc.documentElement;
    const rootLeft = root.getBoundingClientRect().left;
    const tile = parseFloat(root.style.width);
    expect(tile).toBeGreaterThan(0);
    const rect = doc.querySelector('.chapter-image-frame')!.getBoundingClientRect();
    const left = rect.left - rootLeft;
    const right = rect.right - rootLeft;
    expect(left, 'band left edge').toBeGreaterThanOrEqual(-0.5);
    expect(right, 'band right edge').toBeLessThanOrEqual(tile + 0.5);
    expect(left, 'band bleeds to the left tile edge').toBeLessThanOrEqual(1);
    expect(right, 'band bleeds to the right tile edge').toBeGreaterThanOrEqual(tile - 1);
  };

  it('keeps the band inside its page on a single-column page', async () => {
    expectBandFillsItsTile(await openChapter(800, 1));
  });

  it('keeps the band inside its column on a two-column spread', async () => {
    expectBandFillsItsTile(await openChapter(1400, 2));
  });
});

describe('Duokan bleed geometry in later rules (browser)', () => {
  // Only a later rule for the very same selector, in the same scope, takes
  // the bleed's sides, and it keeps its own declarations.
  it('repeats the sides only where the bleed applies', () => {
    const css = transformStylesheet(
      `
      @media print { .dummy { color: blue; } .scoped { duokan-bleed: left right; } }
      .dummy { color: green; }
      .scoped { width: 50%; }
      [data-x="a  b"] { duokan-bleed: left right; }
      [data-x="a b"] { width: 50%; }
      .band { duokan-bleed: left right; }
      .band { color: rgb(255, 0, 0) }
      `,
      800,
      600,
      false,
    );
    const style = document.createElement('style');
    style.textContent = css;
    const page = document.createElement('div');
    page.style.cssText = 'width: 400px; --page-margin-left: 20px; --page-margin-right: 20px;';
    page.style.setProperty('--full-width', '440');
    page.innerHTML = '<div class="scoped"></div><div data-x="a b"></div><div class="band"></div>';
    document.head.append(style);
    document.body.append(page);
    try {
      const [scoped, quoted, band] = Array.from(page.children).map((el) => getComputedStyle(el));
      expect.soft(scoped!.width, 'print-only bleed stays in print').toBe('200px');
      expect.soft(quoted!.width, 'a different attribute value').toBe('200px');
      expect.soft(band!.color, 'the follower keeps its last declaration').toBe('rgb(255, 0, 0)');
      expect.soft(band!.marginLeft, 'the follower takes the bleed margin').toBe('-20px');
      expect.soft(band!.width, 'the follower takes the bleed width').toBe('440px');
    } finally {
      style.remove();
      page.remove();
    }
  });
});
