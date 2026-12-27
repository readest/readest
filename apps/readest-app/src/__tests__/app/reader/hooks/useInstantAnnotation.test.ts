import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// The instant-highlight start is anchored to a DOM position at pointer-down so
// the highlight survives a page scroll: after a corner auto page-turn the same
// screen coordinates resolve to different content, but the anchored start must
// stay put so the range spans both pages.

const h = vi.hoisted(() => ({
  view: { getCFI: vi.fn((_index: number, _range: Range) => 'cfi'), addAnnotation: vi.fn() },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
const settingsStore = vi.hoisted(() => {
  const initial = () => ({
    globalReadSettings: {
      highlightStyle: 'highlight',
      highlightStyles: { highlight: '#ffff00' } as Record<string, string>,
    },
  });
  return { initial, state: { settings: initial() } };
});
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => settingsStore.state, {
    getState: () => settingsStore.state,
  }),
}));
const stores = vi.hoisted(() => ({
  saveConfig: vi.fn(),
  updateBooknotes: vi.fn(() => ({})),
  booknotes: [] as BookNote[],
  isFixedLayout: true,
  lang: undefined as string | undefined,
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => ({ booknotes: stores.booknotes }),
    getBookData: () => ({
      isFixedLayout: stores.isFixedLayout,
      book: { primaryLanguage: stores.lang },
    }),
    saveConfig: stores.saveConfig,
    updateBooknotes: stores.updateBooknotes,
  })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewsById: () => [h.view],
    getViewSettings: () => ({
      enableAnnotationQuickActions: true,
      annotationQuickAction: 'highlight',
    }),
    getProgress: () => ({ page: 1 }),
  }),
}));
vi.mock('@/utils/jieba', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/jieba')>()),
  isJiebaReady: () => true,
}));
vi.mock('@/utils/sel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/sel')>();
  return { ...actual, snapDragToWords: vi.fn(actual.snapDragToWords) };
});
vi.mock('@/app/reader/utils/annotatorUtil', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/reader/utils/annotatorUtil')>()),
  toParentViewportPoint: (_doc: Document, x: number, y: number) => ({ x, y }),
}));

import { useInstantAnnotation } from '@/app/reader/hooks/useInstantAnnotation';
import { snapDragToWords, type TextSelection } from '@/utils/sel';
import type { BookNote } from '@/types/book';

let p1: HTMLElement;
let p2: HTMLElement;
let t1: Text;
let t2: Text;
// Whether the page has "turned": after a turn the same screen coords resolve to
// page 2's content.
let scrolled = false;

const setup = () => {
  const captured: { selection: TextSelection | null } = { selection: null };
  const setSelection = vi.fn((s: TextSelection | null) => {
    captured.selection = s;
  });
  const setEditingAnnotation = vi.fn();
  const getAnnotationText = vi.fn(async (range: Range) => range.toString());
  const hook = renderHook(() =>
    useInstantAnnotation({
      bookKey: 'book-1',
      getAnnotationText,
      setSelection: setSelection as never,
      setEditingAnnotation: setEditingAnnotation as never,
      setExternalDragPoint: vi.fn(),
    }),
  );
  return { ...hook, captured, setSelection, setEditingAnnotation, getAnnotationText };
};

const pointer = (x: number, y: number) =>
  ({ button: 0, clientX: x, clientY: y }) as unknown as PointerEvent;

beforeEach(() => {
  vi.clearAllMocks();
  settingsStore.state.settings = settingsStore.initial();
  stores.booknotes = [];
  stores.isFixedLayout = true;
  stores.lang = undefined;
  scrolled = false;
  p1 = document.createElement('p');
  p1.textContent = 'first page text here';
  p2 = document.createElement('p');
  p2.textContent = 'second page text here';
  document.body.append(p1, p2);
  t1 = p1.firstChild as Text;
  t2 = p2.firstChild as Text;

  // start zone is x < 40, end zone is x >= 40. After a turn both map to page 2.
  (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = (
    x: number,
  ) =>
    x < 40
      ? { offsetNode: scrolled ? t2 : t1, offset: 2 }
      : { offsetNode: scrolled ? t2 : t1, offset: 8 };

  // jsdom has no layout: make every range "cover" the point so the selectable-
  // content check passes, and give ranges a measurable box.
  Range.prototype.getClientRects = () =>
    [{ left: 0, right: 1000, top: 0, bottom: 1000 }] as unknown as DOMRectList;
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  cleanup();
});

describe('useInstantAnnotation DOM-anchored start', () => {
  test('the start stays anchored to its DOM node across a simulated page turn', () => {
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    expect(captured.selection?.range?.startContainer).toBe(t1);
    expect(captured.selection?.range?.endContainer).toBe(t1);

    // The page turns: the same coords now resolve to page 2, but the anchored
    // start must remain on page 1 so the range spans both pages.
    scrolled = true;
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    expect(captured.selection?.range?.startContainer).toBe(t1);
    expect(captured.selection?.range?.endContainer).toBe(t2);
  });

  test('reapplyInstantAnnotation rebuilds across the turn from the held position', () => {
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));

    // Finger held still; page turns; re-emit rebuilds onto page 2.
    scrolled = true;
    result.current.reapplyInstantAnnotation();
    expect(captured.selection?.range?.startContainer).toBe(t1);
    expect(captured.selection?.range?.endContainer).toBe(t2);
  });

  test('a barely-moved tap with no preview cancels (returns false)', async () => {
    const { result, setSelection } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(12, 11),
    );

    expect(handled).toBe(false);
    expect(setSelection).toHaveBeenLastCalledWith(null);
  });
});

// A still hold (touch) engages on the word under the finger: the word is
// previewed at engage time (the feedback the suppressed system selection used
// to give), and a release without dragging commits it as a real highlight and
// leaves the annotation range editor open for adjustment — the same state as
// tapping an existing highlight.
describe('useInstantAnnotation hold-a-word engage and commit', () => {
  test('engage draws the word under the pointer as the preview', () => {
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationEngage(document, 0);

    expect(h.view.addAnnotation).toHaveBeenCalled();
    expect(captured.selection?.annotated).toBe(true);
    expect(captured.selection?.range?.startContainer).toBe(t1);
  });

  test('a hold-release commits the word and opens the editor', async () => {
    const { result, captured, setEditingAnnotation } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationEngage(document, 0);
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(12, 11),
    );

    expect(handled).toBe('editor');
    // Persisted like a finished instant highlight.
    expect(stores.updateBooknotes).toHaveBeenCalled();
    // Editor state left open: an annotation with a color for the range editor,
    // and a selection carrying the real text (isTextSelected stays false in
    // useTextSelector, so the Annotator shows the options row, not the quick
    // action).
    const editing = setEditingAnnotation.mock.lastCall?.[0];
    expect(editing?.color).toBeTruthy();
    expect(captured.selection?.annotated).toBe(true);
    expect(captured.selection?.text).toBe('first');
  });

  test('a drag after engage still commits and closes (no editor left open)', async () => {
    const { result, setSelection } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationEngage(document, 0);
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(60, 10),
    );

    expect(handled).toBe(true);
    expect(setSelection).toHaveBeenLastCalledWith(null);
  });

  // #8018: Android's Intl.Segmenter has no Chinese dictionary and splits
  // Chinese into characters; in a Chinese book the held word is the jieba word.
  test('a hold on Chinese in a Chinese book on Android commits the word', async () => {
    stores.lang = 'zh';
    vi.stubGlobal('Intl', {
      ...Intl,
      Segmenter: class {
        segment(text: string) {
          return [...text].map((segment, index) => ({ segment, index, isWordLike: true }));
        }
      },
    });
    p1.textContent = '独立思考是一种重要的能力。';
    const zh = p1.firstChild as Text;
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = () => ({
      offsetNode: zh,
      offset: 3, // after 思
    });
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationEngage(document, 0);
    await result.current.handleInstantAnnotationPointerUp(document, 0, pointer(12, 11));

    expect(captured.selection?.text).toBe('思考');
  });

  test('engage without a resolvable word leaves the release a tap', async () => {
    const { result } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = () =>
      null;
    result.current.handleInstantAnnotationEngage(document, 0);
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(12, 11),
    );

    expect(handled).toBe(false);
  });
});

// #7842: a settings edit made while the book is open (the highlight opacity in
// the Theme panel, say) stores a new settings object, and a default color
// picked afterwards lands on that object. An
// instant highlight must use the current default, not the one the book was
// opened with, and save the book against the current settings.
describe('useInstantAnnotation reads the current settings', () => {
  test('a default color chosen after the settings object was replaced is used', async () => {
    settingsStore.state.settings.globalReadSettings.highlightStyles = { highlight: 'purple' };
    const { result, rerender } = setup();

    const next = {
      ...settingsStore.state.settings,
      globalReadSettings: {
        ...settingsStore.state.settings.globalReadSettings,
        highlightStyles: { highlight: 'yellow' },
      },
    };
    settingsStore.state.settings = next;
    rerender();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    expect(h.view.addAnnotation.mock.lastCall?.[0]).toMatchObject({ color: 'yellow' });

    await result.current.handleInstantAnnotationPointerUp(document, 0, pointer(60, 10));
    const saved = (stores.updateBooknotes.mock.lastCall as unknown as [string, BookNote[]])[1];
    expect(saved[0]).toMatchObject({ color: 'yellow' });
    expect(stores.saveConfig.mock.lastCall?.[3]).toBe(next);
  });
});

// Dragging exactly over an existing highlight resolves to its cfi and updates
// that record in place: a restyle, which must not wipe the note it carries.
describe('useInstantAnnotation over an existing highlight', () => {
  test('a drag over a noted highlight keeps its note', async () => {
    stores.booknotes = [
      {
        id: 'old',
        type: 'annotation',
        cfi: 'cfi',
        style: 'underline',
        color: 'red',
        text: 'text',
        note: 'keep me',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const { result } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    await result.current.handleInstantAnnotationPointerUp(document, 0, pointer(60, 10));

    const saved = (stores.updateBooknotes.mock.lastCall as unknown as [string, BookNote[]])[1];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: 'old', note: 'keep me', style: 'highlight' });
  });
});

// A PDF page's text layer drops its `.selecting` state on pointerup before the
// release reaches us, so the release point no longer resolves to the text the
// drag ended on but to the bare layer element at an arbitrary child offset.
// The release must commit what the preview showed, not re-resolve that point.
describe('useInstantAnnotation release commits the previewed range', () => {
  test('a release that resolves to the text layer itself keeps the dragged range', async () => {
    const { result, getAnnotationText } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = () => ({
      offsetNode: p1,
      offset: 0,
    });
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(60, 10),
    );

    expect(handled).toBe(true);
    expect(getAnnotationText.mock.lastCall?.[0].toString()).toBe('first page');
  });

  // The start page's part survives a release over another page: in a spread
  // or after a corner turn the pointerup lands in a document the start
  // position doesn't belong to, which used to drop the whole highlight.
  test('a release in another page document commits the start page part', async () => {
    const { result, getAnnotationText } = setup();
    const otherPage = document.implementation.createHTMLDocument('page 2');

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    const handled = await result.current.handleInstantAnnotationPointerUp(
      otherPage,
      1,
      pointer(60, 10),
    );

    expect(handled).toBe(true);
    expect(getAnnotationText.mock.lastCall?.[0].toString()).toBe('first page');
    expect(stores.updateBooknotes).toHaveBeenCalled();
  });

  // An end point given as the text's container, past the text node, follows
  // the start: comparing the nodes alone ranks a container before its own
  // text and flipped (or collapsed) the range.
  test('an end point on the container after the text does not flip the range', () => {
    const { result, captured } = setup();
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = (
      x: number,
    ) => (x < 40 ? { offsetNode: t1, offset: 2 } : { offsetNode: p1, offset: 1 });

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));

    expect(captured.selection?.range?.startContainer).toBe(t1);
    expect(captured.selection?.range?.toString()).toBe('first page text here');
  });
});

describe('useInstantAnnotation drag leaving the start page', () => {
  // The drag keeps reporting to the start page once the pointer is over
  // another one, and the browser clamps that point back onto this page's text.
  test('a move outside the page keeps the last preview', () => {
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    const previewed = captured.selection?.range;
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = () => ({
      offsetNode: t1,
      offset: 0,
    });
    const drawn = result.current.handleInstantAnnotationPointerMove(
      document,
      0,
      pointer(window.innerWidth + 200, 10),
    );

    expect(drawn).toBe(false);
    expect(captured.selection?.range).toBe(previewed);
  });

  // Over a gap in a PDF page the browser gives the caret of an unrelated spot.
  test('a move beside a short line of a PDF page ends the highlight on that line', () => {
    const { result, captured } = setup();
    const box = (left: number, top: number, width: number) =>
      ({ left, top, width, height: 12, right: left + width, bottom: top + 12 }) as DOMRect;
    document.body.innerHTML =
      '<div class="textLayer"><span>first line</span><span>short</span><span>right one</span><span>right two</span></div>';
    const spans = [...document.querySelectorAll('span')];
    const texts = spans.map((span) => span.firstChild as Text);
    // Two lines in each of two columns
    const leftOf = (i: number) => (i < 2 ? 50 : 220);
    const topOf = (i: number) => 50 + (i % 2) * 20;
    spans.forEach((span, i) => {
      span.getBoundingClientRect = () => box(leftOf(i), topOf(i), span.textContent!.length * 10);
    });
    const rectOf = (range: Range) => {
      const i = texts.indexOf(range.startContainer as Text);
      return box(leftOf(i) + range.startOffset * 10, topOf(i), 0);
    };
    Range.prototype.getClientRects = function () {
      return [rectOf(this)] as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function () {
      return rectOf(this);
    };
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = () => ({
      offsetNode: texts[0],
      offset: 2,
    });

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(50, 56));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(205, 76));
    expect(captured.selection?.range?.toString()).toBe('first lineshort');
    // Once over the other column, it stays in that one
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(290, 56));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(205, 76));
    expect(captured.selection?.range?.toString()).toBe('first lineshortright one');
  });

  // A reflowable section is one document for every page, so a point past its
  // frame (the corner the dwell turn holds) still extends the range onto the
  // clamped text.
  test('a reflowable drag past the frame still extends the preview', () => {
    stores.isFixedLayout = false;
    const { result, captured } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    const drawn = result.current.handleInstantAnnotationPointerMove(
      document,
      0,
      pointer(60, window.innerHeight + 50),
    );

    expect(drawn).toBe(true);
    expect(captured.selection?.range?.startContainer).toBe(t1);
  });

  test('a drag beside the text ends on the page on screen', () => {
    // The point resolves to text of the next page there (#9750).
    vi.mocked(snapDragToWords).mockImplementationOnce((range) => range.setEnd(t1, 5));
    const { result, captured } = setup();
    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    expect(captured.selection?.range?.toString()).toBe('rst');
    expect(vi.mocked(snapDragToWords).mock.lastCall?.[1]).toBe(true);
  });

  // A turn re-renders a PDF page's text layer, detaching the start: nothing
  // can be extended from it, and the release commits the cfi the preview had.
  test('a re-rendered start page keeps the preview and commits it', async () => {
    const { result, setSelection, getAnnotationText } = setup();

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(10, 10));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(60, 10));
    p1.remove();
    setSelection.mockClear();
    h.view.getCFI.mockClear();
    result.current.reapplyInstantAnnotation();

    expect(setSelection).not.toHaveBeenCalled();
    const handled = await result.current.handleInstantAnnotationPointerUp(
      document,
      0,
      pointer(60, 10),
    );
    // Removing the page's text collapsed the live range: the committed text
    // comes from what the preview covered.
    expect(handled).toBe(true);
    expect(h.view.getCFI).not.toHaveBeenCalled();
    expect(getAnnotationText.mock.lastCall?.[0].toString()).toBe('first page');
    expect(stores.updateBooknotes).toHaveBeenCalled();
  });

  test('a re-rendered PDF page commits the text its highlight covers', async () => {
    const { result, getAnnotationText } = setup();
    // The formula ends the first line, but follows the second one in the file
    document.body.innerHTML =
      '<div class="textLayer"><span>We want the loss</span><span>to go down</span><span>L(w)</span></div>';
    const spans = [...document.querySelectorAll('span')];
    const boxes = [
      new DOMRect(50, 50, 160, 12),
      new DOMRect(50, 70, 100, 12),
      new DOMRect(214, 50, 40, 12),
    ];
    const boxOf = (el: Element | null) => boxes[spans.indexOf(el as HTMLSpanElement)]!;
    for (const span of spans) span.getBoundingClientRect = () => boxOf(span);
    Range.prototype.getBoundingClientRect = function () {
      return boxOf(this.startContainer.parentElement);
    };
    (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint = (
      x: number,
    ) => ({ offsetNode: spans[x < 200 ? 0 : 2]!.firstChild, offset: x < 200 ? 0 : 4 });

    result.current.handleInstantAnnotationPointerDown(document, 0, pointer(51, 56));
    result.current.handleInstantAnnotationPointerMove(document, 0, pointer(253, 56));
    for (const span of spans) span.remove();
    await result.current.handleInstantAnnotationPointerUp(document, 0, pointer(253, 56));
    expect(getAnnotationText.mock.lastCall?.[0].toString()).toBe('We want the loss');
  });
});
