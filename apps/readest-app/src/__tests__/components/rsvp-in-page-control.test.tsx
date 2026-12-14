// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import RSVPControl from '@/app/reader/components/rsvp/RSVPControl';
import * as settingsHelper from '@/helpers/settings';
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
  startFromCurrentPosition: vi.fn(),
  contents: [] as { index: number; doc: Document }[],
  sectionFractions: [] as number[],
  viewSettings: null as {
    ttsHideTextAhead?: boolean;
    defaultFont?: string;
    defaultCJKFont?: string;
  } | null,
  state: { active: false, playing: false, words: [] as unknown[], currentIndex: 0 },
  emit: (_type: string) => {},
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
vi.mock('@/app/reader/components/rsvp/RSVPStartDialog', () => ({ default: () => null }));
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
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  getCFI: vi.fn(() => null),
  getSectionFractions: () => h.sectionFractions,
  addAnnotation: vi.fn(),
  resolveCFI: vi.fn(),
};

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => view,
    getProgress: () => ({ location: 'epubcfi(/6/8!/4/1:0)', sectionHref: 'p.xhtml' }),
    get viewStates() {
      return h.viewSettings ? { 'book-1': { viewSettings: h.viewSettings } } : {};
    },
    getViewSettings: () => h.viewSettings,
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
    h.emit = (type) =>
      (listeners.get(type) ?? []).forEach((l) => l(new CustomEvent(type, { detail: h.state })));
    return {
      seedPosition: vi.fn(),
      setPrimaryLanguage: vi.fn(),
      setCurrentCfi: vi.fn(),
      requestStart: vi.fn(() => {
        const event = new CustomEvent('rsvp-start-choice', {
          detail: { hasSavedPosition: false, hasSelection: false },
        });
        (listeners.get('rsvp-start-choice') ?? []).forEach((l) => l(event));
      }),
      startFromCurrentPosition: h.startFromCurrentPosition,
      togglePlayPause: h.togglePlayPause,
      stop: vi.fn(),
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

describe('RSVPControl hideTextAhead (#8715)', () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem('readest_rsvp_in_page');
    h.viewSettings = null;
    vi.restoreAllMocks();
  });

  test('forwards hideTextAhead from viewSettings and persists toggle via saveViewSettings', async () => {
    const saveSpy = vi.spyOn(settingsHelper, 'saveViewSettings').mockResolvedValue(undefined);
    h.viewSettings = {
      ttsHideTextAhead: true,
      defaultFont: 'serif',
      defaultCJKFont: 'sans-serif',
    };
    h.state = { active: true, playing: false, words: [], currentIndex: 0 };
    await start();

    expect(h.overlay?.['hideTextAhead']).toBe(true);
    act(() => {
      (h.overlay as { onToggleHideTextAhead?: () => void }).onToggleHideTextAhead?.();
    });
    expect(saveSpy).toHaveBeenCalledWith({}, 'book-1', 'ttsHideTextAhead', false, false, false);

    saveSpy.mockClear();
    cleanup();
    localStorage.setItem('readest_rsvp_in_page', '1');
    await start();
    expect(h.inPage?.['hideTextAhead']).toBe(true);
    act(() => {
      (h.inPage as { onToggleHideTextAhead?: () => void }).onToggleHideTextAhead?.();
    });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledWith({}, 'book-1', 'ttsHideTextAhead', false, false, false);

    saveSpy.mockClear();
    cleanup();
    h.viewSettings = {
      ttsHideTextAhead: false,
      defaultFont: 'serif',
      defaultCJKFont: 'sans-serif',
    };
    await start();
    act(() => {
      (h.inPage as { onToggleHideTextAhead?: () => void }).onToggleHideTextAhead?.();
    });
    expect(saveSpy).toHaveBeenCalledWith({}, 'book-1', 'ttsHideTextAhead', true, false, false);
  });
});
