import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DocumentLoader, getFileExtFromMimeType } from '@/libs/document';

// One Markdown file with its images in a zip (#8341), or a TextPack: a zipped
// TextBundle (textbundle.org), whose text is `text.md` beside `assets/`.

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6]);

type Entry = [name: string, content: string | Uint8Array | null];
type NameEncoder = (name: string) => Uint8Array | undefined;

// Without an encoder the names are UTF-8 and flagged as such.
const makeZip = async (name: string, entries: Entry[], encodeName?: NameEncoder) => {
  const { ZipWriter, BlobWriter, TextReader, Uint8ArrayReader } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(
    new BlobWriter('application/zip'),
    encodeName ? { useUnicodeFileNames: false, encodeText: encodeName } : {},
  );
  for (const [path, content] of entries) {
    if (content === null) await writer.add(path, undefined, { directory: true });
    else if (typeof content === 'string') await writer.add(path, new TextReader(content));
    else await writer.add(path, new Uint8ArrayReader(content), { level: 0 });
  }
  return new File([await (await writer.close()).arrayBuffer()], name);
};

type RenderedSection = { loadContent: () => Promise<string>; unload: () => void };

const blobs = new Map<string, Blob>();
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = (blob: Blob) => {
    const url = `blob:test-${n++}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    blobs.delete(url);
  };
});

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  blobs.clear();
});

const imageSources = (html: string) =>
  Array.from(html.matchAll(/<img\b[^>]*\ssrc="([^"]*)"/g), (m) => m[1]!);

const bytesOf = async (url: string) => new Uint8Array(await blobs.get(url)!.arrayBuffer());

describe('DocumentLoader Markdown zip', () => {
  it('opens a zip of one Markdown file and reads its images from the zip', async () => {
    const file = await makeZip('火炮.zip', [
      ['images/', null],
      ['images/bingdian/', null],
      ['images/bingdian/fig_001.jpg', JPEG],
      [
        '火炮：地动山摇的攻击利器.md',
        '# 前言\n\n![](images/bingdian/fig_001.jpg)\n\n什么是火炮？\n',
      ],
    ]);

    const { book, format } = await new DocumentLoader(file).open();
    expect(format).toBe('TEXTBUNDLE');
    expect(book.metadata.title).toBe('火炮');

    const section = book.sections[0] as unknown as RenderedSection;
    const html = await section.loadContent();
    expect(html).toContain('什么是火炮？');
    const [src] = imageSources(html);
    expect(src).toMatch(/^blob:/);
    expect(await bytesOf(src!)).toEqual(JPEG);

    section.unload();
    expect(blobs.has(src!)).toBe(false);

    // The first image is the cover, as it is in the reporter's book.
    const cover = await book.getCover();
    expect(cover && new Uint8Array(await cover.arrayBuffer())).toEqual(JPEG);
  });

  // The names below in the code page Windows writes them in: GBK on Chinese
  // Windows, CP866 on Russian Windows.
  const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => Number.parseInt(h, 16));
  const CODE_PAGE = new Map(
    Object.entries({
      '火炮/火炮.md': 'bbf0c5da2fbbf0c5da2e6d64',
      '火炮/插图/封面.jpg': 'bbf0c5da2fb2e5cdbc2fb7e2c3e62e6a7067',
      'Заметки/Заметки.md': '87a0aca5e2aaa82f87a0aca5e2aaa82e6d64',
      'Заметки/рисунок.jpg': '87a0aca5e2aaa82fe0a8e1e3adaeaa2e6a7067',
    }).map(([name, bytes]) => [name, hex(bytes)]),
  );

  it.each<[string, string, string, NameEncoder]>([
    ['GBK, as Chinese Windows writes them', '火炮', '插图/封面.jpg', (n) => CODE_PAGE.get(n)],
    ['CP866, as Russian Windows writes them', 'Заметки', 'рисунок.jpg', (n) => CODE_PAGE.get(n)],
    [
      'UTF-8 without the UTF-8 flag, as macOS writes them',
      '火炮',
      '插图/封面.jpg',
      () => undefined,
    ],
  ])('finds images whose names are in %s', async (_, folder, image, encodeName) => {
    const file = await makeZip(
      `${folder}.zip`,
      [
        [`${folder}/${folder}.md`, `# 1\n\n![](${image})\n`],
        [`${folder}/${image}`, JPEG],
      ],
      encodeName,
    );

    const { book, format } = await new DocumentLoader(file).open();
    expect(format).toBe('TEXTBUNDLE');
    const html = await (book.sections[0] as unknown as RenderedSection).loadContent();
    const [src] = imageSources(html);
    expect(src).toMatch(/^blob:/);
    expect(await bytesOf(src!)).toEqual(JPEG);
  });

  it('keeps a chapter’s images until the last view showing it unloads', async () => {
    // A footnote popup shows the note's own chapter in a second view; closing
    // it must leave the reading view's images loadable (the image viewer
    // fetches their URLs again).
    const file = await makeZip('notes.zip', [
      ['notes.md', '# One\n\n![](fig.jpg)\n'],
      ['fig.jpg', JPEG],
    ]);
    const { book } = await new DocumentLoader(file).open();
    const section = book.sections[0] as unknown as RenderedSection;
    const [src] = imageSources(await section.loadContent());
    expect(src).toMatch(/^blob:/);
    await section.loadContent();

    section.unload();
    expect(blobs.has(src!)).toBe(true);
    section.unload();
    expect(blobs.has(src!)).toBe(false);
  });

  it('keeps the cover URL frontmatter gives over the first image', async () => {
    const file = await makeZip('post.zip', [
      ['post.md', '---\ncover: https://example.com/cover.jpg\n---\n\n![](fig.jpg)\n'],
      ['fig.jpg', JPEG],
    ]);
    const { book } = await new DocumentLoader(file).open();
    expect(book.metadata.coverImageUrl).toBe('https://example.com/cover.jpg');
    expect(await book.getCover()).toBeNull();
  });

  it('opens a TextPack, resolving assets beside text.md', async () => {
    const file = await makeZip('Field Notes.textpack', [
      ['Field Notes.textbundle/info.json', '{"version":2,"type":"net.daringfireball.markdown"}'],
      ['Field Notes.textbundle/text.md', '# Day one\n\n![a map](assets/the%20map.png)\n'],
      ['Field Notes.textbundle/assets/the map.png', PNG],
    ]);

    const { book, format } = await new DocumentLoader(file).open();
    expect(format).toBe('TEXTBUNDLE');
    expect(book.metadata.title).toBe('Field Notes');

    const html = await (book.sections[0] as unknown as RenderedSection).loadContent();
    const [src] = imageSources(html);
    expect(src).toMatch(/^blob:/);
    expect(await bytesOf(src!)).toEqual(PNG);
  });

  // `%2523` is a literal "%23" in the name; only an EPUB href writes "#" so (#9137).
  it('does not take an image with "#" in its name for one with "%23"', async () => {
    const file = await makeZip('Notes.textpack', [
      ['Notes.textbundle/text.md', '# One\n\n![](assets/fig%25231.png)\n'],
      ['Notes.textbundle/assets/fig#1.png', PNG],
    ]);

    const { book } = await new DocumentLoader(file).open();
    const html = await (book.sections[0] as unknown as RenderedSection).loadContent();
    expect(html).toContain('One');
    expect(blobs.size).toBe(0);
  });

  it('still opens an EPUB that carries a Markdown file as an EPUB', async () => {
    const file = await makeZip('book.epub', [
      ['mimetype', 'application/epub+zip'],
      [
        'META-INF/container.xml',
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ],
      [
        'content.opf',
        `<?xml version="1.0"?><package version="3.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>An EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
      ],
      [
        'c.xhtml',
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>EPUB text</p></body></html>',
      ],
      ['README.md', '# Not the book\n'],
    ]);

    const { book, format } = await new DocumentLoader(file).open();
    expect(format).toBe('EPUB');
    expect(book.metadata.title).toBe('An EPUB');
  });

  it('keeps application/zip downloads as comics', () => {
    expect(getFileExtFromMimeType('application/zip')).toBe('cbz');
  });
});
