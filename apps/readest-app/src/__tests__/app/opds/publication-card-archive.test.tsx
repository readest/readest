// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationCard } from '@/app/opds/components/PublicationCard';
import { REL, type OPDSPublication } from '@/types/opds';

const { readOpdsArchiveThumbnail } = vi.hoisted(() => ({
  readOpdsArchiveThumbnail: vi.fn(),
}));
vi.mock('@/services/opds/archiveThumbnail', () => ({
  readOpdsArchiveThumbnail,
}));
vi.mock('@/components/CachedImage', () => ({
  CachedImage: ({ src }: { src: string | null }) => (
    <span data-testid='catalog-cover' data-src={src ?? ''} />
  ),
}));

class VisibilityObserver {
  static observer: VisibilityObserver | undefined;

  constructor(private callback: IntersectionObserverCallback) {
    VisibilityObserver.observer = this;
  }

  observe() {}
  disconnect() {}

  emit(isIntersecting: boolean) {
    this.callback(
      [{ isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  VisibilityObserver.observer = undefined;
});

const publication: OPDSPublication = {
  metadata: { title: 'Volume 12' },
  links: [{ href: '/volume12.zip', type: 'application/zip', rel: `${REL.ACQ}/open-access` }],
  images: [],
};
const props = {
  baseURL: 'https://catalog.example/opds',
  catalogId: 'catalog',
  onClick: vi.fn(),
  resolveURL: (url: string, base: string) => new URL(url, base).href,
  onGenerateCachedImageUrl: async (url: string) => url,
};

describe('OPDS archive covers', () => {
  it.each([false, true])('loads an archive cover only in a visible card, list=%s', async (list) => {
    vi.stubGlobal('IntersectionObserver', VisibilityObserver);
    vi.stubGlobal('location', new URL(props.baseURL));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cover');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    readOpdsArchiveThumbnail.mockResolvedValue(new Blob(['cover']));
    const { unmount } = render(
      <PublicationCard {...props} list={list} publication={publication} />,
    );

    expect(screen.getByTestId('catalog-cover').getAttribute('data-src')).toBe('');
    expect(readOpdsArchiveThumbnail).not.toHaveBeenCalled();
    expect(VisibilityObserver.observer).toBeDefined();
    await act(async () => VisibilityObserver.observer?.emit(true));
    expect(readOpdsArchiveThumbnail).toHaveBeenCalledExactlyOnceWith(
      'https://catalog.example/volume12.zip',
      'catalog',
      expect.any(AbortSignal),
    );
    expect(screen.getByAltText(list ? '' : 'Volume 12').getAttribute('src')).toBe('blob:cover');
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:cover');
  });

  it('keeps catalog artwork ahead of an archive cover', () => {
    vi.stubGlobal('IntersectionObserver', VisibilityObserver);
    vi.stubGlobal('location', new URL(props.baseURL));
    render(
      <PublicationCard
        {...props}
        publication={{ ...publication, images: [{ href: '/cover.jpg', rel: REL.COVER[0] }] }}
      />,
    );
    expect(screen.getByTestId('catalog-cover').getAttribute('data-src')).toBe(
      'https://catalog.example/cover.jpg',
    );
    expect(VisibilityObserver.observer).toBeUndefined();
    expect(readOpdsArchiveThumbnail).not.toHaveBeenCalled();
  });
});
