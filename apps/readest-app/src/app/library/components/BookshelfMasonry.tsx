import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Book, BooksGroup } from '@/types/book';

const IMPORT_KEY = '\0import';
// Window bounds snap to this step, so a scroll re-renders only when the set of
// tiles in reach can change.
const WINDOW_STEP = 200;
// Tile heights and column assignments by shelf layout. Module-scoped so the
// shelf comes back from the reader exactly as it was, and the restored scroll
// position lands on the same tiles. They are only cleared together: heights
// without the columns they were placed in lay the shelf out differently.
const measuredHeights = new Map<string, number>();
const assignments = new Map<string, { keys: string[]; columns: Map<string, number> }>();
const itemKey = (item: Book | BooksGroup) => ('hash' in item ? item.hash : item.id);

export interface MasonryTile {
  column: number;
  top: number;
  height: number;
}
/**
 * Stacks each item under the shortest column (the first one on ties). An item
 * keeps its column once measured, so a cover that loads late moves only the
 * tiles under it instead of reshuffling the screen. Unmeasured items take the
 * average measured height, or `fallback` before anything is measured.
 */
export const layoutMasonry = (
  keys: string[],
  heights: (number | undefined)[],
  columns: number,
  assigned: Map<string, number>,
  fallback: number,
) => {
  const measured = heights.filter((height) => height !== undefined);
  const estimate = measured.length
    ? measured.reduce((sum, height) => sum + height, 0) / measured.length
    : fallback;
  const bottoms = new Array<number>(columns).fill(0);
  const items = keys.map((key, index): MasonryTile => {
    const height = heights[index] ?? estimate;
    let column = assigned.get(key);
    if (column === undefined) {
      column = bottoms.indexOf(Math.min(...bottoms));
      if (heights[index] !== undefined) assigned.set(key, column);
    }
    const top = bottoms[column]!;
    bottoms[column] = top + height;
    return { column, top, height };
  });
  return { items, height: Math.max(0, ...bottoms) };
};

interface BookshelfMasonryProps {
  items: (Book | BooksGroup)[];
  columns: number;
  /** Shelf width in CSS pixels; heights measured at another width are not reused. */
  width: number;
  scale: number;
  scroller: HTMLElement | null;
  /** Pixels rendered beyond each edge of the viewport. */
  overscan: number;
  /** Identifies the shelf and the options that change tile heights. */
  cacheKey: string;
  renderItem: (item: Book | BooksGroup) => ReactNode;
  importTile?: ReactNode;
}
/** A masonry shelf inside one stream row; it renders only the tiles near the viewport. */
export default function BookshelfMasonry({
  items,
  columns,
  width,
  scale,
  scroller,
  overscan,
  cacheKey,
  renderItem,
  importTile,
}: BookshelfMasonryProps) {
  const root = useRef<HTMLDivElement>(null);
  const hasImport = !!importTile;
  const keys = useMemo(
    () => [...items.map(itemKey), ...(hasImport ? [IMPORT_KEY] : [])],
    [items, hasImport],
  );
  const prefix = `${Math.round(width)}:${columns}:${cacheKey}:`;
  // Columns stay assigned until the items or the tile sizes change.
  const assigned = useMemo(() => {
    const saved = assignments.get(prefix);
    if (saved?.keys.length === keys.length && saved.keys.every((key, i) => key === keys[i]))
      return saved.columns;
    const columns = new Map<string, number>();
    assignments.set(prefix, { keys, columns });
    return columns;
  }, [prefix, keys]);
  const [measuredVersion, setMeasuredVersion] = useState(0);
  const layout = useMemo(
    () =>
      layoutMasonry(
        keys,
        keys.map((key) => measuredHeights.get(prefix + key)),
        columns,
        assigned,
        (width / columns) * 1.5,
      ),
    [keys, prefix, columns, assigned, width, measuredVersion],
  );

  const [observer] = useState(() =>
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          let changed = false;
          for (const { target } of entries) {
            const element = target as HTMLElement;
            const key = element.dataset['masonryKey']!;
            const height = element.offsetHeight;
            if (height > 0 && measuredHeights.get(key) !== height) {
              if (measuredHeights.size > 20000) {
                measuredHeights.clear();
                assignments.clear();
              }
              measuredHeights.set(key, height);
              changed = true;
            }
          }
          if (changed) setMeasuredVersion((version) => version + 1);
        }),
  );
  useLayoutEffect(() => () => observer?.disconnect(), [observer]);
  // A new prefix re-observes every tile, which measures it again.
  const observe = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !observer) return;
      observer.observe(element);
      return () => observer.unobserve(element);
    },
    [observer, prefix],
  );

  const [range, setRange] = useState<[number, number]>([0, 0]);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !scroller) return;
    const update = () => {
      const top =
        (scroller.getBoundingClientRect().top - element.getBoundingClientRect().top) / scale;
      const start = Math.floor((top - overscan) / WINDOW_STEP) * WINDOW_STEP;
      const end =
        Math.ceil((top + scroller.clientHeight / scale + overscan) / WINDOW_STEP) * WINDOW_STEP;
      setRange((current) => (current[0] === start && current[1] === end ? current : [start, end]));
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(scroller);
    resize.observe(element);
    // A row above that changes height moves this shelf without a scroll event.
    const rows = element.closest('[data-testid="virtuoso-item-list"]');
    if (rows) resize.observe(rows);
    return () => {
      scroller.removeEventListener('scroll', update);
      resize.disconnect();
    };
  }, [scroller, scale, overscan]);

  const [start, end] = range;
  // In top order, so e-ink paging and Tab move down the shelf. Nothing until
  // the stream knows its width: every estimate would be 0 and fit the window.
  const visible = (width > 0 ? layout.items : [])
    .flatMap((tile, index) => (tile.top < end && tile.top + tile.height > start ? [index] : []))
    .sort((a, b) => layout.items[a]!.top - layout.items[b]!.top || a - b);
  return (
    <div
      ref={root}
      className='relative [--masonry-gap:1rem] sm:[--masonry-gap:0px]'
      style={{ height: layout.height }}
    >
      {visible.map((index) => {
        const { column, top } = layout.items[index]!;
        return (
          <div
            key={keys[index]}
            ref={observe}
            data-masonry-key={prefix + keys[index]}
            data-page-row='items'
            className='absolute min-w-0'
            style={{
              top,
              width: `calc((100% - var(--masonry-gap) * ${columns - 1}) / ${columns})`,
              insetInlineStart: `calc((100% + var(--masonry-gap)) * ${column / columns})`,
            }}
          >
            {index < items.length ? renderItem(items[index]!) : importTile}
          </div>
        );
      })}
    </div>
  );
}
