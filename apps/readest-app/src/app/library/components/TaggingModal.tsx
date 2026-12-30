import clsx from 'clsx';
import React, { useRef, useState } from 'react';
import { MdCheck, MdLabelOutline, MdNewLabel, MdRemove, MdSearch } from 'react-icons/md';

import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import SearchInput from '@/components/SearchInput';
import { applyBookTagEdits, getLibraryTags, getTagSelectionStates } from '../utils/libraryUtils';

interface TaggingModalProps {
  libraryBooks: Book[];
  // The selected books, with any selected groups already expanded.
  bookHashes: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

// The tags added last on this device, the newest first.
const RECENT_TAGS_KEY = 'recentTags';
const RECENT_TAGS_LIMIT = 5;

const TAG_ROW = clsx(
  'hover:bg-base-300 text-base-content flex w-full items-center gap-2 rounded-md px-2 py-2',
  'text-start text-base sm:text-sm',
);

// Every edit is staged until Confirm, so Cancel leaves the library untouched.
// Edits only ever reach the selected books; there is deliberately no
// library-wide tag delete here, where one mis-tap would strip it from every book.
const TaggingModal: React.FC<TaggingModalProps> = ({
  libraryBooks,
  bookHashes,
  onCancel,
  onConfirm,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { setLibrary } = useLibraryStore();

  const [libraryTags] = useState(() => getLibraryTags(libraryBooks));
  const [initialStates] = useState(() => {
    const selected = new Set(bookHashes);
    return getTagSelectionStates(
      libraryBooks.filter((book) => selected.has(book.hash)),
      libraryTags,
    );
  });
  const [states, setStates] = useState(initialStates);
  const [recentTags] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem(RECENT_TAGS_KEY) || '[]'),
  );
  // Picked from a search or created there. They come first, or the change
  // couldn't be seen in a long list.
  const [pickedTags, setPickedTags] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [listHeight, setListHeight] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);
  const iconSize = useResponsiveSize(16);

  const visibleTags = [...new Set([...pickedTags, ...libraryTags])];
  const stateOf = (tag: string) => states[tag] ?? 'none';
  const initialStateOf = (tag: string) => initialStates[tag] ?? 'none';
  const hasChanges = visibleTags.some((tag) => stateOf(tag) !== initialStateOf(tag));
  const hasSelectedTags = visibleTags.some((tag) => stateOf(tag) !== 'none');

  // By the state they had at first: a tag doesn't move under the finger.
  const isCurrent = (tag: string) => pickedTags.includes(tag) || initialStateOf(tag) !== 'none';
  const currentTags = visibleTags.filter(isCurrent);
  const recent = recentTags.filter((tag) => libraryTags.includes(tag) && !isCurrent(tag));
  const otherTags = visibleTags.filter((tag) => !isCurrent(tag) && !recent.includes(tag));

  const hasSections = currentTags.length + recent.length > 0;

  const name = query.trim();
  const search = name.toLowerCase();
  const found = visibleTags.filter((tag) => tag.toLowerCase().includes(search));
  const rank = (tag: string) => {
    const at = tag.toLowerCase().indexOf(search);
    if (at === 0) return tag.length === name.length ? 0 : 1;
    return 2;
  };
  const matches = found.sort((a, b) => rank(a) - rank(b));

  const handleToggleTag = (tag: string) => {
    setStates((prev) => ({ ...prev, [tag]: stateOf(tag) === 'all' ? 'none' : 'all' }));
  };

  const handleRemoveAllTags = () => {
    setStates((prev) => Object.fromEntries(Object.keys(prev).map((tag) => [tag, 'none' as const])));
  };

  const handleSearch = (value: string) => {
    // The list keeps its height, or the dialog would jump at every letter.
    if (!name) setListHeight(listRef.current?.offsetHeight ?? 0);
    setQuery(value);
  };

  const pickTag = (tag: string) => {
    handleToggleTag(tag);
    setPickedTags((prev) => [tag, ...prev.filter((picked) => picked !== tag)]);
    setQuery('');
    if (listRef.current) listRef.current.scrollTop = 0;
    // Puts the keyboard away, which covers the list.
    if (appService?.isMobile) (document.activeElement as HTMLElement | null)?.blur();
  };

  const handleSearchKey = (e: React.KeyboardEvent) => {
    // Held down, the Enter that picked a tag would go on to confirm.
    const isHeldEnter = e.key === 'Enter' && e.repeat;
    if (e.nativeEvent.isComposing || e.keyCode === 229 || isHeldEnter) e.stopPropagation();
    // With nothing typed, Enter confirms and Escape cancels as anywhere here.
    else if (name && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') pickTag(matches[0] ?? name);
      else setQuery('');
    }
  };

  const handleConfirm = () => {
    if (!hasChanges) return;
    const changed = visibleTags.filter((tag) => stateOf(tag) !== initialStateOf(tag));
    const added = changed.filter((tag) => stateOf(tag) === 'all');
    localStorage.setItem(
      RECENT_TAGS_KEY,
      JSON.stringify([...new Set([...added, ...recentTags])].slice(0, RECENT_TAGS_LIMIT)),
    );
    const updatedBooks = applyBookTagEdits(libraryBooks, bookHashes, {
      add: added,
      remove: changed.filter((tag) => stateOf(tag) === 'none'),
    });
    setLibrary(updatedBooks);
    appService?.saveLibraryBooks(updatedBooks);
    onConfirm();
  };

  const divRef = useKeyDownActions({ onCancel, onConfirm: handleConfirm });

  const renderTag = (tag: string, onClick: (tag: string) => void) => {
    const state = stateOf(tag);
    return (
      <li key={tag}>
        <button
          role='checkbox'
          aria-checked={state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false'}
          aria-label={tag}
          className={TAG_ROW}
          onClick={() => onClick(tag)}
        >
          <MdLabelOutline className='shrink-0' size={iconSize} />
          <span className='min-w-0 flex-1 break-words'>
            <bdi>{tag}</bdi>
          </span>
          {state === 'all' && <MdCheck className='shrink-0 fill-blue-500' size={iconSize} />}
          {state === 'some' && <MdRemove className='shrink-0 fill-blue-500' size={iconSize} />}
        </button>
      </li>
    );
  };

  return (
    <div className='fixed inset-0 flex items-center justify-center'>
      <div
        ref={divRef}
        className={clsx(
          'modal-box bg-base-100 flex flex-col overflow-y-auto rounded-2xl shadow-xl',
          'max-h-[85%] w-[95%] min-w-64 max-w-[440px] p-6 sm:w-[70%] [&_button]:min-h-11',
        )}
      >
        <h2 className='text-center text-lg font-bold'>{_('Tag Books')}</h2>

        <SearchInput
          className='input eink-bordered mt-4 h-11 w-full shrink-0 text-base'
          icon={<MdSearch className='shrink-0 opacity-60' size={iconSize} />}
          placeholder={_('Search or create a tag')}
          autoFocus={!appService?.isMobile}
          value={query}
          onChange={handleSearch}
          onKeyDownCapture={handleSearchKey}
        />

        {/* Tags list */}
        <div
          ref={listRef}
          className='tags-list mbs-2 min-h-11 overflow-y-auto overscroll-contain'
          style={{ flexBasis: name ? listHeight : undefined }}
        >
          {name ? (
            <ul>
              {matches.map((tag) => renderTag(tag, pickTag))}
              {!visibleTags.includes(name) && (
                <li>
                  <button className={TAG_ROW} onClick={() => pickTag(name)}>
                    <MdNewLabel className='shrink-0 fill-blue-500' size={iconSize} />
                    <span className='min-w-0 flex-1 break-words'>
                      <bdi>{name}</bdi>
                    </span>
                    <span className='shrink-0 text-blue-500'>{_('Create New Tag')}</span>
                  </button>
                </li>
              )}
            </ul>
          ) : visibleTags.length === 0 ? (
            <p className='text-neutral-content py-3 text-center text-sm'>{_('No tags yet')}</p>
          ) : (
            [
              { title: _('Current Tags'), tags: currentTags },
              { title: _('Recent'), tags: recent },
              { title: _('Other Tags'), tags: otherTags },
            ].map(
              ({ title, tags }) =>
                tags.length > 0 && (
                  <section key={title}>
                    {hasSections && (
                      <div className='flex min-h-11 items-center justify-between gap-2 px-2'>
                        <h3 className='text-base-content/70 text-sm'>{title}</h3>
                        {tags === currentTags && (
                          <button
                            onClick={handleRemoveAllTags}
                            className='text-sm text-blue-500 disabled:text-gray-400'
                            disabled={!hasSelectedTags}
                          >
                            {_('Remove All Tags')}
                          </button>
                        )}
                      </div>
                    )}
                    <ul>{tags.map((tag) => renderTag(tag, handleToggleTag))}</ul>
                  </section>
                ),
            )
          )}
        </div>

        {/* Footer actions */}
        <div className='mbs-2 flex shrink-0 justify-end gap-x-8 px-2'>
          <button onClick={onCancel} className='flex items-center'>
            {_('Cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={!hasChanges}
            className={clsx(
              'flex items-center text-blue-500',
              !hasChanges && 'btn-disabled opacity-50',
            )}
          >
            {_('Confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default TaggingModal;
