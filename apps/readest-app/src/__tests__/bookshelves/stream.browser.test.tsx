import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { OverlayScrollbars } from 'overlayscrollbars';
import 'overlayscrollbars/overlayscrollbars.css';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookCover from '@/components/BookCover';
import BookshelfItem from '@/app/library/components/BookshelfItem';
import { createBookshelf, DEFAULT_BOOKSHELF_ID } from '@/services/bookshelves/definitions';
import { hlcPack } from '@/libs/crdt';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import BookshelfStream, {
  BookshelfCarousel,
  type ShelfSection,
} from '@/app/library/components/BookshelfStream';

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
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: false });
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
const section = (
  id: string,
  layout: ShelfSection['definition']['layout'],
  count: number,
): ShelfSection => ({ definition: { ...createBookshelf(id, id), layout }, items: books(count) });
const renderItem: React.ComponentProps<typeof BookshelfStream>['renderItem'] = (
  item,
  mode,
  shelf,
) => (
  <button
    tabIndex={0}
    data-book={'hash' in item ? item.hash : item.id}
    data-section={shelf.id}
    className='eink-bordered w-full border p-2'
    style={{ height: mode === 'grid' ? 180 : 64 }}
  >
    {'title' in item ? item.title : item.name}
  </button>
);
const noopItem = () => {};
const transferItem = async () => true;
const renderBookshelfItem: React.ComponentProps<typeof BookshelfStream>['renderItem'] = (
  item,
  mode,
) => (
  <BookshelfItem
    item={item}
    mode={mode}
    coverFit='crop'
    isSelectMode={false}
    itemSelected={false}
    transferProgress={null}
    setLoading={noopItem}
    toggleSelection={noopItem}
    handleGroupBooks={noopItem}
    handleBookDownload={transferItem}
    handleBookUpload={transferItem}
    handleBookDelete={transferItem}
    handleSetSelectMode={noopItem}
    handleShowDetailsBook={noopItem}
    handleLibraryNavigation={noopItem}
    handleUpdateReadingStatus={noopItem}
    showTimeRemaining={false}
  />
);
// The box a tap lands on: the button, grown by its ::before.
const hitArea = (button: HTMLElement) => {
  const box = button.getBoundingClientRect();
  const before = getComputedStyle(button, '::before');
  const w = Math.max(box.width, parseFloat(before.width) || 0);
  const h = Math.max(box.height, parseFloat(before.height) || 0);
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2, width: w };
};
describe('mixed bookshelf stream in Chromium', () => {
  it('hides native scrollbars and keeps shelf width stable through overlay initialization', async () => {
    const { container } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={[section('books', 'grid', 120)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));
    // Check before the deferred initializer runs, even on platforms where
    // native scrollbars overlay content and consume no width.
    expect(getComputedStyle(scroller).scrollbarWidth).toBe('none');
    const width = scroller.clientWidth;
    const rowWidth = container.querySelector('.bookshelf-items')!.getBoundingClientRect().width;
    const instance = OverlayScrollbars(
      {
        target: scroller.parentElement!,
        elements: { viewport: scroller },
      },
      {},
    );
    try {
      expect(scroller.clientWidth).toBe(width);
      expect(container.querySelector('.bookshelf-items')!.getBoundingClientRect().width).toBe(
        rowWidth,
      );
      expect(getComputedStyle(scroller).scrollbarWidth).toBe('none');
      scroller.scrollTop = 300;
      fireEvent.scroll(scroller);
      await waitFor(() => expect(scroller.scrollTop).toBe(300));
    } finally {
      instance.destroy();
    }
  });

  it('shows the import action after the shelves and moves it with the overscroll', async () => {
    const { container } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={[section('books', 'carousel', 3)]}
          autoColumns={false}
          fixedColumns={3}
          importAction={<button type='button'>Import Books</button>}
          renderItem={renderItem}
        />
      </div>,
    );
    const locator = page.getByRole('button', { name: 'Import Books' });
    await expect.element(locator).toBeInTheDocument();
    const button = locator.element();
    expect(container.querySelector('[data-book]')).not.toBeNull();
    // The pull-to-refresh rubber band translates every `.transform-wrapper`.
    expect(button.closest('.transform-wrapper')).not.toBeNull();
  });
  it('holds the import action back for new rows and keeps it for recomputed ones', async () => {
    const stream = (sections: ShelfSection[]) => (
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={sections}
          autoColumns={false}
          fixedColumns={3}
          importAction={<button type='button'>Import Books</button>}
          renderItem={renderItem}
        />
      </div>
    );
    const { rerender } = render(stream([section('books', 'carousel', 3)]));
    const locator = page.getByRole('button', { name: 'Import Books' });
    await expect.element(locator).toBeInTheDocument();
    // Same rows, new identity (a store update recomputing the shelves).
    rerender(stream([section('books', 'carousel', 3)]));
    await expect.element(locator).toBeInTheDocument();
    // Another shelf: the action waits for its rows, then returns.
    rerender(stream([section('other', 'grid', 6)]));
    await expect.element(locator).toBeInTheDocument();
    expect(document.querySelector('[data-section="other"]')).not.toBeNull();
  });
  it('shows the library page controls only in e-ink mode', () => {
    const { queryByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          sections={[section('books', 'grid', 30)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    expect(queryByRole('button', { name: 'Next page' })).toBeNull();
    document.documentElement.setAttribute('data-eink', 'true');
    expect(queryByRole('button', { name: 'Next page' })).not.toBeNull();
    document.documentElement.setAttribute('data-eink', 'false');
    expect(queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(queryByRole('button', { name: 'Previous page' })).toBeNull();
  });
  it('hides the e-ink page buttons on request but keeps key paging', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    const { container, queryByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          hidePageButtons
          sections={[section('carousel', 'carousel', 12), section('books', 'grid', 60)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    await waitFor(() => expect(container.querySelector('[data-book]')).toBeTruthy());
    expect(queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(queryByRole('button', { name: 'Next books' })).toBeNull();
    fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' });
    await waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
  });
  it('keeps a heading with its first grid row across mixed shelves and reaches the last page', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    const { container, getByRole } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          pageNavigation
          sections={[section('List', 'list', 5), section('Grid', 'grid', 18)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    const next = getByRole('button', { name: 'Next page' });
    await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false));
    // Use browser input so clicks do not outrun Virtuoso's layout/scroll updates.
    await userEvent.click(next);
    await waitFor(() => {
      const heading = getByRole('heading', { name: 'Grid' }).getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      expect(heading.top).toBeGreaterThanOrEqual(viewport.top);
      expect(heading.top - viewport.top).toBeLessThan(20);
      const first = container.querySelector('[data-section="Grid"]')!.getBoundingClientRect();
      expect(first.bottom).toBeLessThanOrEqual(viewport.bottom);
    });
    // Virtuoso reports atBottom (which drives `disabled`) after the scroll lands,
    // so wait for the button to agree with the scroll position before deciding
    // whether to click again; otherwise the last click targets a button that is
    // about to disable and Playwright times out waiting for it to be enabled.
    const settled = () =>
      waitFor(
        () =>
          expect(next.hasAttribute('disabled')).toBe(
            scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1,
          ),
        { timeout: 5000 },
      );
    container.firstElementChild!.setAttribute('style', 'width: 700px; height: 450px');
    await waitFor(() => expect(scroller.clientHeight).toBeLessThan(450));
    await settled();
    for (let i = 0; i < 10 && !next.hasAttribute('disabled'); i++) {
      const before = scroller.scrollTop;
      await userEvent.click(next);
      await waitFor(() =>
        expect(scroller.scrollTop > before || next.hasAttribute('disabled')).toBe(true),
      );
      await settled();
    }
    await waitFor(() => expect(next.hasAttribute('disabled')).toBe(true));
    const last = container.querySelector('[data-section="Grid"][data-book="17"]')!;
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      scroller.getBoundingClientRect().bottom,
    );
  });
  for (const layout of ['grid', 'list'] as const) {
    it(`pages ${layout} by complete rows and ignores keys in inputs and dialogs`, async () => {
      document.documentElement.setAttribute('data-eink', 'true');
      const { container, getByRole } = render(
        <div style={{ width: 900, height: 600 }}>
          <input aria-label='Search library' />
          <BookshelfStream
            pageNavigation
            sections={[section('books', layout, 120)]}
            autoColumns={false}
            fixedColumns={3}
            renderItem={renderItem}
          />
        </div>,
      );
      const next = getByRole('button', { name: 'Next page' });
      const previous = getByRole('button', { name: 'Previous page' });
      const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
      await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false));
      expect(previous.hasAttribute('disabled')).toBe(true);
      await userEvent.click(next);
      await waitFor(() => {
        expect(scroller.scrollTop).toBeGreaterThan(0);
        expect(previous.hasAttribute('disabled')).toBe(false);
        const top = scroller.getBoundingClientRect().top;
        const row = Array.from(container.querySelectorAll('.bookshelf-items')).find(
          (el) => Math.abs(el.getBoundingClientRect().top - top) < 1,
        );
        expect(row).toBeTruthy();
        expect(next.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          scroller.getBoundingClientRect().bottom,
        );
      });
      await userEvent.click(previous);
      await waitFor(() => expect(scroller.scrollTop).toBe(0));
      fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' });
      await waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
      const offset = scroller.scrollTop;
      fireEvent.keyDown(getByRole('textbox'), { key: 'PageDown', code: 'PageDown' });
      expect(scroller.scrollTop).toBe(offset);
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      dialog.showModal();
      try {
        fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' });
        expect(scroller.scrollTop).toBe(offset);
      } finally {
        dialog.remove();
      }
    });
  }
  for (const layout of ['grid', 'list'] as const) {
    it(`pages back to where the last ${layout} page began`, async () => {
      document.documentElement.setAttribute('data-eink', 'true');
      const { container } = render(
        <div style={{ width: 900, height: 600 }}>
          <BookshelfStream
            pageNavigation
            sections={[section('books', layout, 120)]}
            autoColumns={false}
            fixedColumns={3}
            renderItem={renderItem}
          />
        </div>,
      );
      const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
      const firstBook = () => {
        const { top } = scroller.getBoundingClientRect();
        const books = Array.from(container.querySelectorAll('[data-book]'));
        return books.find((el) => el.getBoundingClientRect().top >= top - 1)?.textContent;
      };
      const turn = async (key: 'PageDown' | 'PageUp') => {
        const from = scroller.scrollTop;
        fireEvent.keyDown(window, { key, code: key });
        await waitFor(() => expect(scroller.scrollTop).not.toBe(from));
        // Virtuoso mounts and drops rows once the scroll lands.
        await new Promise((resolve) => setTimeout(resolve, 200));
        return firstBook();
      };
      await waitFor(() => expect(firstBook()).toBe('Book 0'));
      const pages = [firstBook()];
      for (let i = 0; i < 4; i++) pages.push(await turn('PageDown'));
      const back = [pages.at(-1)];
      for (let i = 0; i < 4; i++) back.unshift(await turn('PageUp'));
      expect(back).toEqual(pages);
    });
  }
  for (const width of [375, 900]) {
    for (const scenario of ['carousel', 'grid', 'eink-carousel'] as const) {
      const eink = scenario === 'eink-carousel';
      const layout = scenario === 'grid' ? 'grid' : 'carousel';
      it(`matches divider gaps for ${scenario} shelves at ${width}px`, async () => {
        await page.viewport(width, 900);
        document.documentElement.setAttribute('data-eink', String(eink));
        const noop = () => {};
        const transfer = async () => true;
        const { container, getByRole } = render(
          <div style={{ width, height: 900 }}>
            <BookshelfStream
              sections={[
                section('First', layout, 3),
                section('Audiobooks', layout, 3),
                { ...section('Default', layout, 3), hideHeading: true },
              ]}
              autoColumns={false}
              fixedColumns={eink ? 2 : 3}
              renderItem={(item, mode) => (
                <BookshelfItem
                  item={item}
                  mode={mode}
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
          const cards = container.querySelectorAll('.book-item');
          expect(cards.length).toBeGreaterThan(0);
          const previousBottom = cards[0]!.getBoundingClientRect().bottom;
          if (eink) {
            const carousel = container.querySelector('[data-shelf-layout="carousel"]')!;
            const buttons = carousel.querySelectorAll('button');
            const previous = buttons[buttons.length - 2]!.getBoundingClientRect();
            const next = buttons[buttons.length - 1]!.getBoundingClientRect();
            const divider = container.querySelector('hr')!.getBoundingClientRect();
            expect(next.right).toBeCloseTo(divider.right, 1);
            expect(previous.top).toBe(next.top);
            expect(next.top - previousBottom).toBeGreaterThan(0);
            expect(divider.top - next.bottom).toBeCloseTo(next.top - previousBottom, 1);
            return;
          }
          expect(cards).toHaveLength(9);
          const coverTop = cards[3]!.querySelector('.bookitem-main')!.getBoundingClientRect().top;
          const heading = getByRole('heading', { name: 'Audiobooks' });
          const headingBounds = heading.getBoundingClientRect();
          const style = getComputedStyle(heading);
          const titleTop = headingBounds.top + parseFloat(style.paddingTop);
          const titleBottom = headingBounds.bottom - parseFloat(style.paddingBottom);
          const divider = container.querySelector('hr')!.getBoundingClientRect();
          const gap = coverTop - titleBottom;
          expect(gap).toBeGreaterThan(0);
          expect(divider.top - previousBottom).toBeCloseTo(gap, 1);
          expect(titleTop - divider.bottom).toBeCloseTo(gap, 1);
          const defaultCoverTop = cards[6]!
            .querySelector('.bookitem-main')!
            .getBoundingClientRect().top;
          const defaultDivider = container.querySelectorAll('hr')[1]!.getBoundingClientRect();
          // Untitled shelves also need the visual breathing room below the title's text.
          expect(defaultCoverTop - defaultDivider.bottom).toBeCloseTo(width < 640 ? 16 : 24, 1);
        });
      });
    }
  }
  for (const width of [375, 900]) {
    it(`insets list rows by the row's own responsive padding only at ${width}px`, async () => {
      await page.viewport(width, 900);
      const noop = () => {};
      const transfer = async () => true;
      const { container } = render(
        <div style={{ width, height: 900 }}>
          <BookshelfStream
            sections={[section('List', 'list', 2)]}
            autoColumns={false}
            fixedColumns={3}
            renderItem={(item, mode) => (
              <BookshelfItem
                item={item}
                mode={mode}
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
        const row = container.querySelector('.book-item')!.getBoundingClientRect();
        const shelf = container
          .querySelector('[data-shelf-layout="list"]')!
          .getBoundingClientRect();
        const inset = width < 640 ? 16 : 24;
        expect(row.left - shelf.left).toBeCloseTo(inset, 1);
        expect(shelf.right - row.right).toBeCloseTo(inset, 1);
      });
    });
  }
  // A phone grid shows the cloud state on the cover and no other buttons (#8822).
  it('shows no book action buttons in an auto grid at 390px, only 44px cover badges', async () => {
    await page.viewport(390, 900);
    const grid: ShelfSection = {
      definition: { ...createBookshelf('books', 'books'), layout: 'grid' },
      items: books(12),
    };
    const { container } = render(
      <div style={{ width: 390, height: 900 }}>
        <BookshelfStream
          sections={[grid]}
          autoColumns
          fixedColumns={3}
          renderItem={renderBookshelfItem}
        />
      </div>,
    );
    await waitFor(() => expect(container.querySelectorAll('.book-item').length).toBeGreaterThan(3));
    const items = [...container.querySelectorAll<HTMLElement>('.book-item')];
    for (const item of items) {
      const buttons = [...item.querySelectorAll('button')].filter((b) => b.checkVisibility());
      expect(buttons.length, item.textContent!).toBe(1);
      expect(buttons[0]!.querySelector('.book-cloud-badge')?.checkVisibility()).toBe(true);
      const { width, height } = buttons[0]!.getBoundingClientRect();
      expect([width, height]).toEqual([44, 44]);
    }
  });
  for (const width of [640, 768, 1440]) {
    for (const narrated of [false, true]) {
      it(`keeps 44px book action targets apart in an auto grid at ${width}px on a touch screen${narrated ? ', narrated' : ''}`, async () => {
        await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await page.viewport(width, 900);
        const grid: ShelfSection = {
          definition: { ...createBookshelf('books', 'books'), layout: 'grid' },
          items: books(12).map((book) => ({ ...book, hasNarration: narrated || undefined })),
        };
        const { container } = render(
          <div style={{ width, height: 900 }}>
            <BookshelfStream
              sections={[grid]}
              autoColumns
              fixedColumns={3}
              renderItem={renderBookshelfItem}
            />
          </div>,
        );
        await waitFor(() =>
          expect(container.querySelectorAll('.book-item').length).toBeGreaterThan(3),
        );
        expect(container.querySelector('[data-shelf-layout="grid"]')).toBeTruthy();
        const firstRowTop = container.querySelector('.book-item')!.getBoundingClientRect().top;
        const targets = [...container.querySelectorAll<HTMLElement>('.book-item button')]
          .filter(
            (button) =>
              button.checkVisibility() &&
              button.closest('.book-item')!.getBoundingClientRect().top === firstRowTop,
          )
          .map((button) => ({ name: button.getAttribute('aria-label'), ...hitArea(button) }))
          .sort((a, b) => a.left - b.left);
        expect(targets.length).toBeGreaterThan(3);
        for (const [index, target] of targets.entries()) {
          expect(target.width, `${target.name} ${index}`).toBeGreaterThanOrEqual(44);
          const next = targets[index + 1];
          if (next)
            expect(target.right, `${target.name} ${index}`).toBeLessThanOrEqual(next.left + 0.5);
        }
      });
    }
  }
  // Phones show no buttons under a grid or carousel title (#8822), so this runs
  // at the narrowest width that still has them.
  it("keeps a carousel book's 44px action hit areas inside the scroller at 640px", async () => {
    await page.viewport(640, 900);
    const { container } = render(
      <div style={{ width: 640, height: 900 }}>
        <BookshelfStream
          sections={[section('Recent', 'carousel', 3)]}
          autoColumns={false}
          fixedColumns={3}
          renderItem={renderBookshelfItem}
        />
      </div>,
    );
    await waitFor(() =>
      expect(
        [
          ...container.querySelectorAll<HTMLElement>(
            '[data-shelf-layout="carousel"] .book-item button',
          ),
        ].filter((button) => button.checkVisibility()).length,
      ).toBeGreaterThan(0),
    );
    const scroller = container.querySelector('[data-shelf-viewport]')!.getBoundingClientRect();
    for (const button of container.querySelectorAll<HTMLElement>(
      '[data-shelf-layout="carousel"] .book-item button',
    )) {
      expect(hitArea(button).bottom, button.getAttribute('aria-label')!).toBeLessThanOrEqual(
        scroller.bottom + 0.5,
      );
    }
  });
  it('keeps virtual row measurements correct while scrolling a scaled preview', async () => {
    const { container } = render(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          scale={0.5}
          sections={[section('scaled', 'list', 5000)]}
          autoColumns
          fixedColumns={6}
          renderItem={renderItem}
        />
      </div>,
    );
    const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    await waitFor(() => expect(container.querySelector('[data-book="0"]')).toBeTruthy());
    await waitFor(() => {
      // Unseen rows start with estimated heights; keep scrolling to the updated end.
      scroller.scrollTop = scroller.scrollHeight;
      fireEvent.scroll(scroller);
      const last = container.querySelector<HTMLElement>('[data-book="4999"]')!;
      expect(last).toBeTruthy();
      expect(last.getBoundingClientRect().height).toBe(32);
      expect(
        Math.abs(
          last.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - 34),
        ),
      ).toBeLessThan(2);
    });
    expect(container.querySelectorAll('[data-book]').length).toBeLessThan(100);
  });
  it('updates cover visibility independently in carousel and grid shelves', async () => {
    const items = books(6).map((book) => ({
      ...book,
      coverImageUrl:
        'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/%3E',
    }));
    const renderCovers = (hidden: boolean) => (
      <div style={{ width: 900, height: 900 }}>
        <BookshelfStream
          autoColumns
          fixedColumns={6}
          sections={[
            {
              definition: { ...createBookshelf('Carousel', 'carousel'), hideCovers: hidden },
              items,
            },
            {
              definition: {
                ...createBookshelf('Grid', 'grid'),
                layout: 'grid',
                hideCovers: !hidden,
              },
              items,
            },
          ]}
          renderItem={(item) => (
            <div style={{ height: 180 }}>{'hash' in item && <BookCover book={item} />}</div>
          )}
        />
      </div>
    );
    const { container, rerender } = render(renderCovers(true));
    await waitFor(() =>
      expect(container.querySelector('[data-shelf-layout="grid"] img')).toBeTruthy(),
    );
    expect(container.querySelector('[data-shelf-layout="carousel"] img')).toBeNull();
    rerender(renderCovers(false));
    await waitFor(() =>
      expect(container.querySelector('[data-shelf-layout="carousel"] img')).toBeTruthy(),
    );
    expect(container.querySelector('[data-shelf-layout="grid"] img')).toBeNull();
  });
  for (const plain of ['carousel', 'grid'] as const) {
    it(`gives only the ${plain} shelf plain placeholder covers (#7549)`, async () => {
      // The Default shelf has the option on; a shelf that never set it must not inherit it.
      const stamp = hlcPack(1_700_000_000_000, 0, 'dev');
      const defaultShelf = {
        ...createBookshelf('', DEFAULT_BOOKSHELF_ID),
        plainPlaceholderCovers: true,
      };
      const settings = useSettingsStore.getState().settings;
      useSettingsStore.setState({
        settings: {
          ...DEFAULT_SYSTEM_SETTINGS,
          bookshelves: {
            rows: {
              [DEFAULT_BOOKSHELF_ID]: {
                user_id: '',
                kind: 'bookshelf',
                replica_id: DEFAULT_BOOKSHELF_ID,
                fields_jsonb: { definition: { v: defaultShelf, t: stamp, s: 'dev' } },
                deleted_at_ts: null,
                updated_at_ts: stamp,
                reincarnation: null,
                manifest_jsonb: null,
                schema_version: 1,
              },
            },
          },
        } as SystemSettings,
      });
      try {
        const items = books(6).map((book) => ({ ...book, coverImageUrl: null }));
        const { container } = render(
          <div style={{ width: 900, height: 900 }}>
            <BookshelfStream
              autoColumns
              fixedColumns={6}
              sections={[
                {
                  definition: {
                    ...createBookshelf('Carousel', 'carousel'),
                    ...(plain === 'carousel' && { plainPlaceholderCovers: true }),
                  },
                  items,
                },
                {
                  definition: {
                    ...createBookshelf('Grid', 'grid'),
                    layout: 'grid',
                    ...(plain === 'grid' && { plainPlaceholderCovers: true }),
                  },
                  items,
                },
              ]}
              renderItem={(item) => (
                <div style={{ height: 180 }}>{'hash' in item && <BookCover book={item} />}</div>
              )}
            />
          </div>,
        );
        const background = (layout: string) =>
          container.querySelector<HTMLElement>(`[data-shelf-layout="${layout}"] .fallback-cover`)
            ?.style.backgroundColor;
        const colored = plain === 'carousel' ? 'grid' : 'carousel';
        await waitFor(() => expect(background(colored)).toBeTruthy());
        expect(background(plain)).toBe('');
      } finally {
        useSettingsStore.setState({ settings });
      }
    });
  }
  for (const eink of [false, true]) {
    it(`uses ${eink ? 'page buttons' : 'scroll arrows'} for carousel navigation`, async () => {
      document.documentElement.setAttribute('data-eink', String(eink));
      const { container, getByRole, queryByRole } = render(
        <div style={{ width: 900 }}>
          <BookshelfCarousel
            section={section('navigation', 'carousel', 12)}
            width={900}
            columns={6}
            renderItem={renderItem}
          />
          <button>Outside carousel</button>
        </div>,
      );
      expect(!!queryByRole('button', { name: 'Next books' })).toBe(eink);
      expect(!!queryByRole('button', { name: 'Scroll right' })).toBe(!eink);
      if (!eink) {
        const next = getByRole('button', { name: 'Scroll right' });
        await userEvent.click(getByRole('button', { name: 'Outside carousel' }));
        await waitFor(() => expect(getComputedStyle(next).opacity).toBe('0'));
        await page.getByRole('button', { name: 'Book 0', exact: true }).hover();
        await waitFor(() => expect(getComputedStyle(next).opacity).toBe('1'));
        await userEvent.click(next);
      } else {
        fireEvent.click(getByRole('button', { name: 'Next books' }));
      }
      await waitFor(() =>
        expect(
          container.querySelector<HTMLElement>('.overflow-x-auto')!.scrollLeft,
        ).toBeGreaterThan(0),
      );
      if (!eink) {
        const previous = await waitFor(() => getByRole('button', { name: 'Scroll left' }));
        const outside = getByRole('button', { name: 'Outside carousel' });
        await userEvent.hover(outside);
        await waitFor(() => expect(getComputedStyle(previous).opacity).toBe('0'));
        await userEvent.click(outside);
        await userEvent.tab({ shift: true });
        const next = getByRole('button', { name: 'Scroll right' });
        expect(document.activeElement).toBe(next);
        await waitFor(() => expect(getComputedStyle(next).opacity).toBe('1'));
      }
    });
  }
  for (const width of [375, 900, 1600]) {
    for (const dir of ['ltr', 'rtl']) {
      it(`virtualizes a large library at ${width}px in ${dir}`, async () => {
        const { container } = render(
          <div dir={dir} data-eink='true' style={{ width, height: 600 }}>
            <BookshelfStream
              sections={[
                section('carousel', 'carousel', 12),
                section('grid', 'grid', 3000),
                section('list', 'list', 3000),
                section('empty', 'list', 0),
              ]}
              autoColumns
              fixedColumns={3}
              renderItem={renderItem}
            />
          </div>,
        );
        await waitFor(() =>
          expect(container.querySelector('[data-shelf-id="carousel"]')).toBeTruthy(),
        );
        expect(container.querySelectorAll('[data-virtuoso-scroller]')).toHaveLength(1);
        expect(container.querySelectorAll('[data-book]').length).toBeLessThan(150);
        const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
        scroller.scrollTop = scroller.scrollHeight;
        fireEvent.scroll(scroller);
        await waitFor(() => expect(container.textContent).toContain('No books in empty'));
        expect(container.querySelectorAll('[data-book]').length).toBeLessThan(150);
        const root = container.querySelector<HTMLElement>('[data-testid="bookshelf-stream"]')!;
        expect(root.scrollWidth).toBeLessThanOrEqual(width + 1);
      });
    }
  }
  it('returns to the same place after the library remounts (opening a book and coming back)', async () => {
    const shelves = (count: number) => [
      section('reading', 'carousel', 12),
      section('books', 'list', count),
      section('more', 'grid', 60),
    ];
    const stream = (count = 300) => (
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={shelves(count)}
          autoColumns
          fixedColumns={3}
          renderItem={renderItem}
          scrollKey='group=a'
        />
      </div>
    );
    const scrollerOf = (root: HTMLElement) =>
      root.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    const firstVisible = (root: HTMLElement) => {
      const top = scrollerOf(root).getBoundingClientRect().top;
      return Array.from(root.querySelectorAll<HTMLElement>('[data-book]')).find(
        (el) => el.getBoundingClientRect().bottom > top,
      );
    };
    const visibleId = (root: HTMLElement) => {
      const el = firstVisible(root);
      return el && `${el.dataset['section']}:${el.dataset['book']}`;
    };
    const first = render(stream());
    const scroller = scrollerOf(first.container);
    await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(8000));
    scroller.scrollTop = 6000;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(visibleId(first.container)).toMatch(/^books:\d{2,}$/));
    // Unmount right away, as when a book is tapped before the scroll settles.
    const scrollTop = scroller.scrollTop;
    const book = visibleId(first.container);
    first.unmount();

    const second = render(stream());
    await waitFor(() => expect(scrollerOf(second.container).scrollTop).toBe(scrollTop));
    expect(visibleId(second.container)).toBe(book);
    second.unmount();

    // Different rows: the saved row sizes no longer apply, so start at the top.
    const changed = render(stream(250));
    await waitFor(() => expect(visibleId(changed.container)).toBe('reading:0'));
    expect(scrollerOf(changed.container).scrollTop).toBe(0);
  });
  it('restores the exact row after switching scrollKey into a sub-group and returning', async () => {
    const renderTallItem: React.ComponentProps<typeof BookshelfStream>['renderItem'] = (
      item,
      _mode,
      shelf,
    ) => (
      <button
        tabIndex={0}
        data-book={'hash' in item ? item.hash : item.id}
        data-section={shelf.id}
        className='eink-bordered w-full border p-2'
        style={{ height: 340 }}
      >
        {'title' in item ? item.title : item.name}
      </button>
    );
    const stream = (scrollKey: string, count: number, columns = 5) => (
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={[section('all', 'grid', count)]}
          autoColumns={false}
          fixedColumns={columns}
          renderItem={renderTallItem}
          scrollKey={scrollKey}
        />
      </div>
    );
    const scrollerOf = (root: HTMLElement) =>
      root.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    const firstVisible = (root: HTMLElement) => {
      const top = scrollerOf(root).getBoundingClientRect().top;
      return Array.from(root.querySelectorAll<HTMLElement>('[data-book]')).find(
        (el) => el.getBoundingClientRect().bottom > top,
      );
    };
    const visibleId = (root: HTMLElement) => {
      const el = firstVisible(root);
      return el && `${el.dataset['section']}:${el.dataset['book']}`;
    };
    const view = render(stream('test-all', 300));
    await waitFor(() => expect(scrollerOf(view.container).scrollHeight).toBeGreaterThan(10000));
    const rootScroller = scrollerOf(view.container);
    rootScroller.scrollTop = 4500;
    fireEvent.scroll(rootScroller);
    await waitFor(() => expect(visibleId(view.container)).toMatch(/^all:\d{2,}$/));
    const scrollTop = rootScroller.scrollTop;
    const expectedBook = visibleId(view.container);

    // Drill into a folder tall enough to scroll while BookshelfStream stays
    // mounted: it opens at its top, not at the parent's offset.
    view.rerender(stream('test-group=clarke', 60));
    await waitFor(() => expect(visibleId(view.container)).toBe('all:0'));
    const groupScroller = scrollerOf(view.container);
    expect(groupScroller.scrollHeight).toBeGreaterThan(groupScroller.clientHeight * 2);
    expect(groupScroller.scrollTop).toBe(0);

    // Return to "All": Virtuoso restores measured row heights + offset cleanly.
    view.rerender(stream('test-all', 300));
    await waitFor(() => expect(scrollerOf(view.container).scrollTop).toBe(scrollTop));
    expect(visibleId(view.container)).toBe(expectedBook);

    // Changing sort or view with the same navigationKey updates items in-place without remounting or resetting scroll.
    const sortedSections = [{ ...section('all', 'grid', 300), items: books(300).reverse() }];
    view.rerender(
      <div style={{ width: 900, height: 600 }}>
        <BookshelfStream
          sections={sortedSections}
          autoColumns={false}
          fixedColumns={5}
          renderItem={renderTallItem}
          scrollKey='test-all&sort=author&order=desc'
          navigationKey='test-all'
        />
      </div>,
    );
    await waitFor(() => expect(scrollerOf(view.container).scrollTop).toBe(scrollTop));

    // The column count changed while inside the group (a resize, a rotated
    // tablet): the snapshot no longer fits the rows, so the offset comes back.
    view.rerender(stream('test-group=clarke', 60));
    await waitFor(() => expect(visibleId(view.container)).toBe('all:0'));
    view.rerender(stream('test-all', 300, 4));
    await waitFor(() => expect(scrollerOf(view.container).scrollTop).toBe(scrollTop));
  });
  it('keeps very large carousels horizontally virtualized and scrollable', async () => {
    document.documentElement.setAttribute('data-eink', 'true');
    const { container, getByRole } = render(
      <div style={{ width: 900 }}>
        <BookshelfCarousel
          section={section('many', 'carousel', 10000)}
          width={900}
          columns={6}
          renderItem={renderItem}
        />
      </div>,
    );
    expect(container.querySelectorAll('[data-book]')).toHaveLength(18);
    fireEvent.click(getByRole('button', { name: 'Next books' }));
    await waitFor(() =>
      expect(container.querySelector<HTMLElement>('.overflow-x-auto')!.scrollLeft).toBeGreaterThan(
        0,
      ),
    );
    expect(container.querySelectorAll('[data-book]').length).toBeLessThanOrEqual(18);
  });
});
