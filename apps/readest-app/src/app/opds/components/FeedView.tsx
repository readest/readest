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
import { useTranslation } from '@/hooks/useTranslation';
import type { OPDSArchiveThumbnailLoader } from '@/services/opds/archiveThumbnails';
import {
  OPDSFeed,
  OPDSGenericLink,
  OPDSGroup,
  OPDSNavigationItem,
  OPDSPublication,
} from '@/types/opds';
import { PublicationCard } from './PublicationCard';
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
  loadArchiveThumbnail?: OPDSArchiveThumbnailLoader;
  isOPDSCatalog: (type?: string) => boolean;
  onAddCatalog?: () => void;
  /** Identifies the feed; its scroll position survives remounts (open a book, come back). */
  scrollKey?: string;
}

const viewPreferenceKey = 'opdsCatalogView';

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
    () => publications.map((pub) => pub.metadata.id ?? pub.metadata.title ?? '').join('\n'),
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

type DetailItem =
  | { kind: 'group'; group: OPDSGroup }
  | { kind: 'navigation'; item: OPDSNavigationItem }
  | { kind: 'publication'; publication: OPDSPublication; groupIndex: number; itemIndex: number };

const savedDetails = new Map<string, { entryKeys: string; state: StateSnapshot }>();

type FeedDetailsProps = Pick<
  FeedViewProps,
  | 'feed'
  | 'baseURL'
  | 'resolveURL'
  | 'onPublicationSelect'
  | 'onGenerateCachedImageUrl'
  | 'loadArchiveThumbnail'
  | 'scrollKey'
> & {
  onNavigate: (url: string) => void;
  renderGroupHeading: (
    group: OPDSGroup,
    compact: boolean,
    navigate: (url: string) => void,
  ) => ReactNode;
};

function FeedDetails({
  feed,
  baseURL,
  resolveURL,
  onNavigate,
  onPublicationSelect,
  onGenerateCachedImageUrl,
  loadArchiveThumbnail,
  scrollKey,
  renderGroupHeading,
}: FeedDetailsProps) {
  const list = useRef<VirtuosoHandle>(null);
  const { items, entryKeys } = useMemo(() => {
    const items: DetailItem[] = [];
    const addEntries = (section: OPDSFeed | OPDSGroup, groupIndex: number) => {
      section.navigation?.forEach((item) => items.push({ kind: 'navigation', item }));
      section.publications?.forEach((publication, itemIndex) =>
        items.push({ kind: 'publication', publication, groupIndex, itemIndex }),
      );
    };
    addEntries(feed, -1);
    feed.groups?.forEach((group, groupIndex) => {
      if (group.metadata) items.push({ kind: 'group', group });
      addEntries(group, groupIndex);
    });

    const entryKeys = JSON.stringify(
      items.map((item) => {
        switch (item.kind) {
          case 'group':
            return [item.kind, item.group.metadata?.title];
          case 'navigation':
            return [item.kind, item.item.href, item.item.title];
          case 'publication': {
            const { metadata, links } = item.publication;
            return [item.kind, metadata?.id ?? metadata?.title, links?.[0]?.href];
          }
        }
      }),
    );
    return { items, entryKeys };
  }, [feed]);
  const [restoreState] = useState(() => {
    const saved = scrollKey === undefined ? undefined : savedDetails.get(scrollKey);
    return saved?.entryKeys === entryKeys ? saved.state : undefined;
  });

  const savePosition = () => {
    if (scrollKey === undefined) return;
    list.current?.getState((state) => savedDetails.set(scrollKey, { entryKeys, state }));
  };
  const navigate = (href: string) => {
    savePosition();
    onNavigate(href);
  };

  return (
    <section className='opds-publications min-h-0 flex-1'>
      <Virtuoso
        ref={list}
        style={{ height: '100%' }}
        totalCount={items.length}
        restoreStateFrom={restoreState}
        itemContent={(index) => {
          const item = items[index]!;
          switch (item.kind) {
            case 'group':
              return (
                <div className='flow-root pt-4'>
                  {renderGroupHeading(item.group, true, navigate)}
                </div>
              );
            case 'navigation':
              return (
                <NavigationCard
                  item={item.item}
                  details
                  baseURL={baseURL}
                  onClick={navigate}
                  resolveURL={resolveURL}
                />
              );
            case 'publication':
              return (
                <PublicationCard
                  publication={item.publication}
                  details
                  baseURL={baseURL}
                  onClick={() => {
                    savePosition();
                    onPublicationSelect(item.groupIndex, item.itemIndex);
                  }}
                  resolveURL={resolveURL}
                  onGenerateCachedImageUrl={onGenerateCachedImageUrl}
                  loadArchiveThumbnail={loadArchiveThumbnail}
                />
              );
          }
        }}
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
  loadArchiveThumbnail,
  onAddCatalog,
  scrollKey,
}: FeedViewProps) {
  const _ = useTranslation();
  const [details, setDetails] = useState(() => {
    try {
      return window.localStorage.getItem(viewPreferenceKey) === 'details';
    } catch {
      return false;
    }
  });
  const selectView = (details: boolean) => {
    setDetails(details);
    try {
      window.localStorage.setItem(viewPreferenceKey, details ? 'details' : 'grid');
    } catch {
      // The view can still change when storage is unavailable.
    }
  };
  const linksByRel = useMemo(() => groupByArray(feed.links, (link) => link.rel), [feed.links]);

  const pagination = useMemo(() => {
    return ['first', 'previous', 'next', 'last'].map((rel) => linksByRel.get(rel));
  }, [linksByRel]);

  const hasEntries =
    feed.publications?.length ||
    feed.navigation?.length ||
    feed.groups?.some((group) => group.publications?.length || group.navigation?.length);

  const showDetails = details && Boolean(hasEntries);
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

  const renderGroupHeading = (
    group: OPDSGroup,
    compact: boolean,
    navigate: (url: string) => void,
  ) =>
    group.metadata && (
      <div className={`flex items-center justify-between gap-2 px-4 ${compact ? 'mb-2' : 'mb-4'}`}>
        <h2 className={`min-w-0 wrap-anywhere font-bold ${compact ? 'text-lg' : 'text-2xl'}`}>
          {group.metadata.title}
        </h2>
        {group.links && group.links.length > 0 && (
          <button
            type='button'
            onClick={() => navigate(group.links?.[0]?.href || '')}
            className='btn btn-sm btn-ghost shrink-0'
          >
            {_('View All')}
          </button>
        )}
      </div>
    );

  const itemContent = useCallback(
    (index: number) => (
      <PublicationCard
        publication={feed.publications![index]!}
        baseURL={baseURL}
        onClick={() => onPublicationSelect(-1, index)}
        resolveURL={resolveURL}
        onGenerateCachedImageUrl={onGenerateCachedImageUrl}
        loadArchiveThumbnail={loadArchiveThumbnail}
      />
    ),
    [
      feed.publications,
      baseURL,
      onPublicationSelect,
      resolveURL,
      onGenerateCachedImageUrl,
      loadArchiveThumbnail,
    ],
  );

  return (
    <div className='flex h-full flex-col'>
      {/* Header */}
      <div className='opds-header flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-6'>
        <div className='min-w-0 wrap-anywhere'>
          {feed.metadata?.title && (
            <h1 className='mb-2 text-xl font-bold'>{feed.metadata.title}</h1>
          )}
          {feed.metadata?.subtitle && (
            <p className='text-base-content/70 text-sm'>{feed.metadata.subtitle}</p>
          )}
        </div>
        {Boolean(hasEntries) && (
          <div className='join'>
            <button
              type='button'
              className={`btn join-item min-h-11 ${details ? 'btn-ghost eink-bordered' : 'btn-contrast'}`}
              aria-pressed={!details}
              onClick={() => selectView(false)}
            >
              {_('Grid')}
            </button>
            <button
              type='button'
              className={`btn join-item min-h-11 ${details ? 'btn-contrast' : 'btn-ghost eink-bordered'}`}
              aria-pressed={details}
              onClick={() => selectView(true)}
            >
              {_('Details')}
            </button>
          </div>
        )}
      </div>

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
                                <span className='truncate'>{link.title || 'Untitled'}</span>
                                {link.properties?.numberOfItems && (
                                  <span className='ml-2 text-xs opacity-70'>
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
          {showDetails && (
            <FeedDetails
              key={scrollKey}
              feed={feed}
              baseURL={baseURL}
              resolveURL={resolveURL}
              onNavigate={handleNavigationClick}
              onPublicationSelect={onPublicationSelect}
              onGenerateCachedImageUrl={onGenerateCachedImageUrl}
              loadArchiveThumbnail={loadArchiveThumbnail}
              scrollKey={scrollKey}
              renderGroupHeading={renderGroupHeading}
            />
          )}
          {/* Navigation Items */}
          {!showDetails && feed.navigation && feed.navigation.length > 0 && (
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
          {!showDetails && feed.publications && feed.publications.length > 0 && (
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
          {!showDetails &&
            feed.groups?.map((group, groupIndex: number) => (
              <section key={groupIndex} className={`shrink-0 ${useCarousel ? 'mb-6' : 'mb-12'}`}>
                {renderGroupHeading(group, useCarousel, handleNavigationClick)}

                {group.navigation &&
                  (useCarousel ? (
                    <GroupCarousel
                      count={group.navigation.length}
                      defaultRowHeight={80}
                      itemContent={(itemIndex) => (
                        <div data-carousel-item className='w-64 pr-4'>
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
                        <div data-carousel-item className='w-32 pr-4'>
                          <PublicationCard
                            publication={group.publications![itemIndex]!}
                            baseURL={baseURL}
                            onClick={() => onPublicationSelect(groupIndex, itemIndex)}
                            resolveURL={resolveURL}
                            onGenerateCachedImageUrl={onGenerateCachedImageUrl}
                            loadArchiveThumbnail={loadArchiveThumbnail}
                          />
                        </div>
                      )}
                    />
                  ) : (
                    <div className={`opds-publications ${gridClassName}`}>
                      {group.publications.map((pub, itemIndex: number) => (
                        <PublicationCard
                          key={itemIndex}
                          publication={pub}
                          baseURL={baseURL}
                          onClick={() => onPublicationSelect(groupIndex, itemIndex)}
                          resolveURL={resolveURL}
                          onGenerateCachedImageUrl={onGenerateCachedImageUrl}
                          loadArchiveThumbnail={loadArchiveThumbnail}
                        />
                      ))}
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
                <IoChevronBack className='h-4 w-4' />
                <IoChevronBack className='-ml-3 h-4 w-4' />
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[1])}
                disabled={!pagination[1]}
                className='btn btn-sm'
                title={_('Previous')}
              >
                <IoChevronBack className='h-4 w-4' />
                {_('Previous')}
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[2])}
                disabled={!pagination[2]}
                className='btn btn-sm'
                title={_('Next')}
              >
                {_('Next')}
                <IoChevronForward className='h-4 w-4' />
              </button>
              <button
                onClick={() => handlePaginationClick(pagination[3])}
                disabled={!pagination[3]}
                className='btn btn-sm'
                title={_('Last')}
              >
                <IoChevronForward className='h-4 w-4' />
                <IoChevronForward className='-ml-3 h-4 w-4' />
              </button>
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
