import { afterEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { DocumentLoader } from '@/libs/document';
import type { FoliateView } from '@/types/view';

// #9136: a chapter that is an SVG file of its own was dropped by the paginator,
// which left the page before it on screen.

const chapter = (text: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${text}</title></head>
<body><p>${text}</p></body></html>`;

const svg = (attrs: string, shapes: string) => `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><title>A picture</title>${shapes}</svg>`;

// The reported book's picture, one larger than the page, and one with no size
const SMALL = svg(
  'width="40" height="40"',
  '<rect id="last" width="40" height="40" fill="gray"/><text id="caption" y="20">Caption</text>',
);
const LARGE = svg(
  'width="3000" height="4000"',
  '<rect width="3000" height="4000" fill="gray"/><rect id="last" x="2900" y="3900" width="100" height="100"/>',
);
const FLUID = svg(
  'viewBox="0 0 300 400"',
  '<rect width="300" height="400" fill="gray"/><rect id="last" x="290" y="390" width="10" height="10"/>',
);

const openBook = async (picture: string) => {
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
      <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
        <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
      </container>`),
    'content.opf': strToU8(`<?xml version="1.0"?>
      <package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:identifier id="id">svg-chapter</dc:identifier>
          <dc:title>SVG chapter</dc:title><dc:language>en</dc:language>
        </metadata>
        <manifest>
          <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
          <item id="picture" href="images/picture.svg" media-type="image/svg+xml"/>
          <item id="photo" href="images/photo.svg" media-type="image/svg+xml"/>
          <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine><itemref idref="one"/><itemref idref="picture"/><itemref idref="two"/></spine>
      </package>`),
    'one.xhtml': strToU8(chapter('Chapter one')),
    'images/picture.svg': strToU8(picture),
    'images/photo.svg': strToU8(svg('id="photo"', '')),
    'two.xhtml': strToU8(chapter('Chapter two')),
  });
  const file = new File([zip], 'svg-chapter.epub', { type: 'application/epub+zip' });
  return (await new DocumentLoader(file).open()).book;
};

let view: FoliateView | null = null;

const openView = async (picture: string, flow: string) => {
  await import('foliate-js/view.js');
  const el = document.createElement('foliate-view') as FoliateView;
  Object.assign(el.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '400px',
    height: '600px',
  });
  document.body.appendChild(el);
  view = el;
  await el.open(await openBook(picture));
  el.renderer.setAttribute('flow', flow);
  return el;
};

afterEach(() => {
  view?.close();
  view?.remove();
  view = null;
});

describe.each(['paginated', 'scrolled'])('SVG chapter in a reflowable book, %s (#9136)', (flow) => {
  it('shows the picture', async () => {
    const el = await openView(SMALL, flow);
    await el.goTo(1);

    const doc = el.renderer.getContents().find(({ index }) => index === 1)?.doc;
    expect(doc, 'the SVG chapter has a document').toBeDefined();
    const box = doc!.querySelector('#last')!.getBoundingClientRect();
    expect([box.width, box.height]).toEqual([40, 40]);
    expect(el.renderer.primaryIndex).toBe(1);
  });

  it.each([
    ['a size larger than the page', LARGE],
    ['only a viewBox', FLUID],
  ])('fits a picture with %s on one page', async (_, picture) => {
    const el = await openView(picture, flow);
    await el.goTo(1);

    const { doc } = el.renderer.getContents().find(({ index }) => index === 1)!;
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    // the shape in the picture's far corner is inside the first page
    const last = doc.querySelector('#last')!.getBoundingClientRect();
    expect(last.width).toBeGreaterThan(0);
    expect(last.right).toBeLessThanOrEqual(400);
    expect(last.bottom).toBeLessThanOrEqual(600);
    if (flow === 'paginated') expect(frame.width).toBe(400);
  });

  it('shows an image the picture links to, found from its own folder', async () => {
    const photo = '<image id="last" xlink:href="photo.svg" width="40" height="40"/>';
    const xlink = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
    const el = await openView(svg(`${xlink} width="40" height="40"`, photo), flow);
    await el.goTo(1);

    const { doc } = el.renderer.getContents().find(({ index }) => index === 1)!;
    const href = doc.querySelector('image')!.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    expect(await (await fetch(href!)).text()).toContain('id="photo"');
  });

  it('finds the same place in it on and off screen', async () => {
    const el = await openView(SMALL, flow);
    const offScreen = await el.book.sections[1]!.createDocument();
    const range = offScreen.createRange();
    range.selectNodeContents(offScreen.querySelector('#caption')!.firstChild!);
    const cfi = el.getCFI(1, range);

    await el.goTo(1);
    const { doc } = el.renderer.getContents().find(({ index }) => index === 1)!;
    expect(String(el.resolveCFI(cfi).anchor(doc))).toBe('Caption');
  });
});
