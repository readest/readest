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

const renderFeed = (feed: OPDSFeed, onPublicationSelect = vi.fn(), onNavigate = vi.fn()) =>
  render(
    <FeedView
      feed={feed}
      baseURL='https://opds.example.com/opds'
      resolveURL={(href, base) => new URL(href, base).toString()}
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

describe('FeedView details view', () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem('opdsCatalogView');
    localStorage.removeItem('i18nextLng');
  });

  it('shows long publication titles and subtitles in a selectable row', () => {
    const title = 'The Very Long History of a Very Small Town — Volume 12, Revised Edition';
    const onPublicationSelect = vi.fn();
    localStorage.setItem('i18nextLng', 'ja');
    const feed: OPDSFeed = {
      metadata: { title: 'Catalog' },
      links: [],
      publications: [
        {
          ...pub(title),
          metadata: {
            title,
            subtitle: 'Commentary and Appendices',
            updated: '2025-01-02T00:00:00Z',
          },
          links: [
            {
              rel: 'http://opds-spec.org/acquisition',
              href: './Volume%2012.epub?download=1',
            },
          ],
        },
      ],
    };
    renderFeed(feed, onPublicationSelect);

    expect(screen.getByRole('button', { name: 'Grid' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const row = screen.getByRole('button', { name: new RegExp(title) });
    expect(row.textContent).toContain('Commentary and Appendices');
    expect(row.textContent).toContain('Volume 12.epub');
    expect(row.textContent).toContain('2025年1月2日');
    fireEvent.click(row);
    expect(onPublicationSelect).toHaveBeenCalledWith(-1, 0);

    cleanup();
    renderFeed(feed);
    expect(screen.getByRole('button', { name: 'Details' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: new RegExp(title) })).toBeTruthy();
  });

  it('uses the modification date from OPDS 2.0 publications', () => {
    localStorage.setItem('i18nextLng', 'ja');
    const publication = {
      ...pub('OPDS 2.0 edition'),
      metadata: { title: 'OPDS 2.0 edition', modified: '2026-06-05T12:00:00Z' },
    };
    renderFeed({ metadata: { title: 'Catalog' }, links: [], publications: [publication] });

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByRole('button', { name: /OPDS 2.0 edition/ }).textContent).toContain(
      '2026年6月5日',
    );
  });

  it('shows a localized OPDS 2.0 subtitle and a decoded filename from a download link', () => {
    localStorage.setItem('i18nextLng', 'ja');
    const publication = {
      ...pub('Long series title'),
      metadata: { title: 'Long series title', subtitle: { en: 'Illustrated', ja: '挿絵版' } },
      links: [{ rel: 'download', href: '/comics/Series%20%2312.zip' }],
    } as unknown as OPDSPublication;
    renderFeed({ metadata: { title: 'Catalog' }, links: [], publications: [publication] });

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('挿絵版')).toBeTruthy();
    expect(screen.getByText('Series #12.zip')).toBeTruthy();
  });

  it('keeps grouped publications, navigation, facets, and pagination usable in details view', () => {
    const onPublicationSelect = vi.fn();
    const onNavigate = vi.fn();
    const feed: OPDSFeed = {
      ...feedWithGroups(['Popular', 'Recent']),
      navigation: [{ title: 'Browse by author', href: './authors' }],
      links: [{ rel: 'next', href: './page-2' }],
      facets: [{ metadata: { title: 'Genre' }, links: [{ title: 'Fiction', href: './fiction' }] }],
    };
    renderFeed(feed, onPublicationSelect, onNavigate);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recent A' }));
    expect(onPublicationSelect).toHaveBeenCalledWith(1, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Browse by author' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fiction' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onNavigate.mock.calls).toEqual([
      ['https://opds.example.com/authors'],
      ['https://opds.example.com/fiction'],
      ['https://opds.example.com/page-2'],
    ]);
  });
});
