// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OPDSFeed, OPDSPublication } from '@/types/opds';
import { FeedView } from '@/app/opds/components/FeedView';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/components/Dialog', () => ({
  default: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div role='dialog'>{children}</div> : null,
}));

vi.mock('@/components/CachedImage', () => ({
  CachedImage: () => <div data-testid='cached-image' />,
}));

// jsdom has no layout, so the real Virtuoso renders nothing. Render every item
// synchronously via itemContent, matching the TOCView/BooknoteView test mocks.
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  const renderAll = (
    {
      totalCount,
      itemContent,
    }: { totalCount: number; itemContent: (index: number) => React.ReactNode },
    _ref: React.Ref<unknown>,
  ) => (
    <div>
      {Array.from({ length: totalCount }, (_, index) => (
        <div key={index}>{itemContent(index)}</div>
      ))}
    </div>
  );
  return {
    Virtuoso: React.forwardRef(renderAll),
    VirtuosoGrid: React.forwardRef(renderAll),
  };
});

const pub = (title: string): OPDSPublication => ({
  metadata: { title },
  links: [],
  images: [],
});

const feedWithGroups = (groupTitles: string[]): OPDSFeed => ({
  metadata: { title: 'Catalog' },
  links: [],
  groups: groupTitles.map((title) => ({
    metadata: { title },
    links: [],
    publications: [pub(`${title} A`), pub(`${title} B`)],
  })),
});

const renderFeed = (
  feed: OPDSFeed,
  onPublicationSelect = vi.fn(),
  { listView = false, onNavigate = vi.fn() } = {},
) =>
  render(
    <FeedView
      feed={feed}
      baseURL='https://opds.example.com/opds'
      resolveURL={(href, base) => new URL(href, base).toString()}
      listView={listView}
      onNavigate={onNavigate}
      onPublicationSelect={onPublicationSelect}
      onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      isOPDSCatalog={() => true}
    />,
  );

describe('FeedView groups', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders each group as a horizontal carousel when there are two or more groups', () => {
    renderFeed(feedWithGroups(['Popular', 'Recent']));

    // One carousel per group, not a vertical grid.
    expect(screen.getAllByTestId('group-carousel')).toHaveLength(2);
    expect(screen.getByText('Popular A')).toBeTruthy();
    expect(screen.getByText('Recent B')).toBeTruthy();
  });

  it('does not use a carousel when there is only one group', () => {
    renderFeed(feedWithGroups(['Only Group']));

    expect(screen.queryByTestId('group-carousel')).toBeNull();
    // Publications still render in the (grid) layout.
    expect(screen.getByText('Only Group A')).toBeTruthy();
  });

  it('shows card authors with Calibre pipes restored to commas, joined by & (issue #5183)', () => {
    const feed: OPDSFeed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: [
        {
          metadata: {
            title: 'Two Authors',
            author: [
              { name: 'Doe| John Walter', links: [] },
              { name: 'Smith| James Richard', links: [] },
            ],
          },
          links: [],
          images: [],
        },
      ],
    };
    renderFeed(feed);

    expect(screen.getByText('Doe, John Walter & Smith, James Richard')).toBeTruthy();
  });

  it('selects the right publication when a carousel item is clicked', () => {
    const onPublicationSelect = vi.fn();
    renderFeed(feedWithGroups(['Popular', 'Recent']), onPublicationSelect);

    fireEvent.click(screen.getByText('Recent A'));
    expect(onPublicationSelect).toHaveBeenCalledWith(1, 0);
  });
});

describe('FeedView batch downloads', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('selects two downloadable books, uses EPUB by default, and honors a format override', async () => {
    const acquire = (href: string, type: string) => ({
      rel: ['http://opds-spec.org/acquisition'],
      href,
      type,
    });
    const first = {
      ...pub('First book'),
      links: [
        acquire('first.pdf', 'application/pdf'),
        acquire('first.epub', 'application/epub+zip'),
      ],
    };
    const second = {
      ...pub('Second book'),
      links: [acquire('second.mobi', 'application/x-mobipocket-ebook')],
    };
    const unavailable = pub('Unavailable book');
    const onPublicationSelect = vi.fn();
    const onDownloadBatch = vi.fn(
      async (items: { link: { href: string } }[], onProgress: (count: number) => void) => {
        onProgress(items.length);
        return [];
      },
    );
    render(
      <FeedView
        feed={{
          metadata: { title: 'Catalog' },
          links: [],
          publications: [first, second, unavailable],
        }}
        baseURL='https://opds.example.com/opds'
        resolveURL={(href, base) => new URL(href, base).toString()}
        onNavigate={vi.fn()}
        onPublicationSelect={onPublicationSelect}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
        isOPDSCatalog={() => true}
        onDownloadBatch={onDownloadBatch}
      />,
    );
    vi.useFakeTimers();
    const card = screen.getByRole('button', { name: 'First book' });
    fireEvent.pointerDown(card, { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(510));
    fireEvent.pointerUp(card, { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Second book' }));
    expect(
      (screen.getByRole('button', { name: 'Unavailable book' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(onPublicationSelect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    const format = screen.getByRole('combobox', { name: 'First book' }) as HTMLSelectElement;
    expect(format.value).toBe('first.epub');
    fireEvent.change(format, { target: { value: 'first.pdf' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(onDownloadBatch).toHaveBeenCalledTimes(1));
    expect(onDownloadBatch.mock.calls[0]![0].map((item) => item.link.href)).toEqual([
      'first.pdf',
      'second.mobi',
    ]);
  });

  const acquire = (href: string, type: string) => ({
    rel: ['http://opds-spec.org/acquisition'],
    href,
    type,
  });
  const renderBatchFeed = (publications: OPDSPublication[], listView = false) =>
    render(
      <FeedView
        feed={{ metadata: { title: 'Catalog' }, links: [], publications }}
        baseURL='https://opds.example.com/opds'
        resolveURL={(href, base) => new URL(href, base).toString()}
        onNavigate={vi.fn()}
        onPublicationSelect={vi.fn()}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
        isOPDSCatalog={() => true}
        onDownloadBatch={vi.fn(async () => [])}
        listView={listView}
      />,
    );

  it('leaves audio out, as the single download does', () => {
    renderBatchFeed([
      {
        ...pub('Narrated book'),
        links: [
          acquire('narrated.epub', 'application/epub+zip'),
          acquire('narrated.mp3', 'audio/mpeg'),
        ],
      },
      { ...pub('Audiobook'), links: [acquire('audiobook.m4b', 'audio/mp4')] },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect((screen.getByRole('button', { name: 'Audiobook' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Narrated book' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(screen.queryByRole('combobox', { name: 'Narrated book' })).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('epub');
  });

  it('selects rows in the list view by long press', () => {
    renderBatchFeed(
      [
        { ...pub('First book'), links: [acquire('first.epub', 'application/epub+zip')] },
        pub('Unavailable book'),
      ],
      true,
    );
    vi.useFakeTimers();
    const row = screen.getByRole('button', { name: /First book/ });
    fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(510));
    fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 });

    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('{{count}} selected');
    expect(
      (screen.getByRole('button', { name: /Unavailable book/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('FeedView list view (#8127)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows a publication as one row with its title, file name and author', () => {
    const title = 'The Very Long History of a Very Small Town, Volume 12, Revised Edition';
    const onPublicationSelect = vi.fn();
    renderFeed(
      {
        metadata: { title: 'Catalog' },
        links: [],
        publications: [
          {
            metadata: { title, author: [{ name: 'Doe| Jane', links: [] }] },
            links: [
              {
                rel: 'http://opds-spec.org/acquisition',
                href: './Small%20Town%20v12.epub?download=1',
                type: 'application/epub+zip',
              },
            ],
            images: [],
          },
        ],
      },
      onPublicationSelect,
      { listView: true },
    );

    const row = screen.getByRole('button', { name: new RegExp(title) });
    expect(row.textContent).toContain('Small Town v12.epub');
    expect(row.textContent).toContain('Doe, Jane');
    fireEvent.click(row);
    expect(onPublicationSelect).toHaveBeenCalledWith(-1, 0);
  });

  it('keeps links, groups, View All, facets and paging working', () => {
    const onPublicationSelect = vi.fn();
    const onNavigate = vi.fn();
    const feed: OPDSFeed = {
      ...feedWithGroups(['Popular', 'Recent']),
      navigation: [{ title: 'Browse by author', href: './authors' }],
      links: [{ rel: 'next', href: './page-2' }],
      facets: [{ metadata: { title: 'Genre' }, links: [{ title: 'Fiction', href: './fiction' }] }],
    };
    feed.groups![1]!.links = [{ rel: 'self', href: './recent' }];
    renderFeed(feed, onPublicationSelect, { listView: true, onNavigate });

    expect(screen.queryByTestId('group-carousel')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Popular' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Recent A/ }));
    expect(onPublicationSelect).toHaveBeenCalledWith(1, 0);
    fireEvent.click(screen.getByRole('button', { name: /Browse by author/ }));
    fireEvent.click(screen.getByRole('button', { name: 'View All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fiction' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onNavigate.mock.calls).toEqual([
      ['https://opds.example.com/authors'],
      ['https://opds.example.com/recent'],
      ['https://opds.example.com/fiction'],
      ['https://opds.example.com/page-2'],
    ]);
  });
});

describe('Add to Bookshelf (#8688)', () => {
  afterEach(cleanup);
  const renderList = (feed: Partial<OPDSFeed>, onAddToBookshelf = vi.fn(async () => {})) => {
    render(
      <FeedView
        feed={{ metadata: { title: 'List' }, links: [], ...feed }}
        baseURL='https://books.example/opds'
        resolveURL={(url) => url}
        onNavigate={vi.fn()}
        onPublicationSelect={vi.fn()}
        onGenerateCachedImageUrl={async (url) => url}
        isOPDSCatalog={() => true}
        onAddToBookshelf={onAddToBookshelf}
      />,
    );
    return screen.queryByRole('button', { name: 'Add to Bookshelf' });
  };
  const navigation = [{ title: 'Link', href: '/link' }];

  it('is offered for a list of books, and waits until the list is added', async () => {
    let finish = () => {};
    const add = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const button = renderList({ publications: [pub('A')] }, add) as HTMLButtonElement;
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await act(async () => finish());
    expect(add).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(false);
  });

  // Project Gutenberg lists its books as links too, in pages of 25.
  it('is offered for links in pages, not for the start page of a catalog', () => {
    expect(renderList({ navigation, links: [{ rel: 'next', href: '/2' }] })).not.toBeNull();
    cleanup();
    expect(renderList({ navigation })).toBeNull();
  });
});
