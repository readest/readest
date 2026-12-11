import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useGroupNotesStore } from '@/store/groupNotesStore';
import type { SharedGroupNote } from '@/types/readingGroup';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
const viewSettings = vi.hoisted(() => ({ isEink: false }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) =>
    select({ getView: () => null, getViewSettings: () => viewSettings }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: unknown) => unknown) =>
    select({ getBookData: () => ({ book: { hash: 'hash' } }) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalReadSettings: { customHighlightColors: {} } } }),
}));

import GroupNotesView from '@/app/reader/components/notebook/GroupNotesView';

// jsdom has no layout; the focused card scrolls itself into view.
Element.prototype.scrollIntoView = vi.fn();

const note = (userId: string, id: string, text: string): SharedGroupNote => ({
  userId,
  id,
  type: 'annotation',
  cfi: `epubcfi(/6/4!/4/2,/1:0,/1:${id.length + 1})`,
  text,
  note: '',
  createdAt: 0,
  updatedAt: 0,
});

afterEach(() => {
  cleanup();
  viewSettings.isEink = false;
  useGroupNotesStore.setState({ byBook: {}, focusedNoteValue: null });
});

describe('GroupNotesView', () => {
  it('shows a highlight clicked in the text even while filtered to another member', () => {
    useGroupNotesStore.setState({
      byBook: {
        book: {
          data: {
            groups: [{ id: 'g', name: 'Club' }],
            members: [
              { userId: 'bia', displayName: 'Bia', groupIds: ['g'] },
              { userId: 'caio', displayName: 'Caio', groupIds: ['g'] },
            ],
            notes: [note('bia', 'b1', 'Bia passage'), note('caio', 'c1', 'Caio passage')],
          },
          loading: false,
          error: null,
        },
      },
    });
    render(<GroupNotesView bookKey='book' />);
    fireEvent.change(screen.getByLabelText('Filter by member'), { target: { value: 'caio' } });
    expect(screen.queryByText('Bia passage')).toBeNull();

    act(() => useGroupNotesStore.getState().setFocusedNoteValue('group-note:bia:b1'));

    expect(screen.getByText('Bia passage')).toBeTruthy();
  });

  it('keeps the note focused in the next book when the previous book’s list goes away', () => {
    const bookData = (userId: string, id: string, text: string) => ({
      data: {
        groups: [{ id: 'g', name: 'Club' }],
        members: [{ userId, displayName: userId, groupIds: ['g'] }],
        notes: [note(userId, id, text)],
      },
      loading: false,
      error: null,
    });
    useGroupNotesStore.setState({
      byBook: { a: bookData('bia', 'a1', 'In A'), b: bookData('caio', 'b1', 'In B') },
    });
    const { rerender } = render(<GroupNotesView key='a' bookKey='a' />);

    // A highlight clicked in book B focuses its note, then the Notebook switches to B.
    act(() => useGroupNotesStore.getState().setFocusedNoteValue('group-note:caio:b1', 'b'));
    rerender(<GroupNotesView key='b' bookKey='b' />);

    expect(useGroupNotesStore.getState().focusedNoteValue).toBe('group-note:caio:b1');
  });

  it('keeps the next book focused on a note both books share by id', () => {
    // One note synced under two hashes of the same book keeps its id in both.
    const entry = {
      data: {
        groups: [{ id: 'g', name: 'Club' }],
        members: [{ userId: 'bia', displayName: 'bia', groupIds: ['g'] }],
        notes: [note('bia', 'x1', 'Shared passage')],
      },
      loading: false,
      error: null,
    };
    useGroupNotesStore.setState({ byBook: { a: entry, b: entry } });
    const { rerender } = render(<GroupNotesView key='a' bookKey='a' />);

    act(() => useGroupNotesStore.getState().setFocusedNoteValue('group-note:bia:x1', 'b'));
    rerender(<GroupNotesView key='b' bookKey='b' />);

    expect(useGroupNotesStore.getState().focusedNoteValue).toBe('group-note:bia:x1');
  });

  it('clears its own focused note when it goes away', () => {
    useGroupNotesStore.setState({
      byBook: {
        a: {
          data: {
            groups: [{ id: 'g', name: 'Club' }],
            members: [{ userId: 'bia', displayName: 'Bia', groupIds: ['g'] }],
            notes: [note('bia', 'a1', 'In A')],
          },
          loading: false,
          error: null,
        },
      },
    });
    const { unmount } = render(<GroupNotesView bookKey='a' />);
    act(() => useGroupNotesStore.getState().setFocusedNoteValue('group-note:bia:a1', 'a'));
    unmount();
    expect(useGroupNotesStore.getState().focusedNoteValue).toBeNull();
  });

  it('shows everyone again when the member it was filtered to leaves', () => {
    const entry = (members: string[]) => ({
      data: {
        groups: [{ id: 'g', name: 'Club' }],
        members: members.map((m) => ({ userId: m, displayName: m, groupIds: ['g'] })),
        notes: members.map((m) => note(m, `${m}1`, `${m} passage`)),
      },
      loading: false,
      error: null,
    });
    useGroupNotesStore.setState({ byBook: { book: entry(['bia', 'caio']) } });
    render(<GroupNotesView bookKey='book' />);
    fireEvent.change(screen.getByLabelText('Filter by member'), { target: { value: 'bia' } });

    act(() => useGroupNotesStore.setState({ byBook: { book: entry(['caio']) } }));

    expect(screen.getByText('caio passage')).toBeTruthy();
    expect((screen.getByLabelText('Filter by member') as HTMLSelectElement).value).toBe('');
  });

  it('does not spin the refresh icon on e-ink', () => {
    viewSettings.isEink = true;
    useGroupNotesStore.setState({ byBook: { book: { data: null, loading: true, error: null } } });
    render(<GroupNotesView bookKey='book' />);
    const icon = screen.getByLabelText('Refresh').querySelector('svg')!;
    expect(icon.getAttribute('class') ?? '').not.toContain('animate-spin');
  });

  it('spins the refresh icon while loading elsewhere, unless motion is reduced', () => {
    useGroupNotesStore.setState({ byBook: { book: { data: null, loading: true, error: null } } });
    render(<GroupNotesView bookKey='book' />);
    const cls = screen.getByLabelText('Refresh').querySelector('svg')!.getAttribute('class') ?? '';
    expect(cls).toContain('animate-spin');
    expect(cls).toContain('motion-reduce:animate-none');
  });
});
