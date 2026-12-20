// #9136: EPUB lets an SVG file be a chapter of its own. The paginator lays out
// HTML documents only, so in a reflowable book it dropped such a chapter.
import { describe, expect, it } from 'vitest';

import { EPUB } from 'foliate-js/epub.js';

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

const opf = (layout: string) => `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">svg-chapter</dc:identifier>
    <dc:title>SVG chapter</dc:title><dc:language>en</dc:language>
    <meta property="rendition:layout">${layout}</meta>
  </metadata>
  <manifest>
    <item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>
    <item id="picture" href="images/picture.svg" media-type="image/svg+xml"/>
  </manifest>
  <spine><itemref idref="text"/><itemref idref="picture"/></spine>
</package>`;

const PICTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="60px"><title>A picture</title><rect id="box" width="40" height="60" fill="gray"/><a xlink:href="../text.xhtml"><text>Caption</text></a></svg>`;

const TEXT = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Text</title></head>
<body><p>Text</p><img src="images/picture.svg" alt=""/></body></html>`;

type Section = {
  id: string;
  load: () => Promise<string>;
  loadContent?: () => Promise<string | undefined>;
  unload: () => void;
  createDocument: () => Promise<Document>;
};

const openEpub = async (layout = 'reflowable', picture = PICTURE) => {
  const files: Record<string, string> = {
    'META-INF/container.xml': CONTAINER,
    'OEBPS/content.opf': opf(layout),
    'OEBPS/text.xhtml': TEXT,
    'OEBPS/images/picture.svg': picture,
  };
  const epub = new EPUB({
    entries: Object.keys(files).map((filename) => ({ filename })),
    loadText: async (name: string) => files[name] ?? null,
    loadBlob: async (name: string) => new Blob([files[name]!]),
    getSize: (name: string) => files[name]?.length ?? 0,
    sha1: undefined,
  });
  await epub.init();
  // what each resource was given to the reader as
  const loaded: { name: string; type: string; data: string }[] = [];
  epub.transformTarget.addEventListener('data', (event: Event) => {
    const { detail } = event as CustomEvent;
    loaded.push({ name: detail.name, type: detail.type, data: detail.data });
  });
  const [text, picturePage] = epub.sections as unknown as [Section, Section];
  return { text, picture: picturePage, loaded };
};

describe('SVG chapter of a reflowable EPUB (#9136)', () => {
  it('loads as a page the paginator can lay out', async () => {
    const { picture, loaded } = await openEpub();
    await picture.load();

    const page = loaded.find(({ name }) => name === 'OEBPS/images/picture.svg')!;
    expect(page.type).toBe('application/xhtml+xml');
    const doc = new DOMParser().parseFromString(page.data, 'application/xhtml+xml');
    expect(doc.body.children).toHaveLength(1);
    expect(doc.body.querySelector(':scope > svg > #box')).not.toBeNull();
  });

  it('has the same structure off screen, so positions in it agree', async () => {
    const { picture, loaded } = await openEpub();
    await picture.load();
    const shown = new DOMParser().parseFromString(
      loaded.find(({ name }) => name === picture.id)!.data,
      'application/xhtml+xml',
    );
    const doc = await picture.createDocument();

    const outline = (root: Element): string =>
      `${root.localName}(${[...root.children].map(outline).join()})`;
    expect(outline(doc.documentElement)).toBe(outline(shown.documentElement));
    expect(doc.body.textContent).toContain('Caption');
  });

  it('is never split into chunks or parsed as HTML source', async () => {
    const { text, picture } = await openEpub();

    expect(text.loadContent).toBeDefined();
    expect(picture.loadContent).toBeUndefined();
  });

  it('stays an image where another chapter shows it', async () => {
    const { text, picture, loaded } = await openEpub();
    const page = await picture.load();
    await text.load();

    const image = loaded.filter(({ name }) => name === picture.id);
    expect(image.map(({ type }) => type)).toEqual(['application/xhtml+xml', 'image/svg+xml']);
    const html = loaded.find(({ name }) => name === text.id)!.data;
    expect(html).toMatch(/<img src="blob:/);
    expect(html).not.toContain(page);
  });

  it('can scale an SVG that has a size but no viewBox', async () => {
    const { picture } = await openEpub();
    const svg = (await picture.createDocument()).querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 40 60');
  });

  it.each([
    ['its own viewBox', 'width="40" height="60" viewBox="0 0 4 6"', '0 0 4 6'],
    ['a size in other units', 'width="40mm" height="60mm"', null],
    ['no size', '', null],
  ])('leaves an SVG with %s as it is', async (_, attrs, viewBox) => {
    const { picture } = await openEpub(
      'reflowable',
      `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="4" height="6"/></svg>`,
    );
    const svg = (await picture.createDocument()).querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe(viewBox);
  });

  it('loads as the SVG itself in a fixed-layout book', async () => {
    const { picture, loaded } = await openEpub('pre-paginated');
    await picture.load();

    expect(loaded.find(({ name }) => name === picture.id)!.type).toBe('image/svg+xml');
    expect((await picture.createDocument()).documentElement.localName).toBe('svg');
  });
});
