import { useCallback, useRef, useSyncExternalStore } from 'react';
import { Book } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { MIN_BOOK_DETAILS_WIDTH, MIN_SHELF_WIDTH } from '@/components/metadata/BookDetailSidebar';

// The first tap already shows the details, so a generous window costs nothing.
const DOUBLE_TAP_MS = 500;

/** Book Details pins beside the shelf only on a window wide enough for both. */
export const canPinBookDetails = () =>
  window.innerWidth >= MIN_BOOK_DETAILS_WIDTH + MIN_SHELF_WIDTH;

/** canPinBookDetails for rendering: the library mounts or drops the panel as the window crosses the width. */
export const useCanPinBookDetails = () =>
  useSyncExternalStore(
    (onChange) => {
      window.addEventListener('resize', onChange);
      return () => window.removeEventListener('resize', onChange);
    },
    canPinBookDetails,
    () => false,
  );

export const isBookDetailsPinned = (settings: SystemSettings) =>
  !!settings.libraryBookDetailsPinned && canPinBookDetails();

/**
 * A tap on a book opens it. With Book Details pinned (#7908), a tap shows the
 * book there instead and a second tap on it opens it. A key always opens it:
 * the focus that reached the book already shows it (useBookFocus).
 */
export const useBookTap = (openBook: (book: Book) => void, showDetails: (book: Book) => void) => {
  const { settings } = useSettingsStore();
  const lastTapRef = useRef<{ hash: string; time: number } | null>(null);

  return useCallback(
    (book: Book, byKey?: boolean) => {
      if (byKey || !isBookDetailsPinned(settings)) {
        openBook(book);
        return;
      }
      const now = Date.now();
      const last = lastTapRef.current;
      if (last?.hash === book.hash && now - last.time < DOUBLE_TAP_MS) {
        lastTapRef.current = null;
        openBook(book);
      } else {
        lastTapRef.current = { hash: book.hash, time: now };
        showDetails(book);
      }
    },
    [settings, openBook, showDetails],
  );
};

/**
 * With Book Details pinned, a book that Tab or an arrow key moves to shows
 * there. A click shows it through the tap. Focus coming back from the panel
 * leaves it, so Shift+Tab out of an edit doesn't drop the edit.
 */
export const useBookFocus = (showDetails: (book: Book) => void) => {
  const { settings } = useSettingsStore();
  return (event: React.FocusEvent<HTMLElement>, book: Book) => {
    const from = event.relatedTarget as Element | null;
    if (
      event.target === event.currentTarget &&
      event.currentTarget.matches(':focus-visible') &&
      !from?.closest('aside') &&
      isBookDetailsPinned(settings)
    )
      showDetails(book);
  };
};
