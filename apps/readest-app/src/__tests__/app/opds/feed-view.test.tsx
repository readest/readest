// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const renderFeed = (feed: OPDSFeed, onPublicationSelect = vi.fn()) =>
  render(
    <FeedView
      feed={feed}
      baseURL='https://opds.example.com/opds'
      resolveURL={(href, base) => new URL(href, base).toString()}
      onNavigate={vi.fn()}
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

    fireEvent.click(screen.getByRole('button', { name: 'Download Selected' }));
    const format = screen.getByRole('combobox', { name: 'First book' }) as HTMLSelectElement;
    expect(format.value).toBe('first.epub');
    fireEvent.change(format, { target: { value: 'first.pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(onDownloadBatch).toHaveBeenCalledTimes(1));
    expect(onDownloadBatch.mock.calls[0]![0].map((item) => item.link.href)).toEqual([
      'first.pdf',
      'second.mobi',
    ]);
  });
});
