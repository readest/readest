import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { DocumentLoader } from '@/libs/document';
import type { ViewSettings } from '@/types/book';
import type { Renderer } from '@/types/view';
import {
  applyImageStyle,
  applyScrollModeClass,
  getStyles,
  transformStylesheet,
} from '@/utils/style';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100%" height="100%" viewBox="0 0 200 300" preserveAspectRatio="none">
  <image width="200" height="300" xlink:href="cover.svg"/>
</svg>`;

// The cover page calibre writes into every EPUB it converts, with its default
// options: a 100%-wide svg with preserveAspectRatio="none" around a 2:3 cover.
// Readest caps the svg's height at the page, so on a page wider than 2:3 the
// width stayed at 100% and "none" squashed the cover into that box (#8689).
const TITLEPAGE = `<?xml version='1.0' encoding='utf-8'?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
  <head>
    <meta name="calibre:cover" content="true"/>
    <title>Cover</title>
    <style type="text/css" title="override_css">
      @page {padding: 0pt; margin:0pt}
      body { text-align: center; padding:0pt; margin: 0pt; }
    </style>
  </head>
  <body>
    <div>${SVG}</div>
  </body>
</html>`;

// The same svg on a Duokan full-bleed picture page: the bleed box is the whole
// page tile, and "none" stretched the picture over it.
const BLEED_CSS = '.full { duokan-bleed: lefttoprightbottom; text-align: center; }';
const BLEED_PAGE = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Plate</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head><body><div class="full">${SVG}</div></body></html>`;

const buildBook = async (page: string, css: string) => {
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
      <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
        <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
      </container>`),
    'content.opf': strToU8(`<?xml version="1.0"?>
      <package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:identifier id="id">calibre-svg-cover</dc:identifier>
          <dc:title>Cover</dc:title><dc:language>en</dc:language>
        </metadata>
        <manifest>
          <item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
          <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
          <item id="cover" href="cover.svg" media-type="image/svg+xml"/>
          <item id="style" href="style.css" media-type="text/css"/>
        </manifest>
        <spine><itemref idref="titlepage"/><itemref idref="chapter"/></spine>
        <guide><reference type="cover" href="titlepage.xhtml" title="Cover"/></guide>
      </package>`),
    'titlepage.xhtml': strToU8(page),
    'style.css': strToU8(css),
    'chapter.xhtml': strToU8(`<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head>
      <body><p>Chapter one.</p></body></html>`),
    'cover.svg': strToU8(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><circle cx="100" cy="150" r="90" fill="#c33"/></svg>',
    ),
  });
  const file = new File([zip], 'calibre-svg-cover.epub', { type: 'application/epub+zip' });
  return (await new DocumentLoader(file).open()).book;
};

const makeViewSettings = (): ViewSettings =>
  ({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
  }) as ViewSettings;

const waitForStabilized = (el: HTMLElement, timeout = 10000) =>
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

describe('picture page drawn by an svg (#8689)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    try {
      paginator.destroy();
    } catch {
      /* iframe body may already be torn down */
    }
    paginator.remove();
  });

  // Rendered the way the reader renders it: Readest's styles, page margins
  // and the load-time fix-ups FoliateViewer runs on each section.
  const openCover = async (page: string, width: number, height: number, scrolled: boolean) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, {
      width: `${width}px`,
      height: `${height}px`,
      position: 'absolute',
      left: '0',
      top: '0',
    });
    el.setAttribute('gap', '5%');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      el.setAttribute(`margin-${side}`, '44px');
    }
    if (scrolled) el.setAttribute('flow', 'scrolled');
    el.addEventListener('load', (e) => {
      const { doc } = (e as CustomEvent<{ doc: Document }>).detail;
      applyImageStyle(doc);
      applyScrollModeClass(doc, scrolled);
    });
    document.body.appendChild(el);
    paginator = el;
    el.open(await buildBook(page, transformStylesheet(BLEED_CSS, width, height, false)));
    el.setStyles?.(getStyles(makeViewSettings(), undefined, []));
    const stabilized = waitForStabilized(el);
    await el.goTo({ index: 0 });
    await stabilized;
    const doc = el.getContents().find((c) => c.index === 0)!.doc;
    return doc.querySelector('image')!.getBoundingClientRect();
  };

  for (const [name, page, width, height, scrolled] of [
    ['a page wider than the cover', TITLEPAGE, 1000, 600, false],
    ['a page taller than the cover', TITLEPAGE, 400, 900, false],
    ['a page wider than the cover, scrolled', TITLEPAGE, 1000, 600, true],
    ['a Duokan full-bleed page', BLEED_PAGE, 1000, 600, false],
    ['a Duokan full-bleed page on a phone', BLEED_PAGE, 400, 900, false],
  ] as const) {
    it(`draws the picture at its own shape on ${name}`, async () => {
      const cover = await openCover(page, width, height, scrolled);
      expect(cover.height).toBeGreaterThan(0);
      expect(cover.width / cover.height).toBeCloseTo(200 / 300, 2);
      // the whole cover is on screen
      expect(cover.bottom).toBeLessThanOrEqual(height);
      expect(cover.right).toBeLessThanOrEqual(width);
    });
  }
});
