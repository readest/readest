// Deprecated forms EPUB 2 still allows: `dc-metadata` / `x-metadata` around the
// metadata (OPF 2.0.1, 2.2) and the OEB 1 media types (OPS 2.0.1, 1.4.1.2).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EPUB, parseEpubMetadataFromXML } from 'foliate-js/epub.js';

const DC = 'xmlns:dc="http://purl.org/dc/elements/1.1/"';
const FIELDS = `<dc:title>Wrapped</dc:title><dc:creator>夏目漱石</dc:creator>
  <dc:language>ja</dc:language><dc:identifier id="uid">urn:uuid:1</dc:identifier>`;
const METAS = `<meta name="calibre:series" content="Series"/>
  <meta name="calibre:series_index" content="2"/><meta name="cover" content="art"/>`;

const FLAT = `<metadata ${DC}>${FIELDS}${METAS}</metadata>`;
const WRAPPED = `<metadata><dc-metadata ${DC}>${FIELDS}</dc-metadata>
  <x-metadata>${METAS}</x-metadata></metadata>`;

const opf = (metadata: string) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  ${metadata}
  <manifest>
    <item id="c1" href="c1.html" media-type="text/x-oeb1-document"/>
    <item id="css" href="style.css" media-type="text/x-oeb1-css"/>
    <item id="first" href="first.png" media-type="image/png"/>
    <item id="art" href="art.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`;

const files = (metadata: string): Record<string, string> => ({
  'META-INF/container.xml': `<container version="1.0"
    xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
    <rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  'book.opf': opf(metadata),
  'c1.html': `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title>
    <link rel="stylesheet" type="text/x-oeb1-css" href="style.css"/></head><body><p>One</p></body></html>`,
  'style.css': 'p { margin: 0 }',
  'first.png': 'first',
  'art.png': 'art',
});

const open = async (metadata: string) => {
  const all = files(metadata);
  return new EPUB({
    entries: Object.keys(all).map((filename) => ({ filename })),
    loadText: async (name: string) => all[name] ?? null,
    loadBlob: async (name: string) => (all[name] == null ? null : new Blob([all[name]!])),
    getSize: (name: string) => all[name]?.length ?? 0,
    sha1: undefined,
  }).init();
};

// jsdom implements neither half of the object-URL API.
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  let nextId = 0;
  URL.createObjectURL = () => `blob:test/${nextId++}`;
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

describe('EPUB 2 metadata inside dc-metadata and x-metadata', () => {
  it('reads the same as metadata without the wrappers', () => {
    const flat = parseEpubMetadataFromXML(opf(FLAT)).metadata;
    expect(flat).toMatchObject({ title: 'Wrapped', author: '夏目漱石', language: 'ja' });
    expect(flat.belongsTo?.series).toMatchObject({ name: 'Series', position: 2 });
    expect(parseEpubMetadataFromXML(opf(WRAPPED)).metadata).toEqual(flat);
  });

  it('finds the cover a wrapped meta names', async () => {
    const cover = await (await open(WRAPPED)).getCover();
    expect(await cover!.text()).toBe('art');
  });
});

describe('OEB 1 media types', () => {
  it('loads the chapter as XHTML and its style sheet as CSS', async () => {
    const book = await open(FLAT);
    const seen: Record<string, string> = {};
    book.transformTarget!.addEventListener('data', (e: Event) => {
      const { name, type } = (e as CustomEvent).detail;
      seen[name] = type;
    });
    const section = book.sections![0]!;
    expect((await section.createDocument()).querySelector('p')?.textContent).toBe('One');
    await section.load();
    expect(seen).toMatchObject({ 'c1.html': 'application/xhtml+xml', 'style.css': 'text/css' });
  });
});
