import React from 'react';
import { createPortal } from 'react-dom';
import { Book } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { isVirtualOPDSBook } from '@/services/opds/virtualBook';
import BookDetailModal, { BookDetailModalProps } from './BookDetailModal';
import BookDetailPanel from './BookDetailPanel';

type BookDetailsProps = Omit<BookDetailModalProps, 'book' | 'isOpen'> & {
  book: Book | null;
};

/**
 * The library's Book Details: a dialog, or pinned into the sidebar's panel
 * (#7908). One instance serves both, so pinning or unpinning keeps an edit.
 */
const BookDetails: React.FC<BookDetailsProps> = ({ book, isPinned, panel, ...props }) => {
  const _ = useTranslation();
  // Beside the shelf, the book can be deleted from it while shown here.
  const isOnShelf = useLibraryStore((state) =>
    book && isVirtualOPDSBook(book)
      ? state.currentBookshelf.some((item) => item.hash === book.hash)
      : state.library.some((item) => item.hash === book?.hash && !item.deletedAt),
  );
  const firstShelfBook = useLibraryStore((state) => state.currentBookshelf[0]);
  // Pinned, the panel shows the book picked, or with none the shelf's first.
  const shown = isPinned ? (book && isOnShelf ? book : firstShelfBook) : book;
  if (!shown) {
    if (!isPinned || !panel) return null;
    const { onTogglePin } = props;
    return createPortal(
      <BookDetailPanel title={_('Book Details')} onTogglePin={onTogglePin && (() => onTogglePin())}>
        <p className='mt-8 text-center text-sm'>{_('Select a book to see its details')}</p>
      </BookDetailPanel>,
      panel,
    );
  }
  // Keyed by book: an edit, a delete confirmation or a slow file read stays
  // with the book it began on as the reader taps through the shelf.
  return (
    <BookDetailModal
      key={shown.hash}
      book={shown}
      isOpen
      isPinned={isPinned}
      panel={panel}
      {...props}
    />
  );
};

export default BookDetails;
