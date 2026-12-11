import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MdCallMerge, MdOutlineDelete } from 'react-icons/md';
import { BoxedList, NavigationRow, SettingsRow } from '@/components/settings/primitives';
import { useTranslation } from '@/hooks/useTranslation';
import type { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { BookStats, StatBook } from '@/types/statistics';
import BookStatsDeleteAlert from './BookStatsDeleteAlert';
import BookStatsMergeDialog from './BookStatsMergeDialog';
import { toStatBook, useBookStatsEntries } from './bookStatsEntries';

interface BookStatsListProps {
  db: StatisticsDb;
  /** The list is read again whenever this changes, e.g. after the dialog's pull. */
  reloadKey: unknown;
  /** Called after the entries changed, so totals can be read again. */
  onChange: () => void;
  /** Entries are checked to merge or delete several at once (#7812). */
  selecting: boolean;
  /** Called once a merge or deletion of the checked entries is done. */
  onSelectingDone: () => void;
  /** Opens a book's own page, where it can be merged or deleted. */
  onOpen: (book: BookStats) => void;
  /** The book whose page was just left: its row takes focus once listed. */
  returnTo?: string;
}

/**
 * Every book in the statistics, most recently read first. Each opens its own
 * page; several can be checked and merged or deleted at once (#7812).
 */
const BookStatsList: React.FC<BookStatsListProps> = ({
  db,
  reloadKey,
  onChange,
  selecting,
  onSelectingDone,
  onOpen,
  returnTo,
}) => {
  const _ = useTranslation();
  const [books, setBooks] = useState<BookStats[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { describe } = useBookStatsEntries();
  // the checked entries offered to merge
  const [merging, setMerging] = useState<BookStats[] | null>(null);
  const [deleting, setDeleting] = useState<StatBook[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  // Entering or leaving selection starts over.
  useEffect(() => setChecked(new Set()), [selecting]);

  const load = useCallback(() => {
    db.getBookStats()
      .then((loaded) => {
        setBooks(loaded);
        setFailed(false);
      })
      .catch((err) => {
        console.error('Failed to load book statistics:', err);
        setFailed(true);
      });
  }, [db]);

  useEffect(load, [load, reloadKey]);

  // The page left is known as the list mounts; its row takes focus once listed.
  const listRef = useRef<HTMLDivElement>(null);
  const [focusOnLoad, setFocusOnLoad] = useState(returnTo);
  useEffect(() => {
    if (!books || !focusOnLoad) return;
    setFocusOnLoad(undefined);
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-setting-id="stats.book.${focusOnLoad}"]`,
    );
    row?.focus();
    row?.scrollIntoView?.({ block: 'center' });
  }, [books, focusOnLoad]);

  if (failed) {
    return (
      <p className='text-base-content/70 py-10 text-center'>
        {_('Failed to load reading statistics')}
      </p>
    );
  }
  if (!books) return null;
  if (books.length === 0) {
    return (
      <p className='text-base-content/70 py-10 text-center'>{_('No reading statistics yet')}</p>
    );
  }

  const done = () => {
    setMerging(null);
    onSelectingDone();
    load();
    onChange();
  };
  const dialogs = (
    <>
      {merging && (
        <BookStatsMergeDialog
          db={db}
          books={merging}
          onClose={() => setMerging(null)}
          onDone={done}
        />
      )}
      {deleting && (
        <BookStatsDeleteAlert
          db={db}
          books={deleting}
          onClose={() => setDeleting(null)}
          onDone={done}
        />
      )}
    </>
  );

  if (selecting) {
    const picked = books.filter((b) => checked.has(b.md5));
    const all = picked.length === books.length;
    const toggle = (md5: string) =>
      setChecked((prev) => {
        const next = new Set(prev);
        if (!next.delete(md5)) next.add(md5);
        return next;
      });
    return (
      <>
        <div className='bg-base-100 sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 py-2'>
          <span className='text-base-content/70 px-1 text-sm tabular-nums'>
            {_('{{count}} selected', { count: picked.length })}
          </span>
          <button
            type='button'
            className='btn btn-ghost btn-sm px-2'
            onClick={() => setChecked(all ? new Set() : new Set(books.map((b) => b.md5)))}
          >
            {all ? _('Deselect') : _('Select All')}
          </button>
          <div className='ms-auto flex items-center gap-1'>
            <button
              type='button'
              className='btn btn-ghost btn-sm gap-1 px-2'
              disabled={picked.length < 2}
              onClick={() => setMerging(picked)}
            >
              <MdCallMerge className='h-5 w-5' />
              {_('Merge')}
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-sm gap-1 px-2'
              disabled={picked.length === 0}
              onClick={() => setDeleting(picked.map(toStatBook))}
            >
              <MdOutlineDelete className='text-error h-5 w-5' />
              {_('Delete')}
            </button>
          </div>
        </div>
        <BoxedList>
          {books.map((book) => (
            <SettingsRow
              key={book.md5}
              asLabel
              label={book.title}
              description={describe(book)}
              className='py-2'
            >
              <input
                type='checkbox'
                className='checkbox checkbox-sm'
                checked={checked.has(book.md5)}
                onChange={() => toggle(book.md5)}
              />
            </SettingsRow>
          ))}
        </BoxedList>
        {dialogs}
      </>
    );
  }

  return (
    <div ref={listRef}>
      <BoxedList>
        {books.map((book) => (
          <NavigationRow
            key={book.md5}
            title={book.title}
            status={describe(book)}
            onClick={() => onOpen(book)}
            data-setting-id={`stats.book.${book.md5}`}
            className='py-2! text-start'
          />
        ))}
      </BoxedList>
      {dialogs}
    </div>
  );
};

export default BookStatsList;
