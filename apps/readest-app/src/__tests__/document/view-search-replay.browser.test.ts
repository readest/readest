import { afterEach, describe, expect, it, vi } from 'vitest';
import 'foliate-js/view.js';

// readest/readest#8114: the reader replays its resolved search results through
// view.search to draw the highlights. Drawing one resolves its CFI against the
// package document, which takes milliseconds in a book with thousands of
// sections. Only a rendered section can show one; the others draw theirs when
// their overlay is created, and have none to clear.

type Annotation = { value: string };
type SearchResult = { index: number; subitems: Array<{ cfi: string; excerpt: unknown }> };
type View = HTMLElement & {
  open(book: unknown): Promise<void>;
  renderer: HTMLElement & { getContents(): Array<{ index: number; overlayer?: unknown }> };
  addAnnotation(annotation: Annotation, remove?: boolean): unknown;
  search(opts: { query: string; results: SearchResult[] }): AsyncGenerator<unknown>;
  clearSearch(): void;
};

let view: View | null = null;
let frame: HTMLIFrameElement | null = null;
afterEach(() => {
  view?.remove();
  frame?.remove();
  view = frame = null;
});

const result = (index: number): SearchResult => ({
  index,
  subitems: [{ cfi: `epubcfi(/6/${(index + 1) * 2}!/4/2,/1:0,/1:4)`, excerpt: {} }],
});

const replay = async (overlayer: object) => {
  view = document.createElement('foliate-view') as View;
  document.body.append(view);
  await view.open({
    dir: 'ltr',
    rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 900 } },
    sections: [0, 1, 2].map(() => ({
      linear: 'yes',
      load: async () => ({ src: 'srcdoc', data: '<p>x</p>' }),
    })),
  });
  view.renderer.getContents = () => [{ index: 1, overlayer }];
  const drawn = vi.fn<(annotation: Annotation, remove?: boolean) => void>();
  view.addAnnotation = drawn;
  for await (const item of view.search({ query: 'text', results: [0, 1, 2].map(result) }))
    if (item === 'done') break;
  return drawn;
};

describe('view.search replaying resolved results', () => {
  it('draws highlights only in rendered sections, and the rest when they render', async () => {
    const drawn = await replay({});

    expect(drawn.mock.calls.map(([{ value }]) => value)).toEqual([
      `foliate-search:${result(1).subitems[0]!.cfi}`,
    ]);

    // Section 2 renders: its overlay draws the highlight held for it.
    frame = document.createElement('iframe');
    frame.srcdoc = '<!doctype html><p>text</p>';
    document.body.append(frame);
    await new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
    drawn.mockClear();
    view!.renderer.dispatchEvent(
      new CustomEvent('create-overlayer', {
        detail: { doc: frame.contentDocument, index: 2, attach: () => {} },
      }),
    );
    expect(drawn.mock.calls.map(([{ value }]) => value)).toEqual([
      `foliate-search:${result(2).subitems[0]!.cfi}`,
    ]);
  });

  it('clears the highlights of rendered sections without resolving any result', async () => {
    const remove = vi.fn<(value: string) => void>();
    const drawn = await replay({ remove });
    drawn.mockClear();
    view!.clearSearch();
    expect(drawn).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(`foliate-search:${result(1).subitems[0]!.cfi}`);
  });
});
