import React, { useEffect, useId, useState } from 'react';
import { getTabbables, isSameRadioGroup } from '@/components/Dialog';
import ModalPortal from '@/components/ModalPortal';
import { BoxedList, SettingsRow } from '@/components/settings/primitives';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import type { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { BookStats, StatBook } from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';
import { loadStatsSync, toStatBook, useBookStatsEntries, useStatsSynced } from './bookStatsEntries';

interface BookStatsMergeDialogProps {
  db: StatisticsDb;
  /** The entries offered. */
  books: BookStats[];
  /**
   * The entry the checked ones merge into, with its statistics if it has any.
   * Without one, the dialog asks which of `books` to keep and merges the rest into it.
   */
  keep?: { book: StatBook; stats: BookStats | null };
  onClose: () => void;
  onDone: () => void;
}

// A long title wraps; keep it off the row's edges.
const ROW = 'py-2';

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Merges entries of one book read under different files (#7494): picks what
 * merges and what is kept, and says what happens, in one step.
 */
const BookStatsMergeDialog: React.FC<BookStatsMergeDialogProps> = ({
  db,
  books,
  keep,
  onClose,
  onDone,
}) => {
  const _ = useTranslation();
  const synced = useStatsSynced();
  const { describe, inLibrary } = useBookStatsEntries();
  const titleId = useId();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<string>();
  // The entry picked, else the one whose file is in the library once that has
  // loaded, else the one read last.
  const kept = picked ?? (books.find((b) => inLibrary(b.md5)) ?? books[0])?.md5;
  const [merging, setMerging] = useState(false);
  const ref = useKeyDownActions({ onCancel: onClose });
  // What opened the dialog; a menu item leaves with its menu, so its toggle.
  const [opener] = useState(() => {
    const active = document.activeElement as HTMLElement | null;
    const menu = active?.closest('.dropdown-container');
    return menu?.querySelector<HTMLElement>('.dropdown-toggle') ?? active;
  });

  // The dialogs beneath leave a portal's focus to it: keep Tab inside, and
  // give focus back to what opened the dialog when it closes.
  useEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    box.focus();
    const keepTabInside = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const active = event.target as Element;
      const ahead = event.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
      const tabbables = getTabbables(box);
      // The rest of a radio group isn't a Tab stop: Tab leaves the group.
      const hasNext = tabbables.some(
        (el) =>
          el !== active &&
          !isSameRadioGroup(el, active) &&
          active.compareDocumentPosition(el) & ahead,
      );
      if (hasNext) return;
      event.preventDefault();
      tabbables[event.shiftKey ? tabbables.length - 1 : 0]?.focus();
    };
    box.addEventListener('keydown', keepTabInside);
    return () => {
      box.removeEventListener('keydown', keepTabInside);
      if (opener?.isConnected) opener.focus();
    };
  }, [ref, opener]);

  const target = keep?.book ?? toStatBook(books.find((b) => b.md5 === kept)!);
  const sources = books.filter((b) => (keep ? checked.has(b.md5) : b.md5 !== kept)).map(toStatBook);

  const handleMerge = async () => {
    setMerging(true);
    try {
      const { sync, client } = await loadStatsSync(synced);
      await sync.mergeBookStats(db, client, sources, target);
      onDone();
    } catch (err) {
      console.error('Failed to merge reading statistics:', err);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to merge reading statistics'),
      });
      setMerging(false);
    }
  };

  const many = sources.length > 1;
  let message = _('Its reading time moves to the other book on this device. This can’t be undone.');
  if (many && synced) {
    message = _(
      'Their reading time moves to the other book on all your devices. This can’t be undone.',
    );
  } else if (many) {
    message = _('Their reading time moves to the other book on this device. This can’t be undone.');
  } else if (synced) {
    message = _(
      'Its reading time moves to the other book on all your devices. This can’t be undone.',
    );
  }

  const row = (book: BookStats, control: React.ReactNode) => (
    <SettingsRow
      key={book.md5}
      asLabel
      label={book.title}
      description={describe(book)}
      className={ROW}
    >
      {control}
    </SettingsRow>
  );
  const checkRow = (book: BookStats) =>
    row(
      book,
      <input
        type='checkbox'
        className='checkbox checkbox-sm'
        checked={checked.has(book.md5)}
        onChange={() =>
          setChecked((prev) => {
            const next = new Set(prev);
            if (!next.delete(book.md5)) next.add(book.md5);
            return next;
          })
        }
      />,
    );

  let body: React.ReactNode;
  if (keep) {
    // Entries under the same title are the likely copies, so they come first.
    const same = books.filter((b) => sameTitle(b.title, keep.book.title));
    const other = books.filter((b) => !same.includes(b));
    body = (
      <>
        <BoxedList title={_('Merge Into')}>
          <SettingsRow
            className={ROW}
            label={keep.book.title}
            description={keep.stats ? describe(keep.stats) : _('No reading statistics yet')}
          />
        </BoxedList>
        {same.length > 0 && <BoxedList title={_('Same Title')}>{same.map(checkRow)}</BoxedList>}
        {other.length > 0 && <BoxedList title={_('Other Books')}>{other.map(checkRow)}</BoxedList>}
        {books.length === 0 && (
          <p className='text-base-content/70 px-1'>{_('No other books have reading statistics')}</p>
        )}
      </>
    );
  } else {
    body = (
      <BoxedList title={_('Merge Into')}>
        {books.map((book) =>
          row(
            book,
            <input
              type='radio'
              name={titleId}
              className='radio radio-sm'
              checked={kept === book.md5}
              onChange={() => setPicked(book.md5)}
            />,
          ),
        )}
      </BoxedList>
    );
  }

  return (
    <ModalPortal>
      <div
        ref={ref}
        role='dialog'
        aria-modal='true'
        aria-labelledby={titleId}
        tabIndex={-1}
        className='settings-content eink-bordered bg-base-100 mx-4 flex max-h-[85%] w-full max-w-md flex-col rounded-2xl shadow-2xl outline-hidden'
      >
        <div className='px-5 pt-5'>
          <h3 id={titleId} className='text-[1.15em] font-semibold'>
            {_('Merge Statistics')}
          </h3>
          <p className='text-base-content/70 mt-1'>
            {keep
              ? _(
                  'Pick entries to merge into this one, such as the same book read from another file.',
                )
              : _('Pick the entry to keep. The others merge into it.')}
          </p>
        </div>
        <div className='flex min-h-0 grow flex-col gap-4 overflow-y-auto px-5 py-4'>{body}</div>
        <div className='flex flex-col gap-3 px-5 pb-5'>
          {sources.length > 0 && <p className='text-base-content/70'>{message}</p>}
          <div className='flex justify-end gap-2'>
            <button type='button' className='btn btn-ghost btn-sm' onClick={onClose}>
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-contrast btn-sm'
              disabled={sources.length === 0 || merging}
              onClick={() => void handleMerge()}
            >
              {_('Merge')}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
};

export default BookStatsMergeDialog;
