'use client';

import { useMemo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Virtuoso,
  VirtuosoGrid,
  type GridStateSnapshot,
  type StateSnapshot,
  type VirtuosoGridHandle,
  type VirtuosoHandle,
} from 'react-virtuoso';
import { IoAdd, IoChevronBack, IoChevronForward, IoFilter } from 'react-icons/io5';
import { MdCheckCircle, MdOutlineLibraryAdd } from 'react-icons/md';
import { PiSelectionAll } from 'react-icons/pi';
import { useTranslation } from '@/hooks/useTranslation';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import {
  OPDSFeed,
  OPDSGenericLink,
  OPDSGroup,
  OPDSNavigationItem,
  OPDSPublication,
} from '@/types/opds';
import { countDetailLines, PublicationCard } from './PublicationCard';
import {
  BatchDownloadDialog,
  getBatchDownloadLinks,
  type DownloadBatch,
} from './BatchDownloadDialog';
import { NavigationCard } from './NavigationCard';
import { GroupCarousel } from './GroupCarousel';
import { groupByArray } from '../utils/opdsUtils';

interface FeedViewProps {
  feed: OPDSFeed;
  baseURL: string;
  resolveURL: (url: string, base: string) => string;
  onNavigate: (url: string) => void;
  onPublicationSelect: (groupIndex: number, itemIndex: number) => void;
  onGenerateCachedImageUrl: (url: string, cacheVersion?: string) => Promise<string>;
  isOPDSCatalog: (type?: string) => boolean;
  onAddCatalog?: () => void;
  onAddToBookshelf?: () => Promise<void>;
  onDownloadBatch?: DownloadBatch;
  /** Identifies the feed; its scroll position survives remounts (open a book, come back). */
  scrollKey?: string;
  /** Shows the entries as full-width rows with whole titles instead of covers (#8127). */
  listView?: boolean;
}

const gridClassName = 'grid grid-cols-3 gap-4 px-4 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';
const navigationClassName =
  'grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 max-[450px]:grid-cols-1';

// Module-scoped so the position outlives FeedView while a publication is open.
// It is only restored onto the same entries it was saved from.
const savedScrollTops = new Map<string, { entryKeys: string; scrollTop: number }>();

interface PublicationsGridProps {
  publications: OPDSPublication[];
  scrollKey?: string;
  itemContent: (index: number) => ReactNode;
}

function PublicationsGrid({ publications, scrollKey, itemContent }: PublicationsGridProps) {
  const grid = useRef<VirtuosoGridHandle>(null);
  const entryKeys = useMemo(
    () =>
      publications
        .map((pub) => pub.metadata.id ?? getOPDSLocalizedText(pub.metadata.title) ?? '')
        .join('\n'),
    [publications],
  );
  const [restoreTop] = useState(() => {
    const saved = scrollKey === undefined ? undefined : savedScrollTops.get(scrollKey);
    return saved?.entryKeys === entryKeys ? saved.scrollTop : 0;
  });
  // Tracking starts once the saved offset is applied, and stops on unmount:
  // removing the scroller from the DOM fires a last scroll at offset 0, and the
  // grid reports 0 before it has laid out, neither of which is a real position.
  const latest = useRef({ scrollKey, entryKeys, tracking: false });
  useLayoutEffect(() => {
    latest.current.scrollKey = scrollKey;
    latest.current.entryKeys = entryKeys;
  });
  useLayoutEffect(() => {
    const current = latest.current;
    return () => {
      current.tracking = false;
    };
  }, []);

  // VirtuosoGrid cannot restore a snapshot onto a list it has not laid out yet,
  // so the offset is applied once the first items are measured.
  const handleReadyStateChanged = useCallback(
    (ready: boolean) => {
      if (!ready || latest.current.tracking) return;
      if (restoreTop > 0) grid.current?.scrollTo({ top: restoreTop });
      latest.current.tracking = true;
    },
    [restoreTop],
  );

  const handleStateChanged = useCallback((state: GridStateSnapshot) => {
    const { scrollKey, entryKeys, tracking } = latest.current;
    if (tracking && scrollKey !== undefined) {
      savedScrollTops.set(scrollKey, { entryKeys, scrollTop: state.scrollTop });
    }
  }, []);

  return (
    <VirtuosoGrid
      ref={grid}
      style={{ height: '100%' }}
      totalCount={publications.length}
      listClassName={gridClassName}
      itemContent={itemContent}
      readyStateChanged={handleReadyStateChanged}
      stateChanged={handleStateChanged}
    />
  );
}

type ListEntry =
  | { kind: 'group'; group: OPDSGroup }
  | { kind: 'navigation'; item: OPDSNavigationItem }
  | { kind: 'publication'; publication: OPDSPublication; groupIndex: number; itemIndex: number };

const listEntryKey = (entry: ListEntry) => {
  switch (entry.kind) {
    case 'group':
      return `group:${entry.group.metadata?.title}`;
    case 'navigation':
      return `navigation:${entry.item.href}`;
    case 'publication':
      return (
        entry.publication.metadata.id ??
        getOPDSLocalizedText(entry.publication.metadata.title) ??
        ''
      );
  }
};

// Like savedScrollTops, but a list snapshot also holds the measured row heights,
// which vary with how far each title wraps.
const savedListStates = new Map<string, { entryKeys: string; state: StateSnapshot }>();

interface FeedListProps {
  feed: OPDSFeed;
  scrollKey?: string;
  renderEntry: (entry: ListEntry) => ReactNode;
}

function FeedList({ feed, scrollKey, renderEntry }: FeedListProps) {
  const list = useRef<VirtuosoHandle>(null);
  const { entries, entryKeys } = useMemo(() => {
    const entries: ListEntry[] = [];
    const addSection = (section: OPDSFeed | OPDSGroup, groupIndex: number) => {
      section.navigation?.forEach((item) => entries.push({ kind: 'navigation', item }));
      section.publications?.forEach((publication, itemIndex) =>
        entries.push({ kind: 'publication', publication, groupIndex, itemIndex }),
      );
    };
    addSection(feed, -1);
    feed.groups?.forEach((group, groupIndex) => {
      if (group.metadata) entries.push({ kind: 'group', group });
      addSection(group, groupIndex);
    });
    return { entries, entryKeys: entries.map(listEntryKey).join('\n') };
  }, [feed]);
  const [restoreState] = useState(() => {
    const saved = scrollKey === undefined ? undefined : savedListStates.get(scrollKey);
    return saved?.entryKeys === entryKeys ? saved.state : undefined;
  });

  // Saved as the list goes away, however the feed was left (a book, a link,
  // paging, a facet, the grid), so coming back finds the latest position.
  // Layout cleanups run while the list is still in the document.
  useLayoutEffect(() => {
    const handle = list.current;
    if (scrollKey === undefined || !handle) return;
    return () => handle.getState((state) => savedListStates.set(scrollKey, { entryKeys, state }));
  }, [scrollKey, entryKeys]);

  return (
    <section className='opds-list min-h-0 flex-1'>
      <Virtuoso
        ref={list}
        style={{ height: '100%' }}
        totalCount={entries.length}
        restoreStateFrom={restoreState}
        itemContent={(index) => renderEntry(entries[index]!)}
      />
    </section>
  );
}

export function FeedView({
  feed,
  baseURL,
  resolveURL,
  onNavigate,
  onPublicationSelect,
  onGenerateCachedImageUrl,
  onAddCatalog,
  onAddToBookshelf,
  onDownloadBatch,
  scrollKey,
  listView = false,
}: FeedViewProps) {
  const _ = useTranslation();
  const linksByRel = useMemo(() => groupByArray(feed.links, (link) => link.rel), [feed.links]);

  const pagination = useMemo(() => {
    return ['first', 'previous', 'next', 'last'].map((rel) => linksByRel.get(rel));
  }, [linksByRel]);

  const [selection, setSelection] = useState<{ feed: OPDSFeed; books: Set<OPDSPublication> }>();
  const [showBatchFor, setShowBatchFor] = useState<OPDSFeed>();
  const selected = selection?.feed === feed ? selection.books : undefined;
  const publications = useMemo(
    () => [
      ...(feed.publications ?? []),
      ...(feed.groups ?? []).flatMap((group) => group.publications ?? []),
    ],
    [feed],
  );
  const downloadable = useMemo(() => {
    if (!onDownloadBatch) return new Set<OPDSPublication>();
    return new Set(
      publications.filter((publication) => getBatchDownloadLinks(publication).length > 0),
    );
  }, [publications, !!onDownloadBatch]);
  // The grid and the carousels size every card by the first one they render.
  const detailLines = useMemo(
    () => publications.reduce((lines, pub) => Math.max(lines, countDetailLines(pub)), 0),
    [publications],
  );

  // A list can also link to a page for each book (Project Gutenberg). It is
  // told from a menu of lists by having more pages.
  const [adding, setAdding] = useState(false);
  const canAddToBookshelf =
    onAddToBookshelf &&
    !selected &&
    (publications.length > 0 || (!!feed.navigation?.length && linksByRel.has('next')));
  const handleAddToBookshelf = async () => {
    setAdding(true);
    await onAddToBookshelf?.();
    setAdding(false);
  };

  const hasFacets = feed.facets && feed.facets.length > 0;

  // When a feed lists several groups, full grids make scrolling past them
  // tedious. Render each group as a compact horizontal carousel instead so the
  // page stays short and groups are easy to skim (readest issue #4750).
  const useCarousel = (feed.groups?.length ?? 0) >= 2;

  const handlePaginationClick = (links?: OPDSGenericLink[]) => {
    if (links && links.length > 0) {
      const url = resolveURL(links[0]?.href || '', baseURL);
      onNavigate(url);
    }
  };

  const handleNavigationClick = (href: string) => {
    const url = resolveURL(href, baseURL);
    onNavigate(url);
  };

  const renderPublication = useCallback(
    (publication: OPDSPublication, groupIndex: number, itemIndex: number, list = false) => {
      const canDownload = downloadable.has(publication);
      const updateSelection = (toggle: boolean) => {
        setSelection((previous) => {
          const books = new Set(previous?.feed === feed ? previous.books : []);
          if (toggle && books.has(publication)) books.delete(publication);
          else books.add(publication);
          return { feed, books };
        });
      };
      return (
        <PublicationCard
          key={itemIndex}
          publication={publication}
          list={list}
          detailLines={list ? 0 : detailLines}
          baseURL={baseURL}
          onClick={() =>
            selected ? updateSelection(true) : onPublicationSelect(groupIndex, itemIndex)
          }
          onLongPress={canDownload ? () => updateSelection(false) : undefined}
          selected={selected?.has(publication)}
          disabled={!!selected && !canDownload}
          resolveURL={resolveURL}
          onGenerateCachedImageUrl={onGenerateCachedImageUrl}
        />
      );
    },
    [
      baseURL,
      detailLines,
      downloadable,
      feed,
      onGenerateCachedImageUrl,
      onPublicationSelect,
      resolveURL,
      selected,
    ],
  );

  const renderGroupHeading = (group: OPDSGroup, compact: boolean) =>
    group.metadata && (
      <div className={`flex items-center justify-between px-4 ${compact ? 'mb-2' : 'mb-4'}`}>
        <h2 className={compact ? 'text-lg font-bold' : 'text-2xl font-bold'}>
          {group.metadata.title}
        </h2>
        {group.links && group.links.length > 0 && (
          <button
            onClick={() => handleNavigationClick(group.links[0]?.href || '')}
            className='btn btn-sm btn-ghost'
          >
            {_('View All')}
          </button>
        )}
      </div>
    );

  const renderListEntry = (entry: ListEntry) => {
    switch (entry.kind) {
      case 'group':
        return <div className='pt-4'>{renderGroupHeading(entry.group, true)}</div>;
      case 'navigation':
        return (
          <NavigationCard
            item={entry.item}
            list
            baseURL={baseURL}
            onClick={handleNavigationClick}
            resolveURL={resolveURL}
          />
        );
      case 'publication':
        return renderPublication(entry.publication, entry.groupIndex, entry.itemIndex, true);
    }
  };

  const itemContent = useCallback(
    (index: number) => renderPublication(feed.publications![index]!, -1, index),
    [feed.publications, renderPublication],
  );

  return (
    <div className='flex h-full flex-col'>
      {/* Header: the selection controls end the title's line, and on a phone
          the count, Cancel and Download move to a line of their own. */}
      <div className='opds-header flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-6 pb-4'>
        <div className={`min-w-0 flex-1 ${canAddToBookshelf ? 'max-sm:basis-full' : ''}`}>
          {feed.metadata?.title && <h1 className='text-xl font-bold'>{feed.metadata.title}</h1>}
          {feed.metadata?.subtitle && (
            <p className='text-base-content/70 mt-1 text-sm'>{feed.metadata.subtitle}</p>
          )}
        </div>
        {canAddToBookshelf && (
          <button
            type='button'
            className='btn btn-sm btn-ghost gap-1.5 max-sm:-ms-3 max-sm:me-auto'
            disabled={adding}
            onClick={() => void handleAddToBookshelf()}
          >
            {adding ? (
              <span className='loading loading-spinner h-4 w-4' />
            ) : (
              <MdOutlineLibraryAdd aria-hidden='true' className='h-4 w-4' />
            )}
            {_('Add to Bookshelf')}
          </button>
        )}
        {downloadable.size > 0 &&
          (selected ? (
            <div className='flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto'>
              {/* A check and a number; the words are the tooltip and what a screen reader says. */}
              <span
                role='status'
                title={_('{{count}} selected', { count: selected.size })}
                className='text-base-content/70 eink:text-base-content me-auto flex items-center gap-1 text-sm tabular-nums sm:me-2'
              >
                <MdCheckCircle aria-hidden='true' className='h-4 w-4' />
                <span aria-hidden='true'>{selected.size}</span>
                <span className='sr-only'>{_('{{count}} selected', { count: selected.size })}</span>
              </span>
              {/* Cancel and Download wrap as a pair, so a long count yields first. */}
              <div className='flex flex-wrap justify-end gap-2'>
                <button
                  type='button'
                  className='btn btn-sm btn-ghost'
                  onClick={() => setSelection(undefined)}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  className='btn btn-sm btn-contrast disabled:opacity-40'
                  onClick={() => setShowBatchFor(feed)}
                  disabled={selected.size === 0}
                >
                  {_('Download')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type='button'
              className='btn btn-sm btn-ghost gap-1.5'
              onClick={() => setSelection({ feed, books: new Set() })}
            >
              <PiSelectionAll aria-hidden='true' className='h-4 w-4' />
              {_('Select')}
            </button>
          ))}
      </div>
      {!!selected?.size && showBatchFor === feed && onDownloadBatch && (
        <BatchDownloadDialog
          publications={[...selected]}
          onDownload={onDownloadBatch}
          onClose={(completed) => {
            setShowBatchFor(undefined);
            if (completed) setSelection(undefined);
          }}
        />
      )}

      <div className='flex min-h-0 flex-1 gap-6'>
        {/* Facets Sidebar */}
        {hasFacets && (
          <aside className='hidden w-64 shrink-0 overflow-y-auto lg:block'>
            <div className='px-4'>
              {onAddCatalog && (
                <div className='mb-4'>
                  <button
                    onClick={onAddCatalog}
                    className='btn btn-primary btn-sm w-full flex items-center justify-center gap-2'
                  >
                    <IoAdd className='h-4 w-4' />
                    {_('Add to My Catalogs')}
                  </button>
                </div>
              )}
              <div className='mb-4 flex items-center gap-2'>
                <IoFilter className='h-5 w-5' />
                <h2 className='text-lg font-semibold'>{_('Filters')}</h2>
              </div>
              <div className='space-y-6'>
                {feed.facets?.map((facet, index: number) => (
                  <section key={index}>
                    {facet.metadata?.title && (
                      <h3 className='text-base-content/70 mb-2 text-sm font-medium'>
                        {facet.metadata.title}
                      </h3>
                    )}
                    <ul className='space-y-1'>
                      {facet.links.map((link, linkIndex: number) => {
                        const isActive = link.rel?.includes('self');
                        const href = resolveURL(link.href || '', baseURL);
                        return (
                          <li key={linkIndex}>
                            <button
                              onClick={() => handleNavigationClick(href)}
                              className={`w-full rounded-sm px-3 py-1.5 text-left text-sm transition-colors ${
                                isActive
                                  ? 'bg-primary text-primary-content font-medium'
                                  : 'hover:bg-base-200'
                              }`}
                            >
                              <div className='flex items-center justify-between'>
                                <span className='truncate' dir='auto'>
                                  {link.title || 'Untitled'}
                                </span>
                                {link.properties?.numberOfItems && (
                                  <span className='ms-2 text-xs opacity-70'>
                                    {link.properties.numberOfItems}
                                  </span>
                                )}
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            </div>
          </aside>
        )}

        {/* Main Content */}
        <div className='flex min-w-0 flex-1 flex-col'>
          {listView && (
            <FeedList
              key={scrollKey}
              feed={feed}
              scrollKey={scrollKey}
              renderEntry={renderListEntry}
            />
          )}

          {/* Navigation Items */}
          {!listView && feed.navigation && feed.navigation.length > 0 && (
            <section className='opds-navigation shrink-0 pb-6'>
              <div className={navigationClassName}>
                {feed.navigation.map((item, index: number) => (
                  <NavigationCard
                    key={index}
                    item={item}
                    baseURL={baseURL}
                    onClick={handleNavigationClick}
                    resolveURL={resolveURL}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Publications Grid - Takes remaining space */}
          {!listView && feed.publications && feed.publications.length > 0 && (
            <section className='opds-publications min-h-0 flex-1'>
              <PublicationsGrid
                key={scrollKey}
                publications={feed.publications}
                scrollKey={scrollKey}
                itemContent={itemContent}
              />
            </section>
          )}

          {/* Groups */}
          {!listView &&
            feed.groups?.map((group, groupIndex: number) => (
              <section key={groupIndex} className={`shrink-0 ${useCarousel ? 'mb-6' : 'mb-12'}`}>
                {renderGroupHeading(group, useCarousel)}

                {group.navigation &&
                  (useCarousel ? (
                    <GroupCarousel
                      count={group.navigation.length}
                      defaultRowHeight={80}
                      itemContent={(itemIndex) => (
                        <div data-carousel-item className='w-64 pe-4'>
                          <NavigationCard
                            item={group.navigation![itemIndex]!}
                            baseURL={baseURL}
                            onClick={handleNavigationClick}
                            resolveURL={resolveURL}
                          />
                        </div>
                      )}
                    />
                  ) : (
                    <div className={`opds-navigation ${gridClassName}`}>
                      {group.navigation.map((item, itemIndex: number) => (
                        <NavigationCard
                          key={itemIndex}
                          item={item}
                          baseURL={baseURL}
                          onClick={handleNavigationClick}
                          resolveURL={resolveURL}
                        />
                      ))}
                    </div>
                  ))}

                {group.publications &&
                  (useCarousel ? (
                    <GroupCarousel
                      count={group.publications.length}
                      defaultRowHeight={250}
                      coverCentered
                      itemContent={(itemIndex) => (
                        <div data-carousel-item className='w-32 pe-4'>
                          {renderPublication(
                            group.publications![itemIndex]!,
                            groupIndex,
                            itemIndex,
                          )}
                        </div>
                      )}
                    />
                  ) : (
                    <div className={`opds-publications ${gridClassName}`}>
                      {group.publications.map((pub, itemIndex) =>
                        renderPublication(pub, groupIndex, itemIndex),
                      )}
                    </div>
                  ))}
              </section>
            ))}

          {/* Pagination */}
          {pagination.some((links) => links && links.length > 0) && (
            <nav className='flex shrink-0 justify-center gap-2 py-4'>
              <button
                onClick={() => handlePaginationClick(pagination[0])}
                disabled={!pagination[0]}
                className='btn btn-sm'
                title={_('First')}
              >
                <IoChevronBack className='h-4 w-4 rtl:-scale-x-100' />
                <IoChevronBack className='-ms-3 h-4 w-4 rtl:-scale-x-100' />
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[1])}
                disabled={!pagination[1]}
                className='btn btn-sm'
                title={_('Previous')}
              >
                <IoChevronBack className='h-4 w-4 rtl:-scale-x-100' />
                {_('Previous')}
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[2])}
                disabled={!pagination[2]}
                className='btn btn-sm'
                title={_('Next')}
              >
                {_('Next')}
                <IoChevronForward className='h-4 w-4 rtl:-scale-x-100' />
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[3])}
                disabled={!pagination[3]}
                className='btn btn-sm'
                title={_('Last')}
              >
                <IoChevronForward className='h-4 w-4 rtl:-scale-x-100' />
                <IoChevronForward className='-ms-3 h-4 w-4 rtl:-scale-x-100' />
              </button>
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
