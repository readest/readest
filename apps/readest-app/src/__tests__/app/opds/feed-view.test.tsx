// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OPDSFeed, OPDSPublication } from '@/types/opds';
import { FeedView } from '@/app/opds/components/FeedView';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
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
