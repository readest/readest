import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PACER_HIGHLIGHT_KEY,
  advancePacerSection,
  clearPacerHighlight,
  followPacerHighlight,
  showPacerHighlight,
  type PacerFollowSettings,
} from '@/services/pacer/view';
import type { FoliateView } from '@/types/view';

const layout: PacerFollowSettings = {
  showHeader: false,
  showFooter: false,
  marginTopPx: 0,
  marginBottomPx: 0,
  scrollingOverlap: 0,
};

const draw = vi.fn();

const shown = (range: Range) => {
  range.getClientRects = () =>
    [{ width: 8, height: 12, x: 4, y: 4 } as DOMRect] as unknown as DOMRectList;
  return range;
};

const textDoc = () => {
  const doc = document.implementation.createHTMLDocument('book');
  const text = doc.createTextNode('abcdefghijklmnopqrstuvwxyz');
  doc.body.append(text);
  return { doc, text };
};

const slice = (text: Text, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  return shown(range);
};

afterEach(() => {
  draw.mockClear();
  vi.useRealTimers();
});

describe('showPacerHighlight', () => {
  it('paints the re-anchored range and clears the previous highlight', () => {
    const { doc, text } = textDoc();
    const range = slice(text, 0, 5);
    const previous = { remove: vi.fn(), add: vi.fn() };
    const overlayer = { remove: vi.fn(), add: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [
          { doc, index: 1, overlayer: previous },
          { doc, index: 0, overlayer },
        ],
      },
      getCFI: vi.fn(() => 'epubcfi(/6/4)'),
      resolveCFI: vi.fn(() => ({ anchor: () => range })),
    } as unknown as FoliateView;

    const painted = showPacerHighlight(view, range, 0, draw);

    expect(painted).toBe(range);
    expect(previous.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(overlayer.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(overlayer.add).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY, range, draw, {
      color: 'gray',
    });
  });

  it('draws nothing when the range does not resolve', () => {
    const { doc, text } = textDoc();
    const overlayer = { remove: vi.fn(), add: vi.fn() };
    const view = {
      renderer: { getContents: () => [{ doc, index: 0, overlayer }] },
      getCFI: () => 'epubcfi(/6/4)',
      resolveCFI: () => ({ anchor: () => null }),
    } as unknown as FoliateView;

    expect(showPacerHighlight(view, slice(text, 0, 5), 0, draw)).toBeNull();
    expect(overlayer.add).not.toHaveBeenCalled();
  });

  it('clears the highlight from every live view', () => {
    const first = { remove: vi.fn() };
    const second = { remove: vi.fn() };
    const view = {
      renderer: { getContents: () => [{ overlayer: first }, { overlayer: second }] },
    } as unknown as FoliateView;

    clearPacerHighlight(view);

    expect(first.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(second.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
  });
});

describe('followPacerHighlight', () => {
  const scrollToAnchor = vi.fn();

  const viewFor = (scrolled: boolean) =>
    ({
      book: { rendition: { layout: 'reflowable' } },
      renderer: {
        scrolled,
        start: 0,
        end: 400,
        sideProp: 'height',
        scrollToAnchor,
      },
    }) as unknown as FoliateView;

  afterEach(() => {
    scrollToAnchor.mockClear();
  });

  it('leaves a word that is on the page where it is', () => {
    const { text } = textDoc();
    const visible = slice(text, 0, 10);
    const word = slice(text, 2, 5);

    expect(followPacerHighlight(viewFor(false), word, visible, layout)).toBe(false);
    expect(scrollToAnchor).not.toHaveBeenCalled();
  });

  it('turns the page when the word is past the page', () => {
    const { text } = textDoc();
    const visible = slice(text, 0, 10);
    const word = slice(text, 20, 25);

    expect(followPacerHighlight(viewFor(false), word, visible, layout)).toBe(true);
    expect(scrollToAnchor).toHaveBeenCalledWith(word);
  });

  it('turns the page when the word is before the page', () => {
    const { text } = textDoc();
    const visible = slice(text, 10, 20);
    const word = slice(text, 0, 4);

    expect(followPacerHighlight(viewFor(false), word, visible, layout)).toBe(true);
    expect(scrollToAnchor).toHaveBeenCalledWith(word);
  });

  it('holds still for text the book does not show', () => {
    const { text } = textDoc();
    const word = slice(text, 20, 25);
    word.getClientRects = () => [] as unknown as DOMRectList;

    expect(followPacerHighlight(viewFor(false), word, slice(text, 0, 10), layout)).toBe(false);
    expect(scrollToAnchor).not.toHaveBeenCalled();
  });

  it('scrolls when the word is below the scrolled view', () => {
    const { text } = textDoc();
    const word = slice(text, 0, 5);
    word.getBoundingClientRect = () => ({ x: 0, y: 480, width: 40, height: 20 }) as DOMRect;
    const view = viewFor(true);

    expect(followPacerHighlight(view, word, null, layout)).toBe(true);
    expect(scrollToAnchor).toHaveBeenCalledWith(word);
  });

  it('does not scroll a word already inside the scrolled view', () => {
    const { text } = textDoc();
    const word = slice(text, 0, 5);
    word.getBoundingClientRect = () => ({ x: 0, y: 80, width: 40, height: 20 }) as DOMRect;

    expect(followPacerHighlight(viewFor(true), word, null, layout)).toBe(false);
    expect(scrollToAnchor).not.toHaveBeenCalled();
  });

  it('keeps the word in view on a scrolled PDF page', () => {
    const { doc, text } = textDoc();
    doc.body.scrollIntoView = vi.fn();
    const view = {
      book: { rendition: { layout: 'pre-paginated' } },
      renderer: { scrolled: true },
    } as unknown as FoliateView;

    expect(followPacerHighlight(view, slice(text, 0, 5), null, layout)).toBe(true);
    expect(doc.body.scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
  });
});

describe('advancePacerSection', () => {
  it('does not move past the end of the book', async () => {
    const nextSection = vi.fn();
    const view = {
      renderer: { atEnd: true, primaryIndex: 3, nextSection },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as FoliateView;

    await expect(advancePacerSection(view)).resolves.toBe(false);
    expect(nextSection).not.toHaveBeenCalled();
  });

  it('resolves once the next section is showing', async () => {
    const bus = new EventTarget();
    const view = {
      renderer: {
        atEnd: false,
        primaryIndex: 0,
        nextSection: vi.fn(() => {
          view.renderer.primaryIndex = 1;
          bus.dispatchEvent(new CustomEvent('relocate', { detail: { section: { current: 1 } } }));
          return Promise.resolve();
        }),
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    } as unknown as FoliateView;

    await expect(advancePacerSection(view)).resolves.toBe(true);
    expect(view.renderer.nextSection).toHaveBeenCalledOnce();
  });

  it('ignores a relocate that stays on the same section', async () => {
    const bus = new EventTarget();
    const view = {
      renderer: {
        atEnd: false,
        primaryIndex: 2,
        nextSection: vi.fn(() => {
          bus.dispatchEvent(new CustomEvent('relocate', { detail: { section: { current: 2 } } }));
          view.renderer.primaryIndex = 3;
          bus.dispatchEvent(new CustomEvent('relocate', { detail: { section: { current: 3 } } }));
          return Promise.resolve();
        }),
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    } as unknown as FoliateView;

    await expect(advancePacerSection(view)).resolves.toBe(true);
  });

  // A PDF page is a section, and a two-page spread shows two of them.
  const pdfView = (primaryIndex: number, pageCount: number) => {
    const bus = new EventTarget();
    const view = {
      book: { rendition: { layout: 'pre-paginated' }, sections: Array(pageCount).fill({}) },
      renderer: {
        primaryIndex,
        goTo: vi.fn(({ index }: { index: number }) => {
          bus.dispatchEvent(
            new CustomEvent('relocate', { detail: { section: { current: index } } }),
          );
          return Promise.resolve();
        }),
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    } as unknown as FoliateView;
    return view;
  };

  it('goes to the next PDF page, the second page of a spread included', async () => {
    const view = pdfView(4, 10);

    await expect(advancePacerSection(view)).resolves.toBe(true);
    expect(view.renderer.goTo).toHaveBeenCalledWith({ index: 5 });
  });

  it('stops after the last PDF page', async () => {
    const view = pdfView(9, 10);

    await expect(advancePacerSection(view)).resolves.toBe(false);
    expect(view.renderer.goTo).not.toHaveBeenCalled();
  });

  it('gives up when the next section never loads', async () => {
    vi.useFakeTimers();
    const bus = new EventTarget();
    const view = {
      renderer: {
        atEnd: false,
        primaryIndex: 0,
        nextSection: vi.fn(() => Promise.resolve()),
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    } as unknown as FoliateView;

    const pending = advancePacerSection(view);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toBe(false);
  });
});
