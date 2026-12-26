// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import RSVPControl from '@/app/reader/components/rsvp/RSVPControl';
import { eventDispatcher } from '@/utils/event';

type Props = Record<string, unknown> & {
  onClose?: () => void;
  onTogglePlay?: () => void;
  onShowInPage?: () => void;
  onShowOverlay?: () => void;
  onRequestNextPage: () => Promise<void>;
};

const h = vi.hoisted(() => ({
  overlay: null as Props | null,
  inPage: null as Props | null,
  format: 'EPUB',
  isFixedLayout: false,
  sectionCount: 10,
  // The text layer of each PDF page; past the end, every page has some.
  pageText: [] as string[],
  primaryIndex: 0,
  atEnd: false,
  pause: vi.fn(),
  goTo: vi.fn(),
  togglePlayPause: vi.fn(),
  stop: vi.fn(),
  startFromCurrentPosition: vi.fn(),
  startFromSelection: vi.fn(),
  start: vi.fn(),
  viewGoTo: vi.fn(),
  choice: {} as Record<string, unknown>,
  dialog: null as { onSelect: (option: string) => void } | null,
  contents: [] as { index: number; doc: Document }[],
  sectionFractions: [] as number[],
  state: { active: false, playing: false, words: [] as unknown[], currentIndex: 0 },
  emit: (_type: string) => {},
  fire: (_type: string, _detail: unknown) => {},
}));

vi.mock('@/app/reader/components/rsvp/RSVPOverlay', () => ({
  default: (props: Props) => {
    h.overlay = props;
    return null;
  },
}));
vi.mock('@/app/reader/components/rsvp/RSVPInPage', () => ({
  default: (props: Props) => {
    h.inPage = props;
    return null;
  },
}));
vi.mock('@/app/reader/components/rsvp/RSVPStartDialog', () => ({
  default: (props: { onSelect: (option: string) => void }) => {
    h.dialog = props;
    return null;
  },
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ themeCode: { primary: '#000' } }),
}));

const view = {
  book: {
    get sections() {
      return Array.from({ length: h.sectionCount }, (_, i) => ({
        createDocument: async () => {
          const doc = document.implementation.createHTMLDocument();
          doc.body.innerHTML = `<div class="textLayer">${h.pageText[i] ?? 'Text'}</div>`;
          return doc;
        },
      }));
    },
  },
  renderer: {
    get primaryIndex() {
      return h.primaryIndex;
    },
    get atEnd() {
      return h.atEnd;
    },
    goTo: h.goTo,
    getContents: () => h.contents,
  },
  goTo: h.viewGoTo,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  getCFI: vi.fn((): string | null => null),
  getSectionFractions: () => h.sectionFractions,
  addAnnotation: vi.fn(),
  resolveCFI: vi.fn(),
};

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => view,
    getProgress: () => ({ location: 'epubcfi(/6/8!/4/1:0)', sectionHref: 'p.xhtml' }),
    getViewSettings: () => null,
    getViewState: () => null,
  };
  return {
    useReaderStore: <R,>(selector?: (s: typeof state) => R) => (selector ? selector(state) : state),
  };
});
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getBookData: () => ({
      book: { format: h.format },
      bookDoc: { toc: [] },
      isFixedLayout: h.isFixedLayout,
    }),
    getConfig: () => null,
    setConfig: vi.fn(),
    saveConfig: vi.fn(),
  };
  return {
    useBookDataStore: <R,>(selector?: (s: typeof state) => R) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/services/rsvp', () => ({
  // eslint-disable-next-line prefer-arrow-callback
  RSVPController: vi.fn(function RSVPControllerMock() {
    const listeners = new Map<string, EventListener[]>();
    h.fire = (type, detail) =>
      (listeners.get(type) ?? []).forEach((l) => l(new CustomEvent(type, { detail })));
    h.emit = (type) => h.fire(type, h.state);
    return {
      seedPosition: vi.fn(),
      setPrimaryLanguage: vi.fn(),
      setCurrentCfi: vi.fn(),
      requestStart: vi.fn(() => h.fire('rsvp-start-choice', h.choice)),
      startFromCurrentPosition: h.startFromCurrentPosition,
      startFromSelection: h.startFromSelection,
      start: h.start,
      togglePlayPause: h.togglePlayPause,
      stop: h.stop,
      pause: h.pause,
      setExternallyDriven: vi.fn(),
      stopEstimator: vi.fn(),
      getStoredPosition: vi.fn(() => null),
      get currentState() {
        return h.state;
      },
      get currentChunkIndices() {
        return [h.state.currentIndex];
      },
      addEventListener: vi.fn((type: string, l: EventListener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), l]);
      }),
      removeEventListener: vi.fn((type: string, l: EventListener) => {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((x) => x !== l),
        );
      }),
    };
  }),
  buildRsvpExitConfigUpdate: vi.fn(() => ({})),
}));

const start = async () => {
  render(<RSVPControl bookKey='book-1' gridInsets={{ top: 0, bottom: 0, left: 0, right: 0 }} />);
  await act(async () => {
    await eventDispatcher.dispatch('rsvp-start', { bookKey: 'book-1' });
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.overlay = null;
  h.inPage = null;
  h.format = 'EPUB';
  h.isFixedLayout = false;
  h.sectionCount = 10;
  h.pageText = [];
  h.primaryIndex = 0;
  h.atEnd = false;
  h.contents = [];
  h.sectionFractions = [];
  h.state = { active: false, playing: false, words: [], currentIndex: 0 };
  h.choice = { hasSavedPosition: false, hasSelection: false };
  h.dialog = null;
  h.startFromSelection.mockReset();
});

const restart = async () => {
  act(() => h.inPage!.onClose!());
  await act(async () => {
    await eventDispatcher.dispatch('rsvp-start', { bookKey: 'book-1' });
  });
};

afterEach(() => {
  cleanup();
});

describe('RSVPControl in the page (#8182)', () => {
  test('opens the full-screen overlay by default', async () => {
    await start();
    expect(h.overlay).not.toBeNull();
    expect(h.inPage).toBeNull();
  });

  test('the In-Page toggle moves the session into the page, and is remembered', async () => {
    await start();
    expect(h.overlay!.onShowInPage).toBeTypeOf('function');
    act(() => h.overlay!.onShowInPage!());
    expect(h.inPage).not.toBeNull();
    expect(localStorage.getItem('readest_rsvp_in_page')).toBe('1');

    cleanup();
    h.overlay = null;
    h.inPage = null;
    await start();
    expect(h.inPage).not.toBeNull();
    expect(h.overlay).toBeNull();

    act(() => h.inPage!.onShowOverlay!());
    expect(h.overlay).not.toBeNull();
    expect(localStorage.getItem('readest_rsvp_in_page')).toBe('0');
  });

  test('a text PDF opens the full-screen view, and can read in the page', async () => {
    h.format = 'PDF';
    h.isFixedLayout = true;
    // A cover without text, then text on page 2.
    h.pageText = ['', 'Abstract'];
    const toast = vi.fn();
    eventDispatcher.on('toast', toast);
    await start();
    eventDispatcher.off('toast', toast);

    expect(toast).not.toHaveBeenCalled();
    expect(h.overlay).not.toBeNull();
    act(() => h.overlay!.onShowInPage!());
    expect(h.inPage!.onShowOverlay).toBeTypeOf('function');
  });

  test.each([
    ['a plain line', 'It ended. The river ran fast. Then'],
    [
      'a PDF line with a wrapper per word',
      ['It ', 'ended. ', 'The ', 'river ', 'ran ', 'fast. ', 'Then']
        .map((word) => `<foliate-word cfi-skip>${word}</foliate-word>`)
        .join(''),
    ],
  ])('leaving underlines the sentence of the last word in %s', async (_name, line) => {
    const page = document.body.appendChild(document.createElement('div'));
    page.innerHTML = `<span>${line}</span>`;
    h.contents = [{ index: 3, doc: document }];
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode() as Text;
    while (!text.data.includes('river')) text = walker.nextNode() as Text;
    const range = document.createRange();
    range.setStart(text, text.data.indexOf('river'));
    range.setEnd(text, text.data.indexOf('river') + 'river'.length);
    view.getCFI.mockReturnValueOnce('epubcfi(/6/8!/4/2)');
    h.stop.mockImplementationOnce(() =>
      h.fire('rsvp-stop', { cfi: 'epubcfi(/6/8!/4/2)', docIndex: 3, text: 'river', range }),
    );

    await start();
    act(() => h.overlay!.onClose!());
    page.remove();
    expect(view.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'The river ran fast.' }),
    );
  });

  test('a PDF without text says so instead of starting', async () => {
    h.format = 'PDF';
    h.isFixedLayout = true;
    h.pageText = Array(10).fill(' ');
    const toast = vi.fn();
    eventDispatcher.on('toast', toast);
    await start();
    eventDispatcher.off('toast', toast);

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({ message: 'This PDF has no text to read' }),
      }),
    );
    expect(h.overlay).toBeNull();
    expect(h.inPage).toBeNull();
  });

  test('reads the second page of the last PDF spread, then stops', async () => {
    localStorage.setItem('readest_rsvp_in_page', '1');
    h.format = 'PDF';
    h.isFixedLayout = true;
    h.primaryIndex = 8;
    // On the last spread the renderer is already at its end.
    h.atEnd = true;
    await start();
    expect(h.inPage).not.toBeNull();

    await act(async () => {
      await h.inPage!.onRequestNextPage();
    });
    expect(h.goTo).toHaveBeenCalledWith({ index: 9 });
    expect(h.pause).not.toHaveBeenCalled();

    cleanup();
    h.primaryIndex = 9;
    h.goTo.mockClear();
    await start();
    await act(async () => {
      await h.inPage!.onRequestNextPage();
    });
    expect(h.goTo).not.toHaveBeenCalled();
    expect(h.pause).toHaveBeenCalledTimes(1);
  });

  test('reads on from an earlier PDF page after a restart there', async () => {
    localStorage.setItem('readest_rsvp_in_page', '1');
    h.format = 'PDF';
    h.isFixedLayout = true;
    h.primaryIndex = 9;
    await start();

    h.primaryIndex = 3;
    await restart();
    await act(async () => {
      await h.inPage!.onRequestNextPage();
    });
    expect(h.pause).not.toHaveBeenCalled();
    expect(h.goTo).toHaveBeenCalledWith({ index: 4 });
  });

  test('resumes on its word, or where the reader went while it was paused', async () => {
    localStorage.setItem('readest_rsvp_in_page', '1');
    await start();
    h.startFromCurrentPosition.mockClear();
    const doc = document.implementation.createHTMLDocument();
    const range = doc.createRange();
    range.selectNodeContents(doc.body.appendChild(doc.createTextNode('One')));
    h.state.words = [{ text: 'One', docIndex: 2, range }];
    h.contents = [{ index: 2, doc }];

    act(() => h.inPage!.onTogglePlay!());
    expect(h.togglePlayPause).toHaveBeenCalledTimes(1);
    expect(h.startFromCurrentPosition).not.toHaveBeenCalled();

    // The reader went to section 5: the word's document is gone.
    h.primaryIndex = 5;
    h.contents = [{ index: 5, doc: document.implementation.createHTMLDocument() }];
    act(() => h.inPage!.onTogglePlay!());
    expect(h.togglePlayPause).toHaveBeenCalledTimes(1);
    expect(h.startFromCurrentPosition).toHaveBeenCalledTimes(1);

    await act(async () => {
      await h.inPage!.onRequestNextPage();
    });
    expect(h.goTo).toHaveBeenCalledWith({ index: 6 });
  });
});

describe('RSVPControl and reading statistics (#8337)', () => {
  test('reports where in the book each word shown is, then that RSVP closed', async () => {
    // Section 2 spans 20%-50% of the book.
    h.sectionFractions = [0, 0.1, 0.2, 0.5, 1];
    const words = ['Down', 'the', 'Rabbit', 'Hole'].map((text) => ({ text, docIndex: 2 }));
    h.state = { active: true, playing: true, words, currentIndex: 0 };
    const reports: unknown[] = [];
    const onReport = (event: CustomEvent) => {
      reports.push(event.detail);
    };
    eventDispatcher.on('rsvp-position', onReport);
    await start();
    h.state = { ...h.state, currentIndex: 2 };
    act(() => h.emit('rsvp-state-change'));
    act(() => h.overlay!.onClose!());
    eventDispatcher.off('rsvp-position', onReport);

    expect(reports).toEqual([
      { bookKey: 'book-1', fraction: 0.2, word: '2:0', text: 'Down' },
      { bookKey: 'book-1', fraction: expect.closeTo(0.35), word: '2:2', text: 'Rabbit' },
      { bookKey: 'book-1' },
    ]);
  });
});

describe('RSVPControl start from a selection (#9196)', () => {
  const chooseSelection = async () => {
    h.choice = { hasSavedPosition: false, hasSelection: true, selectionText: 'cat' };
    h.choice['selectionRange'] = document.createRange();
    await start();
    await act(async () => h.dialog!.onSelect('selection'));
  };

  test('shows Speed Reading for a selection in this chapter, even if its start is deferred', async () => {
    // start() retries while a remounting section has no body, so it isn't active yet.
    await chooseSelection();
    expect(h.startFromSelection).toHaveBeenCalledWith(h.choice['selectionRange']);
    expect(h.overlay).not.toBeNull();
  });

  test('goes to the chapter of a selection elsewhere before showing Speed Reading', async () => {
    h.startFromSelection.mockImplementation(() =>
      h.fire('rsvp-navigate-to-resume', { cfi: 'epubcfi(/6/10!/4/2,/1:16,/1:19)' }),
    );
    await chooseSelection();
    expect(h.viewGoTo).toHaveBeenCalledWith('epubcfi(/6/10!/4/2,/1:16,/1:19)');
    expect(h.overlay).toBeNull();

    await act(async () => new Promise((r) => setTimeout(r, 600)));
    expect(h.start).toHaveBeenCalled();
    expect(h.overlay).not.toBeNull();
  });
});
