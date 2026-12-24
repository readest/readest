// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OPDSPublication } from '@/types/opds';
import { PublicationCard } from '@/app/opds/components/PublicationCard';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => `translated ${key}`,
}));

vi.mock('@/components/CachedImage', () => ({
  CachedImage: ({ src, cacheVersion }: { src?: string | null; cacheVersion?: string }) => (
    <div data-testid='cached-image' data-src={src ?? ''} data-cache-version={cacheVersion ?? ''} />
  ),
}));

const publication: OPDSPublication = {
  metadata: {
    title: 'Updated Cover Entry',
    updated: '2025-06-01T00:00:00Z',
  },
  links: [],
  images: [{ rel: 'http://opds-spec.org/image', href: '/covers/1.jpg' }],
};

describe('PublicationCard cover cache version (issue #5492)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("passes the entry's Atom updated value so a replaced cover invalidates the cache", () => {
    render(
      <PublicationCard
        publication={publication}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href, base) => new URL(href, base).toString()}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );

    expect(screen.getByTestId('cached-image').getAttribute('data-cache-version')).toBe(
      '2025-06-01T00:00:00Z',
    );
  });

  it("names an untitled card in the reader's language", () => {
    render(
      <PublicationCard
        publication={{ ...publication, metadata: { title: '' } }}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href, base) => new URL(href, base).toString()}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );
    expect(screen.getByRole('button', { name: 'translated Untitled' })).toBeTruthy();
  });
});

describe('PublicationCard list row (#8127)', () => {
  afterEach(cleanup);

  const renderRow = (entry: Partial<OPDSPublication>, title = 'Series, Vol. 12') =>
    render(
      <PublicationCard
        list
        publication={{ metadata: { title }, links: [], images: [], ...entry }}
        baseURL='https://catalog.example.com/opds/series'
        onClick={vi.fn()}
        resolveURL={(href, base) => new URL(href, base).toString()}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );

  it.each([
    ['/books/Series%20v12%20(2020).cbz', 'Series v12 (2020).cbz'],
    ['/books/Volume%2312.txt', 'Volume#12.txt'],
    ['/opds/books/12/file/Series%20%2312.epub?apikey=x', 'Series #12.epub'],
    ['/fetch.php?id=12&type=epub', null],
    ['/opds/download/12/epub/', null],
    ['/get/epub/12/Calibre', null],
  ])('names the file of acquisition link %s as %s', (href, filename) => {
    renderRow({ links: [{ rel: 'http://opds-spec.org/acquisition', href }] });
    const row = screen.getByRole('button');
    expect(row.textContent).toBe(`Series, Vol. 12${filename ?? ''}`);
  });

  it('names no file for a link that is not an acquisition', () => {
    renderRow({ links: [{ rel: 'alternate', href: '/entries/Series.epub' }] });
    expect(screen.getByRole('button').textContent).toBe('Series, Vol. 12');
  });

  it('does not repeat a file name the catalog already uses as the title', () => {
    renderRow(
      { links: [{ rel: 'http://opds-spec.org/acquisition', href: '/books/Series%2012.cbz' }] },
      'Series 12.cbz',
    );
    expect(screen.getByRole('button').textContent).toBe('Series 12.cbz');
  });

  it("names an untitled entry in the reader's language", () => {
    renderRow({}, '');
    expect(screen.getByRole('button').textContent).toBe('translated Untitled');
  });

  it('shows the thumbnail rather than the full cover', () => {
    renderRow({
      images: [
        { rel: 'http://opds-spec.org/image', href: '/covers/12.jpg' },
        { rel: 'http://opds-spec.org/image/thumbnail', href: '/thumbs/12.jpg' },
      ],
    });
    expect(screen.getByTestId('cached-image').getAttribute('data-src')).toBe(
      'https://catalog.example.com/thumbs/12.jpg',
    );
  });
});

describe('PublicationCard series (#9431)', () => {
  afterEach(cleanup);

  it.each([
    { list: false, series: { name: 'Example Series', position: 2 }, expected: 'Example Series #2' },
    { list: true, series: [{ name: { en: 'Prelude' }, position: 0 }], expected: 'Prelude #0' },
    { list: false, series: 'The Trilogy', expected: 'The Trilogy' },
    { list: true, series: { name: ' ', position: 3 }, expected: '' },
  ])('shows the catalog series after the author (list=$list, "$expected")', ({
    list,
    series,
    expected,
  }) => {
    render(
      <PublicationCard
        list={list}
        publication={{
          ...publication,
          metadata: {
            title: 'Volume',
            author: [{ name: 'Writer', links: [] }],
            belongsTo: { series },
          },
        }}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href) => href}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );

    const card = screen.getByRole('button');
    expect(card.textContent).toBe(`VolumeWriter${expected}`);
    // A row is named by its text; a grid card names itself.
    if (!list) expect(card.getAttribute('aria-label')).toBe(`Volume, ${expected}`);
  });
});
