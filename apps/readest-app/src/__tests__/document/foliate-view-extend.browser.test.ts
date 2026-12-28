import { afterEach, describe, expect, it, vi } from 'vitest';
import 'foliate-js/view.js';
import type { FoliateView } from '@/types/view';

// A feed gets new articles while it is open (#9348): they go in behind the last
// section, and the page on show stays as it is.

const makeSection = (name: string) => {
  const html = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title/></head>
<body><h1>${name}</h1><p>${`${name} text. `.repeat(80)}</p></body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return {
    id: name,
    size: html.length,
    load: () => src,
    createDocument: async () => new DOMParser().parseFromString(html, 'application/xhtml+xml'),
  };
};

const makeBook = (names: string[]) => {
  const book = {
    dir: 'ltr',
    metadata: { language: 'en' },
    rendition: { layout: 'reflowable' },
    sections: names.map(makeSection),
    toc: names.map((label) => ({ label, href: label })),
    splitTOCHref: (href: string) => [href],
    getTOCFragment: () => null,
    resolveHref: (href: string) => ({ index: book.sections.findIndex(({ id }) => id === href) }),
  };
  return book;
};

let view: FoliateView;
afterEach(() => {
  view.close();
  view.remove();
});

const open = async (names: string[], flow: 'paginated' | 'scrolled') => {
  const book = makeBook(names);
  view = document.createElement('foliate-view') as FoliateView;
  Object.assign(view.style, { width: '600px', height: '500px', display: 'block' });
  document.body.append(view);
  await view.open(book as never);
  view.renderer.setAttribute('flow', flow);
  view.renderer.setAttribute('max-column-count', 1);
  await view.goTo(names.length - 1);
  await vi.waitFor(() => expect(view.renderer.atEnd).toBe(true));
  return book;
};
const add = async (book: ReturnType<typeof makeBook>, name: string) => {
  book.sections = [...book.sections, makeSection(name)];
  book.toc = [...book.toc, { label: name, href: name }];
  await view.extend();
};
const shown = () => view.renderer.getContents().map(({ index }) => index);

describe.each(['paginated', 'scrolled'] as const)('a book that grows while open (%s)', (flow) => {
  it('keeps its page, and goes on into the new section', async () => {
    const book = await open(['one', 'two'], flow);
    const page = view.renderer.getContents().find(({ index }) => index === 1)!.doc;
    const { cfi } = view.lastLocation!;
    const relocated = vi.fn();
    view.addEventListener('relocate', (e) => relocated((e as CustomEvent).detail));

    await add(book, 'three');
    expect(view.renderer.getContents().find(({ index }) => index === 1)!.doc).toBe(page);
    expect(view.lastLocation!.cfi).toBe(cfi);
    expect(relocated).toHaveBeenCalledWith(
      expect.objectContaining({
        cfi,
        section: { current: 1, total: 3 },
        tocItem: expect.objectContaining({ label: 'two' }),
      }),
    );
    expect(view.renderer.atEnd).toBe(false);

    // Loaded without a turn or a scroll: a swipe or the wheel needs it there.
    await vi.waitFor(() => expect(shown()).toContain(2));
    expect(view.renderer.primaryIndex).toBe(1);
    await view.goTo('three');
    await vi.waitFor(() =>
      expect(view.lastLocation!.tocItem).toEqual(expect.objectContaining({ label: 'three' })),
    );
  });
});
