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
  /** The book it was clicked in: a note keeps its id under another hash of the book. */
  focusedBookKey: string | null;
  loadGroupNotes: (bookKey: string, bookHash: string) => Promise<void>;
  clearGroupNotes: (bookKey: string) => void;
  setShowInText: (show: boolean) => void;
  setFocusedNoteValue: (value: string | null, bookKey?: string | null) => void;
}

// Bumped by every load and clear of a book, so a response that comes back
// after the book was cleared (the reader closed it, or signed into another
// account) or reloaded is dropped. Kept outside the entries, which a clear removes.
const generations = new Map<string, number>();
const nextGeneration = (bookKey: string) => {
  const generation = (generations.get(bookKey) ?? 0) + 1;
  generations.set(bookKey, generation);
  return generation;
};
// Books asked to load again while a load was in flight, e.g. right after
// being added to a group: the in-flight response may predate that.
const reloadRequested = new Set<string>();

export const useGroupNotesStore = create<GroupNotesState>((set, get) => ({
  byBook: {},
  showInText: true,
  focusedNoteValue: null,
  focusedBookKey: null,
  loadGroupNotes: async (bookKey, bookHash) => {
    const current = get().byBook[bookKey];
    if (current?.loading) {
      reloadRequested.add(bookKey);
      return;
    }
    const generation = nextGeneration(bookKey);
    set((s) => ({
      byBook: {
        ...s.byBook,
        [bookKey]: { data: current?.data ?? null, loading: true, error: null },
      },
    }));
    try {
      const data = await getGroupNotes(bookHash);
      if (generations.get(bookKey) !== generation) return;
      set((s) => ({ byBook: { ...s.byBook, [bookKey]: { data, loading: false, error: null } } }));
    } catch (e) {
      if (generations.get(bookKey) !== generation) return;
      const error = e instanceof Error ? e.message : String(e);
      set((s) => ({
        byBook: { ...s.byBook, [bookKey]: { data: current?.data ?? null, loading: false, error } },
      }));
    }
    if (reloadRequested.delete(bookKey)) void get().loadGroupNotes(bookKey, bookHash);
  },
  clearGroupNotes: (bookKey) => {
    nextGeneration(bookKey);
    reloadRequested.delete(bookKey);
    set((s) => {
      const { [bookKey]: _, ...rest } = s.byBook;
      return { byBook: rest };
    });
  },
  setShowInText: (show) => set({ showInText: show }),
  setFocusedNoteValue: (value, bookKey = null) =>
    set({ focusedNoteValue: value, focusedBookKey: value ? bookKey : null }),
}));
