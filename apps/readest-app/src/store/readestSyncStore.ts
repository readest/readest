import { create } from 'zustand';

interface ReadestBookSync {
  /** Pulls and pushes in flight for this book. */
  pending: number;
  /** Error from the current or last batch of overlapping requests; a new batch clears it. */
  lastError: string | null;
  /** When a request last succeeded, also one that found nothing new, or 0. */
  lastSyncedAt: number;
}

/** Process-local Readest Cloud health per open book, for the reader's sync row. */
interface ReadestSyncState {
  byBook: Record<string, ReadestBookSync>;
  begin: (bookKey: string) => void;
  end: (bookKey: string, error: string | null) => void;
}

const IDLE: ReadestBookSync = { pending: 0, lastError: null, lastSyncedAt: 0 };

export const useReadestSyncStore = create<ReadestSyncState>((set) => ({
  byBook: {},
  begin: (bookKey) =>
    set((s) => {
      const prev = s.byBook[bookKey] ?? IDLE;
      const next = {
        ...prev,
        pending: prev.pending + 1,
        lastError: prev.pending ? prev.lastError : null,
      };
      return { byBook: { ...s.byBook, [bookKey]: next } };
    }),
  end: (bookKey, error) =>
    set((s) => {
      const prev = s.byBook[bookKey] ?? IDLE;
      const next = {
        pending: Math.max(0, prev.pending - 1),
        lastError: error ?? prev.lastError,
        lastSyncedAt: error ? prev.lastSyncedAt : Date.now(),
      };
      return { byBook: { ...s.byBook, [bookKey]: next } };
    }),
}));
