import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as CFI from 'foliate-js/epubcfi.js';
import { LuRefreshCw } from 'react-icons/lu';

import { useTranslation } from '@/hooks/useTranslation';
import { useBookDataStore } from '@/store/bookDataStore';
import { useGroupNotesStore } from '@/store/groupNotesStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { HighlightColor } from '@/types/book';
import type { SharedGroupNote } from '@/types/readingGroup';
import { eventDispatcher } from '@/utils/event';
import { parseNoteMarkdown } from '../../utils/noteMarkdown';
import { groupNoteValue, parseGroupNoteValue } from '../../utils/groupAnnotations';

const byPosition = (a: SharedGroupNote, b: SharedGroupNote) => {
  try {
    return CFI.compare(a.cfi, b.cfi);
  } catch {
    return a.createdAt - b.createdAt;
  }
};

const GroupNoteItem: React.FC<{
  note: SharedGroupNote;
  author: string;
  focused: boolean;
  onOpen: () => void;
}> = ({ note, author, focused, onOpen }) => {
  const { settings } = useSettingsStore();
  const customColors = settings.globalReadSettings.customHighlightColors;
  const color = customColors[note.color as HighlightColor] || note.color || 'yellow';
  const noteHtml = useMemo(() => (note.note ? parseNoteMarkdown(note.note) : ''), [note.note]);
  const ref = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center' });
  }, [focused]);

  return (
    <li
      ref={ref}
      className={clsx(
        'border-base-300 hover:bg-base-300/50 eink-bordered cursor-pointer rounded-lg border p-3',
        focused && 'ring-base-content/60 ring-2',
      )}
    >
      <button type='button' className='w-full min-w-0 text-start' onClick={onOpen}>
        <div className='text-base-content/70 mb-1.5 flex items-center gap-1.5 text-xs font-medium'>
          <span
            aria-hidden='true'
            className='h-2.5 w-2.5 shrink-0 rounded-full'
            style={{ backgroundColor: color }}
          />
          <span className='truncate'>{author}</span>
        </div>
        {note.text && (
          <div
            dir='auto'
            className='font-size-sm line-clamp-4 break-words border-s-2 ps-2 leading-normal'
            style={{ borderColor: color }}
          >
            {note.text}
          </div>
        )}
      </button>
      {noteHtml && (
        // Long notes wrap and stay inside the card; a long word or URL breaks.
        <div
          dir='auto'
          className='content prose prose-sm font-size-sm mt-2 max-w-none break-words [overflow-wrap:anywhere]'
          dangerouslySetInnerHTML={{ __html: noteHtml }}
        />
      )}
    </li>
  );
};

/**
 * The Notebook's Group tab: what the other members of the reader's reading
 * groups highlighted in this book, in book order, filterable by member.
 */
const GroupNotesView: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const { settings } = useSettingsStore();
  const isEink = getViewSettings(bookKey)?.isEink ?? settings.globalViewSettings?.isEink;
  const bookHash = useBookDataStore((s) => s.getBookData(bookKey)?.book?.hash);
  const entry = useGroupNotesStore((s) => s.byBook[bookKey]);
  const showInText = useGroupNotesStore((s) => s.showInText);
  const focusedNoteValue = useGroupNotesStore((s) => s.focusedNoteValue);
  const { loadGroupNotes, setShowInText, setFocusedNoteValue } = useGroupNotesStore.getState();
  const [memberFilter, setMemberFilter] = useState('');

  // Leaving the book drops its focused note, but not one a click in the next
  // book has already focused: switching books unmounts this list after that.
  const notesRef = useRef(entry?.data?.notes);
  notesRef.current = entry?.data?.notes;
  useEffect(
    () => () => {
      const focused = useGroupNotesStore.getState().focusedNoteValue;
      if (focused && notesRef.current?.some((n) => groupNoteValue(n) === focused)) {
        setFocusedNoteValue(null);
      }
    },
    [setFocusedNoteValue],
  );
  // A highlight clicked in the text shows even when the list is filtered to someone else.
  useEffect(() => {
    const focusedUser = parseGroupNoteValue(focusedNoteValue ?? undefined)?.userId;
    if (focusedUser)
      setMemberFilter((current) => (current && current !== focusedUser ? '' : current));
  }, [focusedNoteValue]);

  const data = entry?.data;
  const names = useMemo(
    () => new Map((data?.members ?? []).map((m) => [m.userId, m.displayName])),
    [data],
  );
  // A member who left takes the filter with them, or nobody's notes would show.
  useEffect(() => {
    if (memberFilter && data && !names.has(memberFilter)) setMemberFilter('');
  }, [memberFilter, data, names]);
  const notes = useMemo(
    () =>
      (data?.notes ?? [])
        .filter((n) => !memberFilter || n.userId === memberFilter)
        .sort(byPosition),
    [data, memberFilter],
  );

  const openNote = (note: SharedGroupNote) => {
    setFocusedNoteValue(groupNoteValue(note));
    eventDispatcher.dispatch('navigate', { bookKey, cfi: note.cfi });
    getView(bookKey)?.goTo(note.cfi, { focus: true, step: 'booknotes' });
  };

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='border-base-300/50 flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2'>
        <select
          className='select select-bordered select-sm eink-bordered min-w-0 flex-1'
          aria-label={_('Filter by member')}
          value={memberFilter}
          onChange={(e) => setMemberFilter(e.target.value)}
        >
          <option value=''>{_('Everyone')}</option>
          {(data?.members ?? []).map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName}
            </option>
          ))}
        </select>
        <label className='flex cursor-pointer items-center gap-1.5 text-sm'>
          <input
            type='checkbox'
            className='checkbox checkbox-sm'
            checked={showInText}
            onChange={(e) => setShowInText(e.target.checked)}
          />
          {_('Show in text')}
        </label>
        <button
          type='button'
          className='btn btn-ghost btn-sm btn-square'
          aria-label={_('Refresh')}
          title={_('Refresh')}
          disabled={!bookHash || entry?.loading}
          onClick={() => bookHash && loadGroupNotes(bookKey, bookHash)}
        >
          <LuRefreshCw
            // E-ink can't animate: a spinning icon there only repaints the panel.
            className={clsx(entry?.loading && !isEink && 'animate-spin motion-reduce:animate-none')}
            size={16}
          />
        </button>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto px-3 py-3'>
        {data?.groups.length ? (
          <p className='text-base-content/60 mb-3 text-xs'>
            {_('Reading with {{groups}}', { groups: data.groups.map((g) => g.name).join(', ') })}
          </p>
        ) : null}
        {entry?.error && (
          <p className='text-error mb-3 text-sm'>{_('Could not load the group’s notes.')}</p>
        )}
        {notes.length ? (
          <ul className='flex flex-col gap-2'>
            {notes.map((note) => {
              const value = groupNoteValue(note);
              return (
                <GroupNoteItem
                  key={value}
                  note={note}
                  author={names.get(note.userId) ?? _('Member')}
                  focused={focusedNoteValue === value}
                  onOpen={() => openNote(note)}
                />
              );
            })}
          </ul>
        ) : (
          !entry?.loading && (
            <p className='text-base-content/60 py-8 text-center text-sm'>
              {_('No one else in your group has highlighted this book yet.')}
            </p>
          )
        )}
      </div>
    </div>
  );
};

export default GroupNotesView;
