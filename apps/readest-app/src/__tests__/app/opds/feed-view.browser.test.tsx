import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { OPDSFeed, OPDSPublication } from '@/types/opds';
import { FeedView } from '@/app/opds/components/FeedView';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/components/CachedImage', () => ({
  CachedImage: () => <div />,
}));
await import('@/styles/globals.css');

afterEach(cleanup);

const WAIT = { timeout: 5000 };

const feedOf = (count: number): OPDSFeed => ({
  metadata: { title: 'Catalog' },
  links: [],
  publications: Array.from(
    { length: count },
    (_, index): OPDSPublication => ({
      metadata: { id: `urn:book:${index}`, title: `Book ${index}` },
      links: [],
      images: [],
    }),
  ),
});

const renderFeed = (feed: OPDSFeed, scrollKey?: string, listView = false, width = 900) =>
  render(
    <div style={{ width, height: 600 }}>
      <FeedView
        feed={feed}
        baseURL='https://opds.example.com/opds'
        resolveURL={(href, base) => new URL(href, base).toString()}
        onNavigate={vi.fn()}
        onPublicationSelect={vi.fn()}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
        isOPDSCatalog={() => true}
        scrollKey={scrollKey}
        listView={listView}
      />
    </div>,
  );

const scrollerOf = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;

const firstVisible = (root: HTMLElement) => {
  const top = scrollerOf(root).getBoundingClientRect().top;
  const card = Array.from(root.querySelectorAll<HTMLElement>('[data-index]')).find(
    (el) => el.getBoundingClientRect().bottom > top,
  );
  return card?.textContent?.match(/Book \d+/)?.[0];
};

describe('OPDS feed scroll position in Chromium', () => {
  it('returns to the same place after the feed remounts (opening a book and coming back)', async () => {
    const first = renderFeed(feedOf(400), 'https://opds.example.com/opds/all');
    const scroller = scrollerOf(first.container);
    await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(5000), WAIT);
    scroller.scrollTop = 4000;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(firstVisible(first.container)).not.toMatch(/^Book [0-9]$/), WAIT);
    const scrollTop = scroller.scrollTop;
    const book = firstVisible(first.container);
    expect(scrollTop).toBeGreaterThan(0);
    first.unmount();

    const second = renderFeed(feedOf(400), 'https://opds.example.com/opds/all');
    await waitFor(() => expect(scrollerOf(second.container).scrollTop).toBe(scrollTop), WAIT);
    await waitFor(() => expect(firstVisible(second.container)).toBe(book), WAIT);
    second.unmount();

    // A different feed has its own position: it starts at the top.
    const other = renderFeed(feedOf(400), 'https://opds.example.com/opds/other');
    await waitFor(
      () => expect(scrollerOf(other.container).scrollHeight).toBeGreaterThan(5000),
      WAIT,
    );
    expect(scrollerOf(other.container).scrollTop).toBe(0);
    other.unmount();

    // Same key but different entries: the saved offset no longer applies.
    const changed = renderFeed(feedOf(250), 'https://opds.example.com/opds/all');
    await waitFor(
      () => expect(scrollerOf(changed.container).scrollHeight).toBeGreaterThan(3000),
      WAIT,
    );
    expect(scrollerOf(changed.container).scrollTop).toBe(0);
  });
});

describe('OPDS publication cards in Chromium', () => {
  const titled = (titles: string[]): OPDSPublication[] =>
    titles.map((title) => ({
      metadata: { title, author: [{ name: 'Jane Austen', links: [] }] },
      links: [],
      images: [],
    }));
  const longTitles = Array.from({ length: 11 }, (_, i) => `A much longer title, part ${i}`);
  const centerY = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };

  it("fills its column with a short-titled book's cover", async () => {
    const { getByRole } = renderFeed({
      metadata: { title: 'Catalog' },
      links: [],
      publications: titled(['Emma', ...longTitles]),
    });
    const card = await waitFor(() => getByRole('button', { name: 'Emma' }), WAIT);
    const cell = card.parentElement!.getBoundingClientRect();

    expect(cell.width).toBeGreaterThan(100);
    expect(card.getBoundingClientRect().width).toBeCloseTo(cell.width, 1);
  });

  it('centers the carousel arrows on the covers', async () => {
    const { getAllByRole, getAllByText } = renderFeed({
      metadata: { title: 'Catalog' },
      links: [],
      groups: ['Popular', 'Recent'].map((group) => ({
        metadata: { title: group },
        links: [],
        publications: titled(['Emma', ...longTitles]),
      })),
    });
    const arrow = await waitFor(() => getAllByRole('button', { name: 'Scroll right' })[0]!, WAIT);
    // On a busy machine the arrows can show before the books do.
    const title = await waitFor(() => getAllByText('Emma')[0]!, WAIT);
    const cover = title.closest('button')!.firstElementChild!;

    await waitFor(() => expect(Math.abs(centerY(arrow) - centerY(cover))).toBeLessThan(1), WAIT);
  });

  // The grid lays every row out at the height of the first one it renders, and
  // a carousel is as tall as its first card.
  const someInSeries = (count: number, inSeries: (index: number) => boolean) =>
    titled(Array.from({ length: count }, (_, i) => `Book ${i}`)).map((publication, i) => ({
      ...publication,
      metadata: {
        ...publication.metadata,
        ...(inSeries(i) && { belongsTo: { series: { name: 'Saga', position: i } } }),
      },
    }));

  it('keeps grid rows equally tall when only some books are in a series (#9431)', async () => {
    await page.viewport(390, 844);
    onTestFinished(() => page.viewport(1920, 1080));
    const feed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: someInSeries(60, (index) => index >= 3),
    };
    const { container } = renderFeed(feed, undefined, false, 390);
    await waitFor(() => expect(container.textContent).toContain('Saga #3'), WAIT);
    const rows = Array.from(container.querySelectorAll('[data-index]'));

    expect(new Set(rows.map((row) => row.getBoundingClientRect().height)).size).toBe(1);
  });

  it('keeps grid rows equally tall when some books have no author', async () => {
    await page.viewport(390, 844);
    onTestFinished(() => page.viewport(1920, 1080));
    const publications = someInSeries(60, (index) => index >= 6);
    // A row with blank author names, a row with authors, then rows with a series only.
    const feed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: publications.map((publication, index) =>
        index >= 3 && index < 6
          ? publication
          : {
              ...publication,
              metadata: {
                ...publication.metadata,
                author: index < 3 ? [{ name: ' ', links: [] }] : undefined,
              },
            },
      ),
    };
    const { container } = renderFeed(feed, undefined, false, 390);
    await waitFor(() => expect(container.textContent).toContain('Saga #6'), WAIT);
    const rows = Array.from(container.querySelectorAll('[data-index]'));

    expect(new Set(rows.map((row) => row.getBoundingClientRect().height)).size).toBe(1);
    // The empty line goes below the series, not between it and the title.
    const card = container.querySelector('[data-index="6"]')!;
    const [title, series] = ['Book 6', 'Saga'].map((text) =>
      Array.from(card.querySelectorAll('span'))
        .find((span) => span.textContent === text)!
        .getBoundingClientRect(),
    );
    expect(series!.top - title!.bottom).toBeLessThan(4);
  });

  it('shows an author that only a later carousel card has', async () => {
    const [first, ...rest] = titled(['Emma', 'Persuasion', 'Sanditon']);
    const { container, getAllByRole } = renderFeed({
      metadata: { title: 'Catalog' },
      links: [],
      groups: ['Popular', 'Recent'].map((group) => ({
        metadata: { title: group },
        links: [],
        publications: [{ ...first!, metadata: { title: 'Emma' } }, ...rest],
      })),
    });
    const card = await waitFor(() => getAllByRole('button', { name: 'Persuasion' })[0]!, WAIT);
    const scroller = scrollerOf(container.querySelector('[data-testid="group-carousel"]')!);

    await waitFor(
      () =>
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          scroller.getBoundingClientRect().bottom,
        ),
      WAIT,
    );
  });

  it('shows a series that only a later carousel card has (#9431)', async () => {
    const { container, getAllByRole } = renderFeed({
      metadata: { title: 'Catalog' },
      links: [],
      groups: ['Popular', 'Recent'].map((group) => ({
        metadata: { title: group },
        links: [],
        publications: someInSeries(3, (index) => index === 1),
      })),
    });
    const card = await waitFor(() => getAllByRole('button', { name: 'Book 1, Saga #1' })[0]!, WAIT);
    const scroller = scrollerOf(container.querySelector('[data-testid="group-carousel"]')!);

    await waitFor(
      () =>
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          scroller.getBoundingClientRect().bottom,
        ),
      WAIT,
    );
  });

  it('keeps the selection bar on a narrow phone', async () => {
    const { getByRole } = render(
      <div style={{ width: 320, height: 600 }}>
        <FeedView
          feed={{
            metadata: { title: 'Catalog' },
            links: [],
            publications: titled(['Emma']).map((publication) => ({
              ...publication,
              links: [
                {
                  rel: 'http://opds-spec.org/acquisition',
                  href: 'emma.epub',
                  type: 'application/epub+zip',
                },
              ],
            })),
          }}
          baseURL='https://opds.example.com/opds'
          resolveURL={(href, base) => new URL(href, base).toString()}
          onNavigate={vi.fn()}
          onPublicationSelect={vi.fn()}
          onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
          isOPDSCatalog={() => true}
          onDownloadBatch={vi.fn(async () => [])}
        />
      </div>,
    );
    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Select' }), WAIT));
    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Emma' }), WAIT));
    const bar = getByRole('status').parentElement!;

    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
  });

  it.each([
    'ltr',
    'rtl',
  ] as const)("marks selection at the cover's bottom end corner, as the library does (%s)", async (dir) => {
    const downloadable = titled(['Emma', 'Foxtrot']).map((publication) => ({
      ...publication,
      links: [
        {
          rel: 'http://opds-spec.org/acquisition',
          href: `${publication.metadata.title}.epub`,
          type: 'application/epub+zip',
        },
      ],
    }));
    const { getByRole } = render(
      <div dir={dir} style={{ width: 900, height: 600 }}>
        <FeedView
          feed={{
            metadata: { title: 'Catalog' },
            links: [],
            publications: [...downloadable, ...titled(['Delta'])],
          }}
          baseURL='https://opds.example.com/opds'
          resolveURL={(href, base) => new URL(href, base).toString()}
          onNavigate={vi.fn()}
          onPublicationSelect={vi.fn()}
          onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
          isOPDSCatalog={() => true}
          onDownloadBatch={vi.fn(async () => [])}
        />
      </div>,
    );
    const coverOf = (title: string) => getByRole('button', { name: title }).firstElementChild!;
    const markOf = (title: string) => coverOf(title).querySelector('svg');
    await waitFor(() => getByRole('button', { name: 'Emma' }), WAIT);
    expect(markOf('Emma')).toBeNull();

    fireEvent.click(getByRole('button', { name: 'Select' }));
    fireEvent.click(getByRole('button', { name: 'Emma' }));

    // Every book that can be picked shows an empty mark; one that can't shows none.
    expect(markOf('Foxtrot')).not.toBeNull();
    expect(markOf('Delta')).toBeNull();
    const cover = coverOf('Emma').getBoundingClientRect();
    const mark = markOf('Emma')!.getBoundingClientRect();
    expect(cover.bottom - mark.bottom).toBeGreaterThanOrEqual(0);
    expect(cover.bottom - mark.bottom).toBeLessThan(8);
    const inset = dir === 'ltr' ? cover.right - mark.right : mark.left - cover.left;
    expect(inset).toBeGreaterThanOrEqual(0);
    expect(inset).toBeLessThan(8);
    // A picked cover is dimmed and its mark is filled.
    const wash = Array.from(coverOf('Emma').children).find(
      (el) => getComputedStyle(el).backgroundColor === 'rgb(0, 0, 0)',
    );
    expect(wash?.getBoundingClientRect().height).toBeCloseTo(cover.height, 0);
    expect(getComputedStyle(markOf('Emma')!).fill).not.toBe(
      getComputedStyle(markOf('Foxtrot')!).fill,
    );
  });
});

describe('OPDS selection controls in Chromium', () => {
  const centerY = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };

  it.each([1024, 360])('places them by the screen width (%ipx)', async (width) => {
    await page.viewport(width, 800);
    onTestFinished(() => page.viewport(1920, 1080));
    const { getByRole } = render(
      <div style={{ width, height: 600 }}>
        <FeedView
          feed={{
            metadata: { title: 'Catalog' },
            links: [],
            publications: ['Emma', 'Foxtrot'].map((title) => ({
              metadata: { title },
              links: [
                {
                  rel: 'http://opds-spec.org/acquisition',
                  href: `${title}.epub`,
                  type: 'application/epub+zip',
                },
              ],
              images: [],
            })),
          }}
          baseURL='https://opds.example.com/opds'
          resolveURL={(href, base) => new URL(href, base).toString()}
          onNavigate={vi.fn()}
          onPublicationSelect={vi.fn()}
          onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
          isOPDSCatalog={() => true}
          onDownloadBatch={vi.fn(async () => [])}
        />
      </div>,
    );
    const title = getByRole('heading', { name: 'Catalog' });
    const select = await waitFor(() => getByRole('button', { name: 'Select' }), WAIT);
    // The way into select mode sits at the end of the title's line at any width.
    expect(Math.abs(centerY(select) - centerY(title))).toBeLessThan(2);
    const lineEnd = select.getBoundingClientRect().right;

    fireEvent.click(select);
    // With nothing picked yet, Download is disabled and looks it.
    const idle = getByRole('button', { name: 'Download' }) as HTMLButtonElement;
    expect(idle.disabled).toBe(true);
    expect(Number(getComputedStyle(idle).opacity)).toBeLessThan(0.5);
    fireEvent.click(await waitFor(() => getByRole('button', { name: 'Emma' }), WAIT));
    const count = getByRole('status');
    // The count is a check and a number; the words are there for screen readers.
    expect(count.textContent).toBe('1{{count}} selected');
    expect(count.getBoundingClientRect().width).toBeLessThan(40);
    const cancel = getByRole('button', { name: 'Cancel' });
    const download = getByRole('button', { name: 'Download' });
    // Count, Cancel and Download always share one line, Download at its end.
    for (const control of [count, cancel]) {
      expect(Math.abs(centerY(control) - centerY(download))).toBeLessThan(2);
    }
    expect(download.getBoundingClientRect().right).toBeCloseTo(lineEnd, 0);
    if (width >= 640) {
      expect(Math.abs(centerY(download) - centerY(title))).toBeLessThan(2);
    } else {
      expect(count.getBoundingClientRect().top).toBeGreaterThan(
        title.getBoundingClientRect().bottom,
      );
      expect(count.getBoundingClientRect().left).toBeCloseTo(title.getBoundingClientRect().left, 0);
    }
  });
});

describe('OPDS feed list view in Chromium (#8127)', () => {
  it('returns to where the list was left, each time the feed comes back', async () => {
    const key = 'https://opds.example.com/opds/all';
    const first = renderFeed(feedOf(400), key, true);
    const scroller = scrollerOf(first.container);
    await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(5000), WAIT);
    scroller.scrollTop = 4000;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(firstVisible(first.container)).not.toMatch(/^Book [0-9]$/), WAIT);
    const book = firstVisible(first.container);
    first.unmount();

    // No row was clicked: leaving by paging or a facet keeps the place too.
    const second = renderFeed(feedOf(400), key, true);
    await waitFor(() => expect(firstVisible(second.container)).toBe(book), WAIT);

    // Scrolling on and leaving again keeps the newer place, not the first one.
    const secondScroller = scrollerOf(second.container);
    secondScroller.scrollTop = 1000;
    fireEvent.scroll(secondScroller);
    await waitFor(() => expect(firstVisible(second.container)).not.toBe(book), WAIT);
    const newer = firstVisible(second.container);
    second.unmount();

    const third = renderFeed(feedOf(400), key, true);
    await waitFor(() => expect(firstVisible(third.container)).toBe(newer), WAIT);
  });

  it('shows the whole of a long title', async () => {
    const title =
      'The Very Long History of a Very Small Town on the Edge of Nowhere, Volume 12, Revised Edition';
    const feed: OPDSFeed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: [{ metadata: { title }, links: [], images: [] }],
    };
    const { getByText } = renderFeed(feed, undefined, true, 360);
    const heading = await waitFor(() => getByText(title), WAIT);
    const range = document.createRange();
    range.selectNodeContents(heading);
    const lines = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));

    expect(lines.size).toBeGreaterThan(1);
    expect(heading.scrollHeight).toBeLessThanOrEqual(heading.clientHeight + 1);
    expect(heading.scrollWidth).toBeLessThanOrEqual(heading.clientWidth + 1);
  });
});
