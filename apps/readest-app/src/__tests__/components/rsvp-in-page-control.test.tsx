// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import RSVPControl from '@/app/reader/components/rsvp/RSVPControl';
import { eventDispatcher } from '@/utils/event';

type Props = Record<string, unknown> & {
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
  primaryIndex: 0,
  atEnd: false,
  pause: vi.fn(),
  goTo: vi.fn(),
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
      return Array(h.sectionCount).fill({});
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
    getContents: () => [],
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  getCFI: vi.fn(() => null),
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
    return {
      seedPosition: vi.fn(),
      setCurrentCfi: vi.fn(),
      requestStart: vi.fn(() => {
        const event = new CustomEvent('rsvp-start-choice', {
          detail: { hasSavedPosition: false, hasSelection: false },
        });
        (listeners.get('rsvp-start-choice') ?? []).forEach((l) => l(event));
      }),
      startFromCurrentPosition: vi.fn(),
      stop: vi.fn(),
      pause: h.pause,
      setExternallyDriven: vi.fn(),
      stopEstimator: vi.fn(),
      getStoredPosition: vi.fn(() => null),
      currentState: { active: false, playing: false },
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
  h.primaryIndex = 0;
  h.atEnd = false;
});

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

  test('a PDF reads in the page, with no overlay to switch to', async () => {
    h.format = 'PDF';
    h.isFixedLayout = true;
    const toast = vi.fn();
    eventDispatcher.on('toast', toast);
    await start();
    eventDispatcher.off('toast', toast);

    expect(toast).not.toHaveBeenCalled();
    expect(h.inPage).not.toBeNull();
    expect(h.inPage!.onShowOverlay).toBeUndefined();
    expect(h.overlay).toBeNull();
  });

  test('reads the second page of the last PDF spread, then stops', async () => {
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
});
