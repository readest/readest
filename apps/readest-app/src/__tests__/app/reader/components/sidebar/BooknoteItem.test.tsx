import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BooknoteItem from '@/app/reader/components/sidebar/BooknoteItem';
import { BooknoteTimeProvider } from '@/app/reader/components/sidebar/BooknoteTime';
import { storeInk } from '@/services/handwriting/inkFile';
import { sameInkNotes } from '@/services/handwriting/persistence';
import { BookNote } from '@/types/book';
import type { FileSystem } from '@/types/system';
import { eventDispatcher } from '@/utils/event';
import { NOTE_PREFIX } from '@/types/view';

// vi.mock factories are hoisted above const initializers, so shared spies MUST
// come from vi.hoisted() — plain top-level consts throw "cannot access before
// initialization" when a factory references them.
const mocks = vi.hoisted(() => {
  const state = { booknotes: [] as { note: string; deletedAt?: number | null }[] };
  return {
    state,
    appService: { isMobile: false, isIOSApp: false },
    setNotebookVisible: vi.fn(),
    setNotebookActiveTab: vi.fn(),
    setNotebookEditAnnotation: vi.fn(),
    toast: vi.fn(),
    addAnnotation: vi.fn(),
    saveConfig: vi.fn(),
    // Mirrors the real store: `updateBooknotes` writes back whatever array
    // it's called with (production code now returns a new array from
    // `updateBooknoteNoteText` instead of mutating the existing one).
    updateBooknotes: vi.fn((_key: string, booknotes: typeof state.booknotes) => {
      state.booknotes = booknotes;
      return { booknotes: state.booknotes };
    }),
  };
});

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: mocks.setNotebookVisible,
    setNotebookActiveTab: mocks.setNotebookActiveTab,
    setNotebookEditAnnotation: mocks.setNotebookEditAnnotation,
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: mocks.appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { customHighlightColors: {} }, globalViewSettings: {} },
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getProgress: () => undefined,
    getView: () => null,
    getViewsById: () => [{ addAnnotation: mocks.addAnnotation }],
    getViewSettings: () => undefined,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => ({ booknotes: mocks.state.booknotes }),
    saveConfig: mocks.saveConfig,
    updateBooknotes: mocks.updateBooknotes,
  })),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));

dayjs.extend(relativeTime);

const makeItem = (overrides: Partial<BookNote> = {}): BookNote => ({
  id: 'note-1',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  text: 'highlighted words',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

const renderItem = (item: BookNote, inlineNoteEditing?: boolean) =>
  render(
    <BooknoteTimeProvider>
      <ul>
        <BooknoteItem bookKey='hash1-primary' item={item} inlineNoteEditing={inlineNoteEditing} />
      </ul>
    </BooknoteTimeProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.booknotes = [];
  mocks.appService.isIOSApp = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('BooknoteItem', () => {
  it.each([
    ['Bookmark', { type: 'bookmark' as const, style: undefined, color: undefined }],
    ['Highlight', {}],
    ['Highlight', { style: 'underline' as const }],
    ['Note', { note: 'my thought' }],
    ['Drawing', { type: 'ink' as const, style: undefined, color: undefined, text: '' }],
  ])('marks the item with a %s icon at its start', (kind, overrides) => {
    renderItem(makeItem(overrides));
    const badge = screen.getByRole('img', { name: kind });
    const item = badge.closest('li')!;
    // The badge leads the card: the note, or the quoted text, comes after it.
    const firstText = item.querySelector('.prose, .booknote-text')!;
    expect(
      badge.compareDocumentPosition(firstText) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows what was drawn on a page, but not marks that need their text', () => {
    const drawing = (ink: object) =>
      makeItem({
        type: 'ink',
        text: 'Page 3',
        ink: [
          {
            id: 's',
            color: '#1a1a1a',
            width: 0.01,
            points: [
              [0.1, 0.1],
              [0.2, 0.2],
            ],
            ...ink,
          },
        ],
      });
    renderItem(drawing({ page: 2 }));
    expect(document.querySelector('.booknote-text')!.textContent).toBe('Page 3');
    expect(document.querySelectorAll('svg path[stroke="#1a1a1a"]')).toHaveLength(1);
    cleanup();

    renderItem(drawing({ anchor: 'epubcfi(/6/4!/4/2/1:5)', shape: 'flow' }));
    expect(document.querySelectorAll('svg path[stroke="#1a1a1a"]')).toHaveLength(0);
  });

  it('refreshes the relative time every minute without remounting the item', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-20T10:00:00Z'));
    renderItem(makeItem({ type: 'bookmark', createdAt: Date.now() }));

    expect(screen.getByText('a few seconds ago')).toBeTruthy();
    act(() => vi.advanceTimersByTime(59_999));
    expect(screen.getByText('a few seconds ago')).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('a minute ago')).toBeTruthy();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText('2 minutes ago')).toBeTruthy();
  });

  it('shares one timer across items, cleans it up, and recalculates on reopening', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-20T10:00:00Z'));
    const item = makeItem({ type: 'bookmark', createdAt: Date.now() });
    const secondItem = makeItem({ id: 'note-2', createdAt: Date.now() });
    const { unmount } = render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem bookKey='hash1-primary' item={item} />
          <BooknoteItem bookKey='hash1-primary' item={secondItem} />
        </ul>
      </BooknoteTimeProvider>,
    );

    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getAllByText('a minute ago')).toHaveLength(2);
    unmount();
    expect(vi.getTimerCount()).toBe(0);

    act(() => vi.advanceTimersByTime(4 * 60_000));
    renderItem(item);
    expect(screen.getByText('5 minutes ago')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);
  });

  it('never opens the notebook when a noted item is clicked', () => {
    renderItem(makeItem({ note: 'my note' }));
    fireEvent.click(screen.getByText('highlighted words'));
    expect(mocks.setNotebookVisible).not.toHaveBeenCalled();
  });

  it('shows Add Note on a bare highlight and saves a new note inline', async () => {
    const item = makeItem();
    mocks.state.booknotes = [item];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Add Note' }));
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: 'fresh thought' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect(mocks.updateBooknotes).toHaveBeenCalledTimes(1);
    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('fresh thought');
    expect(saved.updatedAt).toBeGreaterThan(1000);
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
    expect(mocks.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ note: 'fresh thought', value: `${NOTE_PREFIX}${item.cfi}` }),
      false,
    );
  });

  it('whitespace-only draft saves an empty note', async () => {
    const item = makeItem();
    mocks.state.booknotes = [item];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Add Note' }));
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: '   ' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect(mocks.updateBooknotes).toHaveBeenCalledTimes(1);
    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('');
    expect(mocks.addAnnotation).not.toHaveBeenCalled();
  });

  it('clearing a note inline keeps the highlight and removes the bubble', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [item];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('');
    expect(saved.deletedAt).toBeUndefined();
    expect(mocks.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ value: `${NOTE_PREFIX}${item.cfi}` }),
      true,
    );
  });

  it('aborts the inline save when the record is gone (deleted by sync)', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'update' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('update');
    expect(mocks.updateBooknotes).not.toHaveBeenCalled();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
  });

  it('routes Edit to the notebook editor without inlineNoteEditing', () => {
    const item = makeItem({ note: 'my note' });
    renderItem(item);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(mocks.setNotebookEditAnnotation).toHaveBeenCalledWith(item);
    expect(mocks.setNotebookVisible).toHaveBeenCalledWith(true);
  });

  it('hides the edit affordance for bare highlights without inlineNoteEditing', () => {
    renderItem(makeItem());
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Note' })).toBeNull();
  });

  // iOS WebKit applies :hover at touchstart, so every scroll touch would
  // expand the card under the finger (#6568). Only a tap (focus) expands there.
  it('reveals the actions on hover except on iOS, where only focus does (#6568)', () => {
    const actionsClass = () =>
      screen.getByRole('button', { name: 'Delete' }).closest('.max-h-0')!.className;

    renderItem(makeItem());
    expect(actionsClass()).toContain('group-hover:max-h-8');
    expect(actionsClass()).toContain('group-focus-within:max-h-8');
    cleanup();

    mocks.appService.isIOSApp = true;
    renderItem(makeItem());
    expect(actionsClass()).not.toContain('group-hover');
    expect(actionsClass()).toContain('group-focus-within:max-h-8');
    expect(screen.getByRole('button', { name: 'Delete' }).className).not.toContain('group-hover');
  });

  // Both compare the notes they hold with the new list, note by note.
  it('deletes a drawing from its page and from its file (#9473)', async () => {
    const files = new Map<string, string>();
    const fs = {
      exists: async (path: string) => files.has(path),
      writeFile: async (path: string, _base: string, content: string) => {
        files.set(path, content);
      },
    } as unknown as FileSystem;
    const book = { hash: 'hash1' };
    const drawing = makeItem({ type: 'ink', text: 'Page 3', style: undefined, ink: [] });
    const onPage = [drawing];
    mocks.state.booknotes = [drawing];
    await storeInk(fs, book, { booknotes: onPage });

    renderItem(drawing);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const booknotes = mocks.state.booknotes as BookNote[];
    expect(booknotes[0]!.deletedAt).toBeGreaterThan(0);
    expect(sameInkNotes(booknotes, onPage), 'the page still shows it').toBe(false);
    await storeInk(fs, book, { booknotes });
    const [stored] = JSON.parse(files.get('hash1/ink.json')!).notes;
    expect(stored.deletedAt, 'the file still has it').toBe(booknotes[0]!.deletedAt);
  });

  it('in selection mode a tap on the card selects it instead of navigating (#6163)', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const onToggleSelection = vi.fn();
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem()}
            inlineNoteEditing
            onToggleSelection={onToggleSelection}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    fireEvent.click(screen.getByText('highlighted words'));
    expect(onToggleSelection).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggleSelection).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('in selection mode a link in a note selects the card without leaving the reader', () => {
    const onToggleSelection = vi.fn();
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem({ note: '[site](https://example.com)' })}
            onToggleSelection={onToggleSelection}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    expect(fireEvent.click(screen.getByRole('link', { name: 'site' }))).toBe(false);
    expect(onToggleSelection).toHaveBeenCalledTimes(1);
  });

  it('names the checkbox of an annotation with no text', () => {
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem({ text: '' })}
            onToggleSelection={vi.fn()}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    expect(screen.getByRole('checkbox', { name: 'Annotation' })).toBeTruthy();
  });

  it('long press on iOS focuses the card to reveal actions without navigating (#6568)', () => {
    vi.useFakeTimers();
    mocks.appService.isIOSApp = true;
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    renderItem(makeItem());
    const card = screen.getByText('highlighted words').closest('li')!;

    fireEvent.pointerDown(card, { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerUp(card, { pointerType: 'touch' });
    fireEvent.click(card);
    expect(document.activeElement).toBe(card);
    expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());

    // A plain tap afterwards still navigates.
    fireEvent.pointerDown(card, { pointerType: 'touch' });
    fireEvent.pointerUp(card, { pointerType: 'touch' });
    fireEvent.click(card);
    expect(dispatch).toHaveBeenCalledWith('navigate', expect.anything());
  });

  it('keyboard activation still navigates after a long press that was canceled (#6568)', () => {
    vi.useFakeTimers();
    mocks.appService.isIOSApp = true;
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    renderItem(makeItem());
    const card = screen.getByText('highlighted words').closest('li')!;

    fireEvent.pointerDown(card, { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerCancel(card, { pointerType: 'touch' });
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(dispatch).toHaveBeenCalledWith('navigate', expect.anything());
  });
});

it('keeps the inline draft through a failed save and closes only after retry succeeds (#6123)', async () => {
  const item = makeItem({ note: 'old note' });
  mocks.state.booknotes = [item];
  renderItem(item, true);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft to keep' } });
  let rejectSave!: (error: Error) => void;
  mocks.saveConfig.mockReturnValueOnce(
    new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    }),
  );
  const toast = vi.spyOn(eventDispatcher, 'dispatch');
  fireEvent.click(screen.getByText('Save'));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('draft to keep');
  fireEvent.click(screen.getByText('Save'));
  expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
  await act(async () => {
    rejectSave(new Error('disk full'));
  });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('draft to keep');
  expect(toast).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
  expect(mocks.state.booknotes[0]?.note).toBe('old note');
  expect(mocks.addAnnotation).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByText('Save'));
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  toast.mockRestore();
});

describe('BooknoteItem inline auto-save', () => {
  it('saves on blur when the draft changed', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [item];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited note' } });
    await act(async () => {
      fireEvent.blur(screen.getByRole('textbox'));
    });

    expect(mocks.updateBooknotes).toHaveBeenCalledTimes(1);
    expect((mocks.state.booknotes[0] as BookNote).note).toBe('edited note');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('does not save on blur when unchanged, and Cancel discards edits', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [item];
    renderItem(item, true);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await act(async () => {
      fireEvent.blur(screen.getByRole('textbox'));
    });
    expect(mocks.updateBooknotes).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited note' } });
    fireEvent.blur(screen.getByRole('textbox'), { relatedTarget: screen.getByText('Cancel') });
    fireEvent.click(screen.getByText('Cancel'));

    expect(mocks.updateBooknotes).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
