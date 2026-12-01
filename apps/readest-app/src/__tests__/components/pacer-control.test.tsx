import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PacerControl from '@/app/reader/components/pacer/PacerControl';
import { eventDispatcher } from '@/utils/event';

type Handle = {
  state: { playing: boolean; wpm: number; chunkSize: number };
  start: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  setWpm: ReturnType<typeof vi.fn>;
  backSentence: ReturnType<typeof vi.fn>;
  dispatchEvent: (event: Event) => boolean;
};

const h = vi.hoisted(() => ({
  instances: [] as Handle[],
  wordRange: null as Range | null,
  overlayer: { add: vi.fn(), remove: vi.fn() },
  scrollToAnchor: vi.fn(),
  nextSection: vi.fn(),
  atEnd: false,
  primaryIndex: 0,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasSafeAreaInset: false } }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: { getBookData: () => unknown }) => unknown) =>
    select({ getBookData: () => ({ book: { primaryLanguage: 'en' } }) }),
}));
vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: { highlight: () => ({}) },
}));
vi.mock('@/services/pacer/PacerController', () => {
  class PacerController extends EventTarget {
    state = { playing: false, wpm: 250, chunkSize: 1 };
    start = vi.fn(() => {
      this.state = { ...this.state, playing: true };
      this.dispatchEvent(new CustomEvent('pacer-state-change', { detail: { ...this.state } }));
      if (h.wordRange) {
        this.dispatchEvent(
          new CustomEvent('pacer-word', {
            detail: { range: h.wordRange, docIndex: 0, index: 0, wpm: this.state.wpm },
          }),
        );
      }
    });
    pause = vi.fn(() => {
      this.state = { ...this.state, playing: false };
      this.dispatchEvent(new CustomEvent('pacer-state-change', { detail: { ...this.state } }));
    });
    resume = vi.fn(() => {
      this.state = { ...this.state, playing: true };
      this.dispatchEvent(new CustomEvent('pacer-state-change', { detail: { ...this.state } }));
    });
    stop = vi.fn(() => {
      this.dispatchEvent(new Event('pacer-stop'));
    });
    setWpm = vi.fn((wpm: number) => {
      this.state = { ...this.state, wpm };
      this.dispatchEvent(new CustomEvent('pacer-state-change', { detail: { ...this.state } }));
    });
    backSentence = vi.fn();
    constructor() {
      super();
      h.instances.push(this as unknown as Handle);
    }
  }
  return { PacerController };
});

const bus = new EventTarget();
const view = {
  language: { canonical: 'en' },
  book: { rendition: { layout: 'reflowable' } },
  lastLocation: null as { range?: Range } | null,
  getCFI: () => 'epubcfi(/6/4)',
  resolveCFI: () => ({ anchor: () => h.wordRange }),
  addEventListener: bus.addEventListener.bind(bus),
  removeEventListener: bus.removeEventListener.bind(bus),
  renderer: {
    get scrolled() {
      return false;
    },
    get atEnd() {
      return h.atEnd;
    },
    get primaryIndex() {
      return h.primaryIndex;
    },
    set primaryIndex(value: number) {
      h.primaryIndex = value;
    },
    start: 0,
    end: 400,
    sideProp: 'height' as const,
    getContents: () => [{ doc: document, index: 0, overlayer: h.overlayer }],
    scrollToAnchor: h.scrollToAnchor,
    nextSection: () => h.nextSection(),
  },
};

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      hoveredBookKey: '',
      getView: () => view,
      getProgress: () => ({ location: 'epubcfi(/6/4)', range: h.wordRange }),
      getViewSettings: () => ({
        showHeader: false,
        showFooter: false,
        marginTopPx: 0,
        marginBottomPx: 0,
        scrollingOverlap: 0,
      }),
      getViewState: () => ({ autoScrollEnabled: false }),
    }),
}));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

beforeEach(() => {
  h.instances.length = 0;
  h.overlayer.add.mockClear();
  h.overlayer.remove.mockClear();
  h.scrollToAnchor.mockClear();
  h.nextSection.mockReset();
  h.atEnd = false;
  h.primaryIndex = 0;
  const doc = document.implementation.createHTMLDocument('book');
  const text = doc.createTextNode('abcdefghijklmnopqrstuvwxyz');
  doc.body.append(text);
  const range = document.createRange();
  // Past the visible page (the progress range is the first ten letters).
  range.setStart(text, 20);
  range.setEnd(text, 25);
  range.getClientRects = () =>
    [{ width: 8, height: 12, x: 4, y: 4 } as DOMRect] as unknown as DOMRectList;
  h.wordRange = range;
  view.lastLocation = {
    range: (() => {
      const visible = document.createRange();
      visible.setStart(text, 0);
      visible.setEnd(text, 10);
      return visible;
    })(),
  };
});

afterEach(() => {
  cleanup();
});

const start = async () => {
  render(<PacerControl bookKey='book-1' gridInsets={insets} />);
  await act(async () => {
    await eventDispatcher.dispatch('pacer-start', { bookKey: 'book-1' });
  });
};

describe('PacerControl', () => {
  it('highlights the current word and turns the page when it is off screen', async () => {
    await start();

    expect(h.instances[0]?.start).toHaveBeenCalledWith('epubcfi(/6/4)');
    expect(h.overlayer.add).toHaveBeenCalledWith(
      'pacer-highlight',
      h.wordRange,
      expect.any(Function),
      { color: 'gray' },
    );
    expect(h.scrollToAnchor).toHaveBeenCalledWith(h.wordRange);
    expect(screen.getByRole('toolbar', { name: 'Pacer' })).toBeTruthy();
  });

  it('pauses, changes speed, steps back a sentence, and exits', async () => {
    await start();
    const controller = h.instances[0]!;

    fireEvent.click(screen.getByRole('button', { name: 'Slower' }));
    expect(controller.setWpm).toHaveBeenCalledWith(245);

    fireEvent.click(screen.getByRole('button', { name: 'Back One Sentence' }));
    expect(controller.backSentence).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(controller.pause).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(controller.resume).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Exit Pacer' }));
    expect(controller.stop).toHaveBeenCalled();
    expect(screen.queryByRole('toolbar', { name: 'Pacer' })).toBeNull();
    expect(h.overlayer.remove).toHaveBeenCalledWith('pacer-highlight');
  });

  it('starts the next chapter once it has loaded', async () => {
    h.nextSection.mockImplementation(() => {
      h.primaryIndex = 1;
      bus.dispatchEvent(new CustomEvent('relocate', { detail: { section: { current: 1 } } }));
      return Promise.resolve();
    });
    await start();

    h.instances[0]!.dispatchEvent(new Event('pacer-request-next-page'));
    await vi.waitFor(() => expect(h.instances[0]!.start).toHaveBeenCalledTimes(2));
    expect(h.nextSection).toHaveBeenCalledOnce();
  });

  it('stops at the end of the book', async () => {
    await start();
    h.atEnd = true;

    h.instances[0]!.dispatchEvent(new Event('pacer-request-next-page'));
    await vi.waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Pacer' })).toBeNull());
    expect(h.nextSection).not.toHaveBeenCalled();
  });
});
