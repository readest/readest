// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react';

import RSVPOverlay from '@/app/reader/components/rsvp/RSVPOverlay';
import type { RSVPController, RsvpState } from '@/services/rsvp';

// #8885: on Android, the book page, Paragraph Mode and Speed Reading each keep
// the system selection menu (Copy / Share / Select all) off their own
// selection through one native flag. Speed Reading opens over a book
// selection, so letting go of its own selection must not lift the flag while
// the book's is still up: Android's menu would cover the annotator toolbar.

const h = vi.hoisted(() => ({
  view: {
    renderer: { containerPosition: 0, scrollLocked: false, getContents: () => [] },
    getCFI: () => 'epubcfi(/6/2!/4/2/1:0)',
  },
  setSelectionSuppressed: vi.fn(async (_req: { target: string; suppressed: boolean }) => {}),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: true, isIOSApp: false, isMobile: true } }),
}));
vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  setSelectionSuppressed: h.setSelectionSuppressed,
}));
vi.mock('@/utils/misc', async (importActual) => ({
  ...(await importActual<typeof import('@/utils/misc')>()),
  getOSPlatform: () => 'android',
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ themeCode: { primary: '#000', bg: '#fff', fg: '#111' } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => ({ scrolled: false }),
    getProgress: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => ({ isFixedLayout: false }) })),
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { onSync: vi.fn(), offSync: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/app/reader/hooks/useInstantAnnotation', () => ({
  useInstantAnnotation: () => ({
    isInstantAnnotationEnabled: () => false,
    handleInstantAnnotationPointerDown: vi.fn(),
    handleInstantAnnotationPointerMove: vi.fn(),
    handleInstantAnnotationPointerCancel: vi.fn(),
    handleInstantAnnotationPointerUp: vi.fn(),
    reapplyInstantAnnotation: vi.fn(),
    cancelInstantAnnotation: vi.fn(),
  }),
}));
vi.mock('@/app/reader/components/annotator/DictionarySheet', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionaryPopup', () => ({ default: () => null }));

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';

const renderBookPage = () => {
  const noop = vi.fn();
  return renderHook(() =>
    useTextSelector(
      'book-1',
      { top: 0, right: 0, bottom: 0, left: 0 },
      noop,
      noop,
      noop,
      vi.fn(async () => ''),
      noop,
    ),
  );
};

// A long press selects a word in the book's section document.
const selectBookText = (handleSelectionchange: (doc: Document, index: number) => void) => {
  const doc = document.implementation.createHTMLDocument('section');
  doc.body.innerHTML = '<p>serendipity</p>';
  doc.getSelection()!.selectAllChildren(doc.querySelector('p')!);
  handleSelectionchange(doc, 0);
};

const state: RsvpState = {
  active: true,
  playing: false,
  words: Array.from({ length: 10 }, (_, i) => ({ text: `w${i}`, orpIndex: 0, pauseMultiplier: 1 })),
  currentIndex: 5,
  currentPartIndex: 0,
  wpm: 300,
  punctuationPauseMs: 100,
  splitHyphens: false,
  cjkCharMode: false,
  startDelaySeconds: 3,
  hasCJK: false,
  progress: 0,
  chunkSize: 1,
  warmup: false,
  longWordDelay: false,
};

const controller = {
  currentState: state,
  currentDisplayWord: state.words[state.currentIndex],
  currentChunkIndices: [state.currentIndex],
  currentCountdown: null,
  getWpmOptions: () => [300],
  getPunctuationPauseOptions: () => [100],
  getStartDelayOptions: () => [3],
  getChunkSizeOptions: () => [1],
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
} as unknown as RSVPController;

const renderSpeedReading = () =>
  render(
    <RSVPOverlay
      gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      controller={controller}
      chapters={[]}
      currentChapterHref={null}
      onClose={vi.fn()}
      onChapterSelect={vi.fn()}
      onRequestNextPage={vi.fn()}
    />,
  );

// The app document's selection: a context word in the panel, or none.
const selectInApp = (node: Node | null) => {
  document.getSelection()!.removeAllRanges();
  if (node) document.getSelection()!.selectAllChildren(node);
  fireEvent(document, new Event('selectionchange'));
};

const lastMenuRequest = () =>
  h.setSelectionSuppressed.mock.calls.filter(([req]) => req.target === 'menu').at(-1)?.[0];

afterEach(() => {
  cleanup();
  document.getSelection()?.removeAllRanges();
  h.setSelectionSuppressed.mockClear();
});

describe('Android selection menu with more than one selection (#8885)', () => {
  test('Speed Reading lets go of its selection while the book selection stays up', () => {
    const bookPage = renderBookPage();
    selectBookText(bookPage.result.current.handleSelectionchange);
    expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: true });

    const speedReading = renderSpeedReading();
    const panel = speedReading.getByTestId('rsvp-context-panel');
    selectInApp(panel.querySelector('[data-rsvp-word-index="3"]'));
    selectInApp(null);
    speedReading.unmount();

    expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: true });

    // The book page lets go when the reader closes over its selection.
    bookPage.unmount();
    expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: false });
  });

  test('a Speed Reading selection keeps the flag after the book selection is cleared', () => {
    const bookPage = renderBookPage();
    selectBookText(bookPage.result.current.handleSelectionchange);

    const speedReading = renderSpeedReading();
    selectInApp(speedReading.getByTestId('rsvp-context-panel'));

    // Clearing the book selection while a context word is selected.
    const doc = document.implementation.createHTMLDocument('section');
    bookPage.result.current.handleSelectionchange(doc, 0);
    expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: true });

    selectInApp(null);
    expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: false });
  });
});

// #10221: Chromium gives the text selected inside a textarea as the page's
// selection too, but a collapsed one. Its Cut / Copy / Paste menu is Android's.
test('a selection inside a text field of the book lets the system menu through', () => {
  const { result } = renderBookPage();
  selectBookText(result.current.handleSelectionchange);
  expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: true });

  const doc = document.implementation.createHTMLDocument('section');
  vi.spyOn(doc, 'getSelection').mockReturnValue({
    toString: () => 'my answer',
    rangeCount: 1,
    isCollapsed: true,
    anchorNode: doc.body,
    anchorOffset: 0,
    getRangeAt: () => doc.createRange(),
  } as unknown as Selection);
  result.current.handleSelectionchange(doc, 0);
  expect(lastMenuRequest()).toEqual({ target: 'menu', suppressed: false });
});
