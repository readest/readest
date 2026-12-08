import React from 'react';
import { Book } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import BookDetailModal, { BookDetailModalProps } from './BookDetailModal';
import BookDetailPanel from './BookDetailPanel';

type BookDetailSidebarProps = Omit<BookDetailModalProps, 'book' | 'isOpen' | 'isPinned'> & {
  book: Book | null;
};

/** Book Details pinned beside the library shelf (#7908), showing the last book tapped. */
const BookDetailSidebar: React.FC<BookDetailSidebarProps> = ({ book, ...props }) => {
  const _ = useTranslation();
  // Beside the shelf, the book can be deleted from it while shown here.
  const isOnShelf = useLibraryStore((state) =>
    state.library.some((item) => item.hash === book?.hash && !item.deletedAt),
  );
  if (!book || !isOnShelf) {
    return (
      <BookDetailPanel title={_('Book Details')} onTogglePin={props.onTogglePin}>
        <p className='mt-8 text-center text-sm'>{_('Select a book to see its details')}</p>
      </BookDetailPanel>
    );
  }
  // Keyed by book: an edit, a delete confirmation or a slow file read stays
  // with the book it began on as the reader taps through the shelf.
  return <BookDetailModal key={book.hash} book={book} isOpen isPinned {...props} />;
};

export default BookDetailSidebar;
