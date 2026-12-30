import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// A lookup popup can never stack above the platform's selection grabbers: iOS
// draws them as UIKit views over the whole web layer, outside the DOM. #5213
// rules out deselecting (the selection has to survive the lookup so its dismiss
// returns to the toolbar), so `suppressNativeSelectionHandles` takes the
// grabbers away and leaves the selection: empty the selection for one painted
// frame, then put the same range back programmatically. The engine only draws
// grabbers for a user-initiated selection, so they do not come back, and
// `handlesSuppressed` hands the job to the app's own handles.

const h = vi.hoisted(() => ({
  contents: [] as { doc: Document; index: number }[],
  view: {
    next: vi.fn(),
    prev: vi.fn(),
    deselect: vi.fn(),
    getCFI: vi.fn((index: number) => `cfi-${index}`),
    renderer: {
      containerPosition: 0,
      scrollLocked: false,
      getContents: () => h.contents,
    },
  },
  appService: { isAndroidApp: false, isMobile: true },
  osPlatform: 'ios',
  viewSettings: { scrolled: false } as {
    scrolled: boolean;
    enableAnnotationQuickActions?: boolean;
    annotationQuickAction?: string;
  },
  isFixedLayout: false,
  format: 'EPUB',
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => h.viewSettings,
    getProgress: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ isFixedLayout: h.isFixedLayout, book: { format: h.format } }),
  })),
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { onSync: vi.fn(), offSync: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/utils/bridge', () => ({
  setSelectionSuppressed: vi.fn(async () => {}),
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
vi.mock('@/utils/misc', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: () => h.osPlatform };
});

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';
import { extendSelectionFromContents, type TextSelection } from '@/utils/sel';

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const setup = (
  getAnnotationText: (range: Range) => Promise<string> = async (range) => range.toString(),
) => {
  const setSelection = vi.fn();
  const noop = vi.fn();
  const hook = renderHook(() =>
    useTextSelector(
      'book-1',
      ZERO_INSETS,
      setSelection as never,
      noop,
      noop,
      getAnnotationText,
      noop,
    ),
  );
  return { ...hook, setSelection };
};

/** A section iframe with `text` selected, as a touch long-press would leave it. */
const makeSelectedPage = (text: string, index = 0) => {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  const win = iframe.contentWindow as Window & typeof globalThis;
  win.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as never;
  doc.body.innerHTML = `<p><span>${text}</span></p>`;
  const span = doc.querySelector('span')!;
  const range = doc.createRange();
  range.selectNodeContents(span);
  doc.getSelection()!.addRange(range);
  return { doc, index, win };
};

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  h.appService = { isAndroidApp: false, isMobile: true };
  h.osPlatform = 'ios';
  h.viewSettings = { scrolled: false };
  h.isFixedLayout = false;
  h.format = 'EPUB';
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('suppressNativeSelectionHandles', () => {
  test('puts the same selection back and hands the handles to the app', async () => {
    const page = makeSelectedPage('a selected phrase');
    h.contents = [page];
    const { result, setSelection } = setup();

    const done = result.current.suppressNativeSelectionHandles();
    // The selection is emptied first — that is the frame that drops the
    // platform's grabbers.
    expect(page.doc.getSelection()!.rangeCount).toBe(0);

    await done;
    await flush();

    // ...and the very same range is back, so the lookup still has its text and
    // the toolbar has something to return to (#5213).
    expect(page.doc.getSelection()!.toString()).toBe('a selected phrase');

    const update = setSelection.mock.calls.at(-1)![0] as (
      prev: TextSelection | null,
    ) => TextSelection | null;
    expect(update({ text: 'a selected phrase' } as TextSelection)).toMatchObject({
      handlesSuppressed: true,
    });
  });

  test('leaves a desktop selection alone — there are no grabbers to take away', async () => {
    h.appService = { isAndroidApp: false, isMobile: false };
    const page = makeSelectedPage('a selected phrase');
    h.contents = [page];
    const { result, setSelection } = setup();

    await result.current.suppressNativeSelectionHandles();
    await flush();

    expect(page.doc.getSelection()!.toString()).toBe('a selected phrase');
    expect(setSelection).not.toHaveBeenCalled();
  });

  test('backs off when another gesture re-selects while the frame is empty', async () => {
    const page = makeSelectedPage('a selected phrase');
    h.contents = [page];
    const { result, setSelection } = setup();

    const done = result.current.suppressNativeSelectionHandles();
    // A competing gesture lands during the empty frame: the cloned range is no
    // longer what is on screen, so it must not be forced back.
    const other = page.doc.createRange();
    other.selectNodeContents(page.doc.querySelector('p')!);
    page.doc.getSelection()!.addRange(other);

    await done;
    await flush();

    expect(setSelection).not.toHaveBeenCalled();
  });

  test('does nothing when there is no live selection', async () => {
    const page = makeSelectedPage('a selected phrase');
    page.doc.getSelection()!.removeAllRanges();
    h.contents = [page];
    const { result, setSelection } = setup();

    await result.current.suppressNativeSelectionHandles();
    await flush();

    expect(setSelection).not.toHaveBeenCalled();
  });
});

// The keyboard moves the end a drag was at. `addRange` puts it at the range's end,
// so after a drag to the left Shift+Left shrank the selection from the right.
describe('a selection dragged backwards', () => {
  const mouse = { pointerType: 'mouse', button: 0, clientX: 5, clientY: 5 } as PointerEvent;
  type Selector = ReturnType<typeof setup>['result']['current'];
  type Page = ReturnType<typeof makeSelectedPage>;
  type Act = (selector: Selector, page: Page, published: () => TextSelection) => Promise<unknown>;
  const release: Act = (selector, page) => selector.handlePointerUp(page.doc, page.index, mouse);

  const openLookup: Act = (selector) => selector.suppressNativeSelectionHandles();
  const BACKWARDS = [10, 2];
  // Shift+Left and Shift+Right each pick their own end there.
  const AS_ADDED = [2, 10];

  test.each<[string, string, number[], Act]>([
    ['the mouse is released', 'windows', BACKWARDS, release],
    ['the mouse is released', 'android', BACKWARDS, release],
    ['the mouse is released', 'macos', AS_ADDED, release],
    ['the mouse is released in Firefox', 'macos', BACKWARDS, release],
    ['a lookup popup opens', 'android', BACKWARDS, openLookup],
    ['a lookup popup opens', 'ios', AS_ADDED, openLookup],
    [
      'the instant dictionary closes',
      'linux',
      BACKWARDS,
      async (selector, page, published) => {
        await release(selector, page, published);
        await flush();
        page.doc.getSelection()!.removeAllRanges();
        const { range, backward } = published();
        selector.restoreSelectionRange(range, backward);
      },
    ],
  ])('when %s on %s, its anchor and focus are %j', async (when, osPlatform, ends, act) => {
    h.osPlatform = osPlatform;
    if (when.includes('Firefox')) {
      const userAgent = vi.spyOn(navigator, 'userAgent', 'get');
      userAgent.mockReturnValue('Gecko/20100101 Firefox/146.0');
      onTestFinished(() => userAgent.mockRestore());
    }
    const isAndroidApp = osPlatform === 'android';
    h.appService = { isAndroidApp, isMobile: isAndroidApp || osPlatform === 'ios' };
    const page = makeSelectedPage('a selected phrase');
    page.win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    page.win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    h.contents = [page];
    const sel = page.doc.getSelection()!;
    const text = page.doc.querySelector('span')!.firstChild!;
    sel.removeAllRanges();
    const { result, setSelection } = setup();
    result.current.handlePointerDown(page.doc, page.index, mouse);
    sel.setBaseAndExtent(text, 10, text, 2);
    result.current.handleSelectionchange(page.doc, page.index);

    await act(result.current, page, () => setSelection.mock.calls.at(-1)![0]);
    await flush();
    expect([sel.toString(), sel.anchorOffset, sel.focusOffset]).toEqual(['selected', ...ends]);
  });
});

describe('Android endpoint handles', () => {
  test('an older asynchronous selection cannot replace the released PDF app handles', async () => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    h.format = 'PDF';
    h.isFixedLayout = true;
    const page = makeSelectedPage('a selected phrase', 3);
    const win = page.doc.defaultView as Window & typeof globalThis;
    win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    h.contents = [page];
    let finishOld!: (text: string) => void;
    const text = vi
      .fn<(range: Range) => Promise<string>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockImplementation(async (range) => range.toString());
    const { result, setSelection } = setup(text);
    result.current.handleTouchStart();
    result.current.handleSelectionchange(page.doc, page.index);
    result.current.handleTouchEnd();
    expect(text).toHaveBeenCalledTimes(1);
    await result.current.handlePointerUp(page.doc, page.index);
    await flush();
    expect(setSelection.mock.calls.at(-1)![0]).toMatchObject({ handlesSuppressed: true });
    finishOld('a selected phrase');
    await flush();
    expect(setSelection.mock.calls.at(-1)![0]).toMatchObject({ handlesSuppressed: true });
  });

  // No touch on the WebView's own handles reaches the page, so holding one at
  // the edge could never turn it (#9768).
  test.each([
    'PDF',
    'EPUB',
  ])('publishes app handles for a paginated %s selection', async (format) => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    h.format = format;
    h.isFixedLayout = format === 'PDF';
    const page = makeSelectedPage('a selected phrase', 3);
    const win = page.doc.defaultView as Window & typeof globalThis;
    win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    h.contents = [page];
    const { result, setSelection } = setup();
    result.current.handleTouchStart();
    result.current.handleSelectionchange(page.doc, page.index);
    await flush();
    result.current.handleTouchEnd();
    await result.current.handlePointerUp(page.doc, page.index);
    await flush();
    expect(page.doc.getSelection()!.toString()).toBe('a selected phrase');
    const published = setSelection.mock.calls
      .map(([value]) => value)
      .filter((value) => typeof value !== 'function');
    expect(published.at(-1)).toMatchObject({
      text: 'a selected phrase',
      handlesSuppressed: true,
    });
  });

  // The WebView draws no handles for a selection set from script, and takes away the
  // ones it had: a finger could not adjust the selection after a key moved it.
  test.each([
    ['', {}],
    [
      ', also from the native ones',
      { enableAnnotationQuickActions: true, annotationQuickAction: 'systemdictionary' },
    ],
  ])('puts the selection on app handles when Shift+arrows move it%s', async (_, viewSettings) => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    h.viewSettings = { scrolled: false, ...viewSettings };
    const page = makeSelectedPage('a selected phrase', 3);
    page.win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    page.win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    h.contents = [page];
    const { result, setSelection } = setup();
    const published = () => setSelection.mock.calls.at(-1)![0];
    const press = () => {
      result.current.handleTouchStart();
      result.current.handleSelectionchange(page.doc, page.index);
      result.current.handleTouchEnd();
    };
    press();
    await result.current.handlePointerUp(page.doc, page.index);
    // Past the time the app's own writes to the selection are told apart
    await new Promise((resolve) => setTimeout(resolve, 200));

    const text = page.doc.querySelector('span')!.firstChild!;
    const sel = page.doc.getSelection()!;
    // jsdom has no Selection.modify
    sel.modify = () => sel.setBaseAndExtent(text, 0, text, 10);
    extendSelectionFromContents([page], { key: 'ArrowLeft', shiftKey: true }, true);
    result.current.handleSelectionchange(page.doc, page.index);
    await flush();
    expect(published()).toMatchObject({ text: 'a selected', handlesSuppressed: true });

    // A finger's next selection comes with the WebView's handles again.
    sel.setBaseAndExtent(text, 0, text, 1);
    press();
    await flush();
    expect(published()).toMatchObject({ text: 'a', handlesSuppressed: false });
  });

  test('tolerates a page that has no selection', () => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    const page = makeSelectedPage('a selected phrase', 3);
    vi.spyOn(page.doc, 'getSelection').mockReturnValue(null);
    const { result } = setup();
    expect(() => result.current.handleSelectionchange(page.doc, page.index)).not.toThrow();
  });

  // A spread shows two pages, and the other page can still hold an older
  // selection when the finger lifts on this one.
  test('publishes the selection of the page the touch was released on', async () => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    h.format = 'PDF';
    h.isFixedLayout = true;
    const other = makeSelectedPage('an older phrase', 2);
    const page = makeSelectedPage('a selected phrase', 3);
    for (const { win } of [other, page]) {
      win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
      win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    }
    h.contents = [other, page];
    const { result, setSelection } = setup();
    result.current.handleTouchStart();
    result.current.handleSelectionchange(page.doc, page.index);
    await flush();
    result.current.handleTouchEnd();
    await result.current.handlePointerUp(page.doc, page.index);
    await flush();
    const published = setSelection.mock.calls
      .map(([value]) => value)
      .filter((value) => typeof value !== 'function');
    expect(published.at(-1)).toMatchObject({
      text: 'a selected phrase',
      index: 3,
      handlesSuppressed: true,
    });
  });

  // An armed quick action already ran on the first publish; publishing the
  // same selection again would run it a second time.
  test('keeps the native handles when a quick action is armed', async () => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
    h.format = 'PDF';
    h.isFixedLayout = true;
    h.viewSettings = {
      scrolled: false,
      enableAnnotationQuickActions: true,
      annotationQuickAction: 'search',
    };
    const page = makeSelectedPage('a selected phrase', 3);
    page.win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    page.win.Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20);
    h.contents = [page];
    const { result, setSelection } = setup();
    result.current.handleTouchStart();
    result.current.handleSelectionchange(page.doc, page.index);
    await flush();
    result.current.handleTouchEnd();
    await result.current.handlePointerUp(page.doc, page.index);
    await flush();
    const published = setSelection.mock.calls
      .map(([value]) => value)
      .filter((value) => typeof value !== 'function');
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ text: 'a selected phrase', handlesSuppressed: false });
  });
});

// iOS draws neither highlight nor handles for a range put back while the focus is
// outside the book, where the tap on the toolbar took it.
describe('restoreNativeSelectionHandles', () => {
  const closeLookup = async (page: ReturnType<typeof makeSelectedPage>, segments?: []) => {
    page.win.focus = vi.fn();
    h.contents = [page];
    const { result, setSelection } = setup();
    await result.current.suppressNativeSelectionHandles();
    setSelection.mockClear();
    const range = page.doc.getSelection()!.getRangeAt(0);
    const selection = { text: 'a', range, segments, handlesSuppressed: true } as never;
    result.current.restoreNativeSelectionHandles(selection);
    return setSelection.mock.calls.map(([update]) => update(selection));
  };

  test.each([
    ['iPhone in a browser', 'ios', { isMobile: true }],
    ['iPad app, which reports a Mac', 'macos', { isMobile: true, isIOSApp: true }],
  ])('gives focus and handles back to the page on %s', async (_, osPlatform, appService) => {
    h.osPlatform = osPlatform;
    h.appService = appService as typeof h.appService;
    const page = makeSelectedPage('a selected phrase');
    const [published] = await closeLookup(page);
    expect(page.win.focus).toHaveBeenCalledOnce();
    // Handled: with a quick action set, a new selection would run it.
    expect(published).toMatchObject({ handlesSuppressed: false, quickActionHandled: true });
  });

  test('leaves the app handles on Android', async () => {
    h.osPlatform = 'android';
    h.appService = { isAndroidApp: true, isMobile: true };
    const page = makeSelectedPage('a selected phrase');
    expect(await closeLookup(page)).toEqual([]);
    expect(page.win.focus).not.toHaveBeenCalled();
  });

  test('leaves the app handles on a selection over several pages', async () => {
    const page = makeSelectedPage('a selected phrase');
    expect(await closeLookup(page, [])).toEqual([]);
    expect(page.win.focus).not.toHaveBeenCalled();
  });
});

// The other half of the same trick (#6213): the instant dictionary quick action
// deselects as it opens, and hands the selection back when the lookup closes so
// the word can still be highlighted or copied. The re-add is programmatic for
// the same reason — no grabbers come back — and it must publish nothing, or the
// Annotator would read it as a fresh selection and re-run the quick action.
describe('restoreSelectionRange', () => {
  test('puts the range back on screen without republishing the selection', () => {
    const page = makeSelectedPage('a selected phrase');
    const range = page.doc.getSelection()!.getRangeAt(0).cloneRange();
    page.doc.getSelection()!.removeAllRanges();
    h.contents = [page];
    const { result, setSelection } = setup();

    expect(result.current.restoreSelectionRange(range)).toBe(true);

    expect(page.doc.getSelection()!.toString()).toBe('a selected phrase');
    expect(result.current.isTextSelected.current).toBe(true);
    expect(setSelection).not.toHaveBeenCalled();
  });

  test('the selectionchange it fires is ignored', async () => {
    const page = makeSelectedPage('a selected phrase');
    const range = page.doc.getSelection()!.getRangeAt(0).cloneRange();
    page.doc.getSelection()!.removeAllRanges();
    h.contents = [page];
    const { result, setSelection } = setup();

    result.current.restoreSelectionRange(range);
    await result.current.handleSelectionchange(page.doc, page.index);

    expect(setSelection).not.toHaveBeenCalled();
  });

  test('refuses a collapsed range', () => {
    const page = makeSelectedPage('a selected phrase');
    const range = page.doc.createRange();
    range.setStart(page.doc.querySelector('span')!.firstChild!, 0);
    range.collapse(true);
    page.doc.getSelection()!.removeAllRanges();
    h.contents = [page];
    const { result } = setup();

    expect(result.current.restoreSelectionRange(range)).toBe(false);
    expect(page.doc.getSelection()!.rangeCount).toBe(0);
  });
});

// A paginated iOS touch defers selectionchange to touchend. A touch that clears
// the selection while the last one is still extracting its text must not let
// that extraction publish the selection it just dismissed.
test('a touch that clears the selection drops a text extraction still pending', async () => {
  const page = makeSelectedPage('a selected phrase', 3);
  h.contents = [page];
  let finishText!: (text: string) => void;
  const text = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finishText = resolve;
      }),
  );
  const { result, setSelection } = setup(text);
  result.current.handleTouchStart();
  result.current.handleSelectionchange(page.doc, page.index);
  result.current.handleTouchEnd();
  expect(text).toHaveBeenCalledOnce();

  result.current.handleTouchStart();
  page.doc.getSelection()!.removeAllRanges();
  result.current.handleSelectionchange(page.doc, page.index);
  result.current.handleTouchEnd();

  finishText('a selected phrase');
  await flush();
  expect(setSelection).not.toHaveBeenCalled();
});

describe('followLookupThroughPin', () => {
  const pin = async ({
    scrolled = false,
    wordTop = 0,
    selected = true,
    ...selection
  }: {
    scrolled?: boolean;
    wordTop?: number;
    selected?: boolean;
  } & Partial<TextSelection> = {}) => {
    const page = makeSelectedPage('a selected phrase');
    const sel = page.doc.getSelection()!;
    const range = sel.getRangeAt(0).cloneRange();
    range.getBoundingClientRect = () => new DOMRect(20, wordTop, 60, 20);
    const renderer = Object.assign(document.createElement('div'), {
      scrolled,
      containerPosition: 0,
      scrollLocked: false,
      getContents: () => h.contents,
      // As foliate does: the page's selection is put back forwards.
      scrollToAnchor: vi.fn((anchor: Range, select?: string) => {
        sel.removeAllRanges();
        if (select) sel.addRange(anchor);
      }),
    });
    renderer.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
    const { renderer: before } = h.view;
    h.view.renderer = renderer;
    onTestFinished(() => void (h.view.renderer = before));
    h.contents = [page];
    const { result } = setup();
    if (selected) result.current.restoreSelectionRange(range);
    else sel.removeAllRanges();
    result.current.followLookupThroughPin({ text: 'a', range, ...selection } as TextSelection);
    expect(renderer.scrollToAnchor).not.toHaveBeenCalled();
    const layOut = () => renderer.dispatchEvent(new Event('stabilized'));
    layOut();
    return { range, sel, renderer, layOut };
  };

  test('goes to the word once the narrower pages are laid out, and only then', async () => {
    const { range, sel, renderer, layOut } = await pin();
    expect(renderer.scrollToAnchor).toHaveBeenCalledWith(range, 'selection');
    expect(sel.toString()).toBe('a selected phrase');
    layOut();
    expect(renderer.scrollToAnchor).toHaveBeenCalledOnce();
  });

  test('keeps the direction the word was selected in', async () => {
    h.osPlatform = 'windows';
    const { range, sel } = await pin({ backward: true });
    expect([sel.focusNode, sel.focusOffset]).toEqual([range.startContainer, range.startOffset]);
  });

  test('selects nothing when the lookup left nothing selected', async () => {
    const { range, sel, renderer } = await pin({ selected: false });
    expect(renderer.scrollToAnchor).toHaveBeenCalledWith(range, undefined);
    expect(sel.toString()).toBe('');
  });

  test.each([
    ['stays put while the word is on screen', 300, 0],
    ['goes to a word pushed below the screen', 590, 1],
    ['goes to a word left above the screen', -10, 1],
  ])('scrolled, %s', async (_, wordTop, times) => {
    const { renderer } = await pin({ scrolled: true, wordTop });
    expect(renderer.scrollToAnchor).toHaveBeenCalledTimes(times);
  });

  test('stays put for a word in a footnote popup', async () => {
    const { renderer } = await pin({ popup: true } as Partial<TextSelection>);
    expect(renderer.scrollToAnchor).not.toHaveBeenCalled();
  });
});
