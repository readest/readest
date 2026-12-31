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
type RenderItem = React.ComponentProps<typeof BookshelfStream>['renderItem'];
const renderWith =
  (height: (book: number) => number): RenderItem =>
  (item, mode, shelf) => (
    <button
      tabIndex={0}
      data-book={'hash' in item ? item.hash : item.id}
      data-section={shelf.id}
      data-mode={mode}
      className='eink-bordered w-full border p-2'
      style={{ height: height(Number('hash' in item ? item.hash : 0)) }}
    >
      {'title' in item ? item.title : item.name}
    </button>
  );
const renderItem = renderWith(heightOf);
const noop = () => {};
const transfer = async () => true;
const renderBook: RenderItem = (item, mode, shelf) => (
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
);
const cover = (width: number, height: number) =>
  `data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/%3E`;
const scrollerOf = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
/** Each rendered tile's slot (the positioned cell around the item). */
const cells = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-book]')).map((el) => ({
    book: Number(el.dataset['book']),
    rect: el.parentElement!.getBoundingClientRect(),
  }));
/** Waits until the shelf shows covers and none has moved for two frames. */
const settled = async (root: HTMLElement) => {
  for (let last = ''; ; ) {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const now = cells(root)
      .map(({ book, rect }) => `${book} ${rect.top} ${rect.height}`)
      .join();
    if (now && now === last) return;
    last = now;
  }
};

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
      await page.viewport(width, 600);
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
    // Other shelves are laid out before the reader comes back.
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) {
      const other = render(
        <div style={{ width: 900, height: 600 }}>
          <BookshelfStream
            sections={[masonry(id, 3)]}
            autoColumns={false}
            fixedColumns={4}
            renderItem={renderItem}
          />
        </div>,
      );
      await waitFor(() =>
        expect(other.container.querySelector(`[data-section="${id}"]`)).toBeTruthy(),
      );
      other.unmount();
    }

    const second = render(stream());
    await waitFor(() => expect(scrollerOf(second.container).scrollTop).toBe(8000), {
      timeout: 5000,
    });
    await waitFor(() => expect(visible(second.container)).toEqual(shown), { timeout: 5000 });
  }, 30000);

  it('pages through a masonry shelf in e-ink without splitting a cover', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    const { container, getByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          sections={[masonry('books', 60)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderWith((book) => (book === 0 ? 900 : heightOf(book)))}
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
    // The button can work before the first cover is measured
    await settled(container);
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
      await settled(container);
      collect();
    }
    expect(next.hasAttribute('disabled')).toBe(true);
    // Book 0 is taller than the page; every cover beside it shows in full on some page.
    expect([...seen].sort((a, b) => a - b)).toEqual(
      books(60)
        .map((_, index) => index)
        .slice(1),
    );
  });

  it('pages back up a masonry shelf in e-ink without splitting a cover', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    // Every seventh cover is taller than the page.
    const tall = (book: number) => book % 7 === 0;
    const { container, getByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          sections={[masonry('books', 60)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderWith((book) => (tall(book) ? 900 : heightOf(book)))}
        />
      </div>,
    );
    const scroller = scrollerOf(container);
    const previous = getByRole('button', { name: 'Previous page' });
    const next = getByRole('button', { name: 'Next page' });
    // Page down with DOM clicks to measure every cover before exercising the
    // Previous page button with browser clicks.
    await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false));
    for (let i = 0; i < 40 && !next.hasAttribute('disabled'); i++) {
      const before = scroller.scrollTop;
      next.click();
      // Let the tiles render and be measured: a DOM click can outrun them and skip covers.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await waitFor(() =>
        expect(scroller.scrollTop > before || next.hasAttribute('disabled')).toBe(true),
      );
      await waitFor(() =>
        expect(next.hasAttribute('disabled')).toBe(
          scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1,
        ),
      );
    }
    expect(next.hasAttribute('disabled')).toBe(true);
    const seen = new Set<number>();
    const collect = () => {
      const { top, bottom } = scroller.getBoundingClientRect();
      for (const { book, rect } of cells(container))
        if (rect.top >= top - 1 && rect.bottom <= bottom + 1) seen.add(book);
    };
    collect();
    for (let i = 0; i < 40 && !previous.hasAttribute('disabled'); i++) {
      const before = scroller.scrollTop;
      await userEvent.click(previous);
      await waitFor(() => expect(scroller.scrollTop).toBeLessThan(before));
      await waitFor(() => expect(previous.hasAttribute('disabled')).toBe(scroller.scrollTop <= 1));
      collect();
    }
    expect(previous.hasAttribute('disabled')).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(
      books(60)
        .map((_, index) => index)
        .filter((book) => !tall(book)),
    );
  });

  it('sizes each cover to its own proportions at the column width', async () => {
    const items = books(3).map((book, index) => ({
      ...book,
      coverImageUrl: [cover(10, 10), cover(10, 20), cover(20, 10)][index],
    }));
    const { container } = render(
      <div style={{ width: 900, height: 900 }}>
        <BookshelfStream
          sections={[{ definition: masonry('covers', 0).definition, items }]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderBook}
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

  it('keeps the shelf below filled when the shelf above shrinks without a scroll', async () => {
    const { container } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={[masonry('above', 30), masonry('below', 300)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = scrollerOf(container);
    // Stream rows: heading, shelf above, divider, heading, shelf below.
    const above = () => container.querySelector<HTMLElement>('[data-index="1"]');
    const below = () => container.querySelector<HTMLElement>('[data-index="4"]')!;
    await waitFor(() => expect(container.querySelector('[data-section="above"]')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 500));
    // The end of the shelf above stays in view; the shelf below fills the rest.
    await waitFor(() => {
      const bottom = above()!.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
      scroller.scrollTop += bottom - 150;
      expect(Math.abs(bottom - 150)).toBeLessThan(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(above()!.querySelectorAll('[data-section="above"]').length).toBeGreaterThan(0);
    // Its covers come out shorter than estimated, so the shelf below moves up
    // with no scroll event.
    const top = below().getBoundingClientRect().top;
    for (const tile of container.querySelectorAll<HTMLElement>('[data-section="above"]'))
      tile.style.height = `${Math.max(20, parseFloat(tile.style.height) - 250)}px`;
    await waitFor(() => expect(below().getBoundingClientRect().top).toBeLessThan(top - 400));
    await waitFor(() => {
      const { bottom } = scroller.getBoundingClientRect();
      const tiles = Array.from(
        container.querySelectorAll<HTMLElement>('[data-section="below"]'),
        (el) => el.parentElement!.getBoundingClientRect(),
      );
      const columns = [...new Set(tiles.map(({ left }) => Math.round(left)))];
      expect(columns).toHaveLength(3);
      for (const left of columns)
        expect(
          Math.max(...tiles.filter((r) => Math.round(r.left) === left).map((r) => r.bottom)),
        ).toBeGreaterThanOrEqual(bottom);
    });
  });

  it('gives hidden covers the placeholder shape after a cover has loaded', async () => {
    const shelf = (hideCovers: boolean) => (
      <div style={{ width: 900, height: 900 }}>
        <BookshelfStream
          sections={[
            {
              definition: { ...masonry('covers', 0).definition, hideCovers },
              items: [{ ...books(1)[0]!, coverImageUrl: cover(10, 10) }],
            },
          ]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderBook}
        />
      </div>
    );
    const { container, rerender } = render(shelf(false));
    const aspect = () => {
      const box = container.querySelector<HTMLElement>('.bookitem-main')!.getBoundingClientRect();
      return box.width / box.height;
    };
    await waitFor(() => expect(aspect()).toBeCloseTo(1, 1));
    rerender(shelf(true));
    await waitFor(() => expect(aspect()).toBeCloseTo(28 / 41, 1));
  });

  it('gives a cover that no longer loads the placeholder shape', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const shelf = (
      <div style={{ width: 900, height: 900 }}>
        <BookshelfStream
          sections={[
            {
              definition: masonry('covers', 0).definition,
              items: [{ ...books(1)[0]!, coverImageUrl: url }],
            },
          ]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderBook}
        />
      </div>
    );
    const aspect = (root: HTMLElement) => {
      const box = root.querySelector<HTMLElement>('.bookitem-main')!.getBoundingClientRect();
      return box.width / box.height;
    };
    const first = render(shelf);
    await waitFor(() => expect(aspect(first.container)).toBeCloseTo(1, 1));
    first.unmount();
    // The cover file is gone by the time the shelf comes back.
    URL.revokeObjectURL(url);
    const second = render(shelf);
    await waitFor(() => expect(aspect(second.container)).toBeCloseTo(28 / 41, 1));
  });
});
