import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useGroupNotesStore } from '@/store/groupNotesStore';
import type { SharedGroupNote } from '@/types/readingGroup';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) => select({ getView: () => null }),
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
});
