/**
 * Layout of the footnote/note popup box, measured with real CSS.
 *
 * The popup must never grow its own scrollbars around content that already
 * fits (#5999), and the "Jump to Location" chrome must sit where the note's
 * last line runs out rather than over its opening words (#5998).
 *
 * `Popup` applies the requested width/height to `#popup-container` as a
 * border-box and draws a 1px border, so its content box is 2px smaller on each
 * axis. FootnotePopup used to hand the same numbers to `.footnote-content`,
 * which then overflowed by 2px in both directions. `overflow-y-auto` on the
 * container makes `overflow-x` compute to `auto` as well (a `visible` value
 * next to a non-`visible` one becomes `auto`), so the reader saw a vertical
 * *and* a horizontal scrollbar wrapped around the one the popup document
 * already has.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import '@/styles/globals.css';

const h = vi.hoisted(() => ({
  viewSettings: { vertical: false, rtl: false, scrolled: false },
  fontFamily: 'serif',
  dispatchFootnote: (() => {}) as (detail: unknown) => void,
  onLinkClick: { current: null as ((event: Event) => void) | null },
  handlers: [] as EventTarget[],
  mainView: { goTo: () => {}, renderer: new EventTarget() },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobile: false } }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.mainView,
    getViewSettings: () => h.viewSettings,
  }),
}));
vi.mock('@/store/bookDataStore', () => {
  const store = (selector?: (s: unknown) => unknown) =>
    selector ? selector({ booksData: {} }) : { getBookData: () => ({ book: {} }) };
  store.getState = () => ({ booksData: {} });
  return { useBookDataStore: store };
});
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: {} }) },
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: { getState: () => ({ isDarkMode: false }) },
  getThemeCode: () => ({}),
}));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: () => ({ getLoadedFonts: () => [], loadUsedFonts: async () => {} }),
}));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({
  useFoliateEvents: (_view: unknown, handlers?: { onLinkClick?: (event: Event) => void }) => {
    h.onLinkClick.current = handlers?.onLinkClick ?? null;
  },
}));
vi.mock('@/app/reader/utils/footnoteHeuristics', () => ({
  shouldCheckAsFootnote: () => false,
  linksToDeclaredNote: () => false,
  isLinkTargetVisible: () => true,
}));
vi.mock('@/app/reader/utils/transientHighlight', () => ({ showTransientHighlight: () => {} }));
vi.mock('@/app/reader/utils/annotatorUtil', () => ({ drawAnnotationOverlay: () => {} }));
vi.mock('@/utils/style', () => ({
  applyLinkHitArea: () => {},
  keepTextAlignment: () => {},
  getBaseFontFamily: () => h.fontFamily,
  getBaseFontSize: () => 16,
  getStyles: () => '',
  getTextStrokeWidth: () => '0em',
  getFootnoteStyles: () => '',
  getThemeCode: () => ({ bg: '#fff', fg: '#000' }),
}));
vi.mock('@/styles/fonts', () => ({
  mountAdditionalFonts: () => {},
  mountCustomFont: () => {},
}));
vi.mock('foliate-js/footnotes.js', () => {
  class FootnoteHandler extends EventTarget {
    constructor() {
      super();
      h.handlers.push(this);
    }
    handle() {
      return Promise.resolve();
    }
  }
  return { FootnoteHandler };
});
// Layout only: the X-Ray's names (#8227) bring in stores this event mock can't serve.
vi.mock('@/app/reader/hooks/useXRayNames', () => ({ useXRayNames: () => {} }));

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    on: (name: string, cb: (e: CustomEvent) => void) => {
      if (name === 'footnote-popup') h.dispatchFootnote = (detail) => cb({ detail } as CustomEvent);
    },
    off: () => {},
    onSync: () => {},
    offSync: () => {},
    dispatch: () => {},
  },
}));

import FootnotePopup from '@/app/reader/components/FootnotePopup';
import { BookDoc } from '@/libs/document';

const popupContainer = () => document.querySelector<HTMLElement>('#popup-container')!;

let cell: HTMLElement;
let anchor: HTMLElement;

/**
 * Drive a link click in the book through to a rendered, document-backed popup.
 * With `noteWritingMode`, the note gets a document of its own in that mode.
 */
const openLinkedFootnote = (noteWritingMode?: string) => {
  const href = 'text/part0012.xhtml#appendix-c';
  const view = document.createElement('div');
  const note = noteWritingMode ? document.createElement('iframe') : null;
  if (note) view.appendChild(note);
  Object.defineProperty(view, 'renderer', {
    value: {
      viewSize: 220,
      setAttribute: () => {},
      // The popup has attached the view before styling its document.
      setStyles: () => {
        if (note) note.contentDocument!.body.style.writingMode = noteWritingMode!;
      },
      getContents: () => (note ? [{ doc: note.contentDocument!, index: 3 }] : []),
    },
  });
  act(() => {
    h.onLinkClick.current?.(
      new CustomEvent('link', { detail: { a: anchor, href }, cancelable: true }),
    );
  });
  const handler = h.handlers.at(-1)!;
  act(() => {
    handler.dispatchEvent(new CustomEvent('before-render', { detail: { view } }));
    handler.dispatchEvent(
      new CustomEvent('render', { detail: { view, href, index: 3, extract: null } }),
    );
    view.dispatchEvent(new CustomEvent('relocate', { detail: {} }));
  });
  return view;
};

beforeEach(() => {
  h.viewSettings = { vertical: false, rtl: false, scrolled: false };
  h.fontFamily = 'serif';
  h.handlers.length = 0;
  h.onLinkClick.current = null;
  h.mainView = { goTo: () => {}, renderer: new EventTarget() };
  // The book cell fills the test frame, with the note reference near its
  // top-left corner so a popup has room to open on either axis.
  cell = document.createElement('div');
  cell.id = 'gridcell-book-1';
  cell.style.cssText = 'position:fixed;inset:0;';
  anchor = document.createElement('a');
  anchor.textContent = 'nota 3';
  anchor.style.cssText = 'position:absolute;left:40px;top:120px;';
  cell.appendChild(anchor);
  document.body.appendChild(cell);
});

afterEach(() => {
  cell.remove();
  cleanup();
});

describe('footnote popup box (#5999)', () => {
  test('refits an open footnote when the Notebook takes space from the book cell', async () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />, { container: cell });
    cell.appendChild(anchor);
    openLinkedFootnote();
    const popup = popupContainer();
    const triangle = () => cell.querySelector('.popup-triangle-inner');
    const originalWidth = popup.getBoundingClientRect().width;
    expect(originalWidth).toBeGreaterThan(260);
    expect(triangle()).not.toBeNull();

    cell.style.width = '260px';
    await waitFor(() => {
      const popupRect = popup.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      expect(popupRect.left).toBeGreaterThanOrEqual(cellRect.left);
      expect(popupRect.right).toBeLessThanOrEqual(cellRect.right);
    });
    expect(popup.getAttribute('aria-hidden')).toBe('false');
    // The page reflowed at the new width: the noteref is no longer where the
    // arrow was measured.
    expect(triangle()).toBeNull();

    cell.style.width = '';
    await waitFor(() => expect(popup.getBoundingClientRect().width).toBe(originalWidth));
    expect(triangle()).not.toBeNull();
  });

  test('leaves the footnote in place when only the cell gets shorter (#6390)', async () => {
    // The soft keyboard shortens the cell while a note is typed under the popup.
    cell.style.height = '760px';
    anchor.style.top = '610px';
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />, { container: cell });
    cell.appendChild(anchor);
    openLinkedFootnote();
    const popup = popupContainer();
    // Two frames run the resize observers; act flushes the renders they queue.
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
    await settle();
    const before = popup.getBoundingClientRect().toJSON();

    cell.style.height = '400px';
    await settle();

    expect(popup.getBoundingClientRect().toJSON()).toEqual(before);
    expect(cell.querySelector('.popup-triangle-inner')?.getAttribute('data-direction')).toBe('up');
  });

  test('closes the footnote when a panel beside the cell takes the book elsewhere', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />, { container: cell });
    cell.appendChild(anchor);
    openLinkedFootnote();
    const popup = popupContainer();
    const relocate = (reason: string) =>
      act(() => {
        h.mainView.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason } }));
      });

    // A pinned panel reflows the page around the noteref.
    relocate('anchor');
    expect(popup.getAttribute('aria-hidden')).toBe('false');

    // A TOC entry, a booknote or a search result jumps the book.
    relocate('navigation');
    expect(popup.getAttribute('aria-hidden')).toBe('true');
  });

  test('lets a reader use the pinned Notebook without dismissing the footnote', () => {
    cell.style.position = 'absolute';
    cell.style.width = '260px';
    const notebookButton = document.createElement('button');
    notebookButton.textContent = 'Unpin Notebook';
    notebookButton.style.cssText = 'position:fixed;top:20px;left:270px;z-index:20;';
    const onUnpin = vi.fn();
    notebookButton.addEventListener('click', onUnpin);
    document.body.appendChild(notebookButton);
    try {
      render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />, { container: cell });
      cell.appendChild(anchor);
      openLinkedFootnote();
      const popup = popupContainer();

      act(() => (document.elementFromPoint(280, 30) as HTMLElement | null)?.click());
      expect(onUnpin).toHaveBeenCalledOnce();
      expect(popup.getAttribute('aria-hidden')).toBe('false');

      // The page, below the popup.
      const below = popup.getBoundingClientRect().bottom + 20;
      expect(below).toBeLessThan(cell.getBoundingClientRect().bottom);
      act(() => (document.elementFromPoint(20, below) as HTMLElement | null)?.click());
      expect(popup.getAttribute('aria-hidden')).toBe('true');
    } finally {
      notebookButton.remove();
    }
  });

  test('a short note leaves the popup with no scrollbars of its own', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    act(() => {
      h.dispatchFootnote({
        bookKey: 'book-1',
        element: anchor,
        footnote: 'nota 3 - Orme di Dante in Italia, tradotto da Egidio Gorra.',
      });
    });

    const popup = popupContainer();
    expect(popup.getAttribute('aria-hidden')).toBe('false');
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
    expect(popup.scrollHeight).toBeLessThanOrEqual(popup.clientHeight);
  });

  test('a vertical-layout note leaves the popup with no scrollbars of its own', () => {
    h.viewSettings = { vertical: true, rtl: false, scrolled: false };
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    act(() => {
      h.dispatchFootnote({
        bookKey: 'book-1',
        element: anchor,
        footnote: 'nota 3 - Orme di Dante in Italia, tradotto da Egidio Gorra.',
      });
    });

    const popup = popupContainer();
    expect(popup.getAttribute('aria-hidden')).toBe('false');
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
    expect(popup.scrollHeight).toBeLessThanOrEqual(popup.clientHeight);
  });

  // A data-attribute note renders in the host document, where the reader font
  // only starts loading once the note lays out. Measured in the fallback face,
  // the popup kept the height of lines the loaded font no longer needs (#3602).
  test('refits a note in the reader font once it has loaded', async () => {
    const fontFace = document.createElement('style');
    fontFace.textContent = `@font-face {
      font-family: FootnoteReaderFont;
      src: url(/fonts/InterVariable.woff2) format('woff2');
    }`;
    document.head.appendChild(fontFace);
    // Monospace is far wider than Inter, so the two wrap to different heights.
    h.fontFamily = 'FootnoteReaderFont, monospace';
    try {
      render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
      act(() => {
        h.dispatchFootnote({
          bookKey: 'book-1',
          element: anchor,
          footnote: 'Questa nota usa il carattere del lettore, non quello della app. '.repeat(4),
        });
      });

      const popup = popupContainer();
      expect(popup.getAttribute('aria-hidden')).toBe('false');
      const note = popup.querySelector('p')!;
      expect(getComputedStyle(note).fontFamily).toBe('FootnoteReaderFont, monospace');
      await waitFor(() => expect(document.fonts.check('16px FootnoteReaderFont')).toBe(true));
      await waitFor(() =>
        expect(Math.abs(popup.clientHeight - note.getBoundingClientRect().height)).toBeLessThan(1),
      );
    } finally {
      fontFace.remove();
    }
  });

  // Sizing the popup box to the measured content size left the document itself
  // 2px short of what it asked for, so the scrollbar simply moved one level in:
  // foliate's own scroll container grew one. The box has to be the measurement
  // plus the border it is drawn with.
  test('gives the popup document the full size it measured', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    openLinkedFootnote(); // the stub renderer reports a viewSize of 220

    const content = document.querySelector<HTMLElement>('.footnote-content')!;
    expect(content.clientHeight).toBe(220);
  });

  // The popup's paginator lays a note out by its own document. Sized by the
  // book's setting instead, a vertical note's viewSize went into the height,
  // the narrower box reflowed it, and the popup flipped size every frame
  // (#7586).
  test('measures a vertical note along its own axis when the book reads horizontally', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    openLinkedFootnote('vertical-rl');

    const content = document.querySelector<HTMLElement>('.footnote-content')!;
    expect(content.clientWidth).toBe(220);
    expect(getComputedStyle(content).overflowY).toBe('hidden');
    // The cross axis is a vertical box's too, not the 88px line the book's
    // horizontal seed gave it.
    expect(content.clientHeight).toBeGreaterThan(content.clientWidth);
  });

  // At most one scrollbar, ever: a note too long for the box scrolls along its
  // block axis, and the other axis stays clipped rather than being promoted
  // from `visible` to `auto` behind the block-axis scroll.
  test('a note too long for the box scrolls on one axis only', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    act(() => {
      h.dispatchFootnote({
        bookKey: 'book-1',
        element: anchor,
        footnote: 'Questa nota e volutamente lunga. '.repeat(120),
      });
    });

    const popup = popupContainer();
    expect(popup.getAttribute('aria-hidden')).toBe('false');
    const content = popup.querySelector<HTMLElement>('.footnote-content')!;
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    expect(content.scrollWidth).toBeLessThanOrEqual(content.clientWidth);
    expect(getComputedStyle(content).overflowX).toBe('hidden');
    expect(popup.scrollHeight).toBeLessThanOrEqual(popup.clientHeight);
  });
});

// Anchored at the top of the box, the button sat squarely on the note's first
// line. The last line is where a paragraph runs ragged, so the bottom corner
// on the side the text ends on is the one that hides the least (#5998).
describe('jump-to-location button placement (#5998)', () => {
  const jumpButton = () => document.querySelector<HTMLElement>('[aria-label="Jump to Location"]')!;

  const cornerOfPopup = (control = jumpButton()) => {
    const popup = popupContainer().getBoundingClientRect();
    const button = control.getBoundingClientRect();
    const center = { x: (button.left + button.right) / 2, y: (button.top + button.bottom) / 2 };
    return {
      vertical: center.y > (popup.top + popup.bottom) / 2 ? 'bottom' : 'top',
      horizontal: center.x > (popup.left + popup.right) / 2 ? 'right' : 'left',
    };
  };

  test('sits in the bottom-right corner for a left-to-right book', () => {
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    openLinkedFootnote();

    expect(cornerOfPopup()).toEqual({ vertical: 'bottom', horizontal: 'right' });
  });

  test('mirrors Back in an RTL interface while an LTR book keeps its jump corner', () => {
    render(
      <div lang='ar' dir='rtl'>
        <FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />
      </div>,
    );
    const view = openLinkedFootnote();
    act(() => {
      view.dispatchEvent(new CustomEvent('link', { detail: { a: anchor, href: '#second-note' } }));
    });

    const back = popupContainer().querySelector<HTMLButtonElement>('[aria-label="Back"]')!;
    expect(cornerOfPopup(back)).toEqual({ vertical: 'top', horizontal: 'right' });
    expect(getComputedStyle(back.querySelector('svg')!).scale).toBe('-1 1');
    expect(cornerOfPopup()).toEqual({ vertical: 'bottom', horizontal: 'right' });
  });

  test('sits in the bottom-left corner for a right-to-left book', () => {
    h.viewSettings = { vertical: false, rtl: true, scrolled: false };
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    openLinkedFootnote();

    expect(cornerOfPopup()).toEqual({ vertical: 'bottom', horizontal: 'left' });
  });

  test('sits in the bottom-left corner for a vertical-layout book', () => {
    h.viewSettings = { vertical: true, rtl: false, scrolled: false };
    render(<FootnotePopup bookKey='book-1' bookDoc={{} as BookDoc} />);
    openLinkedFootnote();

    expect(cornerOfPopup()).toEqual({ vertical: 'bottom', horizontal: 'left' });
  });
});
