import clsx from 'clsx';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck } from 'react-icons/md';
import { withReadingStatus } from '@/app/library/utils/libraryUtils';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import type { FoliateView } from '@/types/view';
import { formatTitle } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { getDirFromUILanguage } from '@/utils/rtl';

/**
 * The page after a book's last one, or the end of the strip when scrolled,
 * where the reader finishes the book. The renderer gives it its place, and the
 * reading position stays on the last page of the text.
 */
export default function BookEndPage({
  bookKey,
  view,
  hasTexture,
}: {
  bookKey: string;
  view: FoliateView | null;
  hasTexture: boolean;
}) {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const bookHash = bookKey.split('-')[0]!;
  const book = useLibraryStore((s) => s.getBookByHash(bookHash));
  const updateBook = useLibraryStore((s) => s.updateBook);
  // Readest Lite's engine has no slots, and would draw this below the book.
  const hasPage = !!book && 'assignedSlot' in Element.prototype;
  const isFinished = book?.readingStatus === 'finished';

  useEffect(() => {
    view?.renderer?.toggleAttribute('end-page', hasPage);
  }, [view, hasPage]);

  // A page turn can show a picture of this page taken before.
  useEffect(() => {
    eventDispatcher.dispatch('end-page-changed', { bookKey });
  }, [bookKey, isFinished]);

  if (!view || !hasPage) return null;

  const finish = async () => {
    // The button goes, and the focus with it.
    view.renderer.focusView?.();
    try {
      await updateBook(envConfig, withReadingStatus(book, 'finished'));
    } catch (error) {
      console.error('Failed to save a finished book', error);
    }
  };

  return createPortal(
    <div
      slot='end-page'
      dir={getDirFromUILanguage()}
      className={clsx(
        'text-base-content flex h-full flex-col items-center justify-center px-6 py-16 text-center select-none',
        // The pages let a texture through, and so does this one.
        !hasTexture && 'bg-base-100',
      )}
    >
      <h2 className='text-2xl font-semibold'>{_('End of book')}</h2>
      <p dir='auto' className='text-base-content/70 mt-2 line-clamp-2 max-w-md'>
        {formatTitle(book.title)}
      </p>
      <div role='status' className='mt-8 flex h-11 items-center gap-1'>
        {isFinished ? (
          <>
            <MdCheck aria-hidden className='h-5 w-5' />
            {_('Finished')}
          </>
        ) : (
          <button
            type='button'
            className='btn btn-contrast h-11 min-h-11 px-8'
            onClick={(event) => {
              // A tap on the page itself turns it.
              event.stopPropagation();
              void finish();
            }}
          >
            {_('Finish')}
          </button>
        )}
      </div>
    </div>,
    view,
  );
}
