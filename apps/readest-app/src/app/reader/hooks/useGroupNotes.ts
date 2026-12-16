import { useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useGroupNotesStore } from '@/store/groupNotesStore';
import type { FoliateView } from '@/types/view';
import {
  clearGroupNotes,
  drawGroupNotes,
  drawGroupNotesInSection,
} from '../utils/groupAnnotations';

/**
 * Loads what the reader's reading groups highlighted in this book and draws it
 * in the text. Reloads when the window comes back into view, which is when a
 * fellow member is most likely to have added something.
 */
export const useGroupNotes = (bookKey: string, view: FoliateView | null) => {
  const { user } = useAuth();
  const bookHash = useBookDataStore((s) => s.getBookData(bookKey)?.book?.hash);
  const data = useGroupNotesStore((s) => s.byBook[bookKey]?.data);
  const showInText = useGroupNotesStore((s) => s.showInText);
  const drawnRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user || !bookHash) return;
    const { loadGroupNotes, clearGroupNotes: forget } = useGroupNotesStore.getState();
    void loadGroupNotes(bookKey, bookHash);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadGroupNotes(bookKey, bookHash);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      forget(bookKey);
    };
  }, [user, bookKey, bookHash]);

  useEffect(() => {
    if (!view) return;
    const notes = showInText ? (data?.notes ?? []) : [];
    // Nothing drawn and nothing to draw: a reader in no group pays nothing.
    if (!notes.length && !drawnRef.current.size) return;
    clearGroupNotes(view, drawnRef.current);
    drawnRef.current = new Set(drawGroupNotes(view, notes));
    if (!notes.length) return;

    // Sections rendered later get theirs as their overlayer is created.
    // Foliate fires create-overlay before it attaches the overlayer to the
    // section, so draw once that synchronous attach has run.
    let active = true;
    const onCreateOverlay = (event: Event) => {
      const { index } = (event as CustomEvent<{ index: number }>).detail;
      queueMicrotask(() => {
        if (!active) return;
        for (const value of drawGroupNotesInSection(view, notes, index)) {
          drawnRef.current.add(value);
        }
      });
    };
    view.addEventListener('create-overlay', onCreateOverlay);
    return () => {
      active = false;
      view.removeEventListener('create-overlay', onCreateOverlay);
    };
  }, [view, data, showInText]);
};
