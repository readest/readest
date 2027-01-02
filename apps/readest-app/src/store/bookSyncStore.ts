import { create } from 'zustand';

export interface BookSync {
  /** Requests in flight for this book. */
  pending: number;
  /** Error from the current or last batch of overlapping requests; a new batch clears it. */
  lastError: string | null;
}

/** Process-local sync health per open book, for the reader's sync row. */
export interface BookSyncState {
  byBook: Record<string, BookSync>;
  begin: (bookKey: string) => void;
  end: (bookKey: string, error: string | null) => void;
}

const IDLE: BookSync = { pending: 0, lastError: null };

export const createBookSyncStore = () =>
  create<BookSyncState>((set) => ({
    byBook: {},
    begin: (bookKey) =>
      set((s) => {
        const prev = s.byBook[bookKey] ?? IDLE;
        const next = { pending: prev.pending + 1, lastError: prev.pending ? prev.lastError : null };
        return { byBook: { ...s.byBook, [bookKey]: next } };
      }),
    end: (bookKey, error) =>
      set((s) => {
        const prev = s.byBook[bookKey] ?? IDLE;
        const next = { pending: Math.max(0, prev.pending - 1), lastError: error ?? prev.lastError };
        return { byBook: { ...s.byBook, [bookKey]: next } };
      }),
  }));

export type BookSyncStore = ReturnType<typeof createBookSyncStore>;

export const useBookOrbitSyncStore = createBookSyncStore();
export const useGrimmorySyncStore = createBookSyncStore();
