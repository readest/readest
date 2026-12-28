import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { Book } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { isAudiobook } from '@/utils/audiobook';
import { holdScreen } from '@/utils/holdScreen';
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
 *
 * In e-ink mode `opening` is true from the tap until the reader replaces the
 * shelf: those devices are slow to open a book and show nothing meanwhile.
 */
export const useBookTap = (
  openBook: (book: Book) => Promise<boolean>,
  showDetails: (book: Book) => void,
) => {
  const { settings } = useSettingsStore();
  const isEink = !!settings.globalViewSettings?.isEink;
  const [opening, setOpening] = useState(false);
  const lastTapRef = useRef<{ hash: string; time: number } | null>(null);

  const open = useCallback(
    async (book: Book) => {
      if (!isEink) {
        void openBook(book);
        return;
      }
      // A repeated tap: the first one is still opening the book.
      if (opening) return;
      setOpening(true);
      // Loading the reader blocks painting, so the badge has to be painted first.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      let leaving = false;
      try {
        leaving = await openBook(book);
        if (leaving && !isAudiobook(book)) holdScreen();
      } finally {
        if (!leaving) setOpening(false);
      }
    },
    [isEink, opening, openBook],
  );

  const tapBook = useCallback(
    (book: Book, byKey?: boolean) => {
      if (byKey || !isBookDetailsPinned(settings)) {
        void open(book);
        return;
      }
      const now = Date.now();
      const last = lastTapRef.current;
      if (last?.hash === book.hash && now - last.time < DOUBLE_TAP_MS) {
        lastTapRef.current = null;
        void open(book);
      } else {
        lastTapRef.current = { hash: book.hash, time: now };
        showDetails(book);
      }
    },
    [settings, open, showDetails],
  );

  return { tapBook, opening };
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
