import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import { LibraryGroupByType } from '@/types/settings';
import { formatAuthors } from '@/utils/book';
import { createBookGroups } from '@/app/library/utils/libraryUtils';
import BookDetailView from '@/components/metadata/BookDetailView';
import { DropdownProvider } from '@/context/DropdownContext';
import { useSettingsStore } from '@/store/settingsStore';

const mocks = vi.hoisted(() => ({
  toDataUrl: vi.fn(async (url: string) => `data:image/png;base64,${url}`),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/settingsStore', () => {
  const state = {
    settings: {
      metadataSeriesCollapsed: true,
      // The "File Path" entry lives under the Metadata section; tests below
      // depend on it being expanded by default so the row is in the DOM.
      metadataOthersCollapsed: false,
      metadataDescriptionCollapsed: false,
      libraryHideCovers: false,
    },
  };
  const useSettingsStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { useSettingsStore };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

// Pulled in by the cover viewer (reader's ImageViewer); not under test here.
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, systemUIVisible: false, statusBarHeight: 0 }),
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => {},
}));

vi.mock('@/libs/document', () => ({
  convertBlobUrlToDataUrl: mocks.toDataUrl,
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
}));

vi.mock('@/utils/open', () => ({
  openExternalUrl: vi.fn(),
}));

vi.mock('@/components/BookCover', () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

vi.mock('next/image', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    // biome-ignore lint/a11y/useAltText: test mock
    return <img {...props} />;
  },
}));

afterEach(() => cleanup());

const makeBook = (overrides?: Partial<Book>): Book =>
  ({
    hash: 'abc123',
    title: 'Test Book',
    author: 'Test Author',
    format: 'EPUB',
    coverImageUrl: 'https://example.com/cover.jpg',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    downloadedAt: Date.now(),
    uploadedAt: Date.now(),
    ...overrides,
  }) as Book;

const renderView = (extra?: Partial<React.ComponentProps<typeof BookDetailView>>) =>
  render(
    <DropdownProvider>
      <BookDetailView
        book={makeBook()}
        metadata={null}
        fileSize={1024}
        onDelete={vi.fn()}
        onDeleteCloudBackup={vi.fn()}
        onDeleteLocalCopy={vi.fn()}
        {...extra}
      />
    </DropdownProvider>,
  );

describe('BookDetailView delete dropdown layout', () => {
  it('places dropdown-center on the parent dropdown so the menu stays in flow', () => {
    const { container } = renderView();
    const toggle = container.querySelector('button[aria-label="Delete Book Options"]');
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle!);

    // The parent <details> should center its absolutely positioned content.
    const details = container.querySelector('details.dropdown');
    expect(details).toBeTruthy();
    expect(details!.className).toContain('dropdown-center');

    // The inner menu must NOT carry dropdown-center (which would force
    // position: absolute on it and detach the menu from its anchor — the bug
    // reported in https://github.com/readest/readest/issues/3940 where the
    // menu shifted to the right when items were clicked).
    const menu = container.querySelector('.delete-menu');
    expect(menu).toBeTruthy();
    expect(menu!.className).not.toContain('dropdown-center');
    // It should keep position: relative via the relative! override so it
    // anchors against the centered parent.
    expect(menu!.className).toContain('relative!');
  });
});

describe('BookDetailView More menu (Goodreads + Share)', () => {
  const openMore = (container: HTMLElement) => {
    const toggle = container.querySelector('button[aria-label="More Actions"]');
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle!);
  };

  it('folds Goodreads and Share into the hamburger menu', () => {
    const { container, getByText } = renderView({ onShare: vi.fn(), shareEnabled: true });
    // Goodreads is no longer a standalone icon button outside the menu.
    expect(container.querySelector('button[aria-label="More Actions"]')).toBeTruthy();
    openMore(container);
    expect(getByText('Search on Goodreads')).toBeTruthy();
    expect(getByText('Share Book')).toBeTruthy();
  });

  it('enables Share and calls onShare when the book is shareable', () => {
    const onShare = vi.fn();
    const { container, getByText } = renderView({ onShare, shareEnabled: true });
    openMore(container);
    const shareButton = getByText('Share Book').closest('button');
    expect(shareButton).toBeTruthy();
    expect(shareButton!.disabled).toBe(false);
    fireEvent.click(shareButton!);
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('disables Share when not shareable (logged out or no local file)', () => {
    const onShare = vi.fn();
    const { container, getByText } = renderView({ onShare, shareEnabled: false });
    openMore(container);
    const shareButton = getByText('Share Book').closest('button');
    expect(shareButton!.disabled).toBe(true);
    fireEvent.click(shareButton!);
    expect(onShare).not.toHaveBeenCalled();
  });

  it.each([
    'M4B',
    'M4A',
    'MP3',
  ] as const)('offers no Upload or Share for an imported %s', (format) => {
    const { container, queryByText, queryByTitle } = renderView({
      book: makeBook({ format, uploadedAt: null }),
      onUpload: vi.fn(),
      onShare: vi.fn(),
      shareEnabled: true,
    });
    openMore(container);
    expect(queryByText('Search on Goodreads')).toBeTruthy();
    expect(queryByText('Share Book')).toBeNull();
    expect(queryByTitle('Upload to Cloud')).toBeNull();
  });

  it('keeps Export in the More menu and calls onExport when the file exists', () => {
    const onExport = vi.fn();
    const { container, getByText } = renderView({ onExport, fileSize: 1024 });
    openMore(container);
    const exportButton = getByText('Export Book').closest('button');
    expect(exportButton).toBeTruthy();
    expect(exportButton!.disabled).toBe(false);
    fireEvent.click(exportButton!);
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('disables Export when the book has no local file', () => {
    const onExport = vi.fn();
    const { container, getByText } = renderView({ onExport, fileSize: null });
    openMore(container);
    const exportButton = getByText('Export Book').closest('button');
    expect(exportButton!.disabled).toBe(true);
    fireEvent.click(exportButton!);
    expect(onExport).not.toHaveBeenCalled();
  });
});

describe('BookDetailView delete dropdown (purge folded into the confirm alert)', () => {
  it('no longer offers a Purge Data action and keeps the three remove options', () => {
    const { container, queryByText } = renderView();
    const toggle = container.querySelector('button[aria-label="Delete Book Options"]');
    fireEvent.click(toggle!);
    // Purge is now an opt-in toggle on the delete confirmation alert, not a
    // standalone menu item.
    expect(queryByText('Purge Data')).toBeNull();
    expect(queryByText('Remove from Cloud & Device')).toBeTruthy();
    expect(queryByText('Remove from Cloud Only')).toBeTruthy();
    expect(queryByText('Remove from Device Only')).toBeTruthy();
  });
});

describe('BookDetailView file path row', () => {
  // book.filePath is only set for in-place imports (and OS-handed paths like
  // Android "Open with Readest"). Hash-copy imports leave it undefined, so
  // surfacing it lets users tell the two storage modes apart at a glance.
  it('shows the actual file path when book.filePath is set', () => {
    const filePath = '/Users/me/Library/Books/sample.epub';
    const { getByText } = renderView({ book: makeBook({ filePath }) });

    expect(getByText('File Path')).toBeTruthy();
    const value = getByText(filePath);
    expect(value).toBeTruthy();
    // Long paths must remain hoverable for the full string.
    expect(value.getAttribute('title')).toBe(filePath);
  });

  it('omits the file path row for hash-copy books (no filePath)', () => {
    const { queryByText } = renderView({ book: makeBook() });
    expect(queryByText('File Path')).toBeNull();
  });
});

describe('BookDetailView page count', () => {
  // An opened book carries the reader's total in book.progress ([current,
  // total], #5516); before that, the count recorded at import stands in (#6662).
  it('shows the import-time page count of a book that has never been opened', () => {
    const { getByText } = renderView({ book: makeBook({ pageCount: 212 }) });

    expect(getByText('212')).toBeTruthy();
  });

  it('shows the total page count of an opened book', () => {
    const { getByText } = renderView({ book: makeBook({ progress: [42, 317] }) });

    expect(getByText('Pages')).toBeTruthy();
    expect(getByText('317')).toBeTruthy();
  });

  it('falls back to Unknown for a book that has never been opened', () => {
    const { getByText } = renderView({ book: makeBook() });

    const label = getByText('Pages');
    expect(label.parentElement!.textContent).toContain('Unknown');
  });
});

describe('BookDetailView tags and subjects', () => {
  it('normalizes clicked tag and subject values before shelf navigation', () => {
    const onMetadataValueClick = vi.fn();
    const { getByText } = renderView({
      book: makeBook({ tags: [' Favorite '] }),
      metadata: {
        title: 'Test Book',
        author: 'Test Author',
        language: 'en',
        subject: ['History'],
      },
      onMetadataValueClick,
    });

    fireEvent.click(getByText('History'));
    expect(onMetadataValueClick).toHaveBeenCalledWith('subject', 'History');
    fireEvent.click(getByText('Favorite'));
    expect(onMetadataValueClick).toHaveBeenCalledWith('tag', 'Favorite');
  });
});

// Each author is a chip, as subjects and tags are, and a click opens that
// author's books. The chips are the names Group by Author files the book
// under, so a click always finds its group: separate creators joined in the
// book's language, and a one-person "Last, First" creator kept whole.
describe('BookDetailView authors', () => {
  const creators = (...names: string[]) =>
    names.map((name) => ({ name })) as unknown as BookMetadata['author'];
  const authorBook = (names: string[], language: string, format = 'EPUB') =>
    makeBook({
      format: format as Book['format'],
      author: formatAuthors(creators(...names), language),
      primaryLanguage: language,
      metadata: { title: 'Test Book', author: creators(...names), language },
    });
  // The Author(s) section, below the header's author line.
  const authorSection = () => screen.getByText(/^Authors?$/).parentElement!;
  // The chips of the row holding the first author's chip.
  const chipsFor = (book: Book, first: string) => {
    const onMetadataValueClick = vi.fn();
    renderView({ book, metadata: book.metadata!, onMetadataValueClick });
    const row = within(authorSection()).getByRole('button', { name: first }).parentElement!;
    return { onMetadataValueClick, names: [...row.children].map((chip) => chip.textContent) };
  };
  const authorGroups = (book: Book) =>
    createBookGroups([book], LibraryGroupByType.Author).flatMap((item) =>
      'books' in item ? [item.name] : [],
    );

  it('shows each creator of a German book as its own chip', () => {
    const book = authorBook(['Anna Seghers', 'Bertolt Brecht', 'Erich Kästner'], 'de');
    expect(book.author).toBe('Anna Seghers, Bertolt Brecht und Erich Kästner');

    const { names } = chipsFor(book, 'Anna Seghers');

    expect(names).toEqual(['Anna Seghers', 'Bertolt Brecht', 'Erich Kästner']);
    expect(names).toEqual(authorGroups(book));
  });

  it('keeps a last-name-first creator whole', () => {
    const book = authorBook(['Le Guin, Ursula K.'], 'en');

    const { names } = chipsFor(book, 'Le Guin, Ursula K.');

    expect(names).toEqual(['Le Guin, Ursula K.']);
    expect(names).toEqual(authorGroups(book));
  });

  it("opens the clicked author's books", () => {
    const book = authorBook(['Terry Pratchett', 'Neil Gaiman'], 'en');
    const { onMetadataValueClick } = chipsFor(book, 'Terry Pratchett');

    fireEvent.click(within(authorSection()).getByRole('button', { name: 'Neil Gaiman' }));

    expect(onMetadataValueClick).toHaveBeenCalledExactlyOnceWith('author', 'Neil Gaiman');
  });
});

// The author line under the title reads as it always has, and each name in it
// opens that author's books, as the name's chip does.
describe('BookDetailView author line', () => {
  const creators = (...names: string[]) =>
    names.map((name) => ({ name })) as unknown as BookMetadata['author'];
  const germanBook = (author?: string) => {
    const names = creators('Anna Seghers', 'Bertolt Brecht', 'Erich Kästner');
    return makeBook({
      author: author ?? formatAuthors(names, 'de'),
      primaryLanguage: 'de',
      metadata: { title: 'Test Book', author: names, language: 'de' },
    });
  };
  const authorLine = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('.title-author p:nth-child(2)')!;
  const linksIn = (line: HTMLElement) =>
    within(line)
      .queryAllByRole('button')
      .map((link) => link.textContent);

  it('keeps the text and makes each name a link', () => {
    const book = germanBook();
    const { container } = renderView({
      book,
      metadata: book.metadata!,
      onMetadataValueClick: vi.fn(),
    });

    const line = authorLine(container);
    expect(line.textContent).toBe('Anna Seghers, Bertolt Brecht und Erich Kästner');
    expect(linksIn(line)).toEqual(['Anna Seghers', 'Bertolt Brecht', 'Erich Kästner']);
  });

  it("keeps a reader's own author text", () => {
    const book = germanBook('Seghers & Brecht');
    const { container } = renderView({
      book,
      metadata: book.metadata!,
      onMetadataValueClick: vi.fn(),
    });

    const line = authorLine(container);
    expect(line.textContent).toBe('Seghers & Brecht');
    expect(linksIn(line)).toEqual(['Seghers', 'Brecht']);
  });

  it("opens the author's books on a click", () => {
    const book = germanBook();
    const onMetadataValueClick = vi.fn();
    const { container } = renderView({ book, metadata: book.metadata!, onMetadataValueClick });

    fireEvent.click(within(authorLine(container)).getByRole('button', { name: 'Bertolt Brecht' }));

    expect(onMetadataValueClick).toHaveBeenCalledExactlyOnceWith('author', 'Bertolt Brecht');
  });

  it('stays plain text where no author can be opened', () => {
    const book = germanBook();
    const { container } = renderView({ book, metadata: book.metadata! });

    const line = authorLine(container);
    expect(line.textContent).toBe('Anna Seghers, Bertolt Brecht und Erich Kästner');
    expect(linksIn(line)).toEqual([]);
  });
});

// #5813: the Book Details thumbnail must open the cover full screen in the
// reader's image viewer (same zoom/pan/save as an in-book illustration).
describe('BookDetailView cover viewer', () => {
  const findViewer = () => document.body.querySelector('[aria-label="Image viewer"]');

  it('opens the cover full screen in the image viewer when tapped', async () => {
    const { container } = renderView({ book: makeBook({ coverImageUrl: 'blob:cover-full' }) });

    const cover = container.querySelector('button[aria-label="View Book Cover"]');
    expect(cover).toBeTruthy();
    fireEvent.click(cover!);

    await waitFor(() => expect(findViewer()).toBeTruthy());
    expect(mocks.toDataUrl).toHaveBeenCalledWith('blob:cover-full');
    expect(findViewer()!.querySelector('img')!.getAttribute('src')).toBe(
      'data:image/png;base64,blob:cover-full',
    );

    // Closing the viewer returns to the details view, which stays open.
    fireEvent.click(findViewer()!.querySelector('button[aria-label="Close"]')!);
    expect(findViewer()).toBeNull();
    expect(container.querySelector('button[aria-label="View Book Cover"]')).toBeTruthy();
  });
});

describe('BookDetailView offline Audiobookshelf download (#6256)', () => {
  const absBook = (overrides?: Partial<Book>) =>
    makeBook({
      format: 'ABS',
      filePath: 'abs://srv1/item1',
      downloadedAt: null,
      uploadedAt: null,
      ...overrides,
    });

  it('offers the download with a Premium badge for users who need to upgrade', () => {
    const onDownloadOffline = vi.fn();
    const { getByRole, getByText } = renderView({
      book: absBook(),
      onDownloadOffline,
      offlinePremiumLabel: 'Premium',
    });

    fireEvent.click(getByRole('button', { name: /Download for Offline/ }));
    expect(onDownloadOffline).toHaveBeenCalledTimes(1);
    expect(getByText('Premium')).toBeTruthy();
  });

  it('swaps the download for Remove from Device Only once the book is on the device', () => {
    const { queryByRole, container, getByText } = renderView({
      book: absBook({ absDownloadedAt: 1 }),
      onDownloadOffline: vi.fn(),
    });

    expect(queryByRole('button', { name: /Download for Offline/ })).toBeNull();
    fireEvent.click(container.querySelector('button[aria-label="Delete Book Options"]')!);
    expect(getByText('Remove from Device Only').closest('button')!.disabled).toBe(false);
  });
});

describe('BookDetailView BookOrbit update (#9996)', () => {
  const metadata = {
    title: 'Test Book',
    author: 'Test Author',
    language: 'en',
    bookOrbitSource: 'bookorbit:ebook:42:101',
  };

  it.each([
    [true, 500, 'Update Book'],
    [undefined, 500, 'Download from Cloud'],
    [true, null, 'Download from Cloud'],
  ])('names the button for update %s, downloaded %s: %s', (bookOrbitUpdate, downloadedAt, title) => {
    const onDownload = vi.fn();
    const book = makeBook({ downloadedAt, metadata: { ...metadata, bookOrbitUpdate } });
    renderView({ book, onDownload });
    fireEvent.click(screen.getByTitle(title));
    expect(onDownload).toHaveBeenCalledOnce();
  });

  it('downloads a book of the Grimmory library sync, and has nothing to upload (#10187)', () => {
    const source = { ...metadata, bookOrbitSource: undefined, grimmorySource: 'grimmory:book:7' };
    const book = makeBook({ downloadedAt: 500, uploadedAt: null, metadata: source });
    renderView({ book, onDownload: vi.fn(), onUpload: vi.fn() });
    expect(screen.getByTitle('Download from Cloud')).toBeTruthy();
    expect(screen.queryByTitle('Upload to Cloud')).toBeNull();
  });
});

describe('BookDetailView untrusted description', () => {
  it('removes executable markup while preserving description formatting', () => {
    const { container } = renderView({
      metadata: {
        title: 'Test Book',
        author: 'Test Author',
        language: 'en',
        description:
          '<strong>Book summary</strong><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">link</a><iframe srcdoc="evil"></iframe>',
      },
    });
    const description = container.querySelector('.prose')!;
    expect(description.querySelector('strong')?.textContent).toBe('Book summary');
    expect(description.querySelector('img')?.hasAttribute('onerror')).toBe(false);
    expect(description.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(description.querySelector('iframe')).toBeNull();
  });
});

describe('BookDetailView series index', () => {
  const { settings } = useSettingsStore();
  beforeEach(() => void (settings.metadataSeriesCollapsed = false));
  afterEach(() => void (settings.metadataSeriesCollapsed = true));

  it("shows a comic's printed number from the loaded metadata (#9239)", () => {
    renderView({
      book: makeBook({ format: 'CBZ' }),
      metadata: {
        title: 'Test Book',
        author: 'Test Author',
        language: 'en',
        series: 'Ink Harbor',
        seriesIndex: 12,
        belongsTo: { series: { name: 'Ink Harbor', position: '12a' } },
      },
    });
    expect(screen.getByText('Series Index').nextElementSibling!.textContent).toBe('12a');
  });
});

describe('BookDetailView Private Preview (#9257)', () => {
  const offered = (book: Partial<Book>, hasLocalFile: boolean) => {
    const { container } = renderView({
      book: makeBook(book),
      onPreview: vi.fn(),
      fileSize: hasLocalFile ? 1024 : null,
    });
    fireEvent.click(container.querySelector('button[aria-label="More Actions"]')!);
    const shown = !!screen.queryByText('Private Preview');
    cleanup();
    return shown;
  };

  it('is offered for a comic that is on the device or streamed', () => {
    expect(offered({ format: 'CBZ' }, true)).toBe(true);
    expect(offered({ format: 'CBZ', url: 'pse://comic' }, false)).toBe(true);
    expect(offered({ format: 'CBZ' }, false)).toBe(false);
    expect(offered({ format: 'EPUB' }, true)).toBe(false);
  });
});
