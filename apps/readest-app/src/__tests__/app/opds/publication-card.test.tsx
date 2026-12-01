// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OPDSPublication } from '@/types/opds';
import { PublicationCard } from '@/app/opds/components/PublicationCard';

vi.mock('@/components/CachedImage', () => ({
  CachedImage: ({ cacheVersion }: { cacheVersion?: string }) => (
    <div data-testid='cached-image' data-cache-version={cacheVersion ?? ''} />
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

  it.each([
    'invalid-date',
    '2014-02-30',
    '2014-02-30T11:00:00+02:00',
  ])('falls back to Atom updated for the date and cover when modified is %s', (modified) => {
    const { container } = render(
      <PublicationCard
        details
        publication={{
          ...publication,
          metadata: { ...publication.metadata, modified },
        }}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href, base) => new URL(href, base).href}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );

    expect(container.querySelector('time')?.dateTime).toBe('2025-06-01T00:00:00Z');
    expect(screen.getByTestId('cached-image').getAttribute('data-cache-version')).toBe(
      '2025-06-01T00:00:00Z',
    );
  });

  it.each([
    '2000-02-29',
    '+002000-02-29',
    '2024-02-29T23:50:00-02:00',
    'Thu, 29 Feb 2024 23:50:00 GMT',
  ])('uses the valid modification date %s in preference to the Atom date', (modified) => {
    const { container } = render(
      <PublicationCard
        details
        publication={{ ...publication, metadata: { ...publication.metadata, modified } }}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href, base) => new URL(href, base).href}
        onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
      />,
    );

    expect(container.querySelector('time')?.dateTime).toBe(modified);
  });

  it.each([
    ['2024-03-01', 'March 1, 2024'],
    ['2024-03-01T00:00:00Z', 'February 29, 2024'],
  ])('shows %s as %s in America/Los_Angeles', (modified, expected) => {
    const previousLocale = localStorage.getItem('i18nextLng');
    localStorage.setItem('i18nextLng', 'en-US');
    const toLocaleDateString = Date.prototype.toLocaleDateString;
    const formatDate = vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (
      this: Date,
      locale,
      options,
    ) {
      return toLocaleDateString.call(this, locale, {
        ...options,
        timeZone: options?.timeZone ?? 'America/Los_Angeles',
      });
    });

    try {
      const { container } = render(
        <PublicationCard
          details
          publication={{ ...publication, metadata: { ...publication.metadata, modified } }}
          baseURL='https://catalog.example.com/opds'
          onClick={vi.fn()}
          resolveURL={(href, base) => new URL(href, base).href}
          onGenerateCachedImageUrl={vi.fn(async (url: string) => url)}
        />,
      );

      expect(container.querySelector('time')?.textContent).toBe(expected);
    } finally {
      formatDate.mockRestore();
      if (previousLocale === null) localStorage.removeItem('i18nextLng');
      else localStorage.setItem('i18nextLng', previousLocale);
    }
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
});
