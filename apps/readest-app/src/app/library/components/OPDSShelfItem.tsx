import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { findShelfCatalog } from '@/store/opdsShelfStore';
import { isTauriAppPlatform } from '@/services/environment';
import { getNormalizedTitle, normalizeTitle } from '@/app/opds/utils/findExistingBook';
import { isSameOrigin } from '@/app/opds/utils/opdsAuth';
import { getOPDSImageURL } from '@/services/opds/cover';
import type { OPDSShelfEntry } from '@/services/opds/shelf';
import type { Book } from '@/types/book';
import type { BookshelfDefinition, BookshelfOPDSList } from '@/types/bookshelf';
import type { OPDSCatalog } from '@/types/opds';
import BookItem from './BookItem';

const noop = () => {};

/** Draws the entries like books. They join the library only when they are downloaded. */
export const createOPDSShelfBooks = (entries: OPDSShelfEntry[], library: Book[]): Book[] => {
  const titles = new Set(library.map(getNormalizedTitle));
  return entries.map((entry) => ({
    hash: `opds:${entry.id}`,
    format: entry.format ?? 'EPUB',
    title: entry.title,
    author: entry.author,
    createdAt: 0,
    updatedAt: 0,
    // Badged as a book to download, unless it was.
    uploadedAt: 1,
    downloadedAt: titles.has(normalizeTitle(entry.title)) ? 1 : undefined,
  }));
};

/** The catalog browser on the shelf's list, or on the details of one of its books. */
export const getOPDSShelfURL = (
  list: BookshelfOPDSList,
  catalogs: OPDSCatalog[] | undefined,
  entry?: OPDSShelfEntry,
) => {
  const params = new URLSearchParams({
    url: entry?.pageUrl ?? list.url,
    id: findShelfCatalog(catalogs, list.catalogId)?.id ?? '',
    from: 'bookshelf',
  });
  if (entry) params.set('entry', entry.id);
  return `/opds?${params}`;
};

interface OPDSShelfItemProps {
  book: Book;
  entry: OPDSShelfEntry;
  shelf: BookshelfDefinition;
  mode: 'grid' | 'list';
  /** While library books are being selected. */
  disabled?: boolean;
  onOpen: () => void;
}

/** A book of a catalog list on the bookshelf (#8688). */
const OPDSShelfItem = ({ book, entry, shelf, mode, disabled, onOpen }: OPDSShelfItemProps) => {
  const { appService } = useEnv();
  const catalog = useSettingsStore((s) =>
    findShelfCatalog(s.settings.opdsCatalogs, shelf.opds?.catalogId),
  );
  const [coverImageUrl, setCoverImageUrl] = useState<string>();
  const { coverUrl, updated } = entry;
  useEffect(() => {
    if (!appService || !coverUrl) return;
    let active = true;
    const auth = catalog && isSameOrigin(catalog.url, coverUrl) ? catalog : undefined;
    const cover = getOPDSImageURL({
      appService,
      url: coverUrl,
      auth,
      certOwner: catalog,
      cacheVersion: updated,
      offline: isTauriAppPlatform(),
    });
    cover.then(
      (url) => active && setCoverImageUrl(url),
      (error) => console.warn('OPDS: failed to load a cover of the bookshelf:', error),
    );
    return () => {
      active = false;
      // The web app makes a blob of a cover that needs the login.
      cover.then((url) => url.startsWith('blob:') && URL.revokeObjectURL(url), noop);
    };
  }, [appService, coverUrl, updated, catalog]);
  const { title, author } = entry;
  const metadata = coverImageUrl ? { title, author, language: '', coverImageUrl } : undefined;

  return (
    <div className={clsx(mode === 'grid' ? 'h-full' : 'sm:hover:bg-base-300/50 px-4 sm:px-6')}>
      <div
        role='button'
        tabIndex={0}
        aria-label={title}
        inert={disabled}
        className={clsx(
          'visible-focus-inset-2 group cursor-pointer select-none',
          mode === 'grid' &&
            'sm:hover:bg-base-300/50 flex h-full flex-col px-0 py-2 sm:rounded-md sm:px-4 sm:py-4',
          mode === 'list' && 'border-base-300 flex flex-col border-b py-2',
          disabled && 'opacity-50',
        )}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          onOpen();
        }}
      >
        <div
          inert
          className={clsx(
            'flex h-full flex-col justify-end',
            mode === 'grid' && 'max-sm:justify-start',
          )}
        >
          <BookItem
            mode={mode}
            masonry={shelf.layout === 'masonry'}
            book={{ ...book, metadata }}
            coverFit={shelf.coverFit || 'crop'}
            skeuomorphicCovers={shelf.skeuomorphicCovers}
            coverOnly={!!shelf.coverOnly && mode === 'grid'}
            isSelectMode={false}
            bookSelected={false}
            transferProgress={null}
            handleBookUpload={noop}
            handleBookDownload={noop}
            showBookDetailsModal={noop}
            showTimeRemaining={false}
          />
        </div>
      </div>
    </div>
  );
};

export default OPDSShelfItem;
