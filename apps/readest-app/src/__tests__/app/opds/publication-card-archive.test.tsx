// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationCard } from '@/app/opds/components/PublicationCard';
import { REL, type OPDSPublication } from '@/types/opds';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/components/CachedImage', () => ({
  CachedImage: ({ src }: { src: string | null }) => (
    <span data-testid='catalog-cover' data-src={src} />
  ),
}));

class VisibilityObserver {
  static observers: VisibilityObserver[] = [];

  constructor(private callback: IntersectionObserverCallback) {
    VisibilityObserver.observers.push(this);
  }

  observe = vi.fn();
  disconnect = vi.fn();

  emit(visible: boolean, ratio = visible ? 1 : 0) {
    this.callback(
      [
        {
          isIntersecting: visible,
          intersectionRatio: ratio,
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver,
    );
  }
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  VisibilityObserver.observers = [];
});

const archive: OPDSPublication = {
  metadata: { title: 'Volume 12', updated: '2026-01-01' },
  links: [{ href: '/volume12.zip', type: 'application/zip', rel: `${REL.ACQ}/open-access` }],
  images: [],
};

const cardProps = {
  baseURL: 'https://catalog.example/opds',
  onClick: vi.fn(),
  resolveURL: (url: string, baseURL: string) => new URL(url, baseURL).href,
  onGenerateCachedImageUrl: async (url: string) => url,
};

describe('OPDS archive covers in the catalog list', () => {
  it.each([false, true])('loads a cover for a visible ZIP card, details=%s', async (details) => {
    vi.stubGlobal('IntersectionObserver', VisibilityObserver);
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    vi.stubGlobal('location', new URL(cardProps.baseURL));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cover');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const release = vi.fn();
    const loadArchiveThumbnail = vi.fn(() => ({
      result: Promise.resolve(new Blob(['image'], { type: 'image/png' })),
      release,
    }));
    const props = { ...cardProps, details, publication: archive, loadArchiveThumbnail };
    const { unmount } = render(<PublicationCard {...props} />);
    expect(loadArchiveThumbnail).not.toHaveBeenCalled();
    const observer = VisibilityObserver.observers[0]!;
    expect(observer.observe).toHaveBeenCalledOnce();
    await act(async () => observer.emit(false));
    expect(loadArchiveThumbnail).not.toHaveBeenCalled();
    await act(async () => observer.emit(true, 0));
    expect(loadArchiveThumbnail).toHaveBeenCalledExactlyOnceWith(
      'https://catalog.example/volume12.zip',
      '2026-01-01',
    );
    expect(screen.getByAltText(details ? '' : 'Volume 12').getAttribute('src')).toBe('blob:cover');
    unmount();
    expect(release).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:cover');
    await act(async () => observer.emit(true));
    expect(loadArchiveThumbnail).toHaveBeenCalledOnce();
  });

  it('keeps the default cover and releases a generated image the browser cannot decode', async () => {
    vi.stubGlobal('IntersectionObserver', VisibilityObserver);
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    vi.stubGlobal('location', new URL(cardProps.baseURL));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:invalid-cover');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const release = vi.fn();
    const loadArchiveThumbnail = vi.fn(() => ({
      result: Promise.resolve(new Blob(['not a PNG'], { type: 'image/png' })),
      release,
    }));
    const { unmount } = render(
      <PublicationCard
        {...cardProps}
        publication={archive}
        loadArchiveThumbnail={loadArchiveThumbnail}
      />,
    );
    await act(async () => VisibilityObserver.observers[0]!.emit(true));
    fireEvent.error(screen.getByAltText('Volume 12'));
    expect(screen.queryByAltText('Volume 12')).toBeNull();
    expect(screen.getByTestId('catalog-cover')).toBeTruthy();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:invalid-cover');
    expect(release).toHaveBeenCalledOnce();
    unmount();
    expect(release).toHaveBeenCalledOnce();
  });

  it('uses the catalog image without opening the archive', () => {
    vi.stubGlobal('IntersectionObserver', VisibilityObserver);
    const loadArchiveThumbnail = vi.fn();
    const props = {
      ...cardProps,
      publication: { ...archive, images: [{ href: '/cover.jpg', rel: REL.COVER[0] }] },
      loadArchiveThumbnail,
    };
    render(<PublicationCard {...props} />);
    expect(screen.getByTestId('catalog-cover').getAttribute('data-src')).toBe(
      'https://catalog.example/cover.jpg',
    );
    expect(VisibilityObserver.observers).toHaveLength(0);
    expect(loadArchiveThumbnail).not.toHaveBeenCalled();
  });
});
