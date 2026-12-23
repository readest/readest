import { useState } from 'react';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { withReadingStatus } from '../utils/libraryUtils';

export default function ComicReadingStatus({
  books,
  onClose,
}: {
  books: Book[];
  onClose: () => void;
}) {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [from, setFrom] = useState(books[0]!.hash);
  const [to, setTo] = useState(books[0]!.hash);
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
    setBusy(true);
    try {
      const service = await envConfig.getAppService();
      const entries = undo.length ? undo : range;
      // Publish only a successful write. Recheck concurrent edits before publishing.
      for (;;) {
        const { getBookByHash, updateBooks, library } = useLibraryStore.getState();
        const changes = new Map<string, Book>();
        for (const entry of entries) {
          const book = getBookByHash(entry.hash);
          if (
            !book ||
            book.deletedAt ||
            book.readingStatusUpdatedAt !== entry.readingStatusUpdatedAt
          )
            continue;
          changes.set(
            book.hash,
            withReadingStatus(book, undo.length ? entry.readingStatus : status),
          );
        }
        if (changes.size) {
          await service.saveLibraryBooks(
            library.map((book) => changes.get(book.hash) ?? book),
            {
              throwOnFailure: true,
            },
          );
          if (useLibraryStore.getState().library !== library) continue;
          await updateBooks(envConfig, [...changes.values()], { skipSave: true });
        }
        if (undo.length) return onClose();
        setUndo(
          range.flatMap(({ hash, readingStatus }) => {
            const changed = changes.get(hash);
            return changed
              ? [{ hash, readingStatus, readingStatusUpdatedAt: changed.readingStatusUpdatedAt }]
              : [];
          }),
        );
        break;
      }
    } catch {
      eventDispatcher.dispatch('toast', { message: _('Failed to save'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={() => !busy && onClose()}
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
              disabled={busy}
              aria-label={_('Reading status')}
              className='select eink-bordered min-h-11 w-full'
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
                  disabled={busy}
                  className='select eink-bordered min-h-11 w-full'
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
          className='btn btn-contrast min-h-11 disabled:opacity-50'
          disabled={busy || (!undo.length && !range.length)}
          onClick={apply}
        >
          {undo.length
            ? _('Undo') + ' (' + undo.length + ')'
            : _('Set status for {{count}} book(s)', { count: range.length })}
        </button>
      </div>
    </Dialog>
  );
}
