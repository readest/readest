import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { render, act, cleanup, screen, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { BookNote } from '@/types/book';

// ---------- Shared mutable test state (captured by the mock factories) ----------
let scrollToIndexSpy: Mock<(arg: unknown) => void>;
// Only the FIRST (mount-time) `initialized` callback is captured, mirroring how
// OverlayScrollbars binds its event handlers when it initializes the viewport.
// A fix that relied on a fresher render closure would pass against the latest
// callback but still break in the real app — so the test forces a ref-based fix.
let capturedInitialized:
  | ((instance: { elements: () => { viewport: HTMLElement } }) => void)
  | undefined;
// Latest props Virtuoso was rendered with, so tests can assert the mount-time
// position (initialTopMostItemIndex) the panel hands it.
let capturedVirtuosoProps: Record<string, unknown> | undefined;
let mockProgress: { location: string } | null;
let mockBooknotes: BookNote[];
// The scroller element the Virtuoso stub hands BooknoteView, so tests can place
// rendered rows (data-index) inside it and control what is visible.
let mockScroller: HTMLElement;
let renderRowItems = false;
const saveConfig = vi.fn();
const updateBooknotes = vi.fn((_key: string, notes: BookNote[]) => ({ booknotes: notes }));
const writeTextToClipboard = vi.fn(async (_text: string) => true);

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { customHighlightColors: {}, userHighlightColors: [] } },
  }),
}));
vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: (text: string) => writeTextToClipboard(text),
}));
let mockViews: ({ addAnnotation: Mock } | null)[] = [];
vi.mock('@/store/readerStore', () => ({
  useReaderStore: { getState: () => ({ getViewsById: () => mockViews }) },
}));

// ---------- Mocks ----------
// Production code uses per-field selectors; mock must apply them.
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => ({ booknotes: mockBooknotes }),
    updateBooknotes: (key: string, notes: BookNote[]) => updateBooknotes(key, notes),
    saveConfig: (...args: unknown[]) => saveConfig(...args),
  };
  return bookDataStoreHooks(Object.assign(() => state, { getState: () => state }));
});

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => mockProgress,
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    setActiveBooknoteType: vi.fn(),
    setBooknoteResults: vi.fn(),
    isSearchBarVisible: false,
    setSearchBarVisible: vi.fn(),
  }),
}));

// Derive a per-chapter TOC group from the spine step of each note's CFI so the
// flattened list is [header, note, header, note, ...] sorted by chapter.
vi.mock('@/services/nav', () => ({
  findTocItemBS: (_toc: unknown, cfi: string) => {
    const match = cfi.match(/\/6\/(\d+)!/);
    const n = match ? Number(match[1]) : 0;
    return { id: n, href: `ch${n}.html`, label: `Chapter ${n}`, index: n };
  },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn(), on: vi.fn(), off: vi.fn() },
}));

vi.mock('@/app/reader/components/sidebar/BooknoteItem', () => ({
  default: ({
    item,
    selected,
    onToggleSelection,
  }: {
    item: BookNote;
    selected?: boolean;
    onToggleSelection?: (id: string) => void;
  }) =>
    onToggleSelection ? (
      <input
        type='checkbox'
        aria-label={item.id}
        checked={selected}
        onChange={() => onToggleSelection(item.id)}
      />
    ) : null,
}));

vi.mock('@/app/reader/components/EmptyState', () => ({
  default: () => null,
}));

// Virtuoso is replaced with a stub that exposes a spy-able `scrollToIndex`
// through the imperative handle and hands BooknoteView a scroller element.
vi.mock('react-virtuoso', async () => {
  const ReactMod = await import('react');
  return {
    Virtuoso: ReactMod.forwardRef(
      (
        props: {
          scrollerRef?: (el: HTMLElement | Window | null) => void;
          itemContent: (index: number) => React.ReactNode;
          totalCount: number;
        },
        ref: React.Ref<unknown>,
      ) => {
        capturedVirtuosoProps = props as Record<string, unknown>;
        ReactMod.useImperativeHandle(ref, () => ({
          scrollToIndex: (arg: unknown) => scrollToIndexSpy(arg),
        }));
        ReactMod.useEffect(() => {
          props.scrollerRef?.(mockScroller);
        }, []);
        return renderRowItems
          ? Array.from({ length: props.totalCount }, (_, index) => (
              <ReactMod.Fragment key={index}>{props.itemContent(index)}</ReactMod.Fragment>
            ))
          : null;
      },
    ),
  };
});

// Capture the OverlayScrollbars `initialized` callback so the test can fire it
// on demand (the real hook fires it after a deferred, timing-dependent init).
vi.mock('overlayscrollbars-react', () => ({
  useOverlayScrollbars: (opts: {
    events?: { initialized?: (i: { elements: () => { viewport: HTMLElement } }) => void };
  }) => {
    if (!capturedInitialized) capturedInitialized = opts.events?.initialized;
    return [vi.fn(), () => undefined];
  },
}));

// eslint-disable-next-line import/first
import BooknoteView from '@/app/reader/components/sidebar/BooknoteView';

const makeNote = (cfi: string): BookNote =>
  ({
    id: cfi,
    type: 'annotation',
    cfi,
    text: cfi,
    note: '',
    createdAt: 0,
    updatedAt: 0,
  }) as BookNote;

const pickColor = (label: string) =>
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Change Highlight Color' })).getByRole('button', {
      name: label,
    }),
  );

const fireOverlayScrollbarsInitialized = () => {
  act(() => {
    capturedInitialized?.({ elements: () => ({ viewport: document.createElement('div') }) });
  });
};

beforeEach(() => {
  renderRowItems = false;
  mockViews = [];
  vi.clearAllMocks();
  scrollToIndexSpy = vi.fn<(arg: unknown) => void>();
  capturedInitialized = undefined;
  capturedVirtuosoProps = undefined;
  mockProgress = null;
  mockScroller = document.createElement('div');
  mockBooknotes = [
    makeNote('epubcfi(/6/4!/4/2:0)'),
    makeNote('epubcfi(/6/6!/4/4:0)'),
    makeNote('epubcfi(/6/8!/4/2:0)'),
    makeNote('epubcfi(/6/10!/4/6:0)'),
    makeNote('epubcfi(/6/26!/4/2:0)'),
  ];
  // Run rAF synchronously so the callback's scroll happens inside act().
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BooknoteView — OverlayScrollbars init does not rewind the list to the top', () => {
  it('opens and closes selection mode from the annotation list', () => {
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('copies and recolors selected notes without navigating, and confirms bulk deletion', async () => {
    renderRowItems = true;
    mockBooknotes[0] = { ...mockBooknotes[0]!, color: 'yellow', style: 'highlight' };
    mockBooknotes[1] = { ...mockBooknotes[1]!, color: 'yellow', style: 'underline' };
    const [a, b] = mockBooknotes;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    const selectFirstTwo = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
      for (const note of [a!, b!]) fireEvent.click(screen.getByRole('checkbox', { name: note.id }));
    };

    selectFirstTwo();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeTextToClipboard).toHaveBeenCalledWith(`${a?.text}\n\n---\n\n${b?.text}`);
    pickColor('blue');
    const recolored = updateBooknotes.mock.calls[0]?.[1];
    expect(recolored?.slice(0, 2)).toMatchObject([
      { id: a?.id, color: 'blue', style: 'highlight' },
      { id: b?.id, color: 'blue', style: 'underline' },
    ]);
    expect(recolored?.[2]).toBe(mockBooknotes[2]);
    expect(saveConfig).toHaveBeenCalledTimes(1);

    selectFirstTwo();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(updateBooknotes).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    const deleted = updateBooknotes.mock.calls[1]?.[1];
    expect(deleted?.slice(0, 2).every((note) => !!note.deletedAt)).toBe(true);
    expect(deleted?.[2]).toBe(mockBooknotes[2]);
  });

  it('recolors in every loaded view when another view of the book is still loading', () => {
    renderRowItems = true;
    mockBooknotes[0] = { ...mockBooknotes[0]!, color: 'yellow', style: 'highlight' };
    const view = { addAnnotation: vi.fn() };
    mockViews = [null, view];
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    fireEvent.click(screen.getByRole('checkbox', { name: mockBooknotes[0]!.id }));
    pickColor('blue');
    expect(updateBooknotes.mock.calls[0]?.[1][0]).toMatchObject({ color: 'blue' });
    expect(view.addAnnotation).toHaveBeenCalledWith(expect.objectContaining({ color: 'blue' }));
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('offers no checkbox on an ink drawing, which stays a link to its page', () => {
    renderRowItems = true;
    mockBooknotes.push({ ...makeNote('epubcfi(/6/28!/4/2:0)'), id: 'ink1', type: 'ink' });
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('checkbox', { name: mockBooknotes[0]!.id })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'ink1' })).toBeNull();
  });

  it('leaves selection mode when the sidebar switches to another book', () => {
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    rerender(<BooknoteView type='annotation' bookKey='book2' toc={[]} />);
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('keeps the list where it is when selection mode ends', () => {
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalled();
    scrollToIndexSpy.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('re-applies the auto-scroll to the nearest note when OverlayScrollbars initializes after the reading position arrives', () => {
    // Fresh open: BooknoteView mounts before the first relocate, so `progress`
    // (and thus the nearest cfi) has no reading position yet.
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The relocate arrives → the normal auto-scroll effect centers the nearest
    // note. The list is [h4, n4, h6, n6, h8, n8, h10, n10, h26, n26]; the
    // reading position is in the last chapter, so the nearest note is index 9.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    // Ignore that first scroll; we only care whether the OverlayScrollbars init
    // (which clobbers scrollTop) re-applies it instead of stranding the top.
    scrollToIndexSpy.mockClear();

    fireOverlayScrollbarsInitialized();

    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 9 }));
  });

  it('does not force a scroll on OverlayScrollbars init when there is no reading position', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    scrollToIndexSpy.mockClear();
    fireOverlayScrollbarsInitialized();

    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('positions Virtuoso natively on mount (without a racing scrollToIndex) when the reading position is already known', () => {
    // Switching to the panel while reading: the reading position is available at
    // mount. A scrollToIndex against the freshly mounted, unmeasured list no-ops
    // or wedges it into rendering nothing — so the panel must mount Virtuoso
    // already centered via initialTopMostItemIndex and the scroll effect must
    // skip its first jump.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    expect(capturedVirtuosoProps?.['initialTopMostItemIndex']).toEqual({
      index: 9,
      align: 'center',
    });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();

    // The deferred OverlayScrollbars init resets scrollTop; the re-apply then
    // restores the centered position (now that the rows have been measured).
    fireOverlayScrollbarsInitialized();
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 9 }));
  });

  it('jumps instantly (behavior auto) for a far scroll instead of animating it, like TOCView', () => {
    // 12 notes in distinct chapters → flat list [h, n, h, n, ...] of 24 rows;
    // the nearest note (last chapter) sits at index 23, far from the top.
    mockBooknotes = Array.from({ length: 12 }, (_, i) =>
      makeNote(`epubcfi(/6/${4 + i * 2}!/4/2:0)`),
    );

    // Reload-style: no reading position at mount, so initialTopMostItemIndex
    // does not handle it and the scroll effect performs the jump.
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    // distance (23 - 0) > 16 → instant jump, not a smooth animation.
    expect(scrollToIndexSpy).toHaveBeenCalledWith(
      expect.objectContaining({ index: 23, behavior: 'auto' }),
    );
    expect(scrollToIndexSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'smooth' }),
    );
  });

  it('does not scroll when the nearest note is already fully visible (#6423)', () => {
    // Open while reading chapter 6 → mounted centered on its note (index 3).
    mockProgress = { location: 'epubcfi(/6/6!/4/4:0)' };
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The note at index 7 (chapter 10) is rendered well inside the viewport.
    const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
    mockScroller.getBoundingClientRect = () => rect(0, 400);
    const row = document.createElement('div');
    row.setAttribute('data-index', '7');
    row.getBoundingClientRect = () => rect(200, 260);
    mockScroller.appendChild(row);

    // Clicking that note navigates the book there; the list must stay put.
    mockProgress = { location: 'epubcfi(/6/10!/4/6:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();

    // A note outside the viewport still gets scrolled into view.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 9 }));
  });

  it('still scrolls to a nearest note that is only partly visible', () => {
    mockProgress = { location: 'epubcfi(/6/6!/4/4:0)' };
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The note at index 7 straddles the bottom edge of the viewport.
    const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
    mockScroller.getBoundingClientRect = () => rect(0, 400);
    const row = document.createElement('div');
    row.setAttribute('data-index', '7');
    row.getBoundingClientRect = () => rect(380, 440);
    mockScroller.appendChild(row);

    mockProgress = { location: 'epubcfi(/6/10!/4/6:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 7 }));
  });
});
