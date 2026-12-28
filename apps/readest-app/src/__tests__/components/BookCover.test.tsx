import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import tinycolor from 'tinycolor2';

const requestCoverThumbnailMock = vi.fn();
const getCoverThumbnailUrlMock = vi.fn<(book: { hash: string }) => string | null>();
// Readest Lite's app service: a cover shows as its thumbnail only.
let coverThumbnailsOnly = false;

vi.mock('@/services/environment', () => ({
  getInitializedAppService: () => ({
    supportsCoverThumbnailOptimization: true,
    coverThumbnailsOnly,
    requestCoverThumbnail: requestCoverThumbnailMock,
    getCoverThumbnailUrl: getCoverThumbnailUrlMock,
  }),
  isTauriAppPlatform: () => true,
}));

import BookCover, { PlainPlaceholderCoversContext } from '@/components/BookCover';
import { Book } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import {
  buildCoverThumbnailRequests,
  getCoverThumbnailFilename,
} from '@/services/coverThumbnailService';

// When set, the mock image reports `load` while it mounts, like a cached cover
// that the browser finishes before React flushes the mount's passive effects.
let loadOnMount = false;

vi.mock('next/image', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    const onLoad = props['onLoad'] as
      | ((e: { currentTarget: HTMLImageElement }) => void)
      | undefined;
    const ref = (img: HTMLImageElement | null) => {
      if (img && loadOnMount) onLoad?.({ currentTarget: img });
    };
    // biome-ignore lint/a11y/useAltText: test mock; alt comes from spread props
    return <img {...props} ref={ref} />;
  },
}));

beforeEach(() => {
  loadOnMount = false;
  coverThumbnailsOnly = false;
  requestCoverThumbnailMock.mockClear();
  getCoverThumbnailUrlMock.mockReset();
  getCoverThumbnailUrlMock.mockReturnValue(null);
  useLibraryStore.setState({
    coverThumbnails: new Map(),
    library: [],
    hashIndex: new Map(),
    visibleLibrary: [],
  });
  useSettingsStore.setState({ settings: { ...DEFAULT_SYSTEM_SETTINGS } as SystemSettings });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const makeBook = (overrides?: Partial<Book>): Book =>
  ({
    hash: 'abc123',
    title: 'Test Book',
    author: 'Test Author',
    format: 'epub',
    coverImageUrl: 'https://example.com/cover.jpg',
    ...overrides,
  }) as Book;

describe('BookCover', () => {
  it.each([
    'crop',
    'fit',
  ] as const)('renders a colored Classic cover without artwork (%s)', (coverFit) => {
    const { container } = render(
      <BookCover
        book={makeBook({ hash: '6e16b9ea78d31201', format: 'TXT', coverImageUrl: null })}
        coverFit={coverFit}
      />,
    );
    const cover = container.querySelector<HTMLElement>('.fallback-cover')!;

    expect(cover.textContent).toContain('TXT');
    expect(cover.textContent).toContain('Test Book');
    expect(cover.textContent).toContain('Test Author');
    expect(cover.style.backgroundColor).toBe('rgb(161, 85, 67)');
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps the book color across edits, layout changes and remounts', () => {
    const book = makeBook({ coverImageUrl: null });
    const { container, rerender, unmount } = render(<BookCover book={book} />);
    const color = container.querySelector<HTMLElement>('.fallback-cover')!.style.backgroundColor;
    expect(color).not.toBe('');

    rerender(
      <BookCover
        book={{ ...book, title: 'Renamed', author: 'Edited Author', updatedAt: 2 }}
        mode='list'
        coverFit='fit'
      />,
    );
    expect(container.querySelector<HTMLElement>('.fallback-cover')!.style.backgroundColor).toBe(
      color,
    );
    expect(container.querySelector('.fallback-cover')?.textContent).toContain('Renamed');
    unmount();

    const remounted = render(<BookCover book={{ ...book }} isPreview />);
    expect(
      remounted.container.querySelector<HTMLElement>('.fallback-cover')!.style.backgroundColor,
    ).toBe(color);
  });

  it('provides eight readable cover colors from stable book hashes', () => {
    const colors = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const { container, unmount } = render(
        <BookCover book={makeBook({ hash: `${i}`, coverImageUrl: null })} />,
      );
      const cover = container.querySelector<HTMLElement>('.fallback-cover')!;
      colors.add(cover.style.backgroundColor);
      expect(
        tinycolor.readability(cover.style.backgroundColor, cover.style.color),
      ).toBeGreaterThanOrEqual(4.5);
      unmount();
    }
    expect(colors.size).toBe(8);
  });

  it('supports a metadata-source preview without a book hash or file format', () => {
    const { container } = render(
      <BookCover book={{ title: 'Metadata result', author: 'Author' } as Book} mode='list' />,
    );
    expect(container.querySelector('.fallback-cover')?.textContent).toContain('Metadata result');
  });

  it.each([
    'ABS',
    'OPDSAUDIO',
    'BOOKORBIT',
  ] as const)('does not label a streaming source code as a file format (%s)', (format) => {
    const { container } = render(<BookCover book={makeBook({ format, coverImageUrl: null })} />);
    expect(container.querySelector('.fallback-cover')?.textContent).not.toContain(format);
  });

  it('passes loading="lazy" to crop-mode Image', () => {
    const { container } = render(<BookCover book={makeBook()} coverFit='crop' />);
    const img = container.querySelector('img.cover-image');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('loading')).toBe('lazy');
  });

  it('passes loading="lazy" to fit-mode Image', () => {
    const { container } = render(<BookCover book={makeBook()} coverFit='fit' />);
    const img = container.querySelector('img.cover-image');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('loading')).toBe('lazy');
  });

  it('reports natural aspect ratio via onAspectRatioChange when fit-mode image loads', () => {
    const onAspectRatioChange = vi.fn();
    const { container } = render(
      <BookCover book={makeBook()} coverFit='fit' onAspectRatioChange={onAspectRatioChange} />,
    );
    const img = container.querySelector('img.cover-image') as HTMLImageElement;
    expect(img).toBeTruthy();

    Object.defineProperty(img, 'naturalWidth', { value: 600, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 900, configurable: true });
    fireEvent.load(img);

    expect(onAspectRatioChange).toHaveBeenCalledWith(600 / 900);
  });

  it('falls back to metadata.author on the fallback cover when book.author is empty', () => {
    const book = makeBook({
      author: '',
      coverImageUrl: undefined,
      metadata: { author: 'Edited Author' } as Book['metadata'],
    });
    const { container } = render(<BookCover book={book} coverFit='crop' />);
    const fallback = container.querySelector('.fallback-cover');
    expect(fallback?.textContent).toContain('Edited Author');
  });

  it('shows the placeholder and reports an error when the original cover cannot load', () => {
    const onImageError = vi.fn();
    const { container } = render(
      <BookCover book={makeBook()} coverFit='crop' onImageError={onImageError} />,
    );

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(false);
    expect(container.querySelector<HTMLElement>('.fallback-cover')!.style.backgroundColor).not.toBe(
      '',
    );
    expect(onImageError).toHaveBeenCalledOnce();
  });

  it('uses an edited metadata cover without scheduling native optimization', () => {
    const { container } = render(
      <BookCover
        book={makeBook({
          coverImageUrl: 'asset://original.png',
          metadata: { coverImageUrl: 'blob:edited-cover' } as Book['metadata'],
        })}
        coverFit='crop'
      />,
    );

    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:edited-cover');
    expect(requestCoverThumbnailMock).not.toHaveBeenCalled();
  });

  it('keeps the original cover visible while requesting its thumbnail', async () => {
    const book = makeBook({
      coverHash: 'cover-v1',
      coverImageUrl: 'https://example.com/full-size-cover.jpg',
    });

    const { container } = render(<BookCover book={book} coverFit='crop' />);

    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/full-size-cover.jpg',
    );
    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(true);
    await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(book));
  });

  it('switches to a matching optimized thumbnail without mutating the original cover URL', () => {
    const book = makeBook({
      hash: 'book-1',
      coverHash: 'cover-v1',
      coverImageUrl: 'https://example.com/full-size-cover.jpg',
    });
    useLibraryStore.setState({
      library: [book],
      hashIndex: new Map([['book-1', 0]]),
      visibleLibrary: [book],
    });
    const { container } = render(<BookCover book={book} coverFit='crop' />);

    act(() => {
      useLibraryStore
        .getState()
        .setBookCoverThumbnail('book-1', 'cover-v1', 'asset://thumbnail.jpg');
    });

    expect(container.querySelector('img')?.getAttribute('src')).toBe('asset://thumbnail.jpg');
    expect(book.coverImageUrl).toBe('https://example.com/full-size-cover.jpg');
    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(true);
  });

  it('replaces a feed fallback cached under the custom cover hash after a repair (#9096)', () => {
    const feed = makeBook({
      hash: '51cfd20f2d3dd92f688f38033004e576',
      title: "LibriVox's New Releases",
      url: buildFeedBookUrl('https://librivox.org/rss/latest_releases'),
      coverHash: 'd6604a18e99d46f140416e1f3bf98d61',
    });
    const repaired = { ...feed, coverDownloadedAt: 2000 };
    const { setLibrary, setBookCoverThumbnail } = useLibraryStore.getState();
    const previous = buildCoverThumbnailRequests([feed])[0]!;
    setLibrary([feed]);
    setBookCoverThumbnail(feed.hash, previous.coverHash, 'asset://fallback.jpg');
    const { container, rerender } = render(<BookCover book={feed} coverFit='crop' />);
    const image = () => container.querySelector('img')?.getAttribute('src');
    expect(image()).toBe('asset://fallback.jpg');

    act(() => setLibrary([repaired]));
    rerender(<BookCover book={repaired} coverFit='crop' />);
    const request = buildCoverThumbnailRequests([repaired])[0]!;
    expect(getCoverThumbnailFilename(repaired)).not.toBe(`${feed.hash}-${feed.coverHash}.jpg`);
    expect(getCoverThumbnailFilename(repaired)).toBe(`${feed.hash}-${request.coverHash}.jpg`);
    act(() => setBookCoverThumbnail(feed.hash, previous.coverHash, 'asset://late.jpg'));
    expect(image()).toBe(feed.coverImageUrl);
    act(() => setBookCoverThumbnail(feed.hash, request.coverHash, 'asset://alice.jpg'));
    expect(image()).toBe('asset://alice.jpg');
  });

  it('ignores a thumbnail for an older cover revision and requests the current one', async () => {
    const book = makeBook({
      hash: 'book-1',
      coverHash: 'cover-v2',
      coverImageUrl: 'asset://original-v2.png',
    });
    useLibraryStore.setState({
      coverThumbnails: new Map([
        ['book-1', { coverHash: 'cover-v1', url: 'asset://stale-thumbnail.jpg' }],
      ]),
    });

    const { container } = render(<BookCover book={book} coverFit='crop' />);

    expect(container.querySelector('img')?.getAttribute('src')).toBe('asset://original-v2.png');
    await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(book));
  });

  it('requests a new thumbnail when the cover revision changes without a timestamp change', async () => {
    const book = makeBook({ hash: 'book-1', coverHash: 'cover-v1', updatedAt: 1 });
    const { rerender } = render(<BookCover book={book} coverFit='crop' />);
    await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(book));

    const revisedBook = { ...book, coverHash: 'cover-v2' };
    rerender(<BookCover book={revisedBook} coverFit='crop' />);

    await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(revisedBook));
  });

  it('falls back to the original image rather than the placeholder if a thumbnail cannot load', () => {
    const book = makeBook({
      hash: 'book-1',
      coverHash: 'cover-v1',
      coverImageUrl: 'https://example.com/full-size-cover.jpg',
    });
    useLibraryStore.setState({
      library: [book],
      hashIndex: new Map([['book-1', 0]]),
      visibleLibrary: [book],
    });
    useLibraryStore.getState().setBookCoverThumbnail('book-1', 'cover-v1', 'asset://thumbnail.jpg');
    const { container } = render(<BookCover book={book} coverFit='crop' />);

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/full-size-cover.jpg',
    );
    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(true);
  });

  it('shows a thumbnail cached in an earlier session from the first render (#8223)', async () => {
    getCoverThumbnailUrlMock.mockReturnValue('asset://cache/book-1-cover-v1.jpg');
    const book = makeBook({
      hash: 'book-1',
      coverHash: 'cover-v1',
      coverImageUrl: 'asset://original.png',
    });

    const { container } = render(<BookCover book={book} coverFit='crop' />);

    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'asset://cache/book-1-cover-v1.jpg',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requestCoverThumbnailMock).not.toHaveBeenCalled();
  });

  it('falls back to the original cover when no thumbnail is cached, then shows the new one', async () => {
    const cached = 'asset://cache/book-1-cover-v1.jpg';
    getCoverThumbnailUrlMock.mockReturnValue(cached);
    const book = makeBook({
      hash: 'book-1',
      coverHash: 'cover-v1',
      coverImageUrl: 'asset://original.png',
    });
    useLibraryStore.setState({
      library: [book],
      hashIndex: new Map([['book-1', 0]]),
      visibleLibrary: [book],
    });
    const { container } = render(<BookCover book={book} coverFit='crop' />);

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('img')?.getAttribute('src')).toBe('asset://original.png');
    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(true);
    await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(book));

    // The worker writes the thumbnail to the path that was missing.
    act(() => {
      useLibraryStore.getState().setBookCoverThumbnail('book-1', 'cover-v1', cached);
    });

    expect(container.querySelector('img')?.getAttribute('src')).toBe(cached);
  });

  it('reports an edited metadata cover that fails to load while a thumbnail is cached', () => {
    getCoverThumbnailUrlMock.mockReturnValue('asset://cache/book-1-cover-v1.jpg');
    const onImageError = vi.fn();
    const { container } = render(
      <BookCover
        book={makeBook({
          coverImageUrl: 'asset://original.png',
          metadata: { coverImageUrl: 'blob:edited-cover' } as Book['metadata'],
        })}
        coverFit='crop'
        onImageError={onImageError}
      />,
    );

    fireEvent.error(container.querySelector('img')!);

    expect(onImageError).toHaveBeenCalledOnce();
    expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(false);
  });

  it('keeps the spine when a cached cover loads before the mount effects run', () => {
    loadOnMount = true;
    const { container } = render(<BookCover book={makeBook()} coverFit='crop' showSpine />);

    expect(container.querySelector('.book-spine')?.classList.contains('visible')).toBe(true);
  });

  it('waits for the viewport prefetch margin before requesting optimization', () => {
    let reveal: (() => void) | undefined;
    const observe = vi.fn();
    const unobserve = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          reveal = () =>
            callback(
              [
                {
                  isIntersecting: true,
                  target: observe.mock.calls[0]![0],
                } as IntersectionObserverEntry,
              ],
              this as unknown as IntersectionObserver,
            );
        }
        observe = observe;
        unobserve = unobserve;
        disconnect = vi.fn();
        takeRecords = () => [];
        root = null;
        rootMargin = '400px';
        thresholds = [0];
      },
    );
    const book = makeBook({ coverHash: 'cover-v1' });

    const { rerender } = render(<BookCover book={book} coverFit='crop' />);

    expect(observe).toHaveBeenCalledOnce();
    expect(requestCoverThumbnailMock).not.toHaveBeenCalled();
    const progressedBook = { ...book, updatedAt: 2 };
    rerender(<BookCover book={progressedBook} coverFit='crop' />);
    expect(observe).toHaveBeenCalledOnce();
    act(() => reveal?.());
    expect(requestCoverThumbnailMock).toHaveBeenCalledWith(progressedBook);
    expect(unobserve).toHaveBeenCalledOnce();
  });

  // Readest Lite's engine keeps every image it decodes at full size, so a library of synced
  // 1400x2100 covers ran a Kindle out of memory: there a cover shows as its thumbnail only.
  describe('thumbnails only', () => {
    beforeEach(() => {
      coverThumbnailsOnly = true;
    });

    const shelve = (book: Book) =>
      useLibraryStore.setState({
        library: [book],
        hashIndex: new Map([[book.hash, 0]]),
        visibleLibrary: [book],
      });

    it.each([
      'crop',
      'fit',
    ] as const)('shows the title panel, never the original cover, until the thumbnail is made (%s)', async (coverFit) => {
      const book = makeBook({
        hash: 'book-1',
        coverHash: 'cover-v1',
        coverImageUrl: 'asset://full-size-cover.png',
      });
      shelve(book);
      const { container } = render(<BookCover book={book} coverFit={coverFit} />);

      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(
        false,
      );
      await waitFor(() => expect(requestCoverThumbnailMock).toHaveBeenCalledWith(book));

      act(() => {
        useLibraryStore
          .getState()
          .setBookCoverThumbnail('book-1', 'cover-v1', 'asset://thumbnail.jpg');
      });
      expect(container.querySelector('img')?.getAttribute('src')).toBe('asset://thumbnail.jpg');
    });

    it('keeps the title panel, not the original cover, when the thumbnail cannot load', () => {
      const book = makeBook({
        hash: 'book-1',
        coverHash: 'cover-v1',
        coverImageUrl: 'asset://full-size-cover.png',
      });
      shelve(book);
      useLibraryStore
        .getState()
        .setBookCoverThumbnail('book-1', 'cover-v1', 'asset://thumbnail.jpg');
      const { container } = render(<BookCover book={book} coverFit='crop' />);

      fireEvent.error(container.querySelector('img')!);

      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(
        false,
      );
    });
  });

  describe('plain placeholder covers (#7549)', () => {
    const renderPlain = (book: Book) =>
      render(
        <PlainPlaceholderCoversContext.Provider value={true}>
          <BookCover book={book} coverFit='crop' />
        </PlainPlaceholderCoversContext.Provider>,
      );

    it('renders the neutral title panel instead of a colored cover for a book without art', () => {
      const { container } = renderPlain(makeBook({ format: 'TXT', coverImageUrl: null }));
      const fallback = container.querySelector<HTMLElement>('.fallback-cover')!;

      expect(fallback.style.backgroundColor).toBe('');
      expect(fallback.classList.contains('bg-base-100')).toBe(true);
      expect(fallback.classList.contains('text-neutral-content')).toBe(true);
      expect(fallback.textContent).toContain('Test Book');
      expect(fallback.textContent).toContain('Test Author');
      expect(fallback.textContent).not.toContain('TXT');
    });

    it('keeps showing real cover art', () => {
      const { container } = renderPlain(makeBook());

      expect(container.querySelector('img.cover-image')).toBeTruthy();
      expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(
        true,
      );
    });
  });

  describe('hide covers', () => {
    const enableHideCovers = () =>
      useSettingsStore.setState({
        settings: {
          ...DEFAULT_SYSTEM_SETTINGS,
          libraryHideCovers: true,
        } as SystemSettings,
      });

    it('renders the title panel instead of the cover image when enabled', () => {
      enableHideCovers();
      const book = makeBook();

      const { container } = render(<BookCover book={book} coverFit='crop' />);

      expect(container.querySelector('img.cover-image')).toBeNull();
      const fallback = container.querySelector('.fallback-cover');
      expect(fallback).toBeTruthy();
      expect(fallback?.classList.contains('invisible')).toBe(false);
      expect(fallback?.textContent).toContain('Test Book');
      expect((fallback as HTMLElement).style.backgroundColor).toBe('');
      expect(fallback?.textContent).not.toContain('EPUB');
    });

    it('does not request thumbnail optimization when covers are hidden', async () => {
      enableHideCovers();
      const book = makeBook({ hash: 'book-1', coverHash: 'cover-v1' });

      render(<BookCover book={book} coverFit='crop' />);

      await waitFor(() => expect(requestCoverThumbnailMock).not.toHaveBeenCalled());
    });

    it('still renders the real cover when the option is disabled', () => {
      const book = makeBook();

      const { container } = render(<BookCover book={book} coverFit='crop' />);

      expect(container.querySelector('img.cover-image')).toBeTruthy();
      expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(
        true,
      );
    });

    it('switches an already-mounted cover when the option is toggled', () => {
      const book = makeBook({ title: 'Through the Looking-Glass', author: 'Lewis Carroll' });
      const { container } = render(<BookCover book={book} coverFit='crop' />);
      expect(container.querySelector('img.cover-image')).toBeTruthy();

      expect(container.querySelector('.fallback-cover')?.childElementCount).toBe(0);
      act(() => enableHideCovers());

      expect(container.querySelector('img.cover-image')).toBeNull();
      expect(container.querySelector('.fallback-cover')?.textContent).toContain(book.title);
      expect(container.querySelector('.fallback-cover')?.classList.contains('invisible')).toBe(
        false,
      );
    });

    it('hides the spine when covers are hidden even after a cover has loaded', () => {
      const book = makeBook();
      const { container } = render(<BookCover book={book} coverFit='crop' showSpine />);
      const img = container.querySelector('img.cover-image')!;
      fireEvent.load(img);
      expect(container.querySelector('.book-spine')?.classList.contains('visible')).toBe(true);

      act(() => enableHideCovers());

      expect(container.querySelector('.book-spine')?.classList.contains('visible')).toBe(false);
    });
  });
});
