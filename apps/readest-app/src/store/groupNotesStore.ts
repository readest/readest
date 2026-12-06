import { create } from 'zustand';
import { getGroupNotes } from '@/libs/readingGroups';
import type { GroupNotesResponse } from '@/types/readingGroup';

interface BookGroupNotes {
  data: GroupNotesResponse | null;
  loading: boolean;
  error: string | null;
}

interface GroupNotesState {
  byBook: Record<string, BookGroupNotes>;
  /** Whether the group's highlights are drawn in the text. */
  showInText: boolean;
  /** The overlay key of a highlight clicked in the text, for the list to scroll to. */
  focusedNoteValue: string | null;
  loadGroupNotes: (bookKey: string, bookHash: string) => Promise<void>;
  clearGroupNotes: (bookKey: string) => void;
  setShowInText: (show: boolean) => void;
  setFocusedNoteValue: (value: string | null) => void;
}

export const useGroupNotesStore = create<GroupNotesState>((set, get) => ({
  byBook: {},
  showInText: true,
  focusedNoteValue: null,
  loadGroupNotes: async (bookKey, bookHash) => {
    const current = get().byBook[bookKey];
    if (current?.loading) return;
    set((s) => ({
      byBook: {
        ...s.byBook,
        [bookKey]: { data: current?.data ?? null, loading: true, error: null },
      },
    }));
    try {
      const data = await getGroupNotes(bookHash);
      set((s) => ({ byBook: { ...s.byBook, [bookKey]: { data, loading: false, error: null } } }));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      set((s) => ({
        byBook: { ...s.byBook, [bookKey]: { data: current?.data ?? null, loading: false, error } },
      }));
    }
  },
  clearGroupNotes: (bookKey) =>
    set((s) => {
      const { [bookKey]: _, ...rest } = s.byBook;
      return { byBook: rest };
    }),
  setShowInText: (show) => set({ showInText: show }),
  setFocusedNoteValue: (value) => set({ focusedNoteValue: value }),
}));
