import { afterEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { DocumentLoader } from '@/libs/document';
import type { FoliateView } from '@/types/view';

// EPUB 2 still allows OEB 1's `text/x-oeb1-document` chapters and
// `text/x-oeb1-css` styles (OPS 2.0.1, 1.4.1.2). A browser applies a style only
// when its own `type` is one it knows, whatever type the manifest gives the file.

const openBook = async (cssType: string) => {
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
      <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
        <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
      </container>`),
    'content.opf': strToU8(`<?xml version="1.0"?>
      <package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:identifier id="id">oeb1</dc:identifier>
          <dc:title>OEB 1</dc:title><dc:language>en</dc:language>
        </metadata>
        <manifest>
          <item id="one" href="one.html" media-type="text/x-oeb1-document"/>
          <item id="css" href="style.css" media-type="text/x-oeb1-css"/>
        </manifest>
        <spine><itemref idref="one"/></spine>
      </package>`),
    'one.html': strToU8(`<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title>
      <link rel="stylesheet" type="${cssType}" href="style.css"/>
      <style type="${cssType}">#inline { letter-spacing: 3px }</style></head>
      <body><p id="linked">Linked</p><p id="inline">Inline</p></body></html>`),
    'style.css': strToU8('#linked { letter-spacing: 5px }'),
  });
  const file = new File([zip], 'oeb1.epub', { type: 'application/epub+zip' });
  return (await new DocumentLoader(file).open()).book;
};

let view: FoliateView | null = null;

afterEach(() => {
  view?.close();
  view?.remove();
  view = null;
});

describe('an OEB 1 chapter in the reader', () => {
  it.each(['text/css', 'text/x-oeb1-css'])('applies its %s styles', async (cssType) => {
    await import('foliate-js/view.js');
    view = document.createElement('foliate-view') as FoliateView;
    Object.assign(view.style, {
      position: 'absolute',
      inset: '0',
      width: '400px',
      height: '600px',
    });
    document.body.append(view);
    await view.open(await openBook(cssType));
    await view.goTo(0);
    const { doc } = view.renderer.getContents()[0]!;
    const spacing = (id: string) => {
      const el = doc.getElementById(id);
      return el && doc.defaultView!.getComputedStyle(el).letterSpacing;
    };
    expect({ linked: spacing('linked'), inline: spacing('inline') }).toEqual({
      linked: '5px',
      inline: '3px',
    });
  });
});
