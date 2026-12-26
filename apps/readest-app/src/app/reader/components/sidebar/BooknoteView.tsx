import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import { useOverlayScrollbars } from 'overlayscrollbars-react';
import 'overlayscrollbars/overlayscrollbars.css';
import * as CFI from 'foliate-js/epubcfi.js';
import { PiMagnifyingGlass, PiNotePencil } from 'react-icons/pi';
import { RiBookmark3Line, RiBookmarkLine, RiDeleteBinLine } from 'react-icons/ri';
import { FiCopy } from 'react-icons/fi';

import { useBookConfig, useBookDataStore } from '@/store/bookDataStore';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { writeTextToClipboard } from '@/utils/clipboard';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import {
  expandAllRenderedSections,
  removeGlobalAnnotationOverlays,
} from '../../utils/globalAnnotations';
import { useBookProgress } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { findTocItemBS } from '@/services/nav';
import { findNearestCfi } from '@/utils/cfi';
import { TOCItem } from '@/libs/document';
import type { FoliateView } from '@/types/view';
import {
  BookNote,
  BooknoteGroup,
  DEFAULT_HIGHLIGHT_COLORS,
  BookNoteType,
  HighlightColor,
  HighlightStyle,
} from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { eventDispatcher } from '@/utils/event';
import {
  filterBooknotes,
  isAnnotationEntry,
  collectAnnotationFacets,
  summarizeAnnotationHub,
  getHighlightColorHex,
  getHighlightColorLabel,
  isDefaultHighlightColor,
  removeBookNoteOverlays,
  AnnotationFilterKind,
} from '../../utils/annotatorUtil';
import AnnotationsToolbar from './AnnotationsToolbar';
import BooknoteItem from './BooknoteItem';
import { BooknoteTimeProvider } from './BooknoteTime';
import EmptyState from '../EmptyState';

type FlatBooknoteRow =
  | { kind: 'group-header'; key: string; group: BooknoteGroup }
  | {
      kind: 'note';
      key: string;
      group: BooknoteGroup;
      item: BookNote;
      indexInGroup: number;
    };

const BooknoteView: React.FC<{
  type: BookNoteType;
  bookKey: string;
  toc: TOCItem[];
}> = ({ type, bookKey, toc }) => {
  const _ = useTranslation();
  const iconSize16 = useResponsiveSize(16);
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { setActiveBooknoteType, setBooknoteResults, isSearchBarVisible, setSearchBarVisible } =
    useSidebarStore();
  const config = useBookConfig(bookKey)!;
  const progress = useBookProgress(bookKey);
  const allNotes = config.booknotes ?? [];

  const [filterKind, setFilterKind] = useState<AnnotationFilterKind>('all');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [excludedColors, setExcludedColors] = useState<HighlightColor[]>([]);
  const [excludedStyles, setExcludedStyles] = useState<HighlightStyle[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string> | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selecting = selectedIds !== null;
  // The same view serves whichever book the sidebar shows.
  useEffect(() => {
    setSelectedIds(null);
    setConfirmDelete(false);
  }, [bookKey]);
  const toggleSelected = useCallback((id: string) => {
    setConfirmDelete(false);
    setSelectedIds((ids) => {
      if (!ids) return null;
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  // Debounce the query the same 300 ms the Notebook SearchBar uses, so
  // typing doesn't regroup/re-sort hundreds of notes per keystroke.
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(searchInput), 300);
    return () => clearTimeout(timeout);
  }, [searchInput]);

  // The sidebar header's search icon owns the annotation search visibility;
  // whenever the search closes (icon toggle, Escape, tab switch), the query
  // is cleared so a hidden filter can't keep narrowing the list.
  useEffect(() => {
    if (!isSearchBarVisible) {
      setSearchInput('');
    }
  }, [isSearchBarVisible]);

  const isFiltering =
    type === 'annotation' &&
    (filterKind !== 'all' ||
      query.trim().length > 0 ||
      excludedColors.length > 0 ||
      excludedStyles.length > 0);

  const toggleColor = useCallback((color: HighlightColor) => {
    setExcludedColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color],
    );
  }, []);

  const toggleStyle = useCallback((style: HighlightStyle) => {
    setExcludedStyles((prev) =>
      prev.includes(style) ? prev.filter((s) => s !== style) : [...prev, style],
    );
  }, []);

  const resetFilters = useCallback(() => {
    setFilterKind('all');
    setExcludedColors([]);
    setExcludedStyles([]);
  }, []);

  const liveAnnotations = useMemo(
    () => allNotes.filter((note) => isAnnotationEntry(note) && !note.deletedAt),
    [allNotes],
  );
  const facets = useMemo(() => collectAnnotationFacets(liveAnnotations), [liveAnnotations]);
  const counts = useMemo(() => summarizeAnnotationHub(liveAnnotations), [liveAnnotations]);

  // Filter active notes of this type, then apply the hub's kind/query/facet
  // filter (annotation tab only). useMemo so referential stability flows
  // through derived data and prevents needless recomputation when unrelated
  // config fields change (e.g. viewSettings, lastUpdated).
  const filteredNotes = useMemo(() => {
    if (type !== 'annotation') {
      return allNotes.filter((note) => note.type === type && !note.deletedAt);
    }
    return filterBooknotes(liveAnnotations, {
      kind: filterKind,
      query,
      excludedColors,
      excludedStyles,
    });
  }, [allNotes, liveAnnotations, type, filterKind, query, excludedColors, excludedStyles]);

  // Build groups + sort by toc id and intra-group cfi.
  const sortedGroups = useMemo<BooknoteGroup[]>(() => {
    const groups: { [href: string]: BooknoteGroup } = {};
    for (const booknote of filteredNotes) {
      const tocItem = findTocItemBS(toc ?? [], booknote.cfi);
      const href = tocItem?.href || '';
      const label = tocItem?.label || '';
      const id = tocItem?.id || 0;
      if (!groups[href]) {
        groups[href] = { id, href, label, booknotes: [] };
      }
      groups[href].booknotes.push(booknote);
    }
    Object.values(groups).forEach((g) => {
      g.booknotes.sort((a, b) => CFI.compare(a.cfi, b.cfi));
    });
    return Object.values(groups).sort((a, b) => a.id - b.id);
  }, [filteredNotes, toc]);

  // Flatten group/item tree into a single virtualizable list.
  const flatItems = useMemo<FlatBooknoteRow[]>(() => {
    const rows: FlatBooknoteRow[] = [];
    for (const group of sortedGroups) {
      rows.push({ kind: 'group-header', key: `h-${group.href}`, group });
      group.booknotes.forEach((item, indexInGroup) => {
        rows.push({
          kind: 'note',
          key: `n-${group.href}-${indexInGroup}-${item.cfi}`,
          group,
          item,
          indexInGroup,
        });
      });
    }
    return rows;
  }, [sortedGroups]);

  const selectedNotes = flatItems.flatMap((row) =>
    row.kind === 'note' && selectedIds?.has(row.item.id) ? [row.item] : [],
  );
  const colorOptions = [
    ...DEFAULT_HIGHLIGHT_COLORS,
    ...(settings.globalReadSettings?.userHighlightColors ?? []).map((entry) => entry.hex),
  ] as HighlightColor[];
  const closeSelection = () => {
    setSelectedIds(null);
    setConfirmDelete(false);
  };

  const copySelected = async () => {
    const text = selectedNotes
      .map((note) => [note.text, note.note].filter((value) => value?.trim()).join('\n\n'))
      .filter(Boolean)
      .join('\n\n---\n\n');
    if (!text) return;
    const copied = await writeTextToClipboard(text);
    void eventDispatcher.dispatch('toast', {
      type: copied ? 'info' : 'error',
      message: copied ? _('Copied to clipboard') : _('Could not copy annotations'),
    });
  };

  const updateSelected = (update: (note: BookNote, views: (FoliateView | null)[]) => BookNote) => {
    const store = useBookDataStore.getState();
    const current = store.getConfig(bookKey)?.booknotes;
    if (!current) return;
    const ids = new Set(selectedNotes.map((note) => note.id));
    const views = useReaderStore.getState().getViewsById(bookKey.split('-')[0]!);
    const notes = current.map((note) =>
      note.deletedAt || note.type !== 'annotation' || !ids.has(note.id)
        ? note
        : update(note, views),
    );
    const updated = store.updateBooknotes(bookKey, notes);
    if (updated) void store.saveConfig(envConfig, bookKey, updated, settings);
    closeSelection();
  };

  const deleteSelected = () =>
    updateSelected((note, views) => {
      views.forEach((view) => removeBookNoteOverlays(view, note));
      return { ...note, deletedAt: nextBooknoteStamp(note) };
    });

  const recolorSelected = (color: HighlightColor) =>
    updateSelected((note, views) => {
      if (!note.style || note.color === color) return note;
      const updated = { ...note, color, updatedAt: nextBooknoteStamp(note) };
      for (const view of views) {
        if (!view) continue;
        view.addAnnotation(note, true);
        if (note.global) removeGlobalAnnotationOverlays(view, note);
        view.addAnnotation(updated);
        if (updated.global) expandAllRenderedSections(view, updated);
      }
      return updated;
    });

  // Nearest cfi for "current" highlight; sortedGroups identity tracks content
  // changes so stale cached cfis aren't kept after a delete/edit.
  const nearestCfi = useMemo(() => {
    const allSorted: string[] = [];
    for (const g of sortedGroups) {
      for (const n of g.booknotes) allSorted.push(n.cfi);
    }
    return findNearestCfi(allSorted, progress?.location);
  }, [progress?.location, sortedGroups]);

  // Index of the nearest note in the flattened list (-1 when none). Memoized so
  // the scroll effect and the OverlayScrollbars `initialized` callback share a
  // single source of truth.
  const nearestIndex = useMemo(
    () =>
      nearestCfi
        ? flatItems.findIndex((row) => row.kind === 'note' && row.item.cfi === nearestCfi)
        : -1,
    [nearestCfi, flatItems],
  );

  const handleBrowseBookNotes = useCallback(() => {
    if (filteredNotes.length === 0) return;
    const sorted = [...filteredNotes].sort((a, b) => CFI.compare(a.cfi, b.cfi));
    setActiveBooknoteType(bookKey, type);
    setBooknoteResults(bookKey, sorted);
  }, [filteredNotes, bookKey, type, setActiveBooknoteType, setBooknoteResults]);

  // ---- Virtualization wiring (mirrors TOCView pattern) ----
  const listHostRef = useRef<HTMLDivElement | null>(null);
  const osRootRef = useRef<HTMLDivElement | null>(null);
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [containerHeight, setContainerHeight] = useState(400);
  const lastScrolledCfiRef = useRef<string | null>(null);

  // Mirror the nearest index so the OverlayScrollbars `initialized` callback —
  // created at mount but fired after a deferred, timing-dependent init — reads
  // the current target instead of its stale mount-time closure.
  const nearestIndexRef = useRef(nearestIndex);
  nearestIndexRef.current = nearestIndex;

  // Center index of the currently visible window, kept fresh by Virtuoso's
  // rangeChanged. Lets the scroll effect jump instantly for far moves and
  // animate only short ones (mirrors TOCView).
  const visibleCenterRef = useRef(0);

  // When the reading position is already known at open time (the common case of
  // switching to the panel while reading), mount Virtuoso *natively* centered on
  // the nearest note via initialTopMostItemIndex. A scrollToIndex against a
  // freshly mounted, unmeasured list no-ops (smooth) or wedges it, so the scroll
  // effect skips that first jump and lets initialTopMostItemIndex handle it; the
  // OverlayScrollbars `initialized` re-apply restores it after the deferred init
  // resets scrollTop (mirrors TOCView).
  const [initialTopIndex] = useState(() => nearestIndex);
  const initialScrollHandledRef = useRef(initialTopIndex > 0);

  const [initialize, osInstance] = useOverlayScrollbars({
    defer: true,
    options: { scrollbars: { autoHide: 'scroll' } },
    events: {
      initialized(instance) {
        const { viewport } = instance.elements();
        viewport.style.overflowX = 'var(--os-viewport-overflow-x)';
        viewport.style.overflowY = 'var(--os-viewport-overflow-y)';
        // OverlayScrollbars resets the wrapped viewport's scrollTop to 0 as it
        // initializes (deferred), clobbering the mount-time auto-scroll and
        // stranding the list at the top. Re-apply it to the *current* nearest
        // note — read via ref since this is the mount-time closure. The first
        // rAF lets the reset settle; the second re-asserts once the freshly
        // mounted rows are measured (a lone scrollToIndex to a far, unmeasured
        // row otherwise lands short).
        const reapply = () => {
          const index = nearestIndexRef.current;
          if (index < 0) return;
          virtuosoRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' });
        };
        requestAnimationFrame(() => {
          reapply();
          requestAnimationFrame(reapply);
        });
      },
    },
  });

  useEffect(() => {
    const root = osRootRef.current;
    if (scroller && root) {
      initialize({ target: root, elements: { viewport: scroller } });
    }
    return () => osInstance()?.destroy();
  }, [scroller, initialize, osInstance]);

  const handleScrollerRef = useCallback((el: HTMLElement | Window | null) => {
    setScroller(el instanceof HTMLElement ? el : null);
  }, []);

  // Track the parent scroll container's available height so Virtuoso has a
  // bounded viewport. Same pattern as TOCView.
  useEffect(() => {
    const updateHeight = () => {
      if (!listHostRef.current) return;
      const rect = listHostRef.current.getBoundingClientRect();
      const parentContainer = listHostRef.current.closest('.scroll-container');
      if (parentContainer) {
        const parentRect = parentContainer.getBoundingClientRect();
        const availableHeight = parentRect.height - (rect.top - parentRect.top);
        setContainerHeight(Math.max(400, availableHeight));
      }
    };
    updateHeight();
    window.addEventListener('resize', updateHeight);
    let resizeObserver: ResizeObserver | null = null;
    if (listHostRef.current) {
      const parentContainer = listHostRef.current.closest('.scroll-container');
      if (parentContainer) {
        resizeObserver = new ResizeObserver(updateHeight);
        resizeObserver.observe(parentContainer);
      }
    }
    return () => {
      window.removeEventListener('resize', updateHeight);
      resizeObserver?.disconnect();
    };
  }, [selecting, confirmDelete]);

  // When the nearest cfi changes (progress moved or notes changed), scroll
  // the virtualized list so the active note stays in view. We replace the
  // per-item useScrollToItem (which forced 1000 layout reads) with a single
  // virtuosoRef.scrollToIndex call.
  useEffect(() => {
    // While the user is filtering/searching, the list is a result set, not a
    // mirror of the reading position; jumping to the nearest note would yank
    // their scroll position on every keystroke.
    if (isFiltering) {
      // Forget the last auto-scroll target while filtering so that clearing
      // the filter re-centers on the reading position instead of being
      // skipped by the ref-equality guard below.
      lastScrolledCfiRef.current = null;
      return;
    }
    // Selecting keeps the target, so the list stays where the reader left it.
    if (selecting) return;
    if (nearestIndex < 0) return;
    if (nearestCfi === lastScrolledCfiRef.current) return;
    lastScrolledCfiRef.current = nearestCfi;
    // initialTopMostItemIndex already centered the mount position; a
    // scrollToIndex that races Virtuoso's first render no-ops or wedges it, so
    // skip this one and let the `initialized` re-apply restore it if needed.
    if (initialScrollHandledRef.current) {
      initialScrollHandledRef.current = false;
      return;
    }
    // Leave the list alone when the note is already fully visible, e.g. right
    // after clicking it; re-centering would yank the reader's place (#6423).
    const row = scroller?.querySelector(`[data-index="${nearestIndex}"]`);
    if (scroller && row) {
      const rowRect = row.getBoundingClientRect();
      const viewRect = scroller.getBoundingClientRect();
      if (rowRect.top >= viewRect.top && rowRect.bottom <= viewRect.bottom) return;
    }
    const isEink = document.documentElement.getAttribute('data-eink') === 'true';
    // Jump instantly for far moves (and on eink, which ghosts during a smooth
    // animation) to avoid blanking the virtualized list mid-animation; keep
    // smooth only for short, in-session progress updates (mirrors TOCView). A
    // far instant jump can land short until the target rows are measured, so
    // re-assert once on the next frame.
    const distance = Math.abs(nearestIndex - visibleCenterRef.current);
    const behavior = isEink || distance > 16 ? 'auto' : 'smooth';
    virtuosoRef.current?.scrollToIndex({ index: nearestIndex, align: 'center', behavior });
    if (behavior === 'auto') {
      requestAnimationFrame(() => {
        virtuosoRef.current?.scrollToIndex({
          index: nearestIndex,
          align: 'center',
          behavior: 'auto',
        });
      });
    }
  }, [nearestCfi, nearestIndex, isFiltering, selecting, scroller]);

  const renderItem = useCallback(
    (index: number) => {
      const row = flatItems[index];
      if (!row) return null;
      if (row.kind === 'group-header') {
        return (
          <div className='px-2 pt-2'>
            <h3 className='content font-size-base line-clamp-1 px-2 font-normal'>
              {row.group.label}
            </h3>
          </div>
        );
      }
      return (
        <ul className='px-2'>
          <BooknoteItem
            bookKey={bookKey}
            item={row.item}
            isNearest={row.item.cfi === nearestCfi}
            onClick={handleBrowseBookNotes}
            inlineNoteEditing={type === 'annotation'}
            selected={selectedIds?.has(row.item.id)}
            onToggleSelection={
              selecting && row.item.type === 'annotation' ? toggleSelected : undefined
            }
          />
        </ul>
      );
    },
    [
      flatItems,
      bookKey,
      nearestCfi,
      handleBrowseBookNotes,
      type,
      selectedIds,
      selecting,
      toggleSelected,
    ],
  );

  // Always mount the listHostRef host so the height-measurement effect (and
  // its ResizeObserver) can attach on first mount, even when starting from the
  // empty state. Otherwise transitioning empty -> populated (e.g. after
  // importing notes) would leave Virtuoso stuck at the initial 400px until a
  // remount (tab switch) occurs.
  const isEmpty = sortedGroups.length === 0;

  return (
    <div
      className='booknote-list rounded-sm'
      role='tree'
      data-annotations-heading={type === 'annotation' ? '' : undefined}
      tabIndex={type === 'annotation' ? -1 : undefined}
      aria-label={type === 'annotation' ? _('Annotations') : undefined}
    >
      {type === 'annotation' && (
        <AnnotationsToolbar
          filterKind={filterKind}
          searchInput={searchInput}
          isSearchVisible={isSearchBarVisible}
          annotationCount={counts.annotations}
          matchCount={filteredNotes.length}
          isFiltering={isFiltering}
          onCloseSearch={() => setSearchBarVisible(false)}
          colors={facets.colors}
          styles={facets.styles}
          excludedColors={excludedColors}
          excludedStyles={excludedStyles}
          onFilterKindChange={setFilterKind}
          onSearchInputChange={setSearchInput}
          onToggleColor={toggleColor}
          onToggleStyle={toggleStyle}
          onResetFilters={resetFilters}
          onSelect={
            !selecting && liveAnnotations.some((note) => note.type === 'annotation')
              ? () => setSelectedIds(new Set())
              : undefined
          }
        />
      )}
      {type === 'annotation' && selecting && (
        <div className='flex flex-col gap-1.5 px-3 pb-2'>
          <div className='flex h-8 items-center gap-1'>
            <span
              role='status'
              className='text-base-content/60 min-w-0 flex-1 truncate text-xs tabular-nums'
            >
              {_('{{count}} selected', { count: selectedNotes.length })}
            </span>
            <button
              type='button'
              className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
              aria-label={_('Copy')}
              title={_('Copy')}
              disabled={!selectedNotes.some(({ text, note }) => text?.trim() || note?.trim())}
              onClick={() => void copySelected()}
            >
              <FiCopy size={iconSize16} />
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
              aria-label={_('Delete')}
              title={_('Delete')}
              disabled={selectedNotes.length === 0}
              onClick={() => setConfirmDelete(true)}
            >
              <RiDeleteBinLine size={iconSize16} className='text-error' />
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-sm h-8 min-h-8 px-2 font-normal'
              onClick={closeSelection}
            >
              {_('Done')}
            </button>
          </div>
          <div
            role='group'
            aria-label={_('Change Highlight Color')}
            className='flex flex-wrap items-center gap-1.5'
          >
            {colorOptions.map((color) => {
              const label =
                getHighlightColorLabel(settings, color) ||
                (isDefaultHighlightColor(color) ? _(color) : color);
              return (
                <button
                  key={color}
                  type='button'
                  aria-label={label}
                  title={label}
                  disabled={!selectedNotes.some((note) => note.style)}
                  onClick={() => recolorSelected(color)}
                  className='eink-bordered btn btn-ghost h-6 min-h-6 w-6 rounded-full p-0'
                >
                  <span
                    className='h-3.5 w-3.5 rounded-full'
                    style={{ backgroundColor: getHighlightColorHex(settings, color) ?? color }}
                  />
                </button>
              );
            })}
          </div>
          {confirmDelete && selectedNotes.length > 0 && (
            <div
              role='group'
              aria-label={_('Delete Selected Annotations?')}
              className='eink-bordered flex flex-col gap-1 rounded border p-2 text-xs'
            >
              <span>{_('Delete Selected Annotations?')}</span>
              <div className='flex flex-wrap justify-end gap-1'>
                <button
                  type='button'
                  className='btn btn-ghost btn-sm px-2'
                  onClick={() => setConfirmDelete(false)}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  className='btn btn-contrast btn-sm px-2'
                  onClick={deleteSelected}
                >
                  {_('Confirm Delete')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div ref={listHostRef}>
        {isEmpty && isFiltering ? (
          <div
            className='flex items-center justify-center overflow-hidden'
            style={{ height: containerHeight }}
          >
            <EmptyState Icon={PiMagnifyingGlass} label={_('No Matching Annotations')} />
          </div>
        ) : isEmpty ? (
          <div
            className='flex items-center justify-center overflow-hidden'
            style={{ height: containerHeight }}
          >
            <EmptyState
              Icon={type === 'annotation' ? PiNotePencil : RiBookmark3Line}
              label={type === 'annotation' ? _('No Annotations') : _('No Bookmarks')}
              hint={type === 'annotation' ? _('Select some text to highlight') : undefined}
              action={
                type === 'bookmark' ? (
                  <button
                    type='button'
                    className='btn btn-contrast h-9 min-h-0 max-w-full flex-nowrap gap-1.5 rounded-lg px-4 text-sm font-medium'
                    onClick={() => eventDispatcher.dispatch('toggle-bookmark', { bookKey })}
                  >
                    <RiBookmarkLine className='shrink-0 text-base' />
                    <span className='min-w-0 truncate'>{_('Bookmark This Page')}</span>
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div
            ref={osRootRef}
            data-overlayscrollbars-initialize=''
            style={{ height: containerHeight }}
          >
            <BooknoteTimeProvider>
              <Virtuoso
                ref={virtuosoRef}
                scrollerRef={handleScrollerRef}
                initialTopMostItemIndex={
                  initialTopIndex > 0 ? { index: initialTopIndex, align: 'center' } : 0
                }
                rangeChanged={({ startIndex, endIndex }) => {
                  visibleCenterRef.current = Math.floor((startIndex + endIndex) / 2);
                }}
                style={{ height: containerHeight }}
                totalCount={flatItems.length}
                computeItemKey={(index) => flatItems[index]?.key ?? index}
                itemContent={renderItem}
                overscan={500}
              />
            </BooknoteTimeProvider>
          </div>
        )}
      </div>
    </div>
  );
};

export default BooknoteView;
