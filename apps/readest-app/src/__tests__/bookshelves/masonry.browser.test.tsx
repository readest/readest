import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookshelfItem from '@/app/library/components/BookshelfItem';
import { createBookshelf } from '@/services/bookshelves/definitions';
import BookshelfStream, { type ShelfSection } from '@/app/library/components/BookshelfStream';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: vi.fn() }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, values?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? '')),
}));
await import('@/styles/globals.css');
afterEach(async () => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  await page.viewport(1280, 900);
});

const books = (count: number): Book[] =>
  Array.from({ length: count }, (_, index) => ({
    hash: `${index}`,
    title: `Book ${index}`,
    author: 'Writer',
    format: 'EPUB',
    createdAt: index,
    updatedAt: index,
  }));
const masonry = (id: string, count: number): ShelfSection => ({
  definition: { ...createBookshelf(id, id), layout: 'masonry' },
  items: books(count),
});
// Covers of mixed proportions: square audiobooks next to tall paperbacks.
const heightOf = (book: number) => 120 + (book % 5) * 45;
const renderItem: React.ComponentProps<typeof BookshelfStream>['renderItem'] = (
  item,
  mode,
  shelf,
) => (
  <button
    tabIndex={0}
    data-book={'hash' in item ? item.hash : item.id}
    data-section={shelf.id}
    data-mode={mode}
    className='eink-bordered w-full border p-2'
    style={{ height: heightOf(Number('hash' in item ? item.hash : 0)) }}
  >
    {'title' in item ? item.title : item.name}
  </button>
);
const scrollerOf = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
/** Each rendered tile's slot (the positioned cell around the item). */
const cells = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-book]')).map((el) => ({
    book: Number(el.dataset['book']),
    rect: el.parentElement!.getBoundingClientRect(),
  }));

describe('masonry bookshelf stream in Chromium (#8264)', () => {
  for (const dir of ['ltr', 'rtl']) {
    it(`packs mixed heights into the column count with no gaps in ${dir}`, async () => {
      const { container } = render(
        <div dir={dir} style={{ width: 900, height: 2000 }}>
          <BookshelfStream
            sections={[masonry('books', 12)]}
            autoColumns={false}
            fixedColumns={3}
            renderItem={renderItem}
          />
        </div>,
      );
      await waitFor(() => {
        const all = cells(container);
        expect(all).toHaveLength(12);
        const columns = [...new Set(all.map(({ rect }) => Math.round(rect.left)))].sort(
          (a, b) => a - b,
        );
        expect(columns).toHaveLength(3);
        for (const left of columns) {
          const column = all
            .filter(({ rect }) => Math.round(rect.left) === left)
            .sort((a, b) => a.rect.top - b.rect.top);
          for (let i = 1; i < column.length; i++)
            expect(column[i]!.rect.top).toBeCloseTo(column[i - 1]!.rect.bottom, 0);
        }
        // Reading order starts at the inline start, as in the grid.
        const first = Math.round(all.find(({ book }) => book === 0)!.rect.left);
        expect(first).toBe(dir === 'rtl' ? columns.at(-1) : columns[0]);
        // The slot is as tall as the cover in it, not the row's tallest.
        for (const { book, rect } of all) expect(rect.height).toBeCloseTo(heightOf(book), 0);
      });
      expect(container.querySelector('[data-mode]')!.getAttribute('data-mode')).toBe('grid');
    });
  }

  for (const width of [375, 900, 1600]) {
    it(`virtualizes a large masonry shelf at ${width}px`, async () => {
      const { container } = render(
        <div style={{ width, height: 600 }}>
          <BookshelfStream
            sections={[masonry('books', 3000)]}
            autoColumns
            fixedColumns={3}
            renderItem={renderItem}
          />
        </div>,
      );
      await waitFor(() => expect(container.querySelector('[data-book="0"]')).toBeTruthy());
      expect(container.querySelectorAll('[data-book]').length).toBeLessThan(150);
      const scroller = scrollerOf(container);
      // Unseen covers start with estimated heights; keep going to the updated
      // end. Chromium fires the scroll event itself, once per frame.
      await waitFor(() => {
        scroller.scrollTop = scroller.scrollHeight;
        expect(container.querySelector('[data-book="2999"]')).toBeTruthy();
      });
      expect(container.querySelector('[data-book="0"]')).toBeNull();
      expect(container.querySelectorAll('[data-book]').length).toBeLessThan(150);
      const root = container.querySelector<HTMLElement>('[data-testid="bookshelf-stream"]')!;
      expect(root.scrollWidth).toBeLessThanOrEqual(width + 1);
    });
  }

  it('returns to the same covers after the library remounts (opening a book and coming back)', async () => {
    const stream = () => (
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={[masonry('books', 600)]}
          autoColumns={false}
          fixedColumns={4}
          renderItem={renderItem}
          scrollKey='masonry'
        />
      </div>
    );
    const visible = (root: HTMLElement) => {
      const { top, bottom } = scrollerOf(root).getBoundingClientRect();
      return cells(root)
        .filter(({ rect }) => rect.top >= top && rect.bottom <= bottom)
        .map(({ book }) => book)
        .sort((a, b) => a - b);
    };
    const first = render(stream());
    const scroller = scrollerOf(first.container);
    await waitFor(
      () => {
        scroller.scrollTop = 8000;
        expect(scroller.scrollTop).toBe(8000);
        expect(visible(first.container)[0]).toBeGreaterThan(100);
      },
      { timeout: 5000 },
    );
    // Covers measured after the jump move the ones around them, and on a slow
    // machine that takes a while. A reader opens a book from the shelf once it
    // has held still.
    const placed = () =>
      JSON.stringify(cells(first.container).map(({ book, rect }) => [book, rect.left, rect.top]));
    let layout = placed();
    let still = Date.now();
    await waitFor(
      () => {
        const now = placed();
        if (now !== layout) [layout, still] = [now, Date.now()];
        expect(Date.now() - still).toBeGreaterThanOrEqual(1000);
      },
      { interval: 100, timeout: 10000 },
    );
    const shown = visible(first.container);
    first.unmount();

    const second = render(stream());
    await waitFor(() => expect(scrollerOf(second.container).scrollTop).toBe(8000), {
      timeout: 5000,
    });
    await waitFor(() => expect(visible(second.container)).toEqual(shown), { timeout: 5000 });
  }, 30000);

  it('pages through a masonry shelf in e-ink without skipping a cover', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    const { container, getByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          sections={[masonry('books', 60)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = scrollerOf(container);
    const next = getByRole('button', { name: 'Next page' });
    const seen = new Set<number>();
    const collect = () => {
      const { top, bottom } = scroller.getBoundingClientRect();
      for (const { book, rect } of cells(container))
        if (rect.top >= top - 1 && rect.bottom <= bottom + 1) seen.add(book);
    };
    await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false));
    collect();
    for (let i = 0; i < 20 && !next.hasAttribute('disabled'); i++) {
      const before = scroller.scrollTop;
      await userEvent.click(next);
      await waitFor(() =>
        expect(scroller.scrollTop > before || next.hasAttribute('disabled')).toBe(true),
      );
      await waitFor(() =>
        expect(next.hasAttribute('disabled')).toBe(
          scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1,
        ),
      );
      collect();
    }
    expect(next.hasAttribute('disabled')).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(books(60).map((_, index) => index));
  });

  it('sizes each cover to its own proportions at the column width', async () => {
    const cover = (width: number, height: number) =>
      `data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/%3E`;
    const items = books(3).map((book, index) => ({
      ...book,
      coverImageUrl: [cover(10, 10), cover(10, 20), cover(20, 10)][index],
    }));
    const noop = () => {};
    const transfer = async () => true;
    const { container } = render(
      <div style={{ width: 900, height: 900 }}>
        <BookshelfStream
          sections={[{ definition: masonry('covers', 0).definition, items }]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={(item, mode, shelf) => (
            <BookshelfItem
              item={item}
              mode={mode}
              masonry={shelf.layout === 'masonry'}
              coverFit='crop'
              isSelectMode={false}
              itemSelected={false}
              transferProgress={null}
              setLoading={noop}
              toggleSelection={noop}
              handleGroupBooks={noop}
              handleBookDownload={transfer}
              handleBookUpload={transfer}
              handleBookDelete={transfer}
              handleSetSelectMode={noop}
              handleShowDetailsBook={noop}
              handleLibraryNavigation={noop}
              handleUpdateReadingStatus={noop}
              showTimeRemaining={false}
            />
          )}
        />
      </div>,
    );
    await waitFor(() => {
      const boxes = Array.from(container.querySelectorAll<HTMLElement>('.bookitem-main'), (el) =>
        el.getBoundingClientRect(),
      );
      expect(boxes).toHaveLength(3);
      const width = boxes[0]!.width;
      expect(width).toBeGreaterThan(100);
      boxes.forEach((box, index) => {
        expect(box.width).toBeCloseTo(width, 0);
        expect(box.width / box.height).toBeCloseTo([1, 0.5, 2][index]!, 1);
      });
    });
  });
});
