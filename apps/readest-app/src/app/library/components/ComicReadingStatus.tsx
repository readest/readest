import { useState } from 'react';
import { MdChecklist } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { withReadingStatus } from '../utils/libraryUtils';

export default function ComicReadingStatus({ books }: { books: Book[] }) {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<
    Pick<Book, 'hash' | 'readingStatus' | 'readingStatusUpdatedAt'>[]
  >([]);
  const first = books.findIndex((book) => book.hash === from);
  const last = books.findIndex((book) => book.hash === to);
  const status = unread ? 'unread' : 'finished';
  const current = getBookshelfField('status')!;
  const range =
    first < 0 || last < first
      ? []
      : books.slice(first, last + 1).filter((book) => current.read(book) !== status);

  const apply = async () => {
    const { getBookByHash, updateBooks } = useLibraryStore.getState();
    const changes = undo.length
      ? undo.flatMap((entry) => {
          const book = getBookByHash(entry.hash);
          if (
            !book ||
            book.deletedAt ||
            book.readingStatusUpdatedAt !== entry.readingStatusUpdatedAt
          )
            return [];
          return [withReadingStatus(book, entry.readingStatus)];
        })
      : range.map((book) => withReadingStatus(book, status));
    setBusy(true);
    try {
      await updateBooks(envConfig, changes);
      setUndo(
        undo.length
          ? []
          : changes.map(({ hash, readingStatusUpdatedAt }, i) => ({
              hash,
              readingStatusUpdatedAt,
              readingStatus: range[i]!.readingStatus,
            })),
      );
    } catch {
      eventDispatcher.dispatch('toast', { message: _('Failed to save'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type='button'
        className='btn btn-ghost eink-bordered min-h-11'
        title={_('Reading status')}
        onClick={() => {
          setFrom(books[0]!.hash);
          setTo(books[0]!.hash);
          setUndo([]);
          setOpen(true);
        }}
      >
        <MdChecklist aria-hidden className='size-5 shrink-0' />
        {_('Reading status')}
      </button>
      {open && (
        <Dialog
          isOpen
          onClose={() => setOpen(false)}
          title={_('Reading status')}
          dismissible={!busy}
          boxClassName='h-auto! max-h-[85%]! sm:w-[420px]! [&_.dialog-header_button]:size-11!'
        >
          <div className='comic-range flex flex-col gap-3 px-2 pb-3'>
            {undo.length > 0 && (
              <span>
                {unread ? _('Unread') : _('Finished')} · {undo.length}
              </span>
            )}
            {undo.length === 0 && (
              <>
                <select
                  aria-label={_('Reading status')}
                  className='select min-h-11 w-full'
                  value={status}
                  onChange={(e) => setUnread(e.target.value === 'unread')}
                >
                  <option value='finished'>{_('Mark as Finished')}</option>
                  <option value='unread'>{_('Mark as Unread')}</option>
                </select>
                {[from, to].map((hash, i) => (
                  <label key={i} className='flex flex-col gap-1'>
                    {i ? _('To') : _('From')}
                    <select
                      className='select min-h-11 w-full'
                      value={hash}
                      onChange={(e) => (i ? setTo(e.target.value) : setFrom(e.target.value))}
                    >
                      {books.map((book) => (
                        <option key={book.hash} value={book.hash}>
                          {book.title}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </>
            )}
            <button
              type='button'
              className='btn bg-base-200 text-base-content hover:bg-base-300 eink-bordered min-h-11'
              disabled={busy || (!undo.length && !range.length)}
              onClick={apply}
            >
              {undo.length
                ? _('Undo') + ' (' + undo.length + ')'
                : _('Set status for {{count}} book(s)', { count: range.length })}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
