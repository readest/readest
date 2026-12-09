import clsx from 'clsx';
import React, { useCallback, useEffect, useState } from 'react';
import { MdCallMerge, MdMoreHoriz, MdOutlineDelete } from 'react-icons/md';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { BoxedList, SettingsRow } from '@/components/settings/primitives';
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
}

/** Every book in the statistics, most recently read first; each can be merged or deleted (#7494). */
const BookStatsList: React.FC<BookStatsListProps> = ({
  db,
  reloadKey,
  onChange,
  selecting,
  onSelectingDone,
}) => {
  const _ = useTranslation();
  const [books, setBooks] = useState<BookStats[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { describe } = useBookStatsEntries();
  // the entries offered to merge, and the one they merge into unless one is picked
  const [merging, setMerging] = useState<{ books: BookStats[]; keep?: BookStats } | null>(null);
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
          books={merging.books}
          keep={merging.keep && { book: toStatBook(merging.keep), stats: merging.keep }}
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
              onClick={() => setMerging({ books: picked })}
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
    <>
      <BoxedList>
        {books.map((book, i) => {
          // The last rows' menus open upward: below them, the dialog's edge clips them.
          const up = i >= 2 && i >= books.length - 2;
          return (
            <SettingsRow
              key={book.md5}
              label={book.title}
              description={describe(book)}
              className='py-2'
            >
              <Dropdown
                label={_('More actions')}
                className={clsx('dropdown-end', up ? 'dropdown-top' : 'dropdown-bottom')}
                buttonClassName='btn btn-ghost btn-sm btn-circle -me-2'
                toggleButton={<MdMoreHoriz className='h-5 w-5' />}
              >
                <Menu
                  className={clsx(
                    'dropdown-content bg-base-100 rounded-box z-[1] w-56 border p-1 shadow-sm',
                    // the menu hangs from below the toggle; upward, it clears it
                    up && 'mb-9',
                  )}
                >
                  <MenuItem
                    label={_('Merge Statistics')}
                    transient
                    Icon={MdCallMerge}
                    onClick={() =>
                      setMerging({ books: books.filter((b) => b !== book), keep: book })
                    }
                  />
                  <MenuItem
                    label={_('Delete Statistics')}
                    transient
                    Icon={MdOutlineDelete}
                    iconClassName='text-error'
                    onClick={() => setDeleting([toStatBook(book)])}
                  />
                </Menu>
              </Dropdown>
            </SettingsRow>
          );
        })}
      </BoxedList>
      {dialogs}
    </>
  );
};

export default BookStatsList;
