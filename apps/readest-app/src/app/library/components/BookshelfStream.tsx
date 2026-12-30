import clsx from 'clsx';
import { LibraryPageDurationsContext } from '@/hooks/useMedianPageDurationSecs';
import { HideBookCoversContext, PlainPlaceholderCoversContext } from '@/components/BookCover';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Virtuoso,
  type Components,
  type ItemProps,
  type StateSnapshot,
  type VirtuosoHandle,
} from 'react-virtuoso';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import type { Book, BooksGroup } from '@/types/book';
import type { BookshelfDefinition } from '@/types/bookshelf';
import { bookshelfName } from '@/services/bookshelves/definitions';
import { useTranslation } from '@/hooks/useTranslation';
import { getDirFromUILanguage } from '@/utils/rtl';
import { useLibraryPagination } from '../hooks/useLibraryPagination';
import BookshelfMasonry from './BookshelfMasonry';

export interface ShelfSection {
  definition: BookshelfDefinition;
  items: (Book | BooksGroup)[];
  hideHeading?: boolean;
  /** The shelf shows the start of a longer list, which this opens. */
  onViewAll?: () => void;
}
interface StreamProps {
  sections: ShelfSection[];
  pageDurations?: Readonly<Record<string, number>>;
  scale?: number;
  autoColumns: boolean;
  fixedColumns: number;
  renderItem: (
    item: Book | BooksGroup,
    layout: 'grid' | 'list',
    shelf: BookshelfDefinition,
  ) => ReactNode;
  footerHeight?: number;
  onScrollerRef?: (element: HTMLElement | Window | null) => void;
  importAction?: ReactNode;
  importTile?: ReactNode;
  pageNavigation?: boolean;
  /** Drop the e-ink Previous/Next buttons; keys still page. */
  hidePageButtons?: boolean;
  navigationBottomInset?: number;
  /** Identifies the shelf view; its scroll state survives remounts (open a book, come back). */
  scrollKey?: string;
  /** Called once the first shelf rows are actually mounted (used to release the e-ink launch placeholder). */
  onRendered?: () => void;
  /** Remounts the scroller when it changes (into or out of a group), so each view restores its own position. */
  navigationKey?: string;
}
// Module-scoped so the position outlives the library page while the reader is open.
// Virtuoso's measured sizes are per row index, so a snapshot is kept with the
// rows that produced it and only restored onto the same rows.
const savedScrollStates = new Map<string, { rowKeys: string; state: StateSnapshot }>();
// Seeds the first render after a remount, so the grid starts with the column
// count (and rows) it had when the snapshot was taken.
let lastStreamWidth = 0;
type StreamRow = {
  key: string;
  section: ShelfSection;
  type: 'divider' | 'heading' | 'empty' | 'carousel' | 'masonry' | 'items';
  items?: (Book | BooksGroup)[];
  hasImport?: boolean;
};
export const bookshelfColumns = (width: number, auto: boolean, fixed: number) =>
  auto
    ? width >= 1536
      ? 12
      : width >= 1280
        ? 8
        : width >= 768
          ? 6
          : width >= 640
            ? 4
            : width >= 360
              ? 3
              : 2
    : Math.max(1, Math.min(24, Math.floor(fixed || 3)));
export const buildBookshelfRows = (
  sections: ShelfSection[],
  columns: number,
  includeImport = false,
): StreamRow[] =>
  sections.flatMap((section, index) => {
    const hasImport =
      includeImport && index === sections.length - 1 && section.definition.layout !== 'carousel';
    const rows: StreamRow[] = index
      ? [{ key: `${section.definition.id}:divider`, section, type: 'divider' }]
      : [];
    if (!section.hideHeading)
      rows.push({ key: `${section.definition.id}:heading`, section, type: 'heading' });
    if (!section.items.length) {
      rows.push({ key: `${section.definition.id}:empty`, section, type: 'empty' });
      if (!hasImport) return rows;
    }
    if (section.definition.layout === 'carousel')
      return [...rows, { key: `${section.definition.id}:carousel`, section, type: 'carousel' }];
    // Masonry tiles don't line up in rows; the shelf places and windows them itself.
    if (section.definition.layout === 'masonry')
      return [
        ...rows,
        { key: `${section.definition.id}:masonry`, section, type: 'masonry', hasImport },
      ];
    const count = section.definition.layout === 'grid' ? columns : 1;
    for (let i = 0; i < section.items.length + Number(hasImport); i += count)
      rows.push({
        key: `${section.definition.id}:row:${i}`,
        section,
        type: 'items',
        items: section.items.slice(i, i + count),
        hasImport: hasImport && i + count > section.items.length,
      });
    return rows;
  });
const itemKey = (item: Book | BooksGroup) => ('hash' in item ? item.hash : item.id);
/** Hands a shelf's cover options to every BookCover rendered inside it. */
const ShelfCovers = ({
  definition,
  children,
}: {
  definition: BookshelfDefinition;
  children: React.ReactNode;
}) => (
  <HideBookCoversContext.Provider value={definition.hideCovers}>
    <PlainPlaceholderCoversContext.Provider value={!!definition.plainPlaceholderCovers}>
      {children}
    </PlainPlaceholderCoversContext.Provider>
  </HideBookCoversContext.Provider>
);

/** A bounded horizontal window; vertical scrolling belongs only to the parent stream. */
export const BookshelfCarousel = ({
  section,
  columns,
  width,
  renderItem,
  hidePageButtons = false,
}: {
  section: ShelfSection;
  columns: number;
  width: number;
  renderItem: StreamProps['renderItem'];
  hidePageButtons?: boolean;
}) => {
  const _ = useTranslation();
  // The start arrow sits on the right in an RTL UI; name each by its side.
  const isRtl = getDirFromUILanguage() === 'rtl';
  const scroller = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [coverCenter, setCoverCenter] = useState<number | null>(null);
  const compact = typeof window !== 'undefined' && window.innerWidth < 640;
  const gap = compact ? 16 : 0;
  const itemWidth = Math.max(40, (width - (compact ? 32 : 16) + gap) / columns);
  // Clamped to the list: a shelf that shrinks while scrolled to the end would
  // otherwise leave `start` past `end` and render no cards.
  const windowStart = (value: number) =>
    Math.min(
      Math.max(0, Math.floor(value / itemWidth) - columns),
      Math.max(0, section.items.length - columns * 3),
    );
  const showPrevious = (value: number) => value > 1;
  const showNext = (value: number) =>
    viewportWidth > 0 && value + viewportWidth < itemWidth * section.items.length - 1;
  const start = windowStart(offset);
  const end = Math.min(section.items.length, start + columns * 3);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      setViewportWidth(element.clientWidth);
      const cover = element.querySelector('.bookitem-main');
      if (cover) {
        const bounds = cover.getBoundingClientRect();
        const viewport = element.getBoundingClientRect();
        const scale = viewport.width / element.offsetWidth || 1;
        setCoverCenter((bounds.top - viewport.top + bounds.height / 2) / scale);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width, columns, section.items]);
  const scrollPage = (direction: number, smooth = false) => {
    const element = scroller.current;
    if (!element) return;
    const rtl = getComputedStyle(element).direction === 'rtl';
    element.scrollBy({
      left: direction * (rtl ? -1 : 1) * (smooth ? element.clientWidth * 0.8 : itemWidth * columns),
      behavior: smooth ? 'smooth' : 'instant',
    });
  };
  return (
    <ShelfCovers definition={section.definition}>
      <div className='group/carousel relative px-4 sm:px-2' data-shelf-layout='carousel'>
        <div
          ref={scroller}
          onScroll={(e) => {
            const next = Math.abs(e.currentTarget.scrollLeft);
            // Every raw scroll event would otherwise re-render the whole
            // window; only a changed window or edge arrow is visible.
            setOffset((current) =>
              windowStart(next) === windowStart(current) &&
              showPrevious(next) === showPrevious(current) &&
              showNext(next) === showNext(current)
                ? current
                : next,
            );
          }}
          className='no-scrollbar -mb-2 overflow-x-auto overflow-y-hidden overscroll-x-contain pb-2'
          data-shelf-viewport=''
          tabIndex={0}
          aria-label={_('Scroll books')}
        >
          <div className='flex items-stretch' style={{ width: itemWidth * section.items.length }}>
            <div aria-hidden style={{ width: start * itemWidth, flexShrink: 0 }} />
            {section.items.slice(start, end).map((item) => (
              <div
                key={itemKey(item)}
                className='min-w-0 shrink-0'
                style={{ width: itemWidth, paddingInlineEnd: gap }}
              >
                {renderItem(item, 'grid', section.definition)}
              </div>
            ))}
            <div
              aria-hidden
              style={{ width: (section.items.length - end) * itemWidth, flexShrink: 0 }}
            />
          </div>
        </div>
        {[-1, 1].map((direction) => {
          if (!(direction < 0 ? showPrevious(offset) : showNext(offset))) return null;
          const Icon = direction < 0 ? MdChevronLeft : MdChevronRight;
          return (
            <button
              key={direction}
              type='button'
              aria-label={direction < 0 !== isRtl ? _('Scroll left') : _('Scroll right')}
              onClick={() => scrollPage(direction, true)}
              style={{ top: coverCenter ?? '50%' }}
              className={`eink:hidden bg-base-100 border-base-content/10 hover:border-base-content/30 pointer-events-none absolute -translate-y-1/2 rounded-full border p-1 opacity-0 shadow-xs transition-[opacity,border-color] duration-200 group-hover/carousel:pointer-events-auto group-hover/carousel:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 ${direction < 0 ? 'start-2' : 'end-2'}`}
            >
              <Icon
                size={20}
                className='text-base-content/60 hover:text-base-content/80 rtl:-scale-x-100'
              />
            </button>
          );
        })}
        {!hidePageButtons && section.items.length > columns && (
          <div className='not-eink:hidden flex justify-end gap-2 pb-1 sm:px-4 sm:pb-3'>
            {[-1, 1].map((direction) => (
              <button
                key={direction}
                type='button'
                className='btn btn-ghost eink-bordered min-h-11'
                aria-label={direction < 0 ? _('Previous books') : _('Next books')}
                onClick={() => scrollPage(direction)}
              >
                {direction < 0 ? _('Previous') : _('Next')}
              </button>
            ))}
          </div>
        )}
      </div>
    </ShelfCovers>
  );
};
interface StreamContext {
  height: number;
  action?: ReactNode;
  scale: number;
}
const StreamItem = ({
  children,
  context,
  item,
  ...props
}: ItemProps<StreamRow> & { context?: StreamContext }) => (
  // A masonry shelf pages by its tiles, which carry their own page rows.
  <div {...props} data-page-row={item.type === 'masonry' ? undefined : item.type}>
    {context && context.scale !== 1 ? (
      // Scale row content only: Virtuoso's viewport and spacers stay in screen pixels.
      <div style={{ zoom: context.scale }}>{children}</div>
    ) : (
      children
    )}
  </div>
);
const StreamFooter = ({ context }: { context?: StreamContext }) => (
  <div style={{ paddingBottom: context?.height || 34 }}>
    {/* Rides the pull-to-refresh rubber band with the shelf rows. */}
    {context?.action && <div className='transform-wrapper'>{context.action}</div>}
  </div>
);
const COMPONENTS: Components<StreamRow, StreamContext> = {
  Item: StreamItem,
  Footer: StreamFooter,
};
interface VirtuosoShelfProps {
  scrollKey?: string;
  rows: StreamRow[];
  rowKeys: string;
  scale: number;
  overscan: number;
  pageNavigation: boolean;
  footerHeight: number;
  importAction?: ReactNode;
  handleScrollerRef: (element: HTMLElement | Window | null) => void;
  setStart: (atTop: boolean) => void;
  setEnd: (atBottom: boolean) => void;
  renderRowContent: (row: StreamRow) => ReactNode;
  onRendered?: () => void;
}
const VirtuosoShelf = ({
  scrollKey,
  rows,
  rowKeys,
  scale,
  overscan,
  pageNavigation,
  footerHeight,
  importAction,
  handleScrollerRef,
  setStart,
  setEnd,
  renderRowContent,
  onRendered,
}: VirtuosoShelfProps) => {
  const virtuoso = useRef<VirtuosoHandle>(null);
  // When the rows changed while away (a new column count, a book added), the
  // snapshot's measured sizes no longer fit; keep its offset alone.
  const [restore] = useState(() => {
    const saved = scrollKey === undefined ? undefined : savedScrollStates.get(scrollKey);
    if (!saved) return {};
    return saved.rowKeys === rowKeys
      ? { state: saved.state }
      : { scrollTop: saved.state.scrollTop };
  });
  const latest = useRef({ scrollKey, rowKeys });
  useLayoutEffect(() => {
    latest.current = { scrollKey, rowKeys };
  });
  // Save on unmount (leaving the library for the reader or switching group/shelf keys),
  // even mid-scroll. Layout cleanup runs before Virtuoso's handle tears down.
  useLayoutEffect(
    () => () => {
      const { scrollKey, rowKeys } = latest.current;
      if (scrollKey === undefined) return;
      virtuoso.current?.getState((state) => savedScrollStates.set(scrollKey, { rowKeys, state }));
    },
    [],
  );
  // Virtuoso mounts its footer before it has measured the viewport and placed
  // any row, which flashed the import action at the top of the page on every
  // library load. Hold it back until these rows are on screen (or there are
  // none to wait for); a sort or search swaps the rows without a remount.
  const [renderedRows, setRenderedRows] = useState<StreamRow[] | null>(null);
  const showAction = renderedRows === rows || rows.length === 0;
  const context = useMemo(
    () => ({ height: footerHeight, action: showAction ? importAction : undefined, scale }),
    [footerHeight, importAction, showAction, scale],
  );
  return (
    // Hide native scrollbars before the deferred overlay initializes.
    <div className='min-h-0 flex-1' data-overlayscrollbars-initialize=''>
      <Virtuoso
        ref={virtuoso}
        restoreStateFrom={restore.state}
        initialScrollTop={restore.scrollTop}
        style={scale !== 1 ? { overflowX: 'hidden' } : undefined}
        data={rows}
        // `overscan` only adds rows once the ones ahead run out; paging needs them on both sides.
        overscan={pageNavigation ? 0 : overscan}
        increaseViewportBy={pageNavigation ? overscan : 0}
        defaultItemHeight={200}
        context={context}
        components={COMPONENTS}
        scrollerRef={handleScrollerRef}
        itemsRendered={(items) => {
          if (items.length > 0) {
            setRenderedRows(rows);
            if (renderedRows !== rows) onRendered?.();
          }
        }}
        atTopStateChange={setStart}
        atBottomStateChange={setEnd}
        atTopThreshold={1}
        atBottomThreshold={1}
        computeItemKey={(_, row) => row.key}
        itemContent={(_index, row) => renderRowContent(row)}
      />
    </div>
  );
};
export default function BookshelfStream({
  sections,
  autoColumns,
  fixedColumns,
  renderItem,
  footerHeight = 34,
  onScrollerRef,
  importAction,
  importTile,
  pageDurations,
  scale = 1,
  pageNavigation = false,
  hidePageButtons = false,
  navigationBottomInset = 0,
  scrollKey,
  navigationKey,
  onRendered,
}: StreamProps) {
  const _ = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(lastStreamWidth);
  const [height, setHeight] = useState(0);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const handleScrollerRef = useCallback(
    (element: HTMLElement | Window | null) => {
      setScroller(element instanceof HTMLElement ? element : null);
      onScrollerRef?.(element);
    },
    [onScrollerRef],
  );
  const [start, setStart] = useState(true);
  const [end, setEnd] = useState(true);
  const turnPage = useLibraryPagination(scroller, pageNavigation);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      lastStreamWidth = element.clientWidth;
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  const columns = bookshelfColumns(width / scale, autoColumns, fixedColumns);
  // E-ink paging needs the rows of the next and the previous page mounted before it turns.
  const overscan = pageNavigation ? Math.max(400, height) : 400;
  const includeImport = !!importTile;
  const rows = useMemo(
    () => buildBookshelfRows(sections, columns, includeImport),
    [sections, columns, includeImport],
  );
  const rowKeys = useMemo(() => rows.map((row) => row.key).join('\n'), [rows]);
  const renderRowContent = (row: StreamRow) => {
    const { definition } = row.section;
    const name = definition.name || _(bookshelfName(definition));
    if (row.type === 'divider')
      return (
        <div
          aria-hidden='true'
          className={`transform-wrapper px-4 pt-1 sm:px-6 ${row.section.hideHeading ? 'pb-2' : 'pb-1'}`}
        >
          <hr className='border-base-content/10 eink:border-base-content border-t' />
        </div>
      );
    if (row.type === 'heading')
      return (
        <div className='transform-wrapper flex items-start'>
          <h2
            data-shelf-id={definition.id}
            className='min-w-0 flex-1 px-4 pb-1 pt-2 text-sm font-semibold sm:px-6 sm:pt-4'
          >
            {name}
          </h2>
          {row.section.onViewAll && (
            <button
              type='button'
              className='touch-target text-base-content/70 eink:text-base-content hover:text-base-content me-4 mt-2 flex shrink-0 items-center text-sm sm:me-6 sm:mt-4'
              onClick={row.section.onViewAll}
            >
              {_('View All')}
              <MdChevronRight aria-hidden className='h-4 w-4 rtl:-scale-x-100' />
            </button>
          )}
        </div>
      );
    if (row.type === 'empty')
      return (
        <p className='text-base-content/60 transform-wrapper px-4 py-8 text-sm sm:px-6'>
          {row.section.hideHeading ? _('No books') : _('No books in {{name}}', { name })}
        </p>
      );
    if (row.type === 'carousel')
      return (
        <div className='transform-wrapper'>
          <BookshelfCarousel
            section={row.section}
            columns={columns}
            width={width / scale}
            renderItem={renderItem}
            hidePageButtons={hidePageButtons}
          />
        </div>
      );
    if (row.type === 'masonry')
      return (
        <ShelfCovers definition={definition}>
          <div data-shelf-layout='masonry' className='transform-wrapper px-4 sm:px-2'>
            <BookshelfMasonry
              items={row.section.items}
              columns={columns}
              width={width / scale}
              scale={scale}
              scroller={scroller}
              overscan={overscan}
              cacheKey={`${definition.id}:${!!definition.coverOnly}:${!!definition.hideCovers}`}
              renderItem={(item) => renderItem(item, 'grid', definition)}
              importTile={row.hasImport ? importTile : undefined}
            />
          </div>
        </ShelfCovers>
      );
    return (
      <ShelfCovers definition={definition}>
        <div
          data-shelf-layout={definition.layout}
          className={clsx(
            'bookshelf-items transform-wrapper grid',
            // List rows carry their own responsive side padding.
            definition.layout === 'grid' && 'gap-x-4 px-4 sm:gap-x-0 sm:px-2',
          )}
          style={{
            gridTemplateColumns: `repeat(${definition.layout === 'grid' ? columns : 1}, minmax(0, 1fr))`,
          }}
        >
          {row.items!.map((item) => (
            <div key={`${definition.id}:${itemKey(item)}`} className='min-w-0'>
              {renderItem(item, definition.layout === 'list' ? 'list' : 'grid', definition)}
            </div>
          ))}
          {row.hasImport && <div className='min-w-0'>{importTile}</div>}
        </div>
      </ShelfCovers>
    );
  };
  return (
    <LibraryPageDurationsContext.Provider value={pageDurations || {}}>
      <div
        ref={root}
        className='flex h-full min-h-0 w-full flex-col'
        data-testid='bookshelf-stream'
      >
        <VirtuosoShelf
          key={navigationKey ?? scrollKey ?? '__default__'}
          scrollKey={scrollKey}
          rows={rows}
          rowKeys={rowKeys}
          scale={scale}
          overscan={overscan}
          pageNavigation={pageNavigation}
          footerHeight={footerHeight}
          importAction={importAction}
          handleScrollerRef={handleScrollerRef}
          setStart={setStart}
          setEnd={setEnd}
          renderRowContent={renderRowContent}
          onRendered={onRendered}
        />
        {pageNavigation && !hidePageButtons && (
          <nav
            aria-label={_('Pagination')}
            className='not-eink:hidden bg-base-100 border-base-content shrink-0 border-t px-4 sm:px-6'
            style={{ paddingBottom: navigationBottomInset }}
          >
            <div className='flex justify-end gap-2 py-2'>
              <button
                type='button'
                className='btn btn-ghost eink-bordered min-h-11'
                aria-label={_('Previous page')}
                disabled={start}
                onClick={() => turnPage(-1)}
              >
                {_('Previous')}
              </button>
              <button
                type='button'
                className='btn btn-ghost eink-bordered min-h-11'
                aria-label={_('Next page')}
                disabled={end}
                onClick={() => turnPage(1)}
              >
                {_('Next')}
              </button>
            </div>
          </nav>
        )}
      </div>
    </LibraryPageDurationsContext.Provider>
  );
}
